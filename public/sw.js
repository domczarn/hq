// HQ service worker: makes the app installable and opens instantly. API calls always go to the network.
const V = '__V__';
const SHELL = ['/', '/app.js?v=' + V, '/app.css?v=' + V, '/fonts/Geist-Variable.woff2', '/fonts/GeistMono-Variable.woff2', '/favicon.png?v=2', '/logo.png?v=2'];
self.addEventListener('install', e => { e.waitUntil(caches.open('hq-' + V).then(c => c.addAll(SHELL)).then(() => self.skipWaiting())); });
self.addEventListener('activate', e => { e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== 'hq-' + V).map(k => caches.delete(k)))).then(() => self.clients.claim())); });
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (e.request.mode === 'navigate') {
    e.respondWith(fetch(e.request).catch(() => caches.match('/')));
    return;
  }
  e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request)));
});
