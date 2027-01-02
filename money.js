// Остатки, валюты, возвраты, регулярные платежи. Чистые функции: без страницы и базы.
globalThis.Money = (() => {
// Валюта: [знак, цвет монеты]. Название берётся из браузера на языке приложения. Порядок — по ходовости, первые 18 показываем сразу
  const CUR = { CZK: ['Kč', '#d19a3c'], EUR: ['€', '#7c74e0'], USD: ['$', '#4fa36a'], GBP: ['£', '#b0609e'], PLN: ['zł', '#d8556b'], UAH: ['₴', '#d9bb33'], CHF: ['Fr.', '#de5a3f'], HUF: ['Ft', '#3fa79d'] }, TONES = ['#c98a3e', '#6f86dd', '#4f9f8f', '#c0647f', '#8f6fd0', '#7f9f45', '#4b97c4', '#cf6f4d'];
  // остальные валюты мира: код и знак, если он ни с чем не спутается
  'TRY₺ SEK NOK DKK JPY¥ CNY RON CADC$ AED THB฿ AFN ALL AMD֏ AOA ARS AUDA$ AWG AZN₼ BAM BBD BDT৳ BHD BIF BMD BND BOB BRLR$ BSD BTN BWP BYN BZD CDF CLP COP CRC₡ CUP CVE DJF DOP DZD EGP ERN ETB FJD FKP GEL₾ GHS₵ GIP GMD GNF GTQ GYD HKDHK$ HNL HTG IDR ILS₪ INR₹ IQD IRR ISK JMD JOD KES KGS KHR៛ KMF KPW KRW₩ KWD KYD KZT₸ LAK₭ LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT₮ MOP MRU MUR MVR MWK MXNMX$ MYR MZN NAD NGN₦ NIO NPR NZDNZ$ OMR PAB PEN PGK PHP₱ PKR PYG₲ QAR RSD RUB₽ RWF SAR SBD SCR SDG SGDS$ SHP SLE SOS SRD SSP STN SYP SZL TJS TMT TND TOP TTD TWDNT$ TZS UGX UYU UZS VES VND₫ VUV WST XAF XCD XCG XOF XPF YER ZAR ZMW'.split(' ').forEach((s, i) => CUR[s.slice(0, 3)] = [s.slice(3) || s, TONES[i % TONES.length]]);
  // Счета в банках: [метка в операции (x), название, есть ли остаток в выписке, логотип, чья это карта]
  // У monobank чёрная и белая карта — два счёта в одной валюте, поэтому у каждой свой код; карты в других валютах — mb:USD, mb:EUR
  const BANKS = { cs: ['ČS', 'Česká spořitelna', 0, 'csas'], ob: ['ČSOB', 'ČSOB', 1, 'csob'], uc: ['UniCredit', 'UniCredit Bank', 1, 'unicredit'], rv: ['Revolut', 'Revolut', 1, 'revolut'],
    mk: ['monobank Black', 'monobank Black', 1, 'monobank', 'mb'], mw: ['monobank White', 'monobank White', 1, 'monobankw', 'mb'], mb: ['monobank', 'monobank', 1, 'monobank'] };
  const bankOf = x => Object.keys(BANKS).find(k => BANKS[k][0] === x) || '';
  // Счёт: наличные — cash:<валюта>, банк в кронах — просто его код (rv), банк в другой валюте — rv:EUR
  const curOf = acc => acc.startsWith('cash:') ? acc.slice(5) : acc.split(':')[1] || 'CZK', bankId = acc => acc.split(':')[0];
  const accOf = o => { const c = o.cu || 'CZK', b = bankOf(o.x); return o.x === 'cash' ? 'cash:' + c : (b || o.x) + (b && c !== 'CZK' ? ':' + c : ''); };
  // Сумма операции в валюте её счёта. cz — кроны, если a уже пересчитана в основную валюту
  const amt = o => o.cu && o.cu !== 'CZK' ? o.f : o.cz ?? o.a;
  const ms = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)), isoOf = t => new Date(t).toISOString().slice(0, 10);
  const shift = (d, n) => isoOf(ms(d) + n * 864e5), gapDays = (a, b) => Math.round((ms(b) - ms(a)) / 864e5);
  const inMonth = (ym, day) => { const [y, m] = ym.split('-').map(Number), l = new Date(Date.UTC(y, m, 0)).getUTCDate(); return `${ym}-${String(Math.min(day, l)).padStart(2, 0)}`; };
  const addMonth = (ym, n) => { const [y, m] = ym.split('-').map(Number); return isoOf(Date.UTC(y, m - 1 + n, 1)).slice(0, 7); };
  const key = s => String(s).toLowerCase();

  // Какие счета и на сколько меняет операция. Взнос и снятие в банке двигают и кошелёк, перевод между своими счетами — нет
  // w — что выдал банкомат, если не в валюте счёта: [валюта, сколько]
  // split — моя доля в счёте, который оплатил друг: это трата, но ни один счёт не меняется
  function legs(o) {
    if (o.x === 'split') return [];
    const c = o.cu || 'CZK';
    if (bankOf(o.x)) return o.k === 'move' && o.atm ? [[accOf(o), amt(o)], o.w ? ['cash:' + o.w[0], o.w[1]] : ['cash:' + c, -amt(o)]] : [[accOf(o), amt(o)]];
    if (o.ex) return [['cash:' + o.ex.fc, -o.ex.fa], ['cash:' + o.ex.tc, o.ex.ta]];
    return o.k === 'move' ? [] : [['cash:' + c, amt(o)]];
  }
  // Операция случилась после пересчёта? За тот же день решает время записи; у банка за тот же день — нет
  // Остаток из выписки (auto) — о проведённых операциях. Свежей оплаты из письма, которой в выписке ещё нет, нет и в нём
  const after = (o, c) => { const d = o.p || o.d; if (c.auto && o.ml && !o.lost && d <= c.d && gapDays(d, c.d) <= 10) return true; return d !== c.d ? d > c.d : !!o.at && o.at > c.at; };
  const order = (a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : a.at < b.at ? -1 : 1;
  function balance(acc, ops, counts) {
    const C = counts.filter(c => c.acc === acc).sort(order), c1 = C.at(-1), c0 = C.at(-2);
    if (!c1) return { acc, set: false, v: 0 };
    let v = c1.v, exp = c0 ? c0.v : 0;
    for (const o of ops) for (const [a, x] of legs(o)) if (a === acc) { if (after(o, c1)) v += x; else if (c0 && after(o, c0)) exp += x; }
    const gap = c0 && acc.startsWith('cash') ? Math.round((c1.v - exp) * 100) / 100 : 0;
    return { acc, set: true, v: Math.round(v * 100) / 100, at: c1, from: c0, gap };
  }

  // Возврат уменьшает исходные оплаты: одна такая же сумма, N одинаковых подряд или часть одной.
  // Сравниваем в валюте счёта: в кронах те же 10 € в другой день — уже другая сумма
  function refunds(ops) {
    const asc = [...ops].sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : 0), cents = o => Math.round(Math.abs(amt(o)) * 100), cu = o => o.cu || 'CZK';
    for (const r of asc) {
      if (r.k !== 'exp' || r.a <= 0 || r.rl === 0) continue;
      const past = asc.filter(o => o.k === 'exp' && o.a < 0 && !o.rf && o.n === r.n && cu(o) === cu(r) && o.d <= r.d && gapDays(o.d, r.d) < 400).reverse(), R = cents(r);
      let hit = past.find(o => cents(o) === R), list = hit ? [hit] : null;
      if (!list) for (const v of new Set(past.map(o => cents(o)))) { const n = R / v; if (n >= 2 && n <= 24 && Number.isInteger(n)) { const s = past.filter(o => cents(o) === v); if (s.length >= n) { list = s.slice(0, n); break; } } }
      let part = 0; if (!list) { hit = past.find(o => cents(o) > R && gapDays(o.d, r.d) < 120); if (hit) { list = [hit]; part = amt(r); } }
      if (!list) continue;
      for (const o of list) { o.e = part ? (amt(o) + part) * (o.a / amt(o)) : 0; o.rf = r.id; }
      r.e = 0; r.of = list.map(o => o.id);
    }
  }

  // Раз в месяц, одна и та же сумма или близкая. Еда и кафе не в счёт
  function recurring(ops, today, cover) {
    const G = {}, out = []; for (const o of [...ops].sort((a, b) => a.d < b.d ? -1 : 1)) if (o.k === 'exp' && o.a < 0 && o.x !== 'cash' && o.x !== 'split' && !['Groceries', 'Restaurants'].includes(o.c0 || o.c)) (G[o.n + '|' + (o.cu || 'CZK')] ||= []).push(o);
    for (const L of Object.values(G)) {
      const S = [], n = L[0].n, cu = L[0].cu || 'CZK', far = (a, b) => Math.max(a / b, b / a), val = o => -amt(o);
      for (const o of L) { const v = val(o), s = S.filter(s => far(v, val(s.at(-1))) <= 1.45 && gapDays(s.at(-1).d, o.d) >= 10).sort((p, q) => far(v, val(p.at(-1))) - far(v, val(q.at(-1))))[0]; s ? s.push(o) : S.push([o]); }
      for (const s of S) {
        if (s.length < 3) continue;
        const months = [...new Set(s.map(o => o.d.slice(0, 7)))]; let run = 1; for (let i = months.length - 1; i > 0 && addMonth(months[i - 1], 1) === months[i]; i--) run++;
        const t = s.slice(-6), same = t.slice(1).filter((o, i) => far(val(o), val(t[i])) <= 1.03).length;
        if (run < 3 || same / (t.length - 1) < 0.5) continue;
        const last = s.at(-1), days = s.slice(-3).map(o => +o.d.slice(8)).sort((a, b) => a - b), next = inMonth(addMonth(last.d.slice(0, 7), 1), days[days.length >> 1]);
        let i = s.length - 1; while (i >= 0 && far(val(s[i]), val(last)) <= 1.03) i--;
        const chg = i >= 0 && gapDays(s[i + 1].d, today) < 130 ? { from: val(s[i]) * (-last.a / val(last)), since: s[i + 1].d } : null;
        const seen = cover[accOf(last)] || last.d;
        out.push({ key: key(n) + '|' + Math.round(val(s[0])) + (cu === 'CZK' ? '' : ' ' + cu), n, c: last.c0 || last.c, v: -last.a, last: last.d, next, chg, off: gapDays(next, seen) > 10, hist: s.map(o => ({ d: o.d, v: -o.a, rf: !!o.rf })) });
      }
    }
    return out.sort((a, b) => a.off - b.off || (a.off ? b.last.localeCompare(a.last) : a.next.localeCompare(b.next)));
  }
  // Где стало дороже: обычная покупка за 90 дней против полугода до них. Подписки — по их новой цене
  function pricier(ops, live, today, least = 10) {
    const mid = a => { const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; }, G = {}, out = [], reg = new Set(live.map(x => x.n));
    const L = ops.filter(o => o.k === 'exp' && o.a < 0 && o.x !== 'cash' && o.x !== 'split' && !o.rf && o.of === undefined && o.d <= today), end = L.reduce((a, o) => o.d > a ? o.d : a, ''); if (!end) return out;
    for (const x of live) if (!x.own && !x.off && x.chg && x.v > x.chg.from * 1.03) out.push({ n: x.n, c: x.c, from: x.chg.from, to: x.v, q: 1, extra: x.v - x.chg.from, sub: x.chg.since });
    for (const o of L) if (!reg.has(o.n)) { const g = gapDays(o.d, end); if (g < 270) { const z = G[o.n] ||= { c: o.c, a: [], b: [] }; (g < 90 ? z.a : z.b).push(-o.a); } }
    for (const [n, z] of Object.entries(G)) if (z.a.length >= 4 && z.b.length >= 6) { const from = mid(z.b), to = mid(z.a), q = Math.round(z.a.length / 3); if (to >= from * 1.1 && to - from >= least) out.push({ n, c: z.c, from, to, q, extra: (to - from) * z.a.length / 3 }); }
    return out.sort((a, b) => b.extra - a.extra);
  }
  // Даты списаний в ближайшие n дней
  function dues(b, today, n) {
    const end = shift(today, n), r = []; let ym = (b.next || today).slice(0, 7), day = b.day || +b.next.slice(8);
    if (b.next && b.next <= today) { r.push(shift(today, 1)); ym = addMonth(ym, 1); }
    for (; ym <= end.slice(0, 7); ym = addMonth(ym, 1)) { const d = inMonth(ym, day); if (d > today && d <= end && !(b.until && d > b.until)) r.push(d); }
    return r;
  }
  // Обязательный платёж «до N числа»: оплачен ли этот месяц, просрочен ли, когда следующий.
  // Узнаём по категории; у платежа без своей категории — по имени или близкой сумме, иначе его «оплатит» любая трата из Other
  // old — прежняя сумма: по ней считаются месяцы до old.m включительно, чтобы оплаченный месяц не стал неоплаченным после правки
  function bill(b, ops, today) {
    if (b.on) return yearly(b, ops, today);
    const ym = today.slice(0, 7), day = b.day || 1, at = m => b.old && m <= b.old.m ? b.old.a : b.a, is = (o, a) => b.c !== 'Other' ? (o.c0 || o.c) === b.c : key(o.n).includes(key(b.n)) || (o.c0 || o.c) === 'Other' && Math.abs(o.a + a) <= a * 0.1;
    const mine = m => ops.filter(o => o.k === 'exp' && o.a < 0 && o.d.slice(0, 7) === m && is(o, at(m)));
    const paid = m => mine(m).reduce((s, o) => s - (o.e ?? o.a), 0) >= at(m) * 0.9 - 0.5, d0 = inMonth(ym, day), ok = paid(ym);
    return { paid: ok ? mine(ym).map(o => o.d).sort().at(-1) : null, late: !ok && d0 < today, due: ok ? inMonth(addMonth(ym, 1), day) : d0 };
  }
  // Платёж раз в год: on — дата ближайшего, дальше тот же день каждый год. Имя ищем в пределах двух месяцев от срока. Без имени — только ровно ту же сумму и не дальше недели: иначе похожая покупка спрятала бы ещё не оплаченный платёж.
  // Через два месяца после срока ждём уже следующий год, даже если оплату не нашли
  const onYear = (d, n) => inMonth(`${+d.slice(0, 4) + n}-${d.slice(5, 7)}`, +d.slice(8)), perMonth = x => x.on ? x.v / 12 : x.v;
  function yearly(b, ops, today) {
    const nm = key(b.n), same = n => n.includes(nm) || n.length > 3 && nm.includes(n);
    const is = (o, g) => { const v = -(o.e ?? o.a); return g <= 60 && v >= b.a / 2 && same(key(o.n)) || g <= 7 && !['Groceries', 'Restaurants'].includes(o.c0 || o.c) && Math.abs(v - b.a) < .5; };
    const L = ops.filter(o => o.k === 'exp' && o.a < 0 && o.d <= today), near = d => L.filter(o => is(o, Math.abs(gapDays(o.d, d)))).sort((p, q) => p.d < q.d ? 1 : -1);
    let k = Math.max(0, +today.slice(0, 4) - +b.on.slice(0, 4) - 1); while (shift(onYear(b.on, k), 60) < today) k++;
    const d = onYear(b.on, k), hit = near(d)[0], H = new Map(); for (let i = k; i > k - 6; i--) for (const o of near(onYear(b.on, i))) H.set(o.id, o);
    return { paid: hit ? hit.d : null, late: !hit && d < today, due: hit ? onYear(b.on, k + 1) : d, hits: [...H.values()] };
  }
  function billDues(b, x, today, n) {
    if (b.on) { const end = shift(today, n), r = [x.late ? today : x.due]; for (let i = 1, d; (d = onYear(b.on, +x.due.slice(0, 4) - +b.on.slice(0, 4) + i)) <= end; i++) r.push(d); return r.filter(d => d <= end && !(b.until && d > b.until)); }
    const end = shift(today, n), r = [], day = b.day || 1, ym = today.slice(0, 7);
    if (!x.paid) r.push(x.late ? today : x.due);
    for (let m = addMonth(ym, 1); m <= end.slice(0, 7); m = addMonth(m, 1)) r.push(inMonth(m, day));
    return r.filter(d => d <= end && !(b.until && d > b.until));
  }
  // Баланс по дням назад от сегодняшнего: сегодня минус всё, что случилось позже.
  // Банк сходится с выписками; наличные в прошлом — по записям, и не ниже нуля (часть наличных доходов не записана)
  function history(ops, bals, rate, today, start) {
    const n = Math.round((ms(today) - ms(start)) / 864e5) + 1, tot = new Array(n).fill(0);
    for (const b of bals) {
      if (!b.set) continue; const r = rate(b.acc), delta = {}, cash = b.acc.startsWith('cash');
      for (const o of ops) { const d = o.p || o.d; if (d > today || d < start) continue; for (const [a, x] of legs(o)) if (a === b.acc) delta[d] = (delta[d] || 0) + x; }
      let v = b.v; for (let i = n - 1; i >= 0; i--) { const d = shift(start, i); tot[i] += (cash ? Math.max(0, v) : v) * r; v -= delta[d] || 0; }
    }
    return tot.map((v, i) => [shift(start, i), Math.round(v)]);
  }
  // ---------- прогноз остатка по дням
  const quant = (a, q) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), i = (s.length - 1) * q, l = Math.floor(i); return s[l] + (s[Math.min(l + 1, s.length - 1)] - s[l]) * (i - l); };
  // Регулярные доходы. Раз в неделю или две: промежутки между выплатами почти одинаковые. Раз в месяц: один плательщик примерно в одни и те же числа хотя бы в трёх из четырёх последних месяцев.
  // Месяц считаем от последней выплаты, а не по календарю: иначе зарплата 31-го и 1-го — это две в одном месяце и ни одной в другом
  function incomes(ops, today) {
    const G = {}, out = [], val = o => o.e ?? o.a; for (const o of ops) if (o.k === 'inc' && o.of === undefined && val(o) > 0 && o.d <= today) (G[o.n] ||= []).push(o);
    for (const [n, L] of Object.entries(G)) {
      const D = [...new Set(L.map(o => o.d))].sort(), last = D.at(-1), o = L.find(o => o.d === last), Y = {}, off = [], age = gapDays(last, today); if (D.length < 3 || age > 70) continue;
      const add = (V, wait, at, max) => { let i = 1; while (gapDays(at(i), today) > max) i++; out.push({ key: key(n), n, v: quant(V, .5), lo: quant(V, .2), hi: quant(V, .8), last, o, wait: Math.max(0, Math.round(wait)), late: at(i) <= today, next: at(i), at: j => at(i + j) }); }; // опоздало больше чем на max дней: эту выплату уже не ждём
      const R = D.slice(-9), gaps = R.slice(1).map((d, i) => gapDays(R[i], d)), g0 = quant(gaps, .5);
      if (D.length >= 5 && g0 >= 6 && g0 <= 18) { if (quant(gaps.map(x => Math.abs(x - g0)), .8) <= 3 && age <= g0 * 2 + 5) add(R.slice(-6).map(d => L.reduce((a, o) => a + (o.d === d ? val(o) : 0), 0)), quant(gaps, .9) - g0, i => shift(last, Math.round(g0 * i)), 5); continue; }
      for (const o of L) { const g = gapDays(o.d, last), k = Math.round(g / 30.44); if (k > 11) continue; Y[k] = (Y[k] || 0) + val(o); if (k < 6) off.push(k * 30.44 - g); }
      const K = Object.keys(Y).map(Number), mid = quant(off, .5); if (K.length < 3 || K.filter(k => k < 4).length < 3 || quant(off.map(x => Math.abs(x - mid)), .5) > 4.5) continue;
      const d0 = shift(last, Math.round(mid)); add(K.filter(k => k < 6).map(k => Y[k]), quant(off, .9) - mid, i => inMonth(addMonth(d0.slice(0, 7), i), +d0.slice(8)), 10);
    }
    return out.sort((a, b) => b.v - a.v);
  }
  // S — обычные траты по дням за последние месяцы, старые первыми; due — платежи {d, v}; inc — доходы из incomes.
  // v — середина, lo — осторожная линия: траты больше обычных, доходы меньше и позже
  function ahead({ from, today, n, S, due, inc }) {
    const end = shift(today, n), R = S.slice(-90), avg = R.reduce((a, v) => a + v, 0) / (R.length || 1), cum = [0], get = [], days = [{ d: today, v: from, lo: from }], sum = (L, d) => L.reduce((a, x) => a + (x.d <= d ? x.v : 0), 0);
    for (const v of S) cum.push(cum.at(-1) + v);
    for (const x of inc) for (let j = 0, d; (d = x.at(j)) <= end; j++) { const e = d <= today ? shift(today, 1) : d; get.push({ x, d: e, v: x.v, n: x.n, low: { d: shift(e, x.wait), v: x.lo } }); }
    for (let k = 1; k <= n; k++) { const d = shift(today, k), base = from - sum(due, d), B = cum.slice(k).map((v, i) => v - cum[i]), big = Math.max(avg * k, quant(B, .8), quant(B.slice(-90), .8)); days.push({ d, v: base - avg * k + sum(get, d), lo: base - big + sum(get.map(x => x.low), d) }); }
    const least = f => days.reduce((a, x) => x[f] < a[f] ? x : a);
    return { days, avg, get, min: least('v'), low: least('lo') };
  }
  return { incomes, ahead, history, bill, billDues, perMonth, CUR, BANKS, bankOf, bankId, curOf, accOf, amt, shift, gapDays, inMonth, addMonth, legs, after, balance, refunds, recurring, pricier, dues };
})();
