/* Keeps Tea's own files on the phone, so that it opens without internet. The plan is not in here. */
const VERSION = 'tea-34ca482ab1ff8739';
const FILES = ["app.js","icon-192.png","icon-512.png","icon-full-512.png","./","manifest.webmanifest","panels.js","phone.js","style.css","tea_web.js","tea_web_bg.wasm","worker.js"];

self.addEventListener('install', (ev) => {
  ev.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))));
});
self.addEventListener('activate', (ev) => {
  ev.waitUntil((async () => {
    for (const name of await caches.keys()) if (name.startsWith('tea-') && name !== VERSION) await caches.delete(name);
    await self.clients.claim();
  })());
});
self.addEventListener('message', (ev) => {
  if (ev.data === 'use-now') self.skipWaiting();
});
self.addEventListener('fetch', (ev) => {
  const url = new URL(ev.request.url);
  if (ev.request.method !== 'GET' || !url.href.startsWith(self.registration.scope)) return;
  const page = ev.request.mode === 'navigate';
  if (page && url.pathname !== new URL(self.registration.scope).pathname) return; // A file to download, such as the Android app.
  const wanted = page ? './' : ev.request;
  ev.respondWith(caches.open(VERSION)
    .then((c) => c.match(wanted, { ignoreSearch: true }))
    .then((hit) => hit || fetch(ev.request)));
});
