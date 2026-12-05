/* pasaport.io – Service Worker (Web-App)
   Grundsatz: nie alte Preise oder alte Seiten zeigen.
   - Seiten (HTML), Inhalte (content/*.json), unversionierte JS/CSS: zuerst Netz, ohne Netz aus dem Speicher.
   - Versionierte Dateien (?v=…), Schriften, Bilder, Flaggen, vendor: aus dem Speicher (ändern sich nie unter gleicher Adresse).
   - Fremde Adressen (Supabase = Preise/Konto, Unsplash) werden NICHT angefasst.
   Ohne Netz und ohne gespeicherte Seite: offline.html. */
const VERSION = "pp-v1";
const CORE = ["./", "index.html", "offline.html", "manifest.webmanifest", "img/app/icon-192-v2.png", "img/lina-avatar.webp"];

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

/* Push-Benachrichtigungen (Partner-Portal: neue Rezervasyon, Hatırlatma, Son 1 saat) */
self.addEventListener("push", (e) => {
  let m = {};
  try { m = e.data ? e.data.json() : {}; } catch (_) { m = { body: e.data ? e.data.text() : "" }; }
  e.waitUntil(self.registration.showNotification(m.title || "pasaport.io Partner", {
    body: m.body || "", tag: m.tag || undefined, renotify: !!m.tag, requireInteraction: !!m.urgent,
    icon: "img/app/icon-192-v2.png", badge: "img/app/icon-192-v2.png", data: { url: m.url || "partner.html" },
  }));
});
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || "partner.html", self.registration.scope).href;
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
    const w = list.find((c) => c.url.includes("partner.html"));
    return w ? w.navigate(url).then((c) => (c || w).focus()) : self.clients.openWindow(url);
  }));
});
