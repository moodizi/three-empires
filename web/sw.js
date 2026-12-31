/* Offline support: the whole game is cached on first visit. VERSION is stamped by tools/assemble_web.mjs (content hash), so a new build replaces the old cache. */
const VERSION = "42e7f32fb3";
const CACHE = "three-empires-" + VERSION;
const ASSETS = ["./", "index.html", "style.css", "app.js", "manifest.webmanifest", "icons/icon-192.png", "icons/icon-512.png", "icons/apple-touch-icon.png",
  "data/map.json", "data/borders.json", "data/basemap.json", "data/trade.json", "data/econ.json", "data/capitals.json", "data/ids.bin", "data/relief.png", "data/shelf.png"];
// Precache with cache:"reload" so a new version never stores files from the browser's HTTP cache that were fetched minutes ago (stale app.js with a new version stamp).
self.addEventListener("install", (e) => { e.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: "reload" })))).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k.startsWith("three-empires-") && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const req = e.request; const url = new URL(req.url); if (req.method !== "GET" || url.origin !== location.origin || url.pathname.endsWith("/sw.js")) return;   // sw.js always comes from the network so update checks are real
  e.respondWith(caches.match(req, { ignoreSearch: true }).then((hit) => hit || fetch(req).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); } return res;
  }).catch(() => (req.mode === "navigate" ? caches.match("index.html") : Response.error()))));
});
