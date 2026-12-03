/* ==========================================================================
   pasaport.io – Preis-Proxy (Supabase Edge Function)
   --------------------------------------------------------------------------
   GRUNDREGEL: Alle Preise der Webseite kommen von hier – und hierher nur von
   den APIs der Anbieter (eSIM, Lounge, Fast Track, Vignette). Keine Ausnahme.

   - API-Schlüssel liegen NUR als Secrets in Supabase (Dashboard → Edge Functions
     → Secrets), nie im Browser und nie im GitHub-Repository.
   - Antworten der Anbieter werden in EIN Format übersetzt (siehe api/prices.json,
     Testdaten im selben Format).
   - Zwischenspeicher: Tabelle public.price_cache. Anbieter werden höchstens alle
     CACHE_SECONDS abgefragt. Fällt ein Anbieter aus, bleibt der letzte gültige
     Stand stehen – erfundene Preise gibt es nie.

   Secrets: ESIMACCESS_ACCESS_CODE, ESIMGO_API_KEY (siehe _shared/esim-provider.ts), LOUNGE_API_URL, LOUNGE_API_KEY,
            FASTTRACK_API_URL, FASTTRACK_API_KEY, (später VIGNETTE_API_URL/KEY)
            ALLOWED_ORIGINS (kommagetrennt, z. B. https://pasaport.io,https://<name>.github.io)
   SUPABASE_URL und SUPABASE_SERVICE_ROLE_KEY stellt Supabase automatisch bereit.
   ========================================================================== */

import { createClient } from "jsr:@supabase/supabase-js@2";
// Testdaten (gleiches Format wie die Live-Antwort) – nur solange KEIN eSIM-Anbieter eingetragen ist.
import MOCK from "../_shared/mock.json" with { type: "json" };
import { applyPricing, loadCompetitors, loadSettings } from "../_shared/pricing.ts";
import { applyAssortment, dailyLadder, dailyVsData, enforceStaircase } from "../_shared/assortment.ts";
import { offerList } from "../_shared/airport.ts";
import { knownNetworks } from "../_shared/networks.ts";
import { accessOn, type Catalog, esimAccessCatalog, mergeCatalogs, providerConfigured } from "../_shared/esim-provider.ts";

const CACHE_SECONDS = 15 * 60;
/* ---------- Währungen ----------
   Anbieterpreise kommen in ihrer Währung (meist EUR). Andere Währungen werden mit dem
   offiziellen Tageskurs der Europäischen Zentralbank (über api.frankfurter.dev) umgerechnet.
   Erlaubte Währungen: Secret CURRENCIES (z. B. "EUR,USD,GBP,TRY,CHF"). Keine festen Kurse im Code. */
const FX_SECONDS = 6 * 60 * 60;
const currencies = () => (Deno.env.get("CURRENCIES") ?? "EUR,USD,GBP,TRY,CHF").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
const env = (k: string) => Deno.env.get(k) ?? "";
const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));

/* ---------- Schnell-Speicher der fertigen Antwort (12/2026) ----------
   Die fertige öffentliche Preisliste je Währung liegt im Speicher der Funktion (60 s) und in
   price_cache „pub1:<Währung>“ (5 min). Ist sie älter, bekommt der Kunde sofort den letzten Stand
   und die neue Liste wird im Hintergrund gerechnet (stale-while-revalidate). Panel-Änderungen an
   Preisregel, Wettbewerbspreisen oder Lounge-Preisen löschen „pub1:*“ (admin). */
const PUB_TTL = 5 * 60, PUB_MAX = 24 * 60 * 60, MEM_TTL = 60;
const MEM = new Map<string, { t: number; s: string }>();
const BUSY = new Set<string>();
// deno-lint-ignore no-explicit-any
const later = (p: Promise<unknown>) => { const er = (globalThis as any).EdgeRuntime; p.catch((e) => console.error(e)); if (er?.waitUntil) er.waitUntil(p); };

