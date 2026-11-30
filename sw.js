// Solvo · funcionamiento sin conexión. Cambia VERSION al publicar una versión nueva.
const VERSION = "solvo-v10";
const BASICOS = ["./", "index.html", "app.css", "app.js", "manifest.webmanifest", "icon-180.png", "icon-192.png", "icon-512.png"];

self.addEventListener("install", (e) => {
  // cache: "reload" → siempre la copia recién publicada, nunca la que guardó el navegador
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(BASICOS.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  // Datos cifrados: primero la red (por si se han actualizado) y, si no hay conexión, la copia guardada.
  if (url.pathname.endsWith("datos.enc.json")) {
    e.respondWith(fetch(e.request).then((r) => { const c = r.clone(); caches.open(VERSION).then((ca) => ca.put(e.request, c)); return r; }).catch(() => caches.match(e.request)));
    return;
  }
  // Resto (app y tipografías): primero la copia guardada.
  e.respondWith(caches.match(e.request).then((m) => m || fetch(e.request).then((r) => {
    if (r.ok || r.type === "opaque") { const c = r.clone(); caches.open(VERSION).then((ca) => ca.put(e.request, c)); }
    return r;
  })));
});
