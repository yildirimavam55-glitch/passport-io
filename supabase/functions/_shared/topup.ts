/* ==========================================================================
   pasaport.io – Nachladen (Top-up) auf eine vorhandene eSIM
   --------------------------------------------------------------------------
   Treuepreis (Entscheidung Emre 12/2026): Nachladen ist X % günstiger als ein neues Paket
   gleicher Größe (Standard 15 %, Panel → Fiyatlar → „Yükleme“). Kein Rabattcode, kein
   Freunde-werben-Rabatt. Verkaufspreis = unser aktueller Seitenpreis für dasselbe Ziel mit
   gleichem GB/Tagen × (1 − X %), auf ,99 abgerundet, nie unter Einkauf + Mindestmarge.
   Einkauf nur aus der Anbieter-API (Paketliste type TOPUP).
   Einstellungen: site_settings key "topup" → { enabled, discount_pct }.
   ========================================================================== */
import { env } from "./http.ts";
import { loadSettings } from "./pricing.ts";
import { topupPackages } from "./esim-provider.ts";

export const TOPUP_DEFAULTS = { enabled: true, discount_pct: 15 };
export type TopupSettings = typeof TOPUP_DEFAULTS;

export async function loadTopup(db: any): Promise<TopupSettings> {
  const { data } = await db.from("site_settings").select("value").eq("key", "topup").maybeSingle();
  return cleanTopup({ ...TOPUP_DEFAULTS, ...(data?.value ?? {}) });
}
export function cleanTopup(b: any): TopupSettings {
  const pct = Math.round(Number(b?.discount_pct) * 10) / 10;
  return { enabled: b?.enabled !== false, discount_pct: Number.isFinite(pct) ? Math.min(60, Math.max(0, pct)) : TOPUP_DEFAULTS.discount_pct };
}

// nächster ,99-Preis: 7,64 → 7,99 · 7,30 → 6,99 (so bleibt der Nachlass nahe am eingestellten Prozentsatz)
const near99 = (x: number) => { const a = Math.floor(x) - 0.01, b = Math.floor(x) + 0.99; return Math.round((x - a <= b - x ? a : b) * 100) / 100; };

/** Seitenpreise (öffentliche Preisliste der Funktion prices) für ein Ziel in einer Währung */
async function sitePlans(itemKey: string, currency: string) {
  const r = await fetch(`${env("SUPABASE_URL")}/functions/v1/prices?currency=${encodeURIComponent(currency)}`, {
    headers: { apikey: env("SUPABASE_ANON_KEY"), Authorization: `Bearer ${env("SUPABASE_ANON_KEY")}` }, signal: AbortSignal.timeout(15_000),
  });
  if (!r.ok) return null;
  const d = await r.json();
  const [type, id] = String(itemKey).split(":");
  const E = d?.esim ?? {};
  const plans = (type === "country" ? E.countries?.[id]?.plans : type === "region" ? E.regions?.[id]?.plans : E.global?.plans) ?? [];
  return { currency: String(d.currency || currency), fx: d.fx ?? null, plans };
}

/** Nachlade-Angebote für eine eSIM des Kunden: [{ code, gb, days, price, was }] */
export async function topupOffers(db: any, esim: any, itemKey: string, currency: string) {
  const ts = await loadTopup(db);
  if (!ts.enabled || !esim?.iccid || esim.test) return { settings: ts, currency, offers: [] as any[] };
  const [site, settings, fxRow] = await Promise.all([
    sitePlans(itemKey, currency), loadSettings(db),
    db.from("price_cache").select("body").eq("id", "fx:EUR").maybeSingle().then((r: any) => r.data?.body ?? null),
  ]);
  if (!site) return { settings: ts, currency, offers: [] as any[] };
  const toEur = (n: number, cur: string) => { cur = (cur || "EUR").toUpperCase(); if (cur === "EUR") return n; const rt = fxRow?.rates?.[cur]; return rt ? n / rt : null; };
  const eurTo = (n: number) => { const cur = site.currency.toUpperCase(); if (cur === "EUR") return n; const rt = fxRow?.rates?.[cur]; return rt ? n * rt : null; };
  const packs = await topupPackages(esim.iccid, toEur);
  const offers: any[] = [];
  for (const p of packs) {
    // gleiches Volumen + gleiche Laufzeit wie ein Paket auf der Seite (nur Datenpakete)
    const same = site.plans.find((x: any) => !x.daily && !x.unlimited && Number(x.gb) === p.gb && Number(x.days) === p.days);
    if (!same) continue;
    const floor = eurTo(p.costEur * (1 + settings.min_margin_pct / 100));
    if (floor == null) continue;
    let price = near99(Number(same.price) * (1 - ts.discount_pct / 100));
    if (price < floor) { const r = Math.floor(floor) + 0.99; price = r >= floor ? r : r + 1; }
    if (price > Number(same.price) - 0.5) continue; // ohne Ersparnis kein Nachlade-Angebot
    if (offers.some((o) => o.gb === p.gb && o.days === p.days && o.price <= price)) continue;
    const i = offers.findIndex((o) => o.gb === p.gb && o.days === p.days);
    const o = { code: p.code, gb: p.gb, days: p.days, price: Math.round(price * 100) / 100, was: Number(same.price) };
    if (i >= 0) offers[i] = o; else offers.push(o);
  }
  offers.sort((a, b) => a.gb - b.gb || a.days - b.days);
  return { settings: ts, currency: site.currency, offers };
}