type Plan = { id: string; gb: number; days: number; price: number; popular?: boolean; name?: string; countries?: number; unlimited?: boolean };
type Esim = { countries: Record<string, { plans: Plan[] }>; regions: Record<string, { plans: Plan[] }>; global: { plans: Plan[] } };
const EMPTY_ESIM: Esim = { countries: {}, regions: {}, global: { plans: [] } };

function cors(req: Request) {
  const allowed = env("ALLOWED_ORIGINS").split(",").map((s) => s.trim()).filter(Boolean);
  const origin = req.headers.get("origin") ?? "";
  return {
    "Access-Control-Allow-Origin": !allowed.length || allowed.includes(origin) ? origin || "*" : allowed[0],
    "Access-Control-Allow-Methods": "GET, OPTIONS",
    "Access-Control-Allow-Headers": "authorization, apikey, content-type",
    Vary: "Origin",
  };
}

/* Hilfsfunktion für Anbieter-Aufrufe */
async function call(url: string, key: string, path = "") {
  if (!url) return null;
  const res = await fetch(url.replace(/\/$/, "") + path, {
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    signal: AbortSignal.timeout(10_000),
  });
  if (!res.ok) throw new Error(`${url}${path} → HTTP ${res.status}`);
  return res.json();
}
const round = (n: unknown) => Math.round(Number(n) * 100) / 100;

/* ---------- Adapter: eSIM-Anbieter (eSIM Access = Datenvolumen, eSIM Go = Unlimited) ----------
   Einkaufspreise werden in EUR umgerechnet (EZB-Kurs). Ohne Kurs fällt der Tarif weg – nie geschätzt.
   Jeder Katalog hat einen eigenen Zwischenspeicher: eSIM Access 1 h, eSIM Go 6 h (eSIM Go bittet um
   seltene Katalogabfragen). Fällt ein Anbieter aus, bleibt sein letzter gültiger Stand stehen. */
// Zustand je Anbieter (nur Fehlercode/-text des Anbieters, nie Schlüssel) – hilft bei falschem Schlüssel o. Ä.
const providerState: Record<string, string> = {};
const countPlans = (c: Catalog | null) => c ? Object.values(c.countries).reduce((n, x) => n + x.plans.length, 0) + Object.values(c.regions).reduce((n, x) => n + x.plans.length, 0) + c.global.plans.length : 0;
async function cachedCatalog(id: string, ttl: number, load: () => Promise<Catalog | null>): Promise<Catalog | null> {
  const name = id.replace("cat:", "").replace(/[0-9]+(-[a-z]+)?$/, "");
  const { data: row } = await db.from("price_cache").select("body, updated_at").eq("id", id).maybeSingle();
  if (row && countPlans(row.body) > 0 && (Date.now() - new Date(row.updated_at).getTime()) / 1000 < ttl) { providerState[name] = `ok (${countPlans(row.body)} Tarife, Zwischenspeicher)`; return row.body; }
  try {
    const cat = await load();
    if (!cat) { providerState[name] = "nicht eingerichtet"; return null; }
    providerState[name] = `ok (${countPlans(cat)} Tarife)`;
    if (countPlans(cat) > 0) await db.from("price_cache").upsert({ id, body: cat, updated_at: new Date().toISOString() });
    return cat;
  } catch (err) {
    console.error(err);
    providerState[name] = "Fehler: " + String((err as Error).message).replace(/[A-Za-z0-9_-]{24,}/g, "…").slice(0, 200);
    return row?.body ?? null;
  }
}
async function esim(): Promise<Esim | null> {
  if (!providerConfigured()) return null;
  const fx = await rates("EUR");
  const toEur = (n: number, cur: string) => { cur = (cur || "EUR").toUpperCase(); if (cur === "EUR") return n; const r = fx?.rates?.[cur]; return r ? n / r : null; };
  // Seit 11/2026 nur eSIM Access: Datenpakete + Tagespässe (Unlimited). eSIM Go ist aus dem Shop genommen
  // (Einkauf lag über den Verkaufspreisen der Konkurrenz); bestehende eSIM-Go-eSIMs laufen über provision/refresh weiter.
  const a = await cachedCatalog("cat:esimaccess8", 3600, () => esimAccessCatalog(toEur));
  if (!a) throw new Error("Kein eSIM-Katalog verfügbar");
  return mergeCatalogs(a) as Esim;
}

