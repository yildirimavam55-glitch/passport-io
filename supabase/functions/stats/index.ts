/* ==========================================================================
   pasaport.io – Besucherstatistik ohne Cookies (Panel → Ziyaretçiler)
   --------------------------------------------------------------------------
   POST (text/plain, sendBeacon) {k:"pv"|"ping", p:Pfad, r:Referrer-Domain, l:Sprache, d:"m"|"t"|"d", a:App, z:Zeitzone}
   - Besucher-Kennung = SHA-256(Tages-Salz + IP + User-Agent), gekürzt; IP/UA werden NICHT gespeichert,
     die Kennung wechselt jeden Tag (wie Plausible/Fathom) → keine Einwilligung für Cookies nötig.
   - "pv" = Seitenaufruf (analytics_events), "ping" alle 30 s = „gerade online“ (analytics_live).
   - Bots (User-Agent) und eigene Domain als Referrer werden ignoriert. Alte Daten (> 400 Tage) werden gelöscht.
   ========================================================================== */
import { createClient } from "jsr:@supabase/supabase-js@2";
import { cors, env } from "../_shared/http.ts";
import { TZ_COUNTRY } from "../_shared/tz-country.ts";

const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
const BOT = /bot|crawl|spider|slurp|bing|google|yandex|baidu|duckduck|facebookexternalhit|preview|headless|lighthouse|pingdom|uptime|curl|wget|python|axios|node-fetch|go-http/i;
const OWN = /(^|\.)pasaport\.io$|github\.io$|localhost/i;
const hits = new Map<string, number[]>();
const tooMany = (k: string) => { const n = Date.now(); const a = (hits.get(k) || []).filter((t) => n - t < 6e4); a.push(n); hits.set(k, a); if (hits.size > 20000) hits.clear(); return a.length > 40; };
let lastClean = 0;

async function vidFor(ip: string, ua: string) {
  const day = new Date().toISOString().slice(0, 10);
  const raw = new TextEncoder().encode(`${env("SUPABASE_SERVICE_ROLE_KEY").slice(-24)}|${day}|${ip}|${ua}`);
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", raw));
  return [...h.slice(0, 10)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
const clip = (s: unknown, n: number) => String(s ?? "").slice(0, n);

Deno.serve(async (req) => {
  const headers = cors(req, "POST, OPTIONS");
  if (req.method === "OPTIONS") return new Response(null, { headers });
  if (req.method !== "POST") return new Response(null, { status: 405, headers });
  try {
    const ua = req.headers.get("user-agent") || "";
    if (!ua || BOT.test(ua)) return new Response(null, { status: 204, headers });
    const ip = (req.headers.get("x-forwarded-for") || "").split(",")[0].trim() || req.headers.get("cf-connecting-ip") || "";
    if (tooMany(ip || ua)) return new Response(null, { status: 204, headers });
    const b = JSON.parse((await req.text()).slice(0, 2000) || "{}");
    const vid = await vidFor(ip, ua);
    const path = clip(b.p, 120).replace(/[?#].*$/, "") || "/";
    if (/^\/?admin\//.test(path) || /partner\.html$/.test(path)) return new Response(null, { status: 204, headers });
    const dev = ["m", "t", "d"].includes(b.d) ? b.d : null;
    // Plattform (nur die Kategorie wird gespeichert, nie der User-Agent): Apple = iPhone/iPad, Android, sonst Desktop
    const os = /android/i.test(ua) ? "android" : (/iphone|ipad|ipod/i.test(ua) || b.o === "ios") ? "ios" : /mobile|kaios|silk|opera mini/i.test(ua) ? "other" : "desktop";
    // Land: Länder-Header (falls die Plattform einen liefert), sonst aus der Zeitzone des Browsers (keine IP-Ortung)
    let country: string | null = clip(req.headers.get("cf-ipcountry") || req.headers.get("x-country") || "", 2).toUpperCase() || null;
    if (!country || country === "XX") country = TZ_COUNTRY[clip(b.z, 40)] || null;
    const app = b.a === true || b.a === 1;
    if (b.k === "pv") {
      let ref = clip(b.r, 80).toLowerCase().replace(/^www\./, "");
      if (OWN.test(ref)) ref = "";
      await db.from("analytics_events").insert({ vid, path, ref: ref || null, lang: clip(b.l, 5) || null, dev, os, app, country });
    }
    await db.from("analytics_live").upsert({ vid, path, dev, os, app, country, last_seen: new Date().toISOString() });
    // ab und zu aufräumen
    if (Date.now() - lastClean > 6 * 3600e3) {
      lastClean = Date.now();
      await db.from("analytics_live").delete().lt("last_seen", new Date(Date.now() - 3600e3).toISOString());
      await db.from("analytics_events").delete().lt("ts", new Date(Date.now() - 400 * 864e5).toISOString());
    }
  } catch (_) { /* Statistik darf nie stören */ }
  return new Response(null, { status: 204, headers });
});
