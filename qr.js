// QR-код и чешская QR Platba. Чистые функции: без страницы, базы и сети.
self.QR = (() => {
  // уровень коррекции M, версии 1–10: всего кодовых слов, слов коррекции в блоке, число блоков, центры выравнивания
  const V = [[26, 10, 1, []], [44, 16, 1, [6, 18]], [70, 26, 1, [6, 22]], [100, 18, 2, [6, 26]], [134, 24, 2, [6, 30]], [172, 16, 4, [6, 34]], [196, 18, 4, [6, 22, 38]], [242, 22, 4, [6, 24, 42]], [292, 22, 5, [6, 26, 46]], [346, 26, 5, [6, 28, 50]]];
  const mul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = z << 1 ^ (z >>> 7) * 0x11d; z ^= (y >>> i & 1) * x; } return z; };
  // остаток Рида — Соломона
  function ecc(data, n) {
    const g = new Array(n).fill(0); g[n - 1] = 1; let root = 1;
    for (let i = 0; i < n; i++) { for (let j = 0; j < n; j++) { g[j] = mul(g[j], root); if (j + 1 < n) g[j] ^= g[j + 1]; } root = mul(root, 2); }
    const r = new Array(n).fill(0); for (const b of data) { const f = b ^ r.shift(); r.push(0); g.forEach((c, i) => r[i] ^= mul(c, f)); }
    return r;
  }
  const MASK = [(x, y) => (x + y) % 2, (x, y) => y % 2, x => x % 3, (x, y) => (x + y) % 3, (x, y) => ((x / 3 | 0) + (y / 2 | 0)) % 2, (x, y) => x * y % 2 + x * y % 3, (x, y) => (x * y % 2 + x * y % 3) % 2, (x, y) => ((x + y) % 2 + x * y % 3) % 2];
  // текст → квадрат из true (чёрный) и false. Слишком длинный текст — null
  function make(text) {
    const B = [...new TextEncoder().encode(text)], v = 1 + V.findIndex(([all, e, k], i) => B.length * 8 + 4 + (i < 9 ? 8 : 16) <= (all - e * k) * 8); if (!v) return null;
    const [all, e, k, al] = V[v - 1], cap = all - e * k, bits = [], put = (x, n) => { for (let i = n - 1; i >= 0; i--) bits.push(x >>> i & 1); };
    put(4, 4); put(B.length, v < 10 ? 8 : 16); for (const b of B) put(b, 8); put(0, Math.min(4, cap * 8 - bits.length)); while (bits.length % 8) bits.push(0);
    const D = []; for (let i = 0; i < bits.length; i += 8) D.push(parseInt(bits.slice(i, i + 8).join(''), 2)); for (let p = 0xec; D.length < cap; p ^= 0xec ^ 0x11) D.push(p);
    // блоки: последние на слово длиннее, слова чередуются
    const short = k - all % k, len = (all / k | 0) - e, P = []; let at = 0; for (let i = 0; i < k; i++) { const d = D.slice(at, at += len + (i < short ? 0 : 1)); P.push([d, ecc(d, e)]); }
    const W = []; for (let i = 0; i <= len; i++) for (const [d] of P) if (i < d.length) W.push(d[i]); for (let i = 0; i < e; i++) for (const [, c] of P) W.push(c[i]);
    const n = v * 4 + 17, M = Array.from({ length: n }, () => new Array(n).fill(false)), F = M.map(r => r.slice()), set = (x, y, on) => { if (x >= 0 && y >= 0 && x < n && y < n) { M[y][x] = !!on; F[y][x] = true; } };
    for (let i = 0; i < n; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    for (const [cx, cy] of [[3, 3], [n - 4, 3], [3, n - 4]]) for (let y = -4; y <= 4; y++) for (let x = -4; x <= 4; x++) { const d = Math.max(Math.abs(x), Math.abs(y)); set(cx + x, cy + y, d !== 2 && d !== 4); }
    al.forEach((cx, i) => al.forEach((cy, j) => { if (!(i === 0 && j === 0 || i === 0 && j === al.length - 1 || i === al.length - 1 && j === 0)) for (let y = -2; y <= 2; y++) for (let x = -2; x <= 2; x++) set(cx + x, cy + y, Math.max(Math.abs(x), Math.abs(y)) !== 1); }));
    const format = m => { let r = m; for (let i = 0; i < 10; i++) r = r << 1 ^ (r >>> 9) * 0x537; const b = (m << 10 | r) ^ 0x5412, g = i => b >>> i & 1; // уровень M — нули
      for (let i = 0; i < 6; i++) set(8, i, g(i)); set(8, 7, g(6)); set(8, 8, g(7)); set(7, 8, g(8)); for (let i = 9; i < 15; i++) set(14 - i, 8, g(i));
      for (let i = 0; i < 8; i++) set(n - 1 - i, 8, g(i)); for (let i = 8; i < 15; i++) set(8, n - 15 + i, g(i)); set(8, n - 8, 1); };
    format(0);
    if (v >= 7) { let r = v; for (let i = 0; i < 12; i++) r = r << 1 ^ (r >>> 11) * 0x1f25; const b = v << 12 | r; for (let i = 0; i < 18; i++) { const a = n - 11 + i % 3, c = i / 3 | 0; set(a, c, b >>> i & 1); set(c, a, b >>> i & 1); } }
    let i = 0; for (let r = n - 1; r >= 1; r -= 2) { if (r === 6) r = 5; for (let t = 0; t < n; t++) for (let j = 0; j < 2; j++) { const x = r - j, y = (r + 1 & 2) === 0 ? n - 1 - t : t; if (!F[y][x] && i < W.length * 8) { M[y][x] = !!(W[i >>> 3] >>> 7 - (i & 7) & 1); i++; } } }
    const flip = m => { for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (!F[y][x] && MASK[m](x, y) === 0) M[y][x] = !M[y][x]; };
    // штраф за узоры, которые мешают камере; берём маску с наименьшим
    const cost = () => { let s = 0, dark = 0; const T = M[0].map((_, x) => M.map(r => r[x]));
      for (const L of [M, T]) for (const r of L) { let run = 1; for (let x = 1; x <= n; x++) if (x < n && r[x] === r[x - 1]) run++; else { if (run >= 5) s += run - 2; run = 1; } const q = r.map(Number).join(''); for (const p of ['10111010000', '00001011101']) for (let j = q.indexOf(p); j >= 0; j = q.indexOf(p, j + 1)) s += 40; }
      for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { if (M[y][x]) dark++; if (x && y && M[y][x] === M[y - 1][x] && M[y][x] === M[y][x - 1] && M[y][x] === M[y - 1][x - 1]) s += 3; }
      return s + Math.floor(Math.abs(dark * 20 - n * n * 10) / (n * n)) * 10; };
    let best = 0, low = Infinity; for (let m = 0; m < 8; m++) { flip(m); format(m); const c = cost(); if (c < low) { low = c; best = m; } flip(m); }
    flip(best); format(best); return M;
  }
  const path = (M, q = 4) => ({ n: M.length + q * 2, d: M.flatMap((r, y) => r.map((on, x) => on ? `M${x + q},${y + q}h1v1h-1z` : '')).join('') });

  // Чешский счёт «19-2000145399/0800» или IBAN → IBAN; ошибка в номере — пустая строка
  const mod97 = s => [...s].reduce((r, c) => (r * 10 + +c) % 97, 0), digits = s => s.replace(/[A-Z]/g, c => c.charCodeAt(0) - 55);
  const w11 = s => [...s.padStart(10, 0)].reduce((a, c, i) => a + c * [6, 3, 7, 9, 10, 5, 8, 4, 2, 1][i], 0) % 11 === 0;
  function iban(s) {
    s = String(s || '').toUpperCase().replace(/\s/g, '');
    if (/^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/.test(s)) return (!s.startsWith('CZ') || /^CZ\d{22}$/.test(s)) && mod97(digits(s.slice(4) + s.slice(0, 4))) === 1 ? s : '';
    const m = s.match(/^(?:(\d{1,6})-)?(\d{2,10})\/(\d{4})$/); if (!m || !w11(m[1] || '0') || !w11(m[2]) || !+m[2]) return '';
    const b = m[3] + (m[1] || '').padStart(6, 0) + m[2].padStart(10, 0); return 'CZ' + String(98 - mod97(digits(b + 'CZ00'))).padStart(2, 0) + b;
  }
  // строка QR Platby: её читают приложения чешских банков
  const plain = s => String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^\x20-\x7e]|\*/g, '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const spayd = (acc, am, cu, msg) => `SPD*1.0*ACC:${acc}${am > 0 ? `*AM:${am.toFixed(2)}` : ''}*CC:${cu}${plain(msg) ? `*MSG:${plain(msg)}` : ''}`;
  return { make, path, iban, spayd, plain };
})();