/* ---------- Adapter: „ab“-Preise (Lounge, Fast Track, Vignette) ---------- */
async function fromPrice(prefix: string) {
  const raw = await call(env(`${prefix}_API_URL`), env(`${prefix}_API_KEY`), "/products");
  if (!raw) return null;
  // TODO: an die Felder des jeweiligen Anbieters anpassen
  // deno-lint-ignore no-explicit-any
  const prices = ((raw.data || raw.products || []) as any[]).map((p) => Number(p.wholesale_price ?? p.net_price ?? p.cost ?? p.price)).filter((n) => n > 0); // Einkaufspreise
  return { from: prices.length ? round(Math.min(...prices)) : null };
}

async function fetchAll(previous: Record<string, unknown> | null) {
  const results = await Promise.allSettled([esim(), fromPrice("LOUNGE"), fromPrice("FASTTRACK"), fromPrice("VIGNETTE")]);
  results.forEach((r) => r.status === "rejected" && console.error(r.reason));
  const keys = ["esim", "lounge", "fasttrack", "vignette"] as const;
  const body: Record<string, unknown> = { source: "live", currency: "EUR", updatedAt: new Date().toISOString(), providers: { ...providerState } };
  keys.forEach((k, i) => {
    const r = results[i];
    // Anbieter ok → neuer Wert; Anbieter weg → letzter gültiger Stand; nie etwas Erfundenes
    body[k] = r.status === "fulfilled" && r.value ? r.value : previous?.[k] ?? (k === "esim" ? EMPTY_ESIM : { from: null });
  });
  return body;
}

