/* pasaport.io – Service Worker (Web-App)
   Grundsatz: nie alte Preise oder alte Seiten zeigen.
   - Seiten (HTML), Inhalte (content/*.json), unversionierte JS/CSS: zuerst Netz, ohne Netz aus dem Speicher.
   - Versionierte Dateien (?v=…), Schriften, Bilder, Flaggen, vendor: aus dem Speicher (ändern sich nie unter gleicher Adresse).
   - Fremde Adressen (Supabase = Preise/Konto, Unsplash) werden NICHT angefasst.
   Ohne Netz und ohne gespeicherte Seite: offline.html. */
const VERSION = "pp-v1";
const CORE = ["./", "index.html", "offline.html", "manifest.webmanifest", "img/app/icon-192.png", "img/lina-avatar.webp"];

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

const put = (req, res) => { if (res && res.ok && res.type === "basic") { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); } return res; };
const networkFirst = (req) => fetch(req).then((r) => put(req, r)).catch(() => caches.match(req, { ignoreSearch: req.mode === "navigate" }).then((m) => m || (req.mode === "navigate" ? caches.match("offline.html") : Response.error())));
const cacheFirst = (req) => caches.match(req).then((m) => m || fetch(req).then((r) => put(req, r)));

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // Supabase, Unsplash … direkt
  if (url.pathname.includes("/admin/")) return;   // Panel nie aus dem Speicher
  if (req.mode === "navigate") return e.respondWith(networkFirst(req));
  const p = url.pathname;
  const versioned = url.searchParams.has("v");
  if (versioned || /\/(fonts|vendor|img)\//.test(p) || /\.(woff2?|png|jpe?g|webp|svg)$/.test(p)) return e.respondWith(cacheFirst(req));
  e.respondWith(networkFirst(req)); // content/*.json, blog.json, unversionierte JS/CSS
});
