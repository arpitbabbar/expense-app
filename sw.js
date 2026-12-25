// Lets the app open without internet. Always tries the network first so updates show up.
const CACHE = 'hisaab-v20';   // bump together with APP_VERSION in js/config.js
const FILES = ['./', './index.html', './styles.css', './manifest.json', './privacy.html', './icon.svg', './icon-180.png', './icon-192.png', './icon-512.png',
  './vendor/supabase.js', './js/app.js', './js/ai.js', './js/capture.js', './js/cloud.js', './js/config.js', './js/expense.js', './js/history.js', './js/payments.js', './js/whatsnew.js', './js/icons.js',
  './js/importer.js', './js/money.js', './js/parser.js', './js/settle.js', './js/store.js', './js/ui.js'];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  if (e.request.method !== 'GET' || new URL(e.request.url).origin !== location.origin) return;
  e.respondWith(
    // no-cache: always ask the server (a quick "unchanged?" check), so a new version shows up at once
    fetch(new Request(e.request.url, { cache: 'no-cache', credentials: 'same-origin' }))
      .then(res => { const copy = res.clone(); caches.open(CACHE).then(c => c.put(e.request, copy)); return res; })
      .catch(() => caches.match(e.request, { ignoreSearch: true }))
  );
});
