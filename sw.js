// La app abre sin conexión; las portadas vistas quedan guardadas.
const APP = 'app-11', IMG = 'portadas', LECTOR = 'lector-1';
const SHELL = ['./', 'style.css', 'app.js', 'manifest.webmanifest', 'icon-180.png', 'icon-192.png'];
self.addEventListener('install', e => { self.skipWaiting(); e.waitUntil(caches.open(APP).then(c => c.addAll(SHELL.map(u => new Request(u, {cache: 'reload'}))))); });
self.addEventListener('activate', e => e.waitUntil(caches.keys().then(k => Promise.all(k.filter(x => ![APP, IMG, LECTOR].includes(x)).map(x => caches.delete(x)))).then(() => clients.claim())));
self.addEventListener('fetch', e => {
  const r = e.request, u = new URL(r.url);
  if (r.method !== 'GET') return;
  if (r.destination === 'image' && u.origin !== location.origin) e.respondWith((async () => {
    const c = await caches.open(IMG), hit = await c.match(r.url); if (hit) return hit;
    try { const f = await fetch(r.url, {mode: 'cors', credentials: 'omit'}); if (f.ok) { e.waitUntil(c.put(r.url, f.clone())); return f; } } catch {}
    return fetch(r);
  })());
  else if (u.origin === location.origin && u.pathname.includes('/ocr/')) e.respondWith((async () => { // lector de imágenes: pesa y no cambia
    const c = await caches.open(LECTOR), hit = await c.match(r.url); if (hit) return hit;
    const f = await fetch(r); if (f.ok) e.waitUntil(c.put(r.url, f.clone())); return f;
  })());
  else if (u.origin === location.origin) e.respondWith((async () => {
    const c = await caches.open(APP);
    try { const f = await fetch(r.url, {cache: 'no-cache'}); if (f.ok) e.waitUntil(c.put(r, f.clone())); return f; }
    catch { return (await c.match(r, {ignoreSearch: true})) || (r.mode === 'navigate' && await c.match('./')) || Response.error(); }
  })());
});