/* Wechselkurse (EZB) – zwischengespeichert in price_cache unter "fx:<Basis>" */
async function rates(base: string): Promise<{ date: string; rates: Record<string, number> } | null> {
  const id = `fx:${base}`;
  const { data: row } = await db.from("price_cache").select("body, updated_at").eq("id", id).maybeSingle();
  if (row && (Date.now() - new Date(row.updated_at).getTime()) / 1000 < FX_SECONDS) return row.body;
  try {
    const res = await fetch(`https://api.frankfurter.dev/v1/latest?base=${base}`, { signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error(`FX HTTP ${res.status}`);
    const j = await res.json();
    const body = { date: j.date, rates: j.rates };
    await db.from("price_cache").upsert({ id, body, updated_at: new Date().toISOString() });
    return body;
  } catch (err) {
    console.error(err);
    return row?.body ?? null; // letzter bekannter offizieller Kurs, sonst keine Umrechnung
  }
}

/* Alle Preisfelder umrechnen (Pakete + „ab“-Preise) */
// deno-lint-ignore no-explicit-any
function convert(body: any, rate: number) {
  const out = structuredClone(body);
  const plans = (g: { plans?: Plan[] } | undefined) => g?.plans?.forEach((p) => (p.price = round(p.price * rate)));
  Object.values(out.esim?.countries ?? {}).forEach((c) => plans(c as { plans: Plan[] }));
  Object.values(out.esim?.regions ?? {}).forEach((c) => plans(c as { plans: Plan[] }));
  plans(out.esim?.global);
  for (const k of ["lounge", "fasttrack", "vignette"]) if (out[k]?.from != null) out[k].from = round(out[k].from * rate);
  return out;
}

Deno.serve(async (req) => {
  const headers = cors(req);
  if (req.method === "OPTIONS") return new Response(null, { headers });
  const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=60" } });

  // Lounge & Fast Track über Partner (?airport=1): Angebote mit Verkaufspreis (Preisregel), ohne Einkauf
  const qp = new URL(req.url).searchParams;
  if (qp.get("airport") === "1") {
    const want0 = (qp.get("currency") ?? "EUR").toUpperCase();
    await rates("EUR"); // Kurse auffrischen (Zwischenspeicher)
    const r = await offerList(db, currencies().includes(want0) ? want0 : "EUR");
    return json({ enabled: r.settings.enabled, currency: r.currency, offers: r.offers });
  }

  const params = new URL(req.url).searchParams;
  const want0 = (params.get("currency") ?? "").toUpperCase();
  const isMain = !params.get("item") && params.get("networks") !== "1" && params.get("catalog") !== "1";
  const key = currencies().includes(want0) ? want0 : "BASE";
  const send = (txt: string, extra: Record<string, string> = {}) => new Response(txt, { headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=60, stale-while-revalidate=600", ...extra } });

  if (isMain && providerConfigured()) {
    const m = MEM.get(key);
    if (m && Date.now() - m.t < MEM_TTL * 1000) return send(m.s, { "X-Cache": "mem" });
    const { data: row } = await db.from("price_cache").select("body, updated_at").eq("id", `pub1:${key}`).maybeSingle();
    const age = row ? (Date.now() - new Date(row.updated_at).getTime()) / 1000 : Infinity;
    if (row?.body?.txt && age < PUB_MAX) {
      MEM.set(key, { t: Date.now(), s: row.body.txt });
      if (age > PUB_TTL && !BUSY.has(key)) { BUSY.add(key); later(build(want0, key).finally(() => BUSY.delete(key))); }
      return send(row.body.txt, { "X-Cache": age > PUB_TTL ? "stale" : "db" });
    }
  }
  if (isMain) {
    const r = await build(want0, key);
    return r.error ? json(r, 503) : send(r.txt, { "X-Cache": "miss" });
  }

  // Details (?item=) und Netz-Laufband (?networks=1) aus dem Roh-Katalog
  const loaded = await loadRaw();
  if ("error" in loaded) return json(loaded, 503);
  const body = loaded.body;
  // Tarif-Details eines Landes/einer Region (?item=country:de) – ohne Preise, nur Anbieterinformationen
  const item = params.get("item");
  if (item && /^(country:[a-z]{2}|region:[a-z0-9-]+|global)$/.test(item)) {
    const [type, id] = item.split(":");
    const E = body.esim ?? {};
    const list = (type === "country" ? E.countries?.[id]?.plans : type === "region" ? E.regions?.[id]?.plans : E.global?.plans) ?? [];
    // deno-lint-ignore no-explicit-any
    return json({ item, plans: list.map((p: any) => ({ id: p.id, meta: p.meta ?? null })) });
  }

  // Bekannte Netzbetreiber für das Laufband (?networks=1) – nur Netze, die die Anbieter-API wirklich liefert
  if (params.get("networks") === "1") {
    return new Response(JSON.stringify({ networks: knownNetworks(body.esim ?? {}) }), {
      headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=3600" },
    });
  }

  // Übersicht der Mehr-Länder-Pakete des Anbieters (?catalog=1): Gruppen, Länderzahl, Ländercodes, unsere Region (ohne Preise)
  if (params.get("catalog") === "1") {
    let multi = body.esim?.multi;
    if (!multi && accessOn()) {
      // Noch kein Stand im Zwischenspeicher → Paketliste direkt beim Anbieter holen (ohne Preise nach außen)
      const fx = await rates("EUR");
      const toEur = (n: number, cur: string) => { cur = (cur || "EUR").toUpperCase(); if (cur === "EUR") return n; const r = fx?.rates?.[cur]; return r ? n / r : null; };
      multi = (await esimAccessCatalog(toEur).catch((e) => { console.error(e); return null; }))?.multi;
    }
    multi ??= {};
    const groups = Object.entries(multi).map(([name, m]: [string, any]) => ({ name, countries: m.n, region: m.region, plans: m.plans, daily: m.daily, codes: m.locs })).sort((a, b) => b.countries - a.countries);
    const single = Object.keys(body.esim?.countries ?? {}).length;
    return new Response(JSON.stringify({ countries: single, regions: Object.keys(body.esim?.regions ?? {}), groups }), { headers: { ...headers, "Content-Type": "application/json; charset=utf-8", "Cache-Control": "public, max-age=600" } });
  }
  return json({ error: "not_found" }, 404);
});

/* Roh-Katalog der Anbieter (price_cache „current10“, Anbieter höchstens alle 15 min) */
// deno-lint-ignore no-explicit-any
async function loadRaw(): Promise<{ body: any } | { error: string }> {
  const json = (b: { error: string }) => b;
  // deno-lint-ignore no-explicit-any
  let body: any = null;
  if (!providerConfigured()) {
    // Noch kein Anbieter angebunden → Testdaten (auf der Seite als „Testdaten“ gekennzeichnet)
    body = { ...structuredClone(MOCK), source: "mock" };
  } else {
    const { data: row } = await db.from("price_cache").select("body, updated_at").eq("id", "current10").maybeSingle();
    body = row?.body ?? null;
    const age = row ? (Date.now() - new Date(row.updated_at).getTime()) / 1000 : Infinity;
    // Leerer Katalog (z. B. Schlüssel falsch) → nach 60 s erneut versuchen statt 15 min warten
    const empty = !Object.keys(body?.esim?.countries ?? {}).length;
    // Neu eingetragener oder zuletzt fehlerhafter Anbieter → sofort neu laden (höchstens alle 60 s)
    const pv = body?.providers ?? {};
    const pending = accessOn() && !String(pv.esimaccess ?? "").startsWith("ok");
    if (!body || age > CACHE_SECONDS || ((empty || pending) && age > 60)) {
      const refresh = async () => {
        const fresh = await fetchAll(body);
        await db.from("price_cache").upsert({ id: "current10", body: fresh, updated_at: new Date().toISOString() });
        return fresh;
      };
      if (body && !empty && !BUSY.has("raw")) {
        // Letzter Stand sofort, Anbieter im Hintergrund neu abfragen (danach fertige Listen neu rechnen)
        BUSY.add("raw");
        later(refresh().then(() => db.from("price_cache").delete().like("id", "pub1:%")).finally(() => BUSY.delete("raw")));
      } else if (!body || empty) {
        try { body = await refresh(); } catch (err) { console.error(err); if (!body) return json({ error: "prices_unavailable" }, 503); }
      }
    }
  }

  return { body };
}

/* Fertige öffentliche Preisliste für eine Währung rechnen und speichern */
// deno-lint-ignore no-explicit-any
async function build(wantRaw: string, key: string): Promise<{ txt: string; error?: undefined } | { error: string }> {
  const loaded = await loadRaw();
  if ("error" in loaded) return loaded;
  // deno-lint-ignore no-explicit-any
  let body: any = structuredClone(loaded.body);
  const req = { url: `https://x/?currency=${encodeURIComponent(wantRaw)}` };
  // Preisregel anwenden (Einkauf → Verkaufspreis); Einkaufspreise verlassen die Funktion nie
  {
    const base0 = body.currency ?? "EUR";
    const fx0 = await rates(base0); // für Wettbewerbspreise in anderen Währungen
    const toBase = (n: number, cur: string) => { cur = (cur || "EUR").toUpperCase(); if (cur === base0) return n; const r = fx0?.rates?.[cur]; return r ? n / r : null; };
    const [settings, comps] = await Promise.all([loadSettings(db), loadCompetitors(db)]);
    const live = body.source !== "mock";
    // Festes Sortiment: 1/2/3/5/10/20/50 GB + Unlimited 3–30 Tage (bei Testdaten unverändert)
    if (live) body = applyAssortment(body);
    // Preisregel mit internen Angaben (Einkauf), damit die Staffel die Untergrenze kennt …
    body = applyPricing(body, settings, comps, toBase, true);
    // … kleineres Paket nie teurer als ein größeres
    const minBase = toBase(settings.min_price_eur, "EUR") ?? settings.min_price_eur;
    const floorOf = (p: { cost?: number }) => Math.max(minBase, Number(p.cost ?? 0) * (1 + settings.min_margin_pct / 100));
    // … Tagespässe 1/2 GB aus dem 3-GB-Preis ableiten (≈ 50 % / 75 %), dann die Staffel
    if (live) body = dailyLadder(body, floorOf);
    if (live) body = enforceStaircase(body, floorOf);
    // … zum Schluss: Datenpakete bleiben günstiger als Tagespässe mit gleich viel Volumen
    if (live) body = dailyVsData(body);
    // … und die internen Angaben wieder entfernen: Einkaufspreise verlassen die Funktion nie
    // deno-lint-ignore no-explicit-any
    const clean = (p: any) => { delete p.cost; delete p.rule; delete p.competitor; delete p._cap3; };
    // deno-lint-ignore no-explicit-any
    const each = (g: any) => g?.plans?.forEach(clean);
    Object.values(body.esim?.countries ?? {}).forEach(each); Object.values(body.esim?.regions ?? {}).forEach(each); each(body.esim?.global);
    for (const k of ["lounge", "fasttrack", "vignette"]) if (body[k]) clean(body[k]);
  }

  // Gewünschte Währung (?currency=TRY). Ohne Kurs bleibt es bei der Anbieterwährung – nie ein geschätzter Wert.
  const want = (new URL(req.url).searchParams.get("currency") ?? "").toUpperCase();
  const base = body.currency ?? "EUR";
  if (want && want !== base && currencies().includes(want)) {
    const fx = await rates(base);
    const rate = fx?.rates?.[want];
    if (rate) body = { ...convert(body, rate), currency: want, fx: { base, rate, date: fx!.date, source: "ECB" } };
  }
  body.currencies = currencies();
  // „ab“-Preise für Lounge/Fast Track aus der Partner-Preisliste (wenn es keine Anbieter-API gibt)
  try {
    const r = await offerList(db, body.currency ?? "EUR");
    if (r.settings.enabled && r.currency === (body.currency ?? "EUR")) {
      for (const k of ["lounge", "fasttrack"]) {
        const list = r.offers.filter((o) => o.product === k).map((o) => o.price);
        if (list.length && body[k]?.from == null) body[k] = { ...(body[k] ?? {}), from: Math.min(...list), partner: true };
      }
    }
  } catch (err) { console.error(err); }
  // Details nicht im Hauptabruf (klein halten) – die Seite lädt sie pro Land über ?item=
  // deno-lint-ignore no-explicit-any
  // Tagespässe: Tempo nach dem Tagesvolumen bleibt sichtbar (Transparenz direkt in der Paketliste)
  const strip = (g: any) => g?.plans?.forEach((p: any) => { if (p.daily && p.meta?.fup) p.fup = p.meta.fup; delete p.meta; });
  Object.values(body.esim?.countries ?? {}).forEach(strip); Object.values(body.esim?.regions ?? {}).forEach(strip); strip(body.esim?.global);

  // Anbieter-Namen und -Fehlermeldungen bleiben intern (nur für den Zwischenspeicher/Panel)
  const { providers: _providers, ...pub } = body;
  const txt = JSON.stringify(pub);
  if (body.source !== "mock") {
    MEM.set(key, { t: Date.now(), s: txt });
    await db.from("price_cache").upsert({ id: `pub1:${key}`, body: { txt }, updated_at: new Date().toISOString() });
  }
  return { txt };
}
