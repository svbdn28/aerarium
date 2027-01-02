// Разбор выписок и раскладка операций по категориям. Без доступа к странице и базе.
globalThis.Core = (() => {
  // Пастельные цвета; зелёный оставлен доходам, красный — тратам в целом
  const CATS = {
    Groceries: ['Groceries', '#dcc07e'], Restaurants: ['Eating out', '#dba27c'], Rent: ['Rent', '#8ba3c7'],
    Health: ['Health', '#cf9dbd'], Transport: ['Transport', '#85b7d6'], 'E-Shop': ['Online shopping', '#c7b497'],
    Clothes: ['Clothes', '#b3a0d8'], Furniture: ['Home', '#b39683'], Entertainment: ['Entertainment', '#959cdb'],
    Communication: ['Phone & internet', '#8cc5d0'], Education: ['Education', '#7f9fdc'], Other: ['Other', '#8e959b'],
  };
  const GREENS = ['#9ccfa4', '#7dc0ac', '#b7cd8e', '#a8d8c3', '#76ad88', '#c9d9a4', '#8fb8a0'], REST = 'Other income';
  const KINDS = { exp: 'Expense', inc: 'Income', debt: 'Debt', move: 'Transfer' };
  // Категория банка нужна, только когда нет своего правила
  const BANK = {
    'potraviny': 'Groceries', 'restaurace': 'Restaurants', 'drogerie': 'Health', 'léky': 'Health', 'zdravotní pojištění': 'Health', 'sport': 'Health', 'sport a výbava': 'Health',
    'mhd, veřejná doprava': 'Transport', 'doprava': 'Transport', 'telefon': 'Communication', 'tv, internet, telefon': 'Communication',
    'zábava': 'Entertainment', 'volný čas a zábava': 'Entertainment', 'vybavení domácnosti a nábytek': 'Furniture', 'vybavení domácnosti': 'Furniture',
    'knihy': 'Education', 'školka, škola, univerzita': 'Education', 'vzdělání': 'Education', 'on-line nákupy': 'E-Shop', 'nákupy a služby': 'E-Shop',
    'oblečení': 'Clothes', 'oblečení a obuv': 'Clothes',
  };
  const low = s => String(s ?? '').toLowerCase();
  const sp = s => String(s ?? '').replace(/\s+/g, ' ').trim();

  function hash(str) { // cyrb53
    let a = 0xdeadbeef, b = 0x41c6ce57;
    for (let i = 0; i < str.length; i++) { const c = str.charCodeAt(i); a = Math.imul(a ^ c, 2654435761); b = Math.imul(b ^ c, 1597334677); }
    a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
    b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
    return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
  }
  function num(v) {
    if (typeof v === 'number') return v;
    let s = String(v ?? '').replace(/[^\d,.\-−]/g, '').replace('−', '-');
    const c = s.lastIndexOf(','), d = s.lastIndexOf('.');
    if (c >= 0 && d >= 0) s = c > d ? s.replace(/\./g, '').replace(',', '.') : s.replace(/,/g, '');
    else s = s.replace(',', '.');
    return s && isFinite(s) ? Number(s) : NaN;
  }
  function day(v) {
    const s = String(v ?? '').trim(); let m;
    if ((m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/))) return `${m[1]}-${m[2].padStart(2, 0)}-${m[3].padStart(2, 0)}`;
    if ((m = s.match(/^(\d{1,2})[.,/]\s?(\d{1,2})[.,/]\s?(\d{4})/))) return `${m[3]}-${m[2].padStart(2, 0)}-${m[1].padStart(2, 0)}`;
    return '';
  }
  function decode(buf) {
    const u = new Uint8Array(buf);
    if (u[0] === 0xff && u[1] === 0xfe) return new TextDecoder('utf-16le').decode(u);
    if (u[0] === 0xfe && u[1] === 0xff) return new TextDecoder('utf-16be').decode(u);
    if (u.length > 3 && u[1] === 0 && u[3] === 0) return new TextDecoder('utf-16le').decode(u);
    try { return new TextDecoder('utf-8', { fatal: true }).decode(u); } catch { return new TextDecoder('windows-1250').decode(u); }
  }
  function csv(text, sep) {
    const out = []; let row = [], f = '', q = false;
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (q) { if (c === '"') { if (text[i + 1] === '"') { f += '"'; i++; } else q = false; } else f += c; }
      else if (c === '"' && !f) q = true;
      else if (c === sep) { row.push(f); f = ''; }
      else if (c === '\n') { row.push(f.replace(/\r$/, '')); out.push(row); row = []; f = ''; }
      else f += c;
    }
    if (f || row.length) { row.push(f.replace(/\r$/, '')); out.push(row); }
    return out;
  }
  // Валютный счёт: сумма в его валюте лежит в f, валюта в cu; кроны посчитает приложение по курсу дня
  const abroad = (t, cu) => { if (cu !== 'CZK') { t.f = t.a; t.cu = cu; delete t.a; } return t; };
  // Строки таблицы (первая с «částka» — заголовок) -> {bank, tx:{id:операция}, bals:{счёт:остаток}, skip}. has — знаем ли такую валюту
  function fromRows(rows, has) {
    const h = rows.findIndex(r => r.some(c => low(c).trim() === 'částka'));
    if (h < 0) return null;
    const head = rows[h].map(c => low(c).trim()), at = n => head.indexOf(n);
    const ob = at('označení operace') >= 0, cs = at('typ transakce') >= 0, uc = at('detaily transakce 1') >= 0;
    if (!ob && !cs && !uc) return null;
    const D = at(uc ? 'datum vypořádání' : 'datum zaúčtování'), A = at('částka'), tx = {}, seen = {};
    // Валюта счёта: у UniCredit она в шапке над таблицей, у остальных — если вся выписка в одной валюте
    const hb = uc ? rows.slice(0, h).findIndex(r => r.some(c => low(c).trim() === 'konečný zůstatek')) : -1, top = n => hb < 0 ? '' : sp(rows[hb + 1]?.[rows[hb].findIndex(c => low(c).trim() === n)]);
    const seenCu = new Set(at('měna') < 0 ? [] : rows.slice(h + 1).filter(r => day(r[D])).map(r => sp(r[at('měna')]).toUpperCase()).filter(Boolean)), one = top('měna').toUpperCase() || (seenCu.size === 1 ? [...seenCu][0] : ''), cu = one && has(one) ? one : 'CZK', acc0 = (ob ? 'ob' : uc ? 'uc' : 'cs') + (cu === 'CZK' ? '' : ':' + cu);
    let skip = 0;
    for (const r of rows.slice(h + 1)) {
      const g = n => { const i = at(n); return i < 0 ? '' : sp(r[i]); };
      const d = day(r[D]), a = num(r[A]);
      if (!d || !isFinite(a) || !a) continue;
      let t, key;
      if (uc) {
        // Операции не в валюте счёта и отклонённые не берём
        if (g('datum zamítnutí')) continue;
        if (g('měna') && g('měna').toUpperCase() !== cu) { skip++; continue; }
        // «Detaily transakce 1»: первая строка — получатель, последняя у карты — «Platba u obchodníka(16.12.2026)»
        const L = String(r[at('detaily transakce 1')] ?? '').split(/\r?\n/).map(sp).filter(Boolean), m = L.length > 1 && L.at(-1).match(/^(.+?)\s*\((\d\d)\.(\d\d)\.(\d{4})\)$/);
        const atm = m && /bankomat/i.test(m[1]), who = g('příjemce'), acc = g('číslo účtu protistrany');
        // У продавца после названия страна и город: «Tesco Praha Novy Smich-CZE-Praha 5»
        t = { d, a, n: atm ? (a > 0 ? 'Cash deposit' : 'ATM withdrawal') : (m ? who.replace(/-[A-Z]{3}-.*$/, '') : who) || 'Bank transfer', t: atm ? (a > 0 ? 'Vklad hotovosti' : 'Výběr hotovosti') : m ? 'Platba kartou' : 'Převod', x: 'UniCredit' };
        if (m) t.p = `${m[4]}-${m[3]}-${m[2]}`;
        const note = atm ? who : m ? '' : L.slice(1).join(' ') || (!who && acc ? acc + (g('kód banky protistrany') ? '/' + g('kód banky protistrany') : '') : '');
        if (note) t.s = note.slice(0, 120);
        key = [acc0, d, a.toFixed(2), low(who), t.p || '', acc, g('vs'), g('referenční číslo')].join('|');
      } else if (ob) {
        const msg = g('zpráva'), m = msg.match(/Místo:\s*(.+)$/i);
        const place = m ? m[1].replace(/,\s*[^,]*$/, '') : '';
        t = { d, a, n: place || g('jméno protistrany') || (/vklad/i.test(g('označení operace')) ? 'Cash deposit' : /výběr/i.test(g('označení operace')) ? 'ATM withdrawal' : 'Bank transfer'), t: g('označení operace'), b: g('kategorie'), x: 'ČSOB' };
        if (!m && msg) t.s = msg.slice(0, 120);
        key = [acc0, d, a.toFixed(2), num(g('zůstatek')).toFixed(2)].join('|');
      } else {
        t = { d, a, n: g('název protiúčtu') || (/hotovost/i.test(g('typ transakce')) ? (a > 0 ? 'Cash deposit' : 'ATM withdrawal') : g('typ transakce') || 'Transaction'), t: g('typ transakce'), b: g('kategorie'), x: 'ČS' };
        const vs = g('variabilní symbol').padStart(8, '0').match(/^(\d\d)(\d\d)(20\d\d)$/); if (vs && /kartou/i.test(t.t) && +vs[2] <= 12) t.p = `${vs[3]}-${vs[2]}-${vs[1]}`; // день покупки
        if (g('poznámka')) t.s = g('poznámka').slice(0, 120);
        key = [acc0, d, a.toFixed(2), low(g('název protiúčtu')), g('variabilní symbol').replace(/^0+/, ''), low(t.t)].join('|');
      }
      seen[key] = (seen[key] || 0) + 1;
      tx[hash(key + '|' + seen[key])] = abroad(t, cu);
    }
    // ČSOB пишет остаток после каждой операции: берём у самой новой
    let bal = null; if (ob) { const L = rows.slice(h + 1).filter(r => day(r[D]) && isFinite(num(r[at('zůstatek')]))); if (L.length) { const r = day(L[0][D]) >= day(L.at(-1)[D]) ? L[0] : L.at(-1); bal = { d: day(r[D]), v: num(r[at('zůstatek')]) }; } }
    // UniCredit пишет конечный остаток в шапке над таблицей: он на день последней операции
    if (uc) { const v = num(top('konečný zůstatek')), ds = Object.values(tx).map(t => t.d).sort(); if (isFinite(v) && ds.length) bal = { d: ds.at(-1), v }; }
    return { bank: ob ? 'ČSOB' : uc ? 'UniCredit' : 'Česká spořitelna', tx, bals: bal ? { [acc0]: bal } : {}, skip };
  }
  // Выписка Revolut (CSV с запятыми, английские заголовки). Берём текущие счета во всех валютах и только проведённые операции
  function revolut(rows, has) {
    const head = (rows[0] || []).map(c => low(c).trim()), at = n => head.indexOf(n);
    if (at('completed date') < 0 || at('amount') < 0 || at('description') < 0) return null;
    const TYPE = { 'card payment': 'Platba kartou', 'card refund': 'Refund', refund: 'Refund', atm: 'Výběr hotovosti', transfer: 'Transfer', topup: 'Top-up', exchange: 'Exchange', fee: 'Fee' };
    const tx = {}, seen = {}, put = (key, t) => { seen[key] = (seen[key] || 0) + 1; tx[hash(key + '|' + seen[key])] = t; };
    let skip = 0; const last = {};
    for (const r of rows.slice(1)) {
      const g = n => { const i = at(n); return i < 0 ? '' : sp(r[i]); };
      if (g('state') && g('state').toUpperCase() !== 'COMPLETED') continue;
      const d = day(g('completed date')), a = num(g('amount')), fee = num(g('fee')) || 0;
      if (!d || !isFinite(a) || !a && !fee) continue;
      const cu = g('currency').toUpperCase() || 'CZK', acc = cu === 'CZK' ? 'rv' : 'rv:' + cu; if (!has(cu) || g('product') && low(g('product')) !== 'current') { skip++; continue; }
      const ty = low(g('type')).replace(/_/g, ' '), desc = g('description'), p = day(g('started date')), key = [acc, g('started date'), a.toFixed(2), low(desc)].join('|');
      // «Transfer from Maria», «To Maria», «Transfer to Maria refund» — остаётся имя, как у переводов в других банках
      const n = ty === 'atm' ? 'ATM withdrawal' : /transfer|refund/.test(ty) ? desc.replace(/^(transfer (from|to)|to|from)\s+/i, '').replace(/\s+refund$/i, '') : desc;
      if (a) { const t = { d, a, n: n || 'Transaction', t: TYPE[ty] || g('type'), x: 'Revolut' }; if (p && p !== d) t.p = p; if (ty === 'atm' || n !== desc) t.s = desc.slice(0, 120); put(key, abroad(t, cu)); }
      // Комиссия списывается вместе с операцией, но это отдельная трата
      if (fee) put(key + '|fee', abroad({ d, a: -fee, n: 'Revolut fee', t: 'Fee', s: desc.slice(0, 120), x: 'Revolut' }, cu));
      if (g('balance') && isFinite(num(g('balance'))) && !(last[acc]?.at > g('completed date'))) last[acc] = { at: g('completed date'), d, v: num(g('balance')) };
    }
    return { bank: 'Revolut', tx, bals: Object.fromEntries(Object.entries(last).map(([k, x]) => [k, { d: x.d, v: x.v }])), skip };
  }
  // Категория по коду продавца (MCC): monobank пишет его вместо своей категории
  const MCC = Object.entries({
    Groceries: '5300 5411 5422 5441 5451 5462 5499 5921', Restaurants: '5811-5814', Health: '5122 5912 5975-5977 7230 7297 7298 7941 7997 8011-8099',
    Transport: '3000-3441 4011 4111-4131 4511 4784 4789 5172 5541 5542 5552 7511-7549', 'E-Shop': '5262 5732 5734 5964-5969', Clothes: '5137 5139 5611-5699 5948',
    Furniture: '5200-5261 5712-5722', Entertainment: '5733 5735 5815-5818 5945-5947 7829-7841 7911-7933 7991-7996 7998 7999', Communication: '4812-4816 4821 4899', Education: '5192 5942 5943 8211-8299',
  }).flatMap(([c, l]) => l.split(' ').map(x => [c, ...x.split('-').map(Number)]));
  const shopCat = m => MCC.find(([, a, b = a]) => m >= a && m <= b)?.[0] || '';
  // Переводы между своими картами monobank: «З білої картки», «To black card», и свой депозит
  const MYCARD = /^(?:from|to|з|зі|із|на)\s+(?:black|white|dollar|euro|usd|eur|чорн\S+|біл\S+|долар\S+|євро\S*|гривнев\S+)\s+(?:card|account|картк|рахун)/i, DEPOSIT = /депозит|deposit|(^|\s)вклад/i, PERCENT = /відсот|процент|interest/i;
  // Операции monobank из выписки и по ключу. L — от новых к старым: { d, tm: 'мм:сс', a, v — остаток после, fee, fx, oc — сумма и валюта оплаты, text, m — MCC }; по ключу ещё at, id, note, hold.
  // Одна и та же операция приходит обоими путями, а часовой пояс в них разный, поэтому узнаём её по минутам, сумме и остатку: это t.u, у выписки — и сам номер.
  // alt — номера, под которыми эта операция могла попасть сюда из выписки в версии 44
  function monoTx(L, x, cu, has) {
    const tx = {}, alt = {}, seen = {};
    for (const [i, z] of L.entries()) {
      const sum = z.a.toFixed(2) + '|' + z.v.toFixed(2), key = ['mono', cu, z.tm, sum].join('|'), off = L[i + 1] ? z.v - L[i + 1].v - z.a : 0, { text, m, fx, oc } = z; let a = z.a;
      const who = text.replace(/^(from|to|від|кому|для)\s*:\s*/i, ''), atm = m === 6010 || m === 6011, card = !atm && who === text && !MYCARD.test(text) && ![4829, 6012, 6536, 6537, 6538, 6540].includes(m), own = !atm && !card && (MYCARD.test(text) || DEPOSIT.test(text)), gain = own && a > 0 && PERCENT.test(text);
      if (z.fee && Math.abs(Math.abs(off) - z.fee) < 0.005) a = Math.round((a + off) * 100) / 100; // комиссия ушла со счёта сверх суммы
      const t = { d: z.d, a, n: (atm ? (a > 0 ? 'Cash deposit' : 'ATM withdrawal') : /^(transfer to card|переказ на картку)$/i.test(text) ? 'Transfer to card' : who || 'Transaction').slice(0, 120), t: atm ? (a > 0 ? 'Vklad hotovosti' : 'Výběr hotovosti') : own && !gain ? 'Exchange' : card ? 'Platba kartou' : 'Transfer', x };
      if (gain) t.k = 'inc'; if (card && shopCat(m)) t.b = shopCat(m);
      // оплата в другой валюте: сколько было в ней, а если это кроны, то курс банка известен точно
      const far = fx && oc && oc !== cu, s = [atm && text, far && `${Math.abs(fx).toFixed(2)} ${oc}`, z.note].filter(Boolean).join(', '); if (s) t.s = s.slice(0, 120);
      if (far && oc === 'CZK') t.r = Math.abs(fx / z.a); if (far && atm && has(oc)) t.w = [oc, -fx];
      const n = seen[key] = (seen[key] || 0) + 1, u = hash(n > 1 ? key + '|' + n : key), id = z.id ? 'm' + hash('mono|' + z.id) : u;
      if (z.id) { t.u = u; t.at = z.at; t.h = z.hold ? 1 : 0; }
      tx[id] = abroad(t, cu); alt[id] = (z.was || []).map(w => hash(['mono', cu, w, sum].join('|') + '|1'));
    }
    return { tx, alt };
  }
  // Выписка monobank (CSV с запятыми, заголовки английские или украинские). Валюта счёта — в скобках у суммы.
  // Какая это карта в гривнах, чёрная или белая, в файле не сказано: pick — между чем выбирать, open — остаток перед первой операцией, по нему карту можно узнать
  function mono(rows, has) {
    const h = rows.findIndex(r => r.some(c => sp(c) === 'MCC')), head = (rows[h] || []).map(c => low(sp(c))), at = re => head.findIndex(c => re.test(c));
    const D = at(/^(date and time|дата)/), N = at(/^(description|деталі)/), A = at(/^(card currency amount|сума в валюті картки)/), V = at(/^(balance|залишок)/), M = head.indexOf('mcc');
    const O = at(/^(operation amount|сума в валюті операції)/), C = at(/^(operation currency|валюта)/), K = at(/^(commission|сума комісі)/), cu = (head[A]?.match(/\(([a-z]{3})\)/)?.[1] || '').toUpperCase();
    if (D < 0 || N < 0 || !cu || !has(cu)) return null;
    const L = rows.slice(h + 1).map(r => { const g = k => k < 0 ? '' : sp(r[k]), w = g(D), oc = g(C).toUpperCase(); return { w, was: [w], tm: w.slice(-5), d: day(w), a: num(g(A)), v: num(g(V)), fee: Math.abs(num(g(K))) || 0, fx: num(g(O)) || 0, oc: /^[A-Z]{3}$/.test(oc) ? oc : '', text: g(N), m: +g(M) }; }).filter(z => z.d && isFinite(z.a) && z.a), when = z => z.d + z.w.slice(10);
    if (L.length > 1 && when(L[0]) < when(L.at(-1))) L.reverse(); // от новых к старым
    const z = L.at(-1), ok = L.length && isFinite(L[0].v);
    return { bank: 'monobank', ...monoTx(L, 'monobank', cu, has), bals: ok ? { ['mb' + (cu === 'CZK' ? '' : ':' + cu)]: { d: L[0].d, v: L[0].v } } : {}, skip: 0, ...(cu === 'UAH' && { pick: ['mk', 'mw'], open: ok && { d: z.d, v: Math.round((z.v - z.a) * 100) / 100 } }) };
  }
  // ---------- monobank по ключу (api.monobank.ua). Валюты там цифрами, суммы в копейках
  const ISO = Object.fromEntries('980UAH 840USD 978EUR 203CZK 985PLN 826GBP 756CHF 348HUF 949TRY 946RON 941RSD 752SEK 578NOK 208DKK 981GEL 498MDL 376ILS 784AED 818EGP 764THB 156CNY 124CAD 36AUD 398KZT 360IDR 356INR 977BAM 8ALL 807MKD'.split(' ').map(s => [s.slice(0, -3), s.slice(-3)]));
  // Счета из ответа банка: [{ acc, id, v — свои деньги, без кредитного лимита }]. В гривнах — чёрная и белая карта, в каждой другой валюте — один счёт
  function monoAccs(info, has) {
    const out = {}, TYPE = { black: 'mk', platinum: 'mk', iron: 'mk', white: 'mw' }, L = (info?.accounts || []).filter(a => a?.id && TYPE[a.type] && isFinite(a.balance)).sort((a, b) => (b.type === 'black') - (a.type === 'black'));
    for (const a of L) { const cu = ISO[a.currencyCode]; if (!cu || !has(cu)) continue; const acc = cu === 'UAH' ? TYPE[a.type] + ':UAH' : 'mb' + (cu === 'CZK' ? '' : ':' + cu); out[acc] ||= { acc, id: String(a.id), v: Math.round(a.balance - (a.creditLimit || 0)) / 100 }; }
    return Object.values(out);
  }
  function monoApi(list, x, cu, has) {
    const p = n => String(n).padStart(2, 0), L = list.filter(z => z?.id && z.time && z.amount && isFinite(z.balance)).sort((a, b) => b.time - a.time);
    return monoTx(L.map(z => {
      const t = new Date(z.time * 1e3), at = t.toISOString(), oc = ISO[z.currencyCode] || '';
      // в выписке время местное, а по ключу — мировое: перебираем пояса Чехии и Украины, летние и зимние
      const was = [0, 1, 2, 3].map(h => new Date(z.time * 1e3 + h * 36e5).toISOString()).map(s => `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)} ${s.slice(11, 19)}`);
      return { id: z.id, at, was, d: `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}`, tm: at.slice(14, 19), a: z.amount / 100, v: z.balance / 100, fee: Math.abs(z.commissionRate || 0) / 100, fx: (z.operationAmount || 0) / 100, oc, text: sp(z.description), m: +z.mcc, note: sp(z.comment), hold: !!z.hold };
    }), x, cu, has);
  }
  function parse(buf, has = c => c === 'CZK') {
    const text = decode(buf).replace(/^\uFEFF/, '');
    for (const s of [';', ',', '\t']) { const rows = csv(text, s), r = fromRows(rows, has) || revolut(rows, has) || mono(rows, has); if (r && Object.keys(r.tx).length) return r; }
    return null;
  }
  // ---------- письма банков
  // Письмо об операциях или об остатке. from — адрес, x — текст без разметки, at — когда пришло (ISO), rate(валюта) — крон за единицу.
  // Ответ: {ops: [[id, операция]], acc, bal:{v,d} — остаток счёта acc}; {wait} — пока нет курса; null — такой вид письма ещё не знаем
  const MAILS = [[/@(?:[\w-]+\.)*csas\.cz$/i, 'cs', 'ČS'], [/@(?:[\w-]+\.)*csob\.cz$/i, 'ob', 'ČSOB']];
  const DAY = '(\\d{1,2}\\. ?\\d{1,2}\\. ?\\d{4})', SUM = '([+\\-−]?\\d[\\d ]*(?:,\\d{1,2})?) ?(Kč|[A-Z]{3})';
  const PAID = new RegExp(`platbu kartou(?: \\d+)? ve výši ${SUM} ze dne ${DAY} u (.+?)\\.(?= Na účtu| Česká spořitelna|$)`), LEFT = new RegExp(`Na účtu \\d+ je k dispozici ${SUM}`);
  const HAVE = [new RegExp(`zůstatek na Vašem účtu \\d+ k ${DAY} (\\d{1,2}):\\d\\d je ${SUM}`), new RegExp(`dne ${DAY} (\\d{1,2}):[\\d:]+ je na Vašem účtu číslo \\d+ následující zůstatek.*?Aktuální zůstatek ${SUM}(?: Disponibilní zůstatek ${SUM})?`)];
  // ČSOB: оплата картой («Platba kartou») и проведённые операции («Avízo», их в письме бывает несколько)
  const HOLD = new RegExp(`dne ${DAY} (\\d{1,2}:(\\d\\d):(\\d\\d)) byla autorizována transakce platební kartou\\..*? Částka transakce ${SUM} Částka blokace ${SUM} Místo (.+?) Číslo karty`);
  const DONE = new RegExp(`byla na účtu \\d+ zaúčtována (hotovostní transakce|transakce typu: .+?)\\. Parametry platby (.*?)Zůstatek na účtu po zaúčtování transakce: ${SUM}`, 'g'), DONE1 = new RegExp(`Datum účtování ${DAY}.*? Částka ${SUM}`);
  // «Místo» — название, город и страна подряд. В выписке ČSOB только название, до 22 знаков: оставляем его же
  const TOWN = /\s+(?:(?:praha|prague)(?:[ -]*\d{1,2})?(?: ?- ?\S*)?|(?:hradec kral|ceske budej|cesky krum|cesky tes|ceska lip|karlovy var|mlada bol|kutna hor|marianske laz|frantiskovy laz|jindrichuv hr|uherske hr|uhersky br)\S*|(?:usti|kralupy|roudnice|brandys|rychnov|zdar|dvur|kostelec|lysa) n\S*(?: \S+)?|\S+)$/i;
  const place = s => { let n = sp(s).replace(/ [A-Z]{2,3}$/, '').replace(TOWN, ''); while (n.length > 22 && n.includes(' ')) n = n.replace(/ \S+$/, ''); return n; };
  const SPOT = /^[cč]sob \d{3,5}\b|\b(atm|bankomat|euronet|sporitelna|komercni banka|raiffeisenbank|moneta|unicredit|fio banka|air bank)\b/i; // банкомат
  const unit = c => c === 'Kč' ? 'CZK' : c, cur = (acc, c) => acc + (c === 'CZK' ? '' : ':' + c);
  const dayN = d => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 864e5;
  function letter({ from, x, at }, rate) {
    const s = sp(x), who = MAILS.find(m => m[0].test(sp(from))); if (!who) return null;
    let m = s.match(PAID);
    if (m) {
      const v = num(m[1]), pc = unit(m[2]), d = day(m[3]), n = sp(m[4]), l = s.match(LEFT), ac = l ? unit(l[2]) : 'CZK'; if (!d || !v || !n) return null;
      if (!rate(pc) || !rate(ac)) return { wait: pc };
      // заплатили не в валюте счёта: сколько спишет банк, станет известно из выписки, пока — по курсу
      const a = -Math.round((pc === ac ? v : v * rate(pc) / rate(ac)) * 100) / 100, t = { d, a, n, t: 'Platba kartou', x: who[2], at, ml: 1 }, acc = cur(who[1], ac);
      if (pc !== ac) { t.est = 1; t.s = `${m[1]} ${m[2]}`; }
      const bal = l && { v: num(l[1]), d };
      return { acc, ops: [['m' + hash([acc, d, v.toFixed(2), pc, low(n), bal ? bal.v.toFixed(2) : at].join('|')), abroad(t, ac)]], bal };
    }
    // о снятии приходят оба письма, и у них один id: день и сумма
    const took = (acc, d, v) => 'm' + hash([acc, d, v.toFixed(2), 'atm'].join('|'));
    m = s.match(HOLD);
    if (m) {
      const d = day(m[1]), v = num(m[7]), c = unit(m[8]), acc = cur(who[1], c), n = place(m[9]); if (!d || !isFinite(v) || !n) return null;
      if (v <= 0) return { ops: [] }; // ничего не заблокировано, значит, это не оплата: взнос в банкомате (о нём придёт «Avízo») или проверка карты
      if (!rate(c)) return { wait: c };
      // письмо идёт минут десять, а время оплаты в нём местное: минуты и секунды берём из письма, час — ближайший прошедший
      const z = new Date(at), atm = SPOT.test(n); z.setUTCMinutes(+m[3], +m[4], 0); if (z > new Date(at)) z.setTime(z - 36e5);
      const t = { d, a: -v, n: atm ? 'ATM withdrawal' : n, t: atm ? 'Výběr hotovosti' : 'Platba kartou', x: who[2], at: z.toISOString(), ml: 1 };
      if (unit(m[6]) !== c) { t.est = 1; t.s = `${m[5]} ${m[6]}`; } else if (atm) t.s = sp(m[9]).slice(0, 120);
      return { ops: [[atm ? took(acc, d, v) : 'm' + hash([acc, d, m[2], v.toFixed(2), low(m[9])].join('|')), abroad(t, c)]] };
    }
    const D = [...s.matchAll(DONE)];
    if (D.length) {
      const ops = [];
      for (const [i, [, kind, f, left]] of D.entries()) {
        const b = f.match(DONE1), g = re => sp((f.match(re)?.[1] || '').replace('-->', '')), ty = kind.replace(/^transakce typu: /, ''), cash = /^hotov/i.test(ty) || ATM.test(ty); if (!b) return null;
        if (!cash && /kart/i.test(ty)) continue; // об оплатах картой есть своё письмо
        const d = day(b[1]), a = num(b[2]), c = unit(b[3]), acc = cur(who[1], c), no = g(/Účet protistrany (.*?)Název protistrany/), msg = g(/Zpráva pro příjemce (.*)$/); if (!d || !a) return null; if (!rate(c)) return { wait: c };
        // имени в письме часто нет: тогда вместо него номер счёта, а чей он, приложение узнает из выписки
        const n = cash ? (a > 0 ? 'Cash deposit' : 'ATM withdrawal') : g(/Název protistrany (.*?)Datum účtování/) || (/\d/.test(no) ? no.replace(/\/$/, '') : ty);
        const t = { d, a, n, t: cash ? (a > 0 ? 'Vklad hotovosti' : 'Výběr hotovosti') : ty, x: who[2], at: new Date(+new Date(at) + i).toISOString(), ml: 1 }; if (msg) t.s = msg.slice(0, 120);
        ops.push([cash && a < 0 ? took(acc, day(msg.match(new RegExp(DAY))?.[1]) || d, -a) : 'm' + hash([acc, d, a.toFixed(2), num(left).toFixed(2)].join('|')), abroad(t, c)]);
      }
      return { ops };
    }
    m = HAVE.map(r => s.match(r)).find(Boolean); if (!m) return null;
    // остаток посреди ночи — это итог прошедшего дня
    // ČSOB: доступный остаток уже без оплат, которые банк ещё не провёл. Больше проведённого он бывает только из-за овердрафта, это не свои деньги
    const d = day(m[1]), c = unit(m[4]), v = m[5] && unit(m[6]) === c ? Math.min(num(m[3]), num(m[5])) : num(m[3]); if (!d || !isFinite(v)) return null; if (!rate(c)) return { wait: c };
    return { ops: [], acc: cur(who[1], c), bal: { v, d: +m[2] < 6 ? new Date((dayN(d) - 1) * 864e5).toISOString().slice(0, 10) : d } };
  }
  // Письмо и строка выписки — об одной оплате? Письмо приходит сразу, а в выписке она появляется через день-другой, другим числом
  // и иногда с другой суммой (валюта, заправка). Каждому письму — не больше одной строки, самые похожие пары — первыми.
  // L, T — списки [id, операция]; ответ: by — id из выписки → письмо, got — письма с парой, lost — письма, которых в выписке нет, хотя пора бы
  const plain = {}, nm = n => plain[n] ??= low(tidy(n)).normalize('NFD').replace(/[^\p{L}\p{N} ]/gu, '').trim();
  const alike = (a, b) => { a = nm(a); b = nm(b); const w = a.split(' ')[0]; return !!a && !!b && (a === b || a.startsWith(b) || b.startsWith(a) || w.length > 3 && w === b.split(' ')[0]); };
  function pair(L, T) {
    const by = new Map(), got = new Set(), lost = new Set(), C = [], days = {}, seen = {}, acc = t => t.x + '|' + (t.cu || 'CZK'), val = t => t.cu && t.cu !== 'CZK' ? t.f : t.a;
    if (!L.length) return { by, got, lost };
    for (const x of T) { const t = x[1], k = acc(t); if (t.x === 'cash') continue; (days[k + '|' + dayN(t.p || t.d)] ||= []).push(x); (seen[k] ||= new Set()).add(dayN(t.d)); }
    for (const l of L) {
      const t = l[1], k = acc(t), v = val(t), d0 = dayN(t.d);
      for (let g = -1; g <= 10; g++) for (const b of days[k + '|' + (d0 + g)] || []) {
        const p = !!b[1].p, w = val(b[1]), off = Math.abs(w - v) / Math.abs(v), eq = Math.abs(w - v) < 0.005, same = alike(t.n, b[1].n) || ATM.test(t.t) && ATM.test(b[1].t);
        if (w * v <= 0 || p && g > 1) continue; // в p — день самой покупки, он совпадает с письмом
        if (eq ? !same && g : !same || !(t.est ? off < 0.08 : p && !g)) continue;
        C.push([(p ? Math.abs(g) : 1 + Math.abs(g - 2) / 10) + (same ? 0 : 20) + (eq ? 0 : 40 + off), l, b[0]]);
      }
    }
    for (const [, l, id] of C.sort((a, b) => a[0] - b[0])) if (!got.has(l[0]) && !by.has(id)) { by.set(id, l); got.add(l[0]); }
    for (const [id, t] of L) if (!got.has(id)) { const D = [...seen[acc(t)] || []], d0 = dayN(t.d); if (D.some(d => d >= d0 && d <= d0 + 7) && D.some(d => d > d0 + 10)) lost.add(id); }
    return { by, got, lost };
  }
  // Новое имя из банка: убрать приставки терминалов (TM *, NYX*, SumUp *), номера касс, «s.r.o.»
  function tidy(n) {
    let s = sp(n).replace(/^[A-Z][A-Za-z]{1,7}\s?\*\s*(?=\S{3})/, '').replace(/^QRK(?=[A-Z])/, '').replace(/\*[\w-]+$/, '')
      .replace(/\s+(vam dekuje|vam dekuj|dekuje za nakup|dekuje za vas naku\w*|dekuj|gptom)$/i, '').replace(/,?\s+(s\.?\s?r\.?\s?o\.?|a\.\s?s\.?|k\.\s?s\.?)(,.*)?$/i, '').replace(/\s+[#\d][\d/]{2,}$/, '');
    if (s.length > 4 && s === s.toUpperCase()) s = s.toLowerCase().replace(/(^|[\s.\-&])(\p{L})/gu, (_, p, c) => p + c.toUpperCase());
    return s || sp(n);
  }
  // Общие правила, если своего нет: Operátor ICT — городская фирма, которая ведёт PID Lítačka
  const KNOWN = ['operátor ict', 'operator ict'].map(k => ({ k, m: 'PID Lítačka', c: 'Transport' }));
  const firm = /s\.?\s?r\.?\s?o|a\.\s?s|gmbh|ltd|group|\d/i;
  // Порядок: своя правка операции -> правило продавца -> автоматика
  const ATM = /vklad (na kartu|hotovosti)|výběr (hotovosti|z bankomatu|kartou)|hotovostní (vklad|výběr)/i;
  function sort(id, t, R, e, shops, names) {
    R = { ...R, rules: [...(R.rules || []), ...KNOWN] };
    const own = t.x === 'cash', hay = low(`${t.n} ${t.s || ''}`), find = (L, f) => (L || []).find(r => r[f] && hay.includes(low(r.k)));
    const mine = !own && (R.me || []).some(L => L.length > 1 && L.every(w => low(t.n).includes(w))); // перевод самому себе
    const me = (R.people || []).some(p => hay.includes(low(p)));
    let k = t.k, c = t.c || '', by = own ? '' : 'auto';
    if (!k) {
      if (ATM.test(t.t) || t.t === 'Exchange' || mine) k = 'move'; // обмен между своими валютами — не трата и не доход
      else if (t.a > 0) k = find(R.inc, 's') ? 'inc' : /kartou|refund/i.test(t.t) ? 'exp' : me || (sp(t.n).split(' ').length === 2 && !firm.test(t.n)) ? 'debt' : find(R.rules, 'c') ? 'exp' : 'inc'; // деньги от продавца — это возврат
      else k = me ? 'debt' : 'exp';
    }
    if (k === 'exp' && !c) c = find(R.rules, 'c')?.c || BANK[low(t.b)] || (CATS[t.b] ? t.b : 'Other');
    if (k === 'inc' && (!c || c === 'Прочее')) c = t.i || find(R.inc, 's')?.s || REST;
    const rk = low(sp(t.n)), hit = !own && (R.rules || []).find(r => r.m && rk.includes(low(r.k)));
    const bn = own ? (t.n || t.s || 'Untitled') : hit ? hit.m : tidy(t.n), one = names?.raw.get(rk), nm0 = one || names?.base.get(low(bn)) || bn;
    // правило по сумме: один продавец, разные подписки (Apple 499 — Claude, Apple 99 — Apple Music)
    const cu = t.cu || 'CZK', v = Math.abs(cu === 'CZK' ? t.a : t.f), ar = t.a < 0 && (names?.amt || []).find(x => x?.n && (x.cu || 'CZK') === cu && (low(x.n) === low(nm0) || low(x.n) === low(bn)) && v >= x.lo - 0.005 && v <= x.hi + 0.005), name = ar?.t || nm0;
    const o = { id, d: t.d, a: t.a, n: name, bn, via: ar?.t ? 'amt' : one ? 'raw' : name !== bn ? 'base' : '', raw: sp(t.n) || t.s || '', s: t.s || '', x: t.x, k, c, by, man: !!t.man, hide: false, at: t.at || '', cu, f: t.f, r: t.r, ex: t.ex, w: t.w, p: t.p, rl: t.rl, ml: t.ml, atm: !own && (!t.t || ATM.test(t.t)) };
    const auto = { k, c }, put = (v, w) => { o.k = v.k; o.c = v.k === 'exp' ? v.c || 'Other' : v.k === 'inc' ? v.c || REST : ''; o.by = w; };
    const r = !t.fix && shops?.get(side(t.a) + low(name)); if (r) put(r, 'shop');
    o.base = r ? { k: o.k, c: o.c } : auto;
    if (ar?.k && !t.fix) put({ k: ar.k, c: ar.c }, 'amt');
    if (t.fix) o.by = 'one';
    if (e) { for (const f of ['d', 'a', 's', 'hide', 'rl']) if (e[f] !== undefined) o[f] = e[f]; if (e.k || e.c) put({ k: e.k || o.k, c: e.c || (e.k && e.k !== o.k ? '' : o.c) }, 'one'); }
    return o;
  }
  const side = a => a > 0 ? '+' : '-', shopKey = (n, a) => side(a) + low(n);

  const WORDS = [
    [/коф|латте|капуч|эспрессо|обед|ужин|завтрак|шаурм|пицц|бургер|кафе|ресторан|пиво|\bбар|столов|перекус|kebab|coffee|latte|lunch|dinner|breakfast|beer|\bbar\b|restaurant|burger|pizza|káv|kafe|oběd|večeř|snídan|pivo|hospod|restaurac|кав[аиу]|обід|вечер|снідан|піц|ресторан/i, 'Restaurants'],
    [/продукт|альберт|кауфл|билл[аы]|лидл|теско|глобус|\bеда|хлеб|булоч|молок|кола|вода|магазин|овощ|фрукт|мясо|сыр|шокол|снек|grocer|\bfood\b|bread|milk|snack|potravin|nákup|chleb|mlék|rohlík|ovoc|zelenin|хліб|молок|овоч|фрукт/i, 'Groceries'],
    [/аренд|квартир|коммун|залог|rent|nájem|nájm|оренд/i, 'Rent'], [/аптек|лекарств|врач|стомат|шампун|стрижк|барбер|презерв|витамин|pharmacy|doctor|haircut|vitamin|lékárn|léky|lékař|zubař|holič|kadeřn|ліки|лікар|перукар/i, 'Health'],
    [/метро|автобус|поезд|трамвай|такси|uber|bolt|билет на|lítačk|проезд|самокат|литачк|проездн|metro|\bbus\b|train|tram|taxi|tramvaj|vlak|jízdenk|потяг|таксі|квиток|проїзд/i, 'Transport'],
    [/одежд|футболк|кроссов|обув|куртк|джинс|ремень|носки|shoes|jacket|jeans|shirt|clothes|oblečen|bot[yu]|tričk|bund|одяг|взутт/i, 'Clothes'], [/кино|концерт|игра|steam|подписк|театр|музей|клуб|cinema|concert|game|museum|club|subscription|kino|koncert|divadl|předplat|кіно|підписк/i, 'Entertainment'],
    [/связь|интернет|телефон|sim|симк|phone|internet|mobil|зв’яз|зв'яз/i, 'Communication'], [/книг|учеб|курс|печать|распечат|канцел|тетрад|book|course|print|knih|kurz|tisk|učebn|книж|друк|навчан/i, 'Education'],
    [/посуд|мебел|ikea|икеа|лампа|полотенц|для дома|furniture|lamp|kitchen|nábyt|nádobí|меблі|посуд/i, 'Furniture'], [/alza|алза|заказ|посылк|parcel|order|objedn|balík|замовлен|посилк/i, 'E-Shop'],
  ];
  const MONEY = [['EUR', '€|eur|euros?|евро|євро'], ['USD', '\\$|usd|dollars?|dolar\\p{L}*|bucks|доллар\\p{L}*|долар\\p{L}*|бакс\\p{L}*'], ['GBP', '£|gbp|pounds?|liber|libr[ay]|фунт\\p{L}*'], ['UAH', '₴|uah|грн|гривн\\p{L}*|гривен\\p{L}*|hřiv\\p{L}*'], ['PLN', 'zł|pln|zlot\\p{L}*|злот\\p{L}*'], ['CHF', 'chf|frank\\p{L}*|франк\\p{L}*'], ['HUF', 'huf|форинт\\p{L}*']];
  // слова для валют, в которых открыт счёт; остальные узнаём по знаку и по коду заглавными: «300 JPY»
  const COINS = { TRY: 'лир\\p{L}*|lir[ay]\\p{L}*', JPY: 'иен\\p{L}*|йен\\p{L}*|єн\\p{L}*|yens?', CNY: 'юан\\p{L}*|yuan|jüan\\p{L}*', THB: 'бат(?:ов|ів|ы|и|а)?|baht[ůy]?', RON: 'ле[йяюи]|леев|леїв|lei|leu', AED: 'дирхам\\p{L}*|dirham\\p{L}*', RUB: 'руб\\p{L}*|rub(?:l\\p{L}*|les?)?', GEL: 'лари|ларі|lari', KZT: 'тенге|tenge', ILS: 'шекел\\p{L}*|šekel\\p{L}*|shekels?', INR: 'рупи\\p{L}*|рупі\\p{L}*|rupi\\p{L}*|rupees?', KRW: 'вон[аы]?|won', VND: 'донг\\p{L}*|dong\\p{L}*' };
  // «вчера кофе 89», «+2240 смена», «долг Маше 500». curs — валюты: [код, знак, открыт ли счёт]; base — валюта, если она не названа
  function quick(text, today, R, past, shops, curs = [], base = 'CZK') {
    let s = ' ' + sp(text) + ' ', d = today, m;
    const shift = n => { const [y, mo, dd] = today.split('-').map(Number), z = new Date(y, mo - 1, dd - n); return `${z.getFullYear()}-${String(z.getMonth() + 1).padStart(2, 0)}-${String(z.getDate()).padStart(2, 0)}`; };
    if (/\s(позавчера|позавчора|předevčírem)\s/i.test(s)) { d = shift(2); s = s.replace(/\s(позавчера|позавчора|předevčírem)\s/i, ' '); }
    else if (/\s(вчера|вчора|včera|yesterday)\s/i.test(s)) { d = shift(1); s = s.replace(/\s(вчера|вчора|včera|yesterday)\s/i, ' '); }
    else s = s.replace(/\s(сегодня|сьогодні|dnes|today)\s/i, ' ');
    if ((m = s.match(/\s(\d{1,2})\.(\d{1,2})(?:\.(\d{4}))?\s(?=.*\d)/)) && +m[2] >= 1 && +m[2] <= 12 && +m[1] >= 1 && +m[1] <= 31) {
      const y = +today.slice(0, 4), md = `${m[2].padStart(2, 0)}-${m[1].padStart(2, 0)}`;
      d = `${m[3] || (`${y}-${md}` > today ? y - 1 : y)}-${md}`; s = s.replace(m[0], ' ');
    }
    let cu = base; const czk = base === 'CZK' ? [] : [['CZK', 'kč|kc|czk|крон\\p{L}*|korun\\p{L}*']];
    const more = curs.filter(([c]) => c !== 'CZK' && !MONEY.some(m => m[0] === c)).map(([c, y, own]) => [c, [c, y !== c && y.replace(/\$/g, '\\$&'), own && COINS[c]].filter(Boolean).join('|'), own ? 'iu' : 'u']);
    for (const [c, w, f = 'iu'] of [...czk, ...MONEY, ...more]) {
      const x = s.match(new RegExp(`(\\d)\\s?(?:${w})(?=\\s|$)`, f)), y = !x && s.match(new RegExp(`(\\s[+\\-−]?)(?:${w})\\s?(?=[+\\-−]?\\d)`, f)), z = x || y;
      if (z) { cu = c; s = s.slice(0, z.index) + z[1] + (x ? ' ' : '') + s.slice(z.index + z[0].length); break; }
    }
    const all = [...s.matchAll(/([+\-−])?\s?(\d{1,3}(?:[ \u00a0]\d{3})+|\d+)(?:[.,](\d{1,2}))?(?=\s|kč|kc|czk|крон|к\b|$)/gi)];
    if (!all.length) return null;
    m = all.find(x => x[1]) || all[all.length - 1];
    const v = Number(m[2].replace(/\D/g, '') + '.' + (m[3] || '0'));
    if (!v) return null;
    let n = sp((s.slice(0, m.index) + ' ' + s.slice(m.index + m[0].length)).replace(/(^|\s)(kč|kc|czk|крон[а-я]*)(?=\s|$)/gi, ' '));
    let k = 'exp', plus = m[1] === '+';
    if (/долг|одолж|вернул|занял|борг|позич|повернув|dluh|půjč|vrátil|\b(lent|debt|borrow(ed)?|owe)\b|paid (me )?back/i.test(n)) { k = 'debt'; if (/мне|мені|занял|borrow|paid me back|vrátil mi|půjčil jsem si/i.test(n)) plus = true; }
    else if (plus || /зарплат|\bзп\b|(^|\s)зп(\s|$)|смен[аыу]|чаев|аванс|получил|гонорар|зарплат|змін[аиу]|чайов|стипенд|отримав|výplat|mzd|směn|dýško|spropitné|stipend|\b(salary|wage|shift|tips?|payday|scholarship|income)\b/i.test(n)) { k = 'inc'; plus = true; }
    let c = '';
    if (k === 'exp') {
      const l = low(n), p = n && (past || []).find(o => o.k === 'exp' && low(o.n) === l);
      c = shops?.get('-' + l)?.c || p?.c || (R.rules || []).find(r => r.c && (l.includes(low(r.k)) || (r.m && l.includes(low(r.m)))))?.c || WORDS.find(w => w[0].test(n))?.[1] || 'Other';
    }
    return { d, a: plus ? v : -v, n: n ? n[0].toUpperCase() + n.slice(1) : (k === 'inc' ? 'Income' : 'Expense'), k, c, cu };
  }
  const median = a => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y), h = s.length >> 1; return s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
  function month(list) {
    const r = { exp: 0, inc: 0, dIn: 0, dOut: 0, cats: {}, cats0: {}, shops: {}, src: {} }; // cats0 — вместе с убранными категориями
    for (const o of list) {
      if (o.k === 'exp') { const v = -(o.e ?? o.a); r.exp += v; r.cats[o.c] = (r.cats[o.c] || 0) + v; const c0 = o.c0 || o.c; r.cats0[c0] = (r.cats0[c0] || 0) + v; if (o.nm) continue; const s = r.shops[o.n] ||= { v: 0, q: 0, c: o.c }; s.v += v; if (o.a < 0) s.q++; }
      else if (o.k === 'inc') { r.inc += o.a; r.src[o.c] = (r.src[o.c] || 0) + o.a; }
      else if (o.k === 'debt') o.a > 0 ? r.dIn += o.a : r.dOut -= o.a;
    }
    return r;
  }
  return { CATS, GREENS, REST, KINDS, shopKey, hash, num, day, parse, monoAccs, monoApi, monoAccs, monoApi, fromRows, revolut, letter, pair, tidy, sort, quick, median, month };
})();
