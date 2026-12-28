// Оболочка приложения офлайн. Свои файлы: сначала сеть, без неё — кэш, так обновления приходят сразу.
// Firebase SDK: версия в адресе не меняется, поэтому сначала кэш. Запросы к Firestore и Auth не трогаем.
const CACHE = 'aerarium-v4';
const SDK = 'https://www.gstatic.com/firebasejs/13.5.1/'; // та же версия, что в platform.js
const SHELL = [
  './', 'index.html', 'core.js', 'money.js', 'brands.js', 'qr.js', 'lang.js', 'platform.js', 'firebase-config.js', 'commissioner.woff2',
  'manifest.webmanifest', 'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
  SDK + 'firebase-app.js', SDK + 'firebase-auth.js', SDK + 'firebase-firestore.js',
];
// Сколько ждать сеть, прежде чем открыть копию из кэша: при плохой связи не висеть на белом экране
const NET_WAIT = 3000;

// GitHub Pages разрешает браузеру 10 минут не переспрашивать файлы. Тогда после обновления новая страница получала старые скрипты,
// поэтому свои файлы всегда сверяем с сервером; если файл не менялся, он не скачивается заново (304)
const fresh = url => fetch(url, { cache: 'no-cache' });

self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL.map(u => u.startsWith(SDK) ? u : new Request(u, { cache: 'no-cache' })))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(
  caches.keys().then(ks => Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()),
));

// Скрипты подключены с номером выпуска (brands.js?v=7): GitHub держит у себя старую копию файла до 10 минут, а новый адрес — новая копия.
// В кэше остаётся один номер на файл. Без сети годится любой, при медленной — только тот, который просит страница
async function keep(c, key, r) {
  await c.put(key, r); const url = new URL(key.url || key);
  for (const k of await c.keys(url.href, { ignoreSearch: true })) if (k.url !== url.href) c.delete(k);
}
async function network(req, key) {
  const c = await caches.open(CACHE), net = fresh(req.url).then(r => { if (r.ok) keep(c, key, r.clone()); return r; });
  const slow = new Promise(r => setTimeout(r, NET_WAIT)).then(() => c.match(key)).then(r => r || net);
  return Promise.race([net.catch(async () => await c.match(key) || c.match(key, { ignoreSearch: true })), slow]).then(r => r || net);
}
async function cached(req, load) {
  const c = await caches.open(CACHE), hit = await c.match(req);
  return hit || load(req.url).then(r => { if (r.ok) c.put(req, r.clone()); return r; });
}

self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET') return;
  // Страница открывается и по ссылке из письма (?apiKey=…&oobCode=…): копия из кэша — без параметров
  if (req.mode === 'navigate' && url.origin === location.origin) e.respondWith(network(req, new URL('./', location).href));
  // Логотипы не меняются (новая картинка — новая версия CACHE), поэтому сразу из кэша; попадают туда при первом показе
  else if (url.origin === location.origin) e.respondWith(/\/logos\/[^/]+$/.test(url.pathname) ? cached(req, fresh) : network(req, req));
  else if (url.href.startsWith(SDK)) e.respondWith(cached(req, () => fetch(req)));
});
