// Остатки, валюты, возвраты, регулярные платежи. Чистые функции: без страницы и базы.
globalThis.Money = (() => {
  const CUR = { CZK: ['Kč', 'Czech koruna', '#d19a3c'], EUR: ['€', 'Euro', '#7c74e0'], USD: ['$', 'US dollar', '#4fa36a'], GBP: ['£', 'British pound', '#b0609e'], PLN: ['zł', 'Polish złoty', '#d8556b'], UAH: ['₴', 'Ukrainian hryvnia', '#d9bb33'], CHF: ['Fr.', 'Swiss franc', '#de5a3f'], HUF: ['Ft', 'Hungarian forint', '#3fa79d'] };
  // Счета в банках: [метка в операции (x), название, есть ли остаток в выписке]
  const BANKS = { cs: ['ČS', 'Česká spořitelna', 0, 'csas'], ob: ['ČSOB', 'ČSOB', 1, 'csob'], uc: ['UniCredit', 'UniCredit Bank', 1, 'unicredit'], rv: ['Revolut', 'Revolut', 1, 'revolut'] };
  const bankOf = x => Object.keys(BANKS).find(k => BANKS[k][0] === x) || '';
  const ms = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)), isoOf = t => new Date(t).toISOString().slice(0, 10);
  const shift = (d, n) => isoOf(ms(d) + n * 864e5), gapDays = (a, b) => Math.round((ms(b) - ms(a)) / 864e5);
  const inMonth = (ym, day) => { const [y, m] = ym.split('-').map(Number), l = new Date(Date.UTC(y, m, 0)).getUTCDate(); return `${ym}-${String(Math.min(day, l)).padStart(2, 0)}`; };
  const addMonth = (ym, n) => { const [y, m] = ym.split('-').map(Number); return isoOf(Date.UTC(y, m - 1 + n, 1)).slice(0, 7); };
  const key = s => String(s).toLowerCase();

  // Какие счета и на сколько меняет операция. Взнос и снятие в банке двигают и кошелёк
  function legs(o) {
    const b = bankOf(o.x);
    if (b) return o.k === 'move' ? [[b, o.a], ['cash:CZK', -o.a]] : [[b, o.a]];
    if (o.ex) return [['cash:' + o.ex.fc, -o.ex.fa], ['cash:' + o.ex.tc, o.ex.ta]];
    return o.k === 'move' ? [] : [['cash:' + (o.cu || 'CZK'), o.cu && o.cu !== 'CZK' ? o.f : o.a]];
  }
  // Операция случилась после пересчёта? За тот же день решает время записи; у банка за тот же день — нет
  const after = (o, c) => { const d = o.p || o.d; return d !== c.d ? d > c.d : !!o.at && o.at > c.at; };
  const order = (a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : a.at < b.at ? -1 : 1;
  function balance(acc, ops, counts) {
    const C = counts.filter(c => c.acc === acc).sort(order), c1 = C.at(-1), c0 = C.at(-2);
    if (!c1) return { acc, set: false, v: 0 };
    let v = c1.v, exp = c0 ? c0.v : 0;
    for (const o of ops) for (const [a, x] of legs(o)) if (a === acc) { if (after(o, c1)) v += x; else if (c0 && after(o, c0)) exp += x; }
    const gap = c0 && acc.startsWith('cash') ? Math.round((c1.v - exp) * 100) / 100 : 0;
    return { acc, set: true, v: Math.round(v * 100) / 100, at: c1, from: c0, gap };
  }

  // Возврат уменьшает исходные оплаты: одна такая же сумма, N одинаковых подряд или часть одной
  function refunds(ops) {
    const asc = [...ops].sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : 0), cents = v => Math.round(Math.abs(v) * 100);
    for (const r of asc) {
      if (r.k !== 'exp' || r.a <= 0 || r.rl === 0) continue;
      const past = asc.filter(o => o.k === 'exp' && o.a < 0 && !o.rf && o.n === r.n && o.d <= r.d && gapDays(o.d, r.d) < 400).reverse(), R = cents(r.a);
      let hit = past.find(o => cents(o.a) === R), list = hit ? [hit] : null;
      if (!list) for (const v of new Set(past.map(o => cents(o.a)))) { const n = R / v; if (n >= 2 && n <= 24 && Number.isInteger(n)) { const s = past.filter(o => cents(o.a) === v); if (s.length >= n) { list = s.slice(0, n); break; } } }
      let part = 0; if (!list) { hit = past.find(o => cents(o.a) > R && gapDays(o.d, r.d) < 120); if (hit) { list = [hit]; part = r.a; } }
      if (!list) continue;
      for (const o of list) { o.e = part ? o.a + part : 0; o.rf = r.id; }
      r.e = 0; r.of = list.map(o => o.id);
    }
  }

  // Раз в месяц, одна и та же сумма или близкая. Еда и кафе не в счёт
  function recurring(ops, today, cover) {
    const G = {}, out = []; for (const o of [...ops].sort((a, b) => a.d < b.d ? -1 : 1)) if (o.k === 'exp' && o.a < 0 && o.x !== 'cash' && !['Groceries', 'Restaurants'].includes(o.c)) (G[o.n] ||= []).push(o);
    for (const [n, L] of Object.entries(G)) {
      const S = [], far = (a, b) => Math.max(a / b, b / a);
      for (const o of L) { const v = -o.a, s = S.filter(s => far(v, -s.at(-1).a) <= 1.45 && gapDays(s.at(-1).d, o.d) >= 10).sort((p, q) => far(v, -p.at(-1).a) - far(v, -q.at(-1).a))[0]; s ? s.push(o) : S.push([o]); }
      for (const s of S) {
        if (s.length < 3) continue;
        const months = [...new Set(s.map(o => o.d.slice(0, 7)))]; let run = 1; for (let i = months.length - 1; i > 0 && addMonth(months[i - 1], 1) === months[i]; i--) run++;
        const t = s.slice(-6), same = t.slice(1).filter((o, i) => far(-o.a, -t[i].a) <= 1.03).length;
        if (run < 3 || same / (t.length - 1) < 0.5) continue;
        const last = s.at(-1), days = s.slice(-3).map(o => +o.d.slice(8)).sort((a, b) => a - b), next = inMonth(addMonth(last.d.slice(0, 7), 1), days[days.length >> 1]);
        let i = s.length - 1; while (i >= 0 && far(-s[i].a, -last.a) <= 1.03) i--;
        const chg = i >= 0 && gapDays(s[i + 1].d, today) < 130 ? { from: -s[i].a, since: s[i + 1].d } : null;
        const seen = cover[last.x] || last.d;
        out.push({ key: key(n) + '|' + Math.round(-s[0].a), n, c: last.c, v: -last.a, last: last.d, next, chg, off: gapDays(next, seen) > 10, hist: s.map(o => ({ d: o.d, v: -o.a, rf: !!o.rf })) });
      }
    }
    return out.sort((a, b) => a.off - b.off || (a.off ? b.last.localeCompare(a.last) : a.next.localeCompare(b.next)));
  }
  // Где стало дороже: обычная покупка за 90 дней против полугода до них. Подписки — по их новой цене
  function pricier(ops, live, today) {
    const mid = a => { const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; }, G = {}, out = [], reg = new Set(live.map(x => x.n));
    const L = ops.filter(o => o.k === 'exp' && o.a < 0 && o.x !== 'cash' && !o.rf && o.of === undefined && o.d <= today), end = L.reduce((a, o) => o.d > a ? o.d : a, ''); if (!end) return out;
    for (const x of live) if (!x.own && !x.off && x.chg && x.v > x.chg.from * 1.03) out.push({ n: x.n, c: x.c, from: x.chg.from, to: x.v, q: 1, extra: x.v - x.chg.from, sub: x.chg.since });
    for (const o of L) if (!reg.has(o.n)) { const g = gapDays(o.d, end); if (g < 270) { const z = G[o.n] ||= { c: o.c, a: [], b: [] }; (g < 90 ? z.a : z.b).push(-o.a); } }
    for (const [n, z] of Object.entries(G)) if (z.a.length >= 4 && z.b.length >= 6) { const from = mid(z.b), to = mid(z.a), q = Math.round(z.a.length / 3); if (to >= from * 1.1 && to - from >= 10) out.push({ n, c: z.c, from, to, q, extra: (to - from) * z.a.length / 3 }); }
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
  function bill(b, ops, today) {
    const ym = today.slice(0, 7), day = b.day || 1, is = o => b.c !== 'Other' ? o.c === b.c : key(o.n).includes(key(b.n)) || o.c === 'Other' && Math.abs(o.a + b.a) <= b.a * 0.1;
    const mine = m => ops.filter(o => o.k === 'exp' && o.a < 0 && o.d.slice(0, 7) === m && is(o));
    const paid = m => mine(m).reduce((s, o) => s - (o.e ?? o.a), 0) >= b.a * 0.9 - 0.5, d0 = inMonth(ym, day), ok = paid(ym);
    return { paid: ok ? mine(ym).map(o => o.d).sort().at(-1) : null, late: !ok && d0 < today, due: ok ? inMonth(addMonth(ym, 1), day) : d0 };
  }
  function billDues(b, x, today, n) {
    const end = shift(today, n), r = [], day = b.day || 1, ym = today.slice(0, 7);
    if (!x.paid) r.push(x.late ? today : x.due);
    for (let m = addMonth(ym, 1); m <= end.slice(0, 7); m = addMonth(m, 1)) r.push(inMonth(m, day));
    return r.filter(d => d <= end && !(b.until && d > b.until));
  }
  // Баланс по дням назад от сегодняшнего: сегодня минус всё, что случилось позже. Только по записям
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
  return { history, bill, billDues, CUR, BANKS, bankOf, shift, gapDays, inMonth, addMonth, legs, after, balance, refunds, recurring, pricier, dues };
})();
