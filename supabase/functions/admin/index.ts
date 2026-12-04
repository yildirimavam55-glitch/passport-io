/* ==========================================================================
   pasaport.io – Verwaltungspanel (Shop-Admin)
   --------------------------------------------------------------------------
   Zugriff nur für angemeldete Personen mit bestätigter E-Mail, die im Secret
   ADMIN_EMAILS stehen (kommagetrennt, z. B. "ali@firma.com,ayse@firma.com").
     GET  ?view=overview | orders | customers | esims | pricing | unlimited | airport
     POST {action: "order_status" | "esim_status" | "pricing_settings" |
                   "competitor_save" | "competitor_delete" | "competitor_import"}
   ========================================================================== */
// deno-lint-ignore-file no-explicit-any
import { createClient } from "jsr:@supabase/supabase-js@2";
import { cors, env, json } from "../_shared/http.ts";
import { applyPricing, DEFAULTS, loadAllRows, loadCompetitors, loadSettings } from "../_shared/pricing.ts";
import MOCK from "../_shared/mock.json" with { type: "json" };
import { cleanWallet, loadWallet, onOrderPaid, onOrderRefunded } from "../_shared/wallet.ts";
import { stripeOn, stripeRefund } from "../_shared/stripe.ts";
import { cleanTopup, loadTopup } from "../_shared/topup.ts";
import { accessOn, cancel, esimAccessDaily, esimGoAllTiers, fulfillOrder, goOn, providerConfigured } from "../_shared/esim-provider.ts";
import { cleanPopup, loadPopup, publicPopup } from "../_shared/popup.ts";
import { AIRPORT_DEFAULTS, cleanAirportSettings, deliver, dispatch, dispatchForOrder, loadAirportSettings, logItem, offerList, orderNo, dueTs, partnerMessage, portalLink, removeFile, signedFiles, siteUrl, storeFile } from "../_shared/airport.ts";
import { mailOn } from "../_shared/mail.ts";
import { whatsappOn, waLink, waNumber } from "../_shared/whatsapp.ts";

const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
const admins = () => (env("ADMIN_EMAILS") || env("ADMIN_MAIL")).split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);
const ORDER_ST = ["pending", "paid", "fulfilled", "failed", "refunded", "cancelled"];
const ESIM_ST = ["processing", "ready", "installed", "active", "depleted", "expired", "cancelled"];
const num = (v: unknown, min = 0, max = 1e6) => { const n = Number(v); return Number.isFinite(n) && n >= min && n <= max ? n : null; };
const txt = (v: unknown, max = 200) => String(v ?? "").trim().slice(0, max);

async function emailMap() {
  const map: Record<string, { email: string; created_at: string; last_sign_in_at: string | null; providers: string[] }> = {};
  for (let page = 1; page <= 10; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) break;
    data.users.forEach((u: any) => (map[u.id] = { email: u.email ?? "", created_at: u.created_at, last_sign_in_at: u.last_sign_in_at ?? null, providers: u.app_metadata?.providers ?? [] }));
    if (data.users.length < 1000) break;
  }
  return map;
}

async function providerStatus() {
  let google = false, apple = false;
  try {
    const r = await fetch(`${env("SUPABASE_URL")}/auth/v1/settings`, { headers: { apikey: env("SUPABASE_ANON_KEY") } });
    const s = await r.json(); google = !!s.external?.google; apple = !!s.external?.apple;
  } catch (_) { /* unbekannt */ }
  return {
    esim: providerConfigured(), esimAccess: accessOn(), esimGo: goOn(), contentEditor: !!env("GITHUB_CONTENT_TOKEN"), lounge: !!env("LOUNGE_API_URL"), fasttrack: !!env("FASTTRACK_API_URL"),
    payment: env("PAYMENT_PROVIDER") || null, testOrders: env("ALLOW_TEST_ORDERS") === "true",
    cmsGithub: !!env("GITHUB_CLIENT_ID") && !!env("GITHUB_CLIENT_SECRET"), google, apple,
    currencies: env("CURRENCIES") || "EUR,USD,GBP,TRY,CHF",
  };
}

/** Preisvorschau: Einkaufspreise (Cache oder Testdaten) mit angewandter Regel */
async function pricingPreview() {
  let raw: any;
  if (providerConfigured()) { const { data } = await db.from("price_cache").select("body").eq("id", "current10").maybeSingle(); raw = data?.body; }
  raw = raw ?? { ...structuredClone(MOCK), source: "mock" };
  const base = raw.currency ?? "EUR";
  const { data: fxRow } = await db.from("price_cache").select("body").eq("id", `fx:${base}`).maybeSingle();
  const toBase = (n: number, cur: string) => { cur = (cur || "EUR").toUpperCase(); if (cur === base) return n; const r = fxRow?.body?.rates?.[cur]; return r ? n / r : null; };
  const [settings, comps] = await Promise.all([loadSettings(db), loadCompetitors(db)]);
  const priced = applyPricing(raw, settings, comps, toBase, true);
  const rows: any[] = [];
  for (const [code, c] of Object.entries<any>(priced.esim?.countries ?? {})) c.plans?.forEach((p: any) => rows.push({ key: `country:${code}`, ...p }));
  for (const [id, c] of Object.entries<any>(priced.esim?.regions ?? {})) c.plans?.forEach((p: any) => rows.push({ key: `region:${id}`, ...p }));
  priced.esim?.global?.plans?.forEach((p: any) => rows.push({ key: "global", ...p }));
  for (const k of ["lounge", "fasttrack"]) if (priced[k]?.from != null) rows.push({ key: k, id: k, price: priced[k].from, cost: priced[k].cost, rule: priced[k].rule });
  return { source: raw.source ?? "live", currency: base, rows };
}

/** Unlimited-Vergleich (nur Panel, ändert nichts im Shop): je Ziel und Laufzeit
 *  eSIM Go (alle Stufen) vs. eSIM Access Day Pass vs. Airalo/Saily – mit dem Preis, den unsere Regel ergäbe.
 *  Anbieterdaten werden 6 h zwischengespeichert (price_cache „diag:unl1“), ?fresh=1 lädt neu. */
const UNL_DAYS = [3, 5, 7, 10, 15, 30];
async function unlimitedCompare(fresh: boolean) {
  const { data: fxRow } = await db.from("price_cache").select("body").eq("id", "fx:EUR").maybeSingle();
  const toEur = (n: number, cur: string) => { cur = (cur || "EUR").toUpperCase(); if (cur === "EUR") return n; const r = fxRow?.body?.rates?.[cur]; return r ? n / r : null; };
  let src: any = null;
  const { data: cached } = await db.from("price_cache").select("body, updated_at").eq("id", "diag:unl1").maybeSingle();
  if (!fresh && cached && Date.now() - new Date(cached.updated_at).getTime() < 6 * 3600e3) src = cached.body;
  const errors: string[] = [];
  if (!src) {
    const [go, ea] = await Promise.all([
      esimGoAllTiers(toEur).catch((e) => { errors.push("eSIM Go: " + String(e.message).slice(0, 160)); return null; }),
      esimAccessDaily(toEur).catch((e) => { errors.push("eSIM Access: " + String(e.message).slice(0, 160)); return null; }),
    ]);
    // eSIM Go flach: [{key, tier, days, cost, hs, fup}]
    const goRows: any[] = [];
    for (const [tier, cat] of Object.entries<any>(go ?? {})) {
      const push = (key: string, list: any[]) => list.forEach((p) => goRows.push({ key, tier, days: p.days, cost: p.price, hs: p.meta?.hs ?? null, fup: p.meta?.fup ?? null }));
      for (const [c, v] of Object.entries<any>(cat.countries ?? {})) push(`country:${c}`, v.plans);
      for (const [r, v] of Object.entries<any>(cat.regions ?? {})) push(`region:${r}`, v.plans);
      push("global", cat.global?.plans ?? []);
    }
    src = { go: goRows, ea: ea ?? [], loaded: new Date().toISOString() };
    if (goRows.length || (ea ?? []).length) await db.from("price_cache").upsert({ id: "diag:unl1", body: src, updated_at: new Date().toISOString() });
  }
  const [settings, comps] = await Promise.all([loadSettings(db), loadCompetitors(db)]);
  const byKey = new Map<string, any[]>();
  comps.filter((c) => Number(c.gb) === 0).forEach((c) => { const l = byKey.get(c.item_key) ?? []; l.push(c); byKey.set(c.item_key, l); });
  // Preis nach unserer Regel für einen Einkauf (gleiche Funktion wie im Shop)
  const ruled = (key: string, cost: number, days: number) => {
    const body = { currency: "EUR", esim: { countries: {}, regions: {}, global: { plans: [] as any[] } } };
    body.esim.global.plans.push({ gb: 0, days, price: cost, unlimited: true });
    const out = applyPricing(body, settings, (byKey.get(key) ?? []).map((c) => ({ ...c, item_key: "global" })), toEur, true);
    const p = out.esim.global.plans[0];
    return { price: p.price, rule: p.rule };
  };
  const keys = new Set<string>([...src.go.map((g: any) => g.key), ...src.ea.map((e: any) => e.key)]);
  const rows: any[] = [];
  for (const key of keys) for (const days of UNL_DAYS) {
    const cands: any[] = [];
    src.go.filter((g: any) => g.key === key && g.days === days).forEach((g: any) => cands.push({ src: `eSIM Go ${g.tier}`, cost: g.cost, hs: g.hs, fup: g.fup }));
    // Day Pass: je Tagesvolumen den günstigsten
    const best = new Map<number, any>();
    src.ea.filter((e: any) => e.key === key).forEach((e: any) => { const o = best.get(e.gbDay); if (!o || e.costDay < o.costDay) best.set(e.gbDay, e); });
    best.forEach((e) => cands.push({ src: "eSIM Access Day Pass", code: e.code, cost: Math.round(e.costDay * days * 100) / 100, hs: e.gbDay, fup: e.fup }));
    if (!cands.length) continue;
    const cl = (byKey.get(key) ?? []).filter((c) => Number(c.days) === days);
    const comp: Record<string, number> = {};
    cl.forEach((c) => { const v = toEur(c.price, c.currency); if (v != null && (comp[c.competitor] == null || v < comp[c.competitor])) comp[c.competitor] = Math.round(v * 100) / 100; });
    const cheapest = Object.values(comp).length ? Math.min(...Object.values(comp)) : null;
    cands.forEach((c) => { Object.assign(c, ruled(key, c.cost, days)); c.ok = cheapest == null ? null : c.price < cheapest; });
    cands.sort((a, b) => a.cost - b.cost);
    rows.push({ key, days, comp, cheapest, cands });
  }
  rows.sort((a, b) => a.key.localeCompare(b.key) || a.days - b.days);
  return { loaded: src.loaded, current: env("ESIMGO_UNLIMITED_TIER") || "essential", errors, eaCount: src.ea.length, goCount: src.go.length, rows };
}

/** Pasaport Para im Panel: Einstellungen, Kennzahlen, letzte Buchungen, Empfehlungen, Suche nach Kunde (E-Mail) */
async function walletAdmin(q: string) {
  const settings = await loadWallet(db);
  const now = new Date().toISOString();
  const { data: rows } = await db.from("wallet_ledger").select("user_id, kind, amount_eur, remaining_eur, status, available_at, expires_at, order_id, note, created_by, created_at").order("created_at", { ascending: false }).limit(2000);
  const L = rows ?? [];
  const act = L.filter((r) => r.status === "active" && Number(r.amount_eur) > 0 && (!r.expires_at || r.expires_at > now));
  const sum = (a: any[], f: (r: any) => number) => Math.round(a.reduce((s, r) => s + f(r), 0) * 100) / 100;
  const stats = {
    available: sum(act.filter((r) => r.available_at <= now), (r) => Number(r.remaining_eur)),
    pending: sum(act.filter((r) => r.available_at > now), (r) => Number(r.remaining_eur)),
    issued30: sum(L.filter((r) => Number(r.amount_eur) > 0 && r.status === "active" && Date.now() - new Date(r.created_at).getTime() < 30 * 864e5), (r) => Number(r.amount_eur)),
    redeemed30: sum(L.filter((r) => r.kind === "redeem" && r.status === "active" && Date.now() - new Date(r.created_at).getTime() < 30 * 864e5), (r) => -Number(r.amount_eur)),
  };
  // E-Mails zu den Nutzer-IDs (über die Bestellungen, sonst Auth)
  const ids = [...new Set(L.slice(0, 300).map((r) => r.user_id))];
  const { data: em } = ids.length ? await db.from("orders").select("user_id, customer_email").in("user_id", ids) : { data: [] };
  const mail: Record<string, string> = {};
  (em ?? []).forEach((x: any) => { if (x.customer_email) mail[x.user_id] = x.customer_email; });
  const { data: refs } = await db.from("referrals").select("referred_id, referrer_id, code, status, created_at, rewarded_at").order("created_at", { ascending: false }).limit(300);
  let customer = null;
  if (q.includes("@")) {
    const u = await findUserByEmail(q);
    if (u) {
      const [{ data: b }, { data: hist }] = await Promise.all([
        db.rpc("wallet_balance", { p_user: u.id }),
        db.from("wallet_ledger").select("kind, amount_eur, remaining_eur, status, available_at, expires_at, order_id, note, created_by, created_at").eq("user_id", u.id).order("created_at", { ascending: false }).limit(100),
      ]);
      customer = { id: u.id, email: u.email, balance: Array.isArray(b) ? b[0] : b, history: hist ?? [] };
    } else customer = { notFound: true };
  }
  return { settings, stats, recent: L.slice(0, 200).map((r) => ({ ...r, email: mail[r.user_id] ?? null })), referrals: (refs ?? []).map((r) => ({ ...r, friend: mail[r.referred_id] ?? null, referrer: mail[r.referrer_id] ?? null })), customer };
}

/** Nutzer per E-Mail finden (Auth, seitenweise) */
async function findUserByEmail(email: string) {
  const e = email.trim().toLowerCase();
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await db.auth.admin.listUsers({ page, perPage: 1000 });
    if (error) throw error;
    const u = (data?.users ?? []).find((x: any) => String(x.email ?? "").toLowerCase() === e);
    if (u) return u;
    if ((data?.users ?? []).length < 1000) return null;
  }
  return null;
}

Deno.serve(async (req) => {
  const headers = cors(req);
  if (req.method === "OPTIONS") return new Response(null, { headers });

  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: auth } = token ? await db.auth.getUser(token) : { data: { user: null } };
  const user = auth?.user;
  if (!user) return json({ error: "unauthorized" }, 401, headers);
  if (!user.email_confirmed_at || !admins().includes((user.email ?? "").toLowerCase())) return json({ error: "forbidden" }, 403, headers);
  // Zwei-Faktor-Anmeldung (Authenticator-App) ist Pflicht. Die Stufe steht im geprüften Token (aal).
  let aal = "aal1";
  try { aal = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/"))).aal ?? "aal1"; } catch (_) { /* aal1 */ }
  const hasFactor = (user.factors ?? []).some((f: any) => f.status === "verified");
  // Standard: Pflicht für alle Admins (abschaltbar nur mit ADMIN_REQUIRE_MFA=false, z. B. für die Ersteinrichtung)
  if ((hasFactor || env("ADMIN_REQUIRE_MFA") !== "false") && aal !== "aal2") return json({ error: hasFactor ? "mfa_required" : "mfa_setup_required" }, 403, headers);
  const audit = (action: string, target: string, details: unknown = null) =>
    db.from("admin_audit").insert({ admin_email: user.email, action, target, details }).then(() => {}, () => {});

  try {
    if (req.method === "GET") {
      const view = new URL(req.url).searchParams.get("view") ?? "overview";
      if (view === "overview") {
        const [{ data: orders }, { count: esimCount }, { count: activeCount }, users, status, { count: openRefunds }, { count: openSupport }, { count: openQuestions }] = await Promise.all([
          db.from("orders").select("id, user_id, customer_email, item_key, title, amount, currency, status, test, created_at").order("created_at", { ascending: false }).limit(2000),
          db.from("esims").select("id", { count: "exact", head: true }),
          db.from("esims").select("id", { count: "exact", head: true }).in("status", ["active", "installed"]),
          emailMap(), providerStatus(),
          db.from("refund_requests").select("id", { count: "exact", head: true }).eq("status", "open"),
          db.from("support_requests").select("id", { count: "exact", head: true }).eq("status", "open"),
          db.from("unanswered_questions").select("id", { count: "exact", head: true }).eq("handled", false),
        ]);
        // Verlauf der letzten 30 Tage (bezahlte Bestellungen, ohne Testbestellungen)
        const days: { day: string; orders: number; revenue: Record<string, number> }[] = [];
        for (let i = 29; i >= 0; i--) days.push({ day: new Date(Date.now() - i * 864e5).toISOString().slice(0, 10), orders: 0, revenue: {} });
        (orders ?? []).forEach((o: any) => {
          if (o.test || !["paid", "fulfilled"].includes(o.status)) return;
          const d = days.find((x) => x.day === String(o.created_at).slice(0, 10));
          if (d) { d.orders++; d.revenue[o.currency] = Math.round(((d.revenue[o.currency] ?? 0) + Number(o.amount)) * 100) / 100; }
        });
        const revenue: Record<string, number> = {};
        const last30 = Date.now() - 30 * 864e5;
        let orders30 = 0;
        (orders ?? []).forEach((o: any) => {
          if (["paid", "fulfilled"].includes(o.status) && !o.test) revenue[o.currency] = Math.round(((revenue[o.currency] ?? 0) + Number(o.amount)) * 100) / 100;
          if (new Date(o.created_at).getTime() > last30) orders30++;
        });
        const byStatus = ORDER_ST.reduce((a: any, s) => ((a[s] = (orders ?? []).filter((o: any) => o.status === s).length), a), {});
        // Kennzahlen in EUR (EZB-Kurs aus dem Zwischenspeicher): heute, Woche, Monat + Vorzeitraum, Verlauf 90 Tage
        const { data: fxRow } = await db.from("price_cache").select("body").eq("id", "fx:EUR").maybeSingle();
        const toEur = (n: number, c: string) => { c = String(c || "EUR").toUpperCase(); if (c === "EUR") return n; const r = fxRow?.body?.rates?.[c]; return r ? n / r : 0; };
        const paid = (orders ?? []).filter((o: any) => !o.test && ["paid", "fulfilled"].includes(o.status));
        const startOf = (d: Date) => { const x = new Date(d); x.setUTCHours(0, 0, 0, 0); return x.getTime(); };
        const now = new Date(), today = startOf(now), dayMs = 864e5;
        const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1), prevMonthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1);
        const sumRange = (from: number, to: number) => {
          const list = paid.filter((o: any) => { const t = new Date(o.created_at).getTime(); return t >= from && t < to; });
          const rev = list.reduce((a: number, o: any) => a + toEur(Number(o.amount), o.currency), 0);
          return { revenue: Math.round(rev * 100) / 100, orders: list.length };
        };
        const elapsedMonth = now.getTime() - monthStart; // Vormonat bis zum gleichen Tag vergleichen
        const kpi = {
          today: sumRange(today, today + dayMs), yesterday: sumRange(today - dayMs, today),
          week: sumRange(today - 6 * dayMs, today + dayMs), prevWeek: sumRange(today - 13 * dayMs, today - 6 * dayMs),
          month: sumRange(monthStart, now.getTime() + 1), prevMonth: sumRange(prevMonthStart, prevMonthStart + elapsedMonth),
          total: sumRange(0, now.getTime() + 1),
        };
        const series: { day: string; revenue: number; orders: number }[] = [];
        for (let i = 89; i >= 0; i--) { const s = today - i * dayMs; const r = sumRange(s, s + dayMs); series.push({ day: new Date(s).toISOString().slice(0, 10), ...r }); }
        // Top-Ziele der letzten 30 Tage
        const top: Record<string, { orders: number; revenue: number }> = {};
        paid.filter((o: any) => new Date(o.created_at).getTime() >= today - 29 * dayMs).forEach((o: any) => {
          const k = String(o.item_key || "?"); top[k] ??= { orders: 0, revenue: 0 }; top[k].orders++; top[k].revenue = Math.round((top[k].revenue + toEur(Number(o.amount), o.currency)) * 100) / 100;
        });
        const topItems = Object.entries(top).sort((a, b) => b[1].revenue - a[1].revenue).slice(0, 6).map(([key, v]) => ({ key, ...v }));
        return json({
          revenue, orders30, byStatus, customers: Object.keys(users).length, esims: esimCount ?? 0, esimsActive: activeCount ?? 0,
          recent: (orders ?? []).slice(0, 8).map((o: any) => ({ ...o, email: users[o.user_id]?.email ?? o.customer_email ?? "" })), status,
          days, openRefunds: openRefunds ?? 0, openSupport: openSupport ?? 0, openQuestions: openQuestions ?? 0,
          mfa: { hasFactor, aal }, kpi, series, topItems,
          newCustomers30: Object.values(users).filter((u) => new Date(u.created_at).getTime() >= today - 29 * dayMs).length,
        }, 200, headers);
      }
      if (view === "visitors") {
        // Besucherstatistik (Tabelle analytics_events/analytics_live, Funktion „stats“)
        const days = Math.min(365, Math.max(7, Number(new URL(req.url).searchParams.get("days")) || 30));
        const { data, error } = await db.rpc("analytics_summary", { p_days: days, p_tz: "Europe/Berlin" });
        if (error) throw error;
        return json({ ...(data ?? {}), days }, 200, headers);
      }
      if (view === "orders") {
        const st = new URL(req.url).searchParams.get("status");
        let q = db.from("orders").select("*").order("created_at", { ascending: false }).limit(500);
        if (st && ORDER_ST.includes(st)) q = q.eq("status", st);
        const [{ data }, users] = await Promise.all([q, emailMap()]);
        return json({ orders: (data ?? []).map((o: any) => ({ ...o, email: users[o.user_id]?.email ?? o.customer_email ?? "" })) }, 200, headers);
      }
      if (view === "payments") {
        const { data } = await db.from("orders").select("id, customer_email, item_key, title, amount, currency, status, payment_provider, payment_ref, paid_at, refunded_amount, test, created_at")
          .in("status", ["paid", "fulfilled", "refunded"]).order("created_at", { ascending: false }).limit(1000);
        const sum = (st: string[], f: (o: any) => number) => (data ?? []).filter((o: any) => !o.test && st.includes(o.status)).reduce((a: any, o: any) => ((a[o.currency] = Math.round(((a[o.currency] ?? 0) + f(o)) * 100) / 100), a), {});
        return json({ payments: data ?? [], gross: sum(["paid", "fulfilled", "refunded"], (o) => Number(o.amount)), refunded: sum(["refunded"], (o) => Number(o.refunded_amount || o.amount)) }, 200, headers);
      }
      if (view === "refunds") {
        const { data } = await db.from("refund_requests").select("*, orders(item_key, title, amount, currency, status, created_at)").order("created_at", { ascending: false }).limit(500);
        return json({ refunds: data ?? [] }, 200, headers);
      }
      if (view === "support") {
        const { data } = await db.from("support_requests").select("*").order("created_at", { ascending: false }).limit(500);
        return json({ tickets: data ?? [] }, 200, headers);
      }
      if (view === "questions") {
        const { data } = await db.from("unanswered_questions").select("*").order("created_at", { ascending: false }).limit(500);
        return json({ questions: data ?? [] }, 200, headers);
      }
      if (view === "newsletter") {
        const data = await loadAllRows(db, "newsletter_subscribers");
        const since = Date.now() - 30 * 864e5;
        const active = data.filter((s: any) => !s.unsubscribed_at);
        const byLang = active.reduce((a: any, s: any) => ((a[s.lang || "?"] = (a[s.lang || "?"] ?? 0) + 1), a), {});
        return json({ subscribers: data.sort((a: any, b: any) => String(b.created_at).localeCompare(String(a.created_at))), total: data.length, active: active.length, new30: active.filter((s: any) => new Date(s.created_at).getTime() >= since).length, byLang }, 200, headers);
      }
      if (view === "discounts") {
        const { data } = await db.from("discount_codes").select("*").order("created_at", { ascending: false }).limit(500);
        const { data: used } = await db.from("orders").select("coupon, discount, currency, status").not("coupon", "is", null).limit(5000);
        return json({ codes: data ?? [], usage: used ?? [] }, 200, headers);
      }
      if (view === "popup") {
        const { data: codes } = await db.from("discount_codes").select("id, code, kind, value, min_amount, active, starts_at, ends_at, max_uses, used_count, note").order("created_at", { ascending: false }).limit(200);
        const { count: subs } = await db.from("newsletter_subscribers").select("email", { count: "exact", head: true }).is("unsubscribed_at", null);
        return json({ settings: await loadPopup(db), live: await publicPopup(db), codes: codes ?? [], subscribers: subs ?? 0 }, 200, headers);
      }
      if (view === "audit") {
        const { data } = await db.from("admin_audit").select("*").order("created_at", { ascending: false }).limit(300);
        return json({ audit: data ?? [] }, 200, headers);
      }
      if (view === "customers") {
        const [users, { data: profiles }, { data: orders }] = await Promise.all([
          emailMap(), db.from("profiles").select("id, full_name, language, currency, marketing"), db.from("orders").select("user_id, amount, currency, status, test"),
        ]);
        const prof = Object.fromEntries((profiles ?? []).map((p: any) => [p.id, p]));
        const list = Object.entries(users).map(([id, u]) => {
          const mine = (orders ?? []).filter((o: any) => o.user_id === id);
          return { id, ...u, ...(prof[id] ?? {}), orders: mine.length, paid: mine.filter((o: any) => ["paid", "fulfilled"].includes(o.status) && !o.test).length };
        }).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
        return json({ customers: list }, 200, headers);
      }
      if (view === "esims") {
        const [{ data }, users] = await Promise.all([db.from("esims").select("id, user_id, country, plan_name, iccid, status, data_total_mb, data_used_mb, validity_days, activated_at, expires_at, test, created_at").order("created_at", { ascending: false }).limit(500), emailMap()]);
        return json({ esims: (data ?? []).map((e: any) => ({ ...e, email: users[e.user_id]?.email ?? "" })) }, 200, headers);
      }
      if (view === "wallet") return json(await walletAdmin(new URL(req.url).searchParams.get("q") || ""), 200, headers);
      if (view === "unlimited") return json(await unlimitedCompare(new URL(req.url).searchParams.get("fresh") === "1"), 200, headers);
      if (view === "pricing") {
        const [settings, { data: comps }, preview] = await Promise.all([
          loadSettings(db), loadAllRows(db, "competitor_prices").then((data) => ({ data: data.sort((a: any, b: any) => String(a.item_key).localeCompare(String(b.item_key))) })), pricingPreview(),
        ]);
        const topup = await loadTopup(db);
        return json({ settings, defaults: DEFAULTS, competitors: comps ?? [], preview, topup }, 200, headers);
      }
      if (view === "airport") {
        // Lounge & Fast Track: Buchungen, Partner, Preisliste (mit Einkauf – nur fürs Panel), Einstellungen
        const [{ data: bookings }, { data: partners }, list, { data: orders }] = await Promise.all([
          db.from("airport_bookings").select("*").order("created_at", { ascending: false }).limit(300),
          db.from("airport_partners").select("*").order("created_at"),
          offerList(db, "EUR", { withCost: true }),
          db.from("orders").select("id, status, amount, currency").in("product", ["lounge", "fasttrack"]).order("created_at", { ascending: false }).limit(500),
        ]);
        const { data: allOffers } = await db.from("airport_offers").select("*").order("airport").order("product");
        const priced = Object.fromEntries(list.offers.map((o: any) => [o.id, o.price_eur]));
        const ord = Object.fromEntries((orders ?? []).map((o: any) => [o.id, o]));
        const pname = Object.fromEntries((partners ?? []).map((p: any) => [p.id, p.name]));
        const aSet = await loadAirportSettings(db);
        const rows = await Promise.all((bookings ?? []).map(async (x: any) => ({
          ...x, token: undefined, has_link: !!x.token, partner_name: pname[x.partner_id] ?? null, order: ord[x.order_id] ?? null, order_no: orderNo(x), due_at: new Date(dueTs(x, aSet)).toISOString(),
          files: (await signedFiles(db, x.files, 3600)).map((f: any, i: number) => ({ ...f, path: x.files[i].path })),
        })));
        return json({
          bookings: rows, partners: partners ?? [], offers: (allOffers ?? []).map((o: any) => ({ ...o, price_eur: priced[o.id] ?? null })),
          settings: await loadAirportSettings(db), defaults: AIRPORT_DEFAULTS,
          channels: { mail: mailOn(), whatsapp: whatsappOn(), admin: (env("ADMIN_EMAILS") || env("ADMIN_MAIL")) ? true : false },
        }, 200, headers);
      }
      return json({ error: "unknown_view" }, 400, headers);
    }

    if (req.method !== "POST") return json({ error: "method" }, 405, headers);
    const b = await req.json().catch(() => ({}));
    // Preisregel/Wettbewerb/Lounge-Preise geändert → fertige Preislisten der Seite neu rechnen lassen (prices „pub1:*“)
    if (["pricing_settings", "competitor_save", "competitor_delete", "competitor_import", "airport_settings", "airport_offer_save", "airport_offer_delete"].includes(b.action)) {
      const bust = () => db.from("price_cache").delete().like("id", "pub1:%");
      await bust();
      // deno-lint-ignore no-explicit-any
      const er = (globalThis as any).EdgeRuntime; if (er?.waitUntil) er.waitUntil(new Promise((ok) => setTimeout(ok, 2500)).then(bust));
    }
    const now = new Date().toISOString();

    /* ---------- Lounge & Fast Track ---------- */
    if (String(b.action || "").startsWith("airport_")) {
      const id = txt(b.id, 60);
      const who = `admin:${user.email}`;
      const fail = (e: string, st = 400) => json({ error: e }, st, headers);
      const addLog = async (what: string, patch: Record<string, unknown> = {}) => {
        const { data } = await db.from("airport_bookings").select("log").eq("id", id).single();
        await db.from("airport_bookings").update({ ...patch, log: [...(data?.log ?? []), logItem(who, what)].slice(-100), updated_at: now }).eq("id", id);
      };
      if (b.action === "airport_settings") {
        const value = cleanAirportSettings(b.settings ?? {});
        await db.from("site_settings").upsert({ key: "airport", value, updated_at: now });
        await audit("airport_settings", "airport", value);
        return json({ ok: true, settings: value }, 200, headers);
      }
      if (b.action === "airport_partner_save") {
        const row: any = { name: txt(b.name, 120), email: txt(b.email, 200).toLowerCase() || null, whatsapp: waNumber(b.whatsapp).slice(0, 20) || null, language: ["tr", "de", "en"].includes(b.language) ? b.language : "tr", active: b.active !== false && b.active !== "0", notes: txt(b.notes, 2000) || null };
        if (!row.name || (!row.email && !row.whatsapp)) return fail("invalid");
        if (row.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(row.email)) return fail("invalid");
        const q = id ? db.from("airport_partners").update(row).eq("id", id) : db.from("airport_partners").insert(row);
        const { error } = await q; if (error) throw error;
        await audit("airport_partner_save", id || row.name, { email: row.email, whatsapp: row.whatsapp });
        return json({ ok: true }, 200, headers);
      }
      // Partner-Login: Einladung per E-Mail (Supabase Auth) – Partner legt sein Passwort selbst fest
      if (b.action === "airport_partner_invite") {
        const { data: p } = await db.from("airport_partners").select("*").eq("id", id).maybeSingle();
        if (!p?.email) return fail("no_email");
        const redirectTo = `${siteUrl()}partner.html`;
        let userId: string | null = null, how = "invited";
        const inv = await db.auth.admin.inviteUserByEmail(p.email, { redirectTo, data: { role: "partner" } });
        if (inv.error) {
          // E-Mail schon registriert → vorhandenes Konto verknüpfen, Partner nutzt „Şifremi unuttum“
          for (let page = 1; page <= 10 && !userId; page++) {
            const { data: l } = await db.auth.admin.listUsers({ page, perPage: 200 });
            const u = (l?.users ?? []).find((x: any) => (x.email ?? "").toLowerCase() === p.email.toLowerCase());
            if (u) userId = u.id;
            if ((l?.users ?? []).length < 200) break;
          }
          if (!userId) return fail("invite_failed");
          how = "linked";
          await db.auth.resetPasswordForEmail(p.email, { redirectTo });
        } else userId = inv.data.user?.id ?? null;
        await db.from("airport_partners").update({ user_id: userId, invited_at: new Date().toISOString() }).eq("id", id);
        await audit("airport_partner_invite", id, { email: p.email, how });
        return json({ ok: true, how }, 200, headers);
      }
      // Frist einer Buchung von Hand ändern (leer = wieder automatisch: Flugzeit − Teslim süresi)
      if (b.action === "airport_due") {
        const { data: bk } = await db.from("airport_bookings").select("id, status, log").eq("id", id).maybeSingle();
        if (!bk) return fail("not_found");
        const due = b.due ? new Date(String(b.due)) : null;
        if (due && Number.isNaN(due.getTime())) return fail("invalid");
        const patch: any = { due_manual: !!due, urgent_at: null, alerted_at: null, updated_at: new Date().toISOString() };
        if (due) patch.due_at = due.toISOString();
        // Verpasste Buchung mit neuer Frist in der Zukunft wieder öffnen
        if (bk.status === "failed" && due && due.getTime() > Date.now()) patch.status = "sent";
        patch.log = [...(bk.log ?? []), logItem("panel", due ? `Frist geändert: ${patch.due_at}` : "Frist wieder automatisch")].slice(-100);
        const { error } = await db.from("airport_bookings").update(patch).eq("id", id); if (error) throw error;
        await audit("airport_due", id, { due: patch.due_at ?? null });
        return json({ ok: true }, 200, headers);
      }
      if (b.action === "airport_partner_unlink") {
        await db.from("airport_partners").update({ user_id: null, invited_at: null }).eq("id", id);
        await db.from("partner_push").delete().eq("partner_id", id);
        await audit("airport_partner_unlink", id); return json({ ok: true }, 200, headers);
      }
      if (b.action === "airport_partner_delete") {
        const { error } = await db.from("airport_partners").delete().eq("id", id); if (error) throw error;
        await audit("airport_partner_delete", id); return json({ ok: true }, 200, headers);
      }
      if (b.action === "airport_offer_save") {
        const cost = num(String(b.cost ?? "").replace(",", "."), 0.01, 100000);
        const row: any = {
          partner_id: txt(b.partner_id, 60) || null, product: b.product === "fasttrack" ? "fasttrack" : "lounge", airport: txt(b.airport, 3).toUpperCase(),
          airport_name: txt(b.airport_name, 120) || null, terminal: txt(b.terminal, 60) || null, title: txt(b.title, 160), details: txt(b.details, 1000) || null,
          cost, cost_currency: txt(b.cost_currency || "EUR", 3).toUpperCase(), max_persons: Math.round(num(b.max_persons, 1, 20) ?? 8), lead_hours: Math.round(num(b.lead_hours, 0, 720) ?? 24),
          active: b.active !== false && b.active !== "0", updated_at: now,
        };
        if (!/^[A-Z]{3}$/.test(row.airport) || !row.title || !cost || !/^[A-Z]{3}$/.test(row.cost_currency)) return fail("invalid");
        const q = id ? db.from("airport_offers").update(row).eq("id", id) : db.from("airport_offers").insert(row);
        const { error } = await q; if (error) throw error;
        await audit("airport_offer_save", id || `${row.airport} ${row.title}`, { cost: row.cost, currency: row.cost_currency });
        return json({ ok: true }, 200, headers);
      }
      if (b.action === "airport_offer_delete") {
        const { error } = await db.from("airport_offers").delete().eq("id", id); if (error) throw error;
        await audit("airport_offer_delete", id); return json({ ok: true }, 200, headers);
      }
      if (b.action === "airport_test") {
        // Testbuchung ohne Bestellung, um den Ablauf mit dem Partner auszuprobieren (Partner sieht „TEST“)
        const { data: offer } = await db.from("airport_offers").select("*").eq("id", txt(b.offer_id, 60)).maybeSingle();
        if (!offer) return fail("no_offer");
        const d = new Date(Date.now() + 3 * 864e5).toISOString().slice(0, 10);
        const { data: nb, error } = await db.from("airport_bookings").insert({
          offer_id: offer.id, partner_id: offer.partner_id, product: offer.product, airport: offer.airport, title: offer.title, travel_date: d, travel_time: "14:30",
          flight: "TK0000", persons: 1, names: ["TEST TEST"], customer_email: user.email, customer_note: "TEST", test: true, cost: offer.cost, cost_currency: offer.cost_currency,
          log: [logItem(who, "Testbuchung angelegt")],
        }).select("id").single();
        if (error) throw error;
        await audit("airport_test", nb.id);
        return json({ ok: true, id: nb.id }, 200, headers);
      }
      const { data: bk } = await db.from("airport_bookings").select("*").eq("id", id).maybeSingle();
      if (!bk) return fail("not_found", 404);
      if (b.action === "airport_send") {
        try {
          const r = await dispatch(db, id, who, !!b.reminder);
          await audit("airport_send", id, { channels: r.channels, reminder: !!b.reminder });
          return json({ ok: true, ...r }, 200, headers);
        } catch (err) { const m = (err as Error).message; return fail(["no_partner", "closed"].includes(m) ? m : "server", m === "closed" ? 409 : 400); }
      }
      if (b.action === "airport_link") {
        // Link zum Partner-Portal erneut anzeigen (z. B. um ihn selbst per WhatsApp zu schicken)
        if (!bk.token) return fail("no_link");
        const { data: partner } = bk.partner_id ? await db.from("airport_partners").select("*").eq("id", bk.partner_id).maybeSingle() : { data: null };
        const link = portalLink(bk.token);
        const msg = partnerMessage(bk, partner?.language || "tr", link);
        return json({ link, wa: partner?.whatsapp ? waLink(partner.whatsapp, msg.text) : null, text: msg.text }, 200, headers);
      }
      if (b.action === "airport_status") {
        const ST = ["new", "sent", "accepted", "delivered", "declined", "failed", "cancelled"];
        if (!ST.includes(b.status)) return fail("status");
        if (b.status === "delivered") return fail("use_deliver");
        await addLog(`Status → ${b.status}`, { status: b.status });
        await audit("airport_status", id, { status: b.status });
        return json({ ok: true }, 200, headers);
      }
      if (b.action === "airport_partner") {
        await addLog("Partner geändert", { partner_id: txt(b.partner_id, 60) || null });
        return json({ ok: true }, 200, headers);
      }
      if (b.action === "airport_note") {
        await db.from("airport_bookings").update({ admin_note: txt(b.note, 2000) || null, updated_at: now }).eq("id", id);
        return json({ ok: true }, 200, headers);
      }
      if (b.action === "airport_upload") {
        // Voucher selbst hochladen (z. B. wenn der Partner ihn per WhatsApp geschickt hat)
        const raw = String(b.data ?? "").replace(/^data:[^,]*,/, "");
        if (raw.length > 12 * 1024 * 1024) return fail("too_big");
        let bytes: Uint8Array;
        try { bytes = Uint8Array.from(atob(raw), (c) => c.charCodeAt(0)); } catch (_) { return fail("file"); }
        try { await storeFile(db, id, bytes, txt(b.type, 40), txt(b.name, 80), who); }
        catch (err) { const m = (err as Error).message; return fail(["type", "too_big", "too_many", "closed"].includes(m) ? m : "upload"); }
        await audit("airport_upload", id);
        return json({ ok: true }, 200, headers);
      }
      if (b.action === "airport_file_remove") {
        await removeFile(db, id, txt(b.path, 300), who);
        return json({ ok: true }, 200, headers);
      }
      if (b.action === "airport_deliver") {
        try { const r = await deliver(db, id, who); await audit("airport_deliver", id); return json({ ok: true, ...r }, 200, headers); }
        catch (err) { return fail((err as Error).message === "no_file" ? "no_file" : "server"); }
      }
      return fail("unknown_action");
    }

    if (b.action === "topup_settings") {
      const value = cleanTopup(b.settings);
      const { error } = await db.from("site_settings").upsert({ key: "topup", value, updated_at: now });
      if (error) throw error;
      await audit("topup_settings", "topup", value);
      return json({ ok: true, settings: value }, 200, headers);
    }
    if (b.action === "wallet_settings") {
      const value = cleanWallet(b.settings);
      const { error } = await db.from("site_settings").upsert({ key: "wallet", value, updated_at: now });
      if (error) throw error;
      await audit("wallet_settings", "wallet", value);
      return json({ ok: true, settings: value }, 200, headers);
    }
    if (b.action === "wallet_adjust") {
      // Manuelle Gutschrift (+) oder Abzug (−) in EUR, z. B. Kulanz oder Korrektur – sofort nutzbar, Gültigkeit wie eingestellt
      const amt = Math.round(Number(b.amount) * 100) / 100;
      if (!Number.isFinite(amt) || amt === 0 || Math.abs(amt) > 500) return json({ error: "amount" }, 400, headers);
      const u = await findUserByEmail(txt(b.email, 200));
      if (!u) return json({ error: "user_not_found" }, 404, headers);
      const s = await loadWallet(db);
      if (amt > 0) {
        const { error } = await db.from("wallet_ledger").insert({ user_id: u.id, kind: "adjust", amount_eur: amt, remaining_eur: amt, available_at: now, expires_at: new Date(Date.now() + s.validity_days * 864e5).toISOString(), note: txt(b.note, 300) || null, created_by: user.email });
        if (error) throw error;
      } else {
        const { data: used } = await db.rpc("wallet_redeem", { p_user: u.id, p_max: -amt, p_order: null });
        if (!(Number(used) > 0)) return json({ error: "no_balance" }, 409, headers);
        await db.from("wallet_ledger").update({ kind: "adjust", note: txt(b.note, 300) || null, created_by: user.email }).eq("user_id", u.id).eq("kind", "redeem").is("order_id", null).is("note", null).gte("created_at", new Date(Date.now() - 60000).toISOString());
      }
      await audit("wallet_adjust", u.id, { amount: amt, note: txt(b.note, 300) });
      return json({ ok: true }, 200, headers);
    }
    if (b.action === "order_status") {
      if (!ORDER_ST.includes(b.status)) return json({ error: "status" }, 400, headers);
      const { error } = await db.from("orders").update({ status: b.status, updated_at: now }).eq("id", txt(b.id, 60));
      if (error) throw error;
      await audit("order_status", txt(b.id, 60), { status: b.status });
      // Lounge/Fast Track: bezahlt → Buchung automatisch an den Partner (wenn eingeschaltet)
      if (b.status === "paid") await dispatchForOrder(db, txt(b.id, 60), `admin:${user.email}`);
      // Pasaport Para: bezahlt/geliefert → Cashback (+ Empfehlungsprämie); erstattet/storniert → zurücknehmen
      if (["paid", "fulfilled"].includes(b.status)) await onOrderPaid(db, txt(b.id, 60)).catch((e) => console.error(e));
      if (["refunded", "cancelled"].includes(b.status)) await onOrderRefunded(db, txt(b.id, 60)).catch((e) => console.error(e));
      return json({ ok: true }, 200, headers);
    }
    if (b.action === "esim_status") {
      if (!ESIM_ST.includes(b.status)) return json({ error: "status" }, 400, headers);
      const { error } = await db.from("esims").update({ status: b.status }).eq("id", txt(b.id, 60));
      if (error) throw error;
      await audit("esim_status", txt(b.id, 60), { status: b.status });
      return json({ ok: true }, 200, headers);
    }
    if (b.action === "popup_save") {
      const value = cleanPopup(b.settings);
      const { error } = await db.from("site_settings").upsert({ key: "popup", value, updated_at: new Date().toISOString() });
      if (error) throw error;
      await audit("popup_save", "popup", value);
      return json({ ok: true, live: await publicPopup(db) }, 200, headers);
    }
    if (b.action === "esim_simulate") {
      // Nur Test-eSIMs: als „aktiv“ mit Verbrauch und Laufzeit darstellen, damit man den Kundenbereich vorführen kann.
      // Echte eSIMs werden nie verändert (deren Werte kommen vom Anbieter).
      const id = txt(b.id, 60);
      const { data: e } = await db.from("esims").select("id, test, data_total_mb, validity_days, unlimited").eq("id", id).maybeSingle();
      if (!e) return json({ error: "not_found" }, 404, headers);
      if (!e.test) return json({ error: "only_test" }, 409, headers);
      const days = Number(e.validity_days) || 30, now = Date.now();
      const usedShare = Math.min(0.9, Math.max(0, Number(b.used ?? 0.35)));
      const total = e.unlimited ? null : Number(e.data_total_mb) || 5120;
      const patch = {
        status: "active", activated_at: new Date(now - Math.round(days * 0.3) * 864e5).toISOString(),
        expires_at: new Date(now + Math.round(days * 0.7) * 864e5).toISOString(),
        data_total_mb: total, data_used_mb: total ? Math.round(total * usedShare) : 2350, usage_checked_at: new Date().toISOString(),
      };
      const { error } = await db.from("esims").update(patch).eq("id", id);
      if (error) throw error;
      await audit("esim_simulate", id, patch);
      return json({ ok: true }, 200, headers);
    }
    if (b.action === "refund_decide") {
      // Genehmigen: Bestellung „erstattet“, eSIMs gesperrt. Die Geldrückzahlung selbst läuft beim Zahlungsanbieter.
      const decision = b.decision === "approve" ? "approved" : b.decision === "reject" ? "rejected" : null;
      if (!decision) return json({ error: "invalid" }, 400, headers);
      const { data: rr } = await db.from("refund_requests").select("id, order_id, status").eq("id", txt(b.id, 60)).maybeSingle();
      if (!rr || rr.status !== "open") return json({ error: "not_open" }, 409, headers);
      await db.from("refund_requests").update({ status: decision, admin_note: txt(b.note, 1000) || null, decided_by: user.email, decided_at: now }).eq("id", rr.id);
      const providerCancel: string[] = [];
      if (decision === "approved") {
        const { data: o } = await db.from("orders").select("amount, payment_provider, payment_ref, test").eq("id", rr.order_id).maybeSingle();
        // Stripe: Geld automatisch zurück (nur der bezahlte Betrag; Pasaport Para kommt über onOrderRefunded zurück)
        let moneyBack = "manual";
        if (o?.payment_provider === "stripe" && o.payment_ref && Number(o.amount) > 0 && stripeOn()) {
          try { await stripeRefund(o.payment_ref, Number(o.amount), rr.order_id); moneyBack = "stripe"; }
          catch (err) { console.error(err); await db.from("refund_requests").update({ status: "open", decided_by: null, decided_at: null }).eq("id", rr.id); return json({ error: "refund_failed", message: (err as Error).message }, 502, headers); }
        }
        providerCancel.push("money:" + moneyBack);
        await db.from("orders").update({ status: "refunded", refunded_amount: o?.amount ?? 0, updated_at: now }).eq("id", rr.order_id);
        // Unbenutzte eSIM beim Anbieter stornieren (eSIM Access erstattet den Einkauf aufs Guthaben)
        const { data: es } = await db.from("esims").select("id, provider_ref, test").eq("order_id", rr.order_id);
        for (const e of es ?? []) {
          if (e.test || !e.provider_ref) continue;
          const ok = await cancel(e.provider_ref).catch((err) => { console.error(err); return false; });
          providerCancel.push(ok ? "ok" : "manual");
        }
        await db.from("esims").update({ status: "cancelled" }).eq("order_id", rr.order_id);
        await onOrderRefunded(db, rr.order_id).catch((e) => console.error(e));
      }
      await audit("refund_" + decision, rr.order_id, { note: txt(b.note, 300), providerCancel });
      return json({ ok: true, providerCancel }, 200, headers);
    }
    if (b.action === "order_fulfill") {
      // eSIM für eine BEZAHLTE Bestellung ausstellen (z. B. nach manueller Zahlungsprüfung). Nie doppelt.
      const { data: o } = await db.from("orders").select("id, status, test").eq("id", txt(b.id, 60)).maybeSingle();
      if (!o) return json({ error: "not_found" }, 404, headers);
      if (o.status !== "paid") return json({ error: "not_paid" }, 409, headers);
      try {
        const r = await fulfillOrder(db, o.id, { test: o.test });
        await audit("order_fulfill", o.id, { already: r.already, provider: r.esim?.provider ?? null, status: r.esim?.status ?? null });
        await onOrderPaid(db, o.id).catch((e) => console.error(e));
        return json({ ok: true, already: r.already, esimStatus: r.esim?.status ?? null }, 200, headers);
      } catch (err) {
        console.error(err);
        await audit("order_fulfill_failed", o.id, { message: String((err as Error).message).slice(0, 300) });
        return json({ error: "provider", message: String((err as Error).message).slice(0, 300) }, 502, headers);
      }
    }
    if (b.action === "support_update") {
      const st = ["open", "answered", "closed"].includes(b.status) ? b.status : null;
      if (!st) return json({ error: "invalid" }, 400, headers);
      const { error } = await db.from("support_requests").update({ status: st, admin_note: txt(b.note, 2000) || null, updated_at: now }).eq("id", txt(b.id, 60));
      if (error) throw error;
      await audit("support_" + st, txt(b.id, 60));
      return json({ ok: true }, 200, headers);
    }
    if (b.action === "question_handled") {
      const { error } = await db.from("unanswered_questions").update({ handled: true }).eq("id", Number(b.id));
      if (error) throw error;
      await audit("question_handled", String(b.id));
      return json({ ok: true }, 200, headers);
    }
    if (b.action === "pricing_settings") {
      const patch = {
        markup_factor: num(b.markup_factor, 1, 20), undercut_eur: num(b.undercut_eur, 0, 100), min_price_eur: num(b.min_price_eur, 0, 1000),
        min_margin_pct: num(b.min_margin_pct, 0, 500), round_99: !!b.round_99, updated_at: now,
      };
      if (Object.values(patch).some((v) => v === null)) return json({ error: "invalid" }, 400, headers);
      const { error } = await db.from("pricing_settings").upsert({ id: 1, ...patch });
      if (error) throw error;
      await audit("pricing_settings", "1", patch);
      return json({ ok: true }, 200, headers);
    }
    const compRow = (c: any) => {
      const row = {
        item_key: txt(c.item_key, 60).toLowerCase(), gb: c.gb === "" || c.gb == null ? null : num(c.gb, 0, 10000),
        days: c.days === "" || c.days == null ? null : num(c.days, 0, 3650), price: num(c.price, 0.01, 100000),
        currency: txt(c.currency || "EUR", 3).toUpperCase(), competitor: txt(c.competitor, 80), url: txt(c.url, 300) || null,
        active: c.active !== false, checked_at: now,
      };
      const ok = /^(country:[a-z]{2}|region:[a-z0-9-]+|global|lounge|fasttrack|vignette)$/.test(row.item_key) && row.price && row.competitor && /^[A-Z]{3}$/.test(row.currency);
      return ok ? row : null;
    };
    if (b.action === "competitor_save") {
      const row = compRow(b);
      if (!row) return json({ error: "invalid" }, 400, headers);
      const q = b.id ? db.from("competitor_prices").update(row).eq("id", Number(b.id)) : db.from("competitor_prices").insert(row);
      const { error } = await q;
      if (error) throw error;
      await audit("competitor_save", row.item_key, row);
      return json({ ok: true }, 200, headers);
    }
    if (b.action === "competitor_delete") {
      const { error } = await db.from("competitor_prices").delete().eq("id", Number(b.id));
      if (error) throw error;
      await audit("competitor_delete", String(b.id));
      return json({ ok: true }, 200, headers);
    }
    if (b.action === "competitor_import") {
      const rows = (Array.isArray(b.rows) ? b.rows : []).slice(0, 2000).map(compRow);
      const good = rows.filter(Boolean);
      if (good.length) { const { error } = await db.from("competitor_prices").insert(good); if (error) throw error; await audit("competitor_import", String(good.length)); }
      return json({ ok: true, imported: good.length, skipped: rows.length - good.length }, 200, headers);
    }

    /* ---------- Bülten ---------- */
    if (b.action === "newsletter_unsub" || b.action === "newsletter_resub") {
      const { error } = await db.from("newsletter_subscribers").update({ unsubscribed_at: b.action === "newsletter_unsub" ? now : null }).eq("id", Number(b.id));
      if (error) throw error;
      await audit(b.action, String(b.id));
      return json({ ok: true }, 200, headers);
    }
    if (b.action === "newsletter_delete") {
      // Endgültig löschen (z. B. auf Wunsch nach KVKK/DSGVO)
      const { error } = await db.from("newsletter_subscribers").delete().eq("id", Number(b.id));
      if (error) throw error;
      await audit("newsletter_delete", String(b.id));
      return json({ ok: true }, 200, headers);
    }
    if (b.action === "newsletter_add") {
      const email = txt(b.email, 254).toLowerCase();
      if (!/^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,24}$/i.test(email)) return json({ error: "invalid" }, 400, headers);
      const { error } = await db.from("newsletter_subscribers").upsert({ email, lang: txt(b.lang, 5) || null, source: "panel", consent_text: txt(b.consent, 300) || "Panel üzerinden eklendi", unsubscribed_at: null }, { onConflict: "email" });
      if (error) throw error;
      await audit("newsletter_add", email);
      return json({ ok: true }, 200, headers);
    }

    /* ---------- İndirim kodları ---------- */
    if (b.action === "discount_save") {
      const row: any = {
        code: txt(b.code, 32).toUpperCase().replace(/[^A-Z0-9_-]/g, ""), kind: b.kind === "fixed" ? "fixed" : "percent",
        value: num(b.value, 0.01, 100000), min_amount: num(b.min_amount ?? 0, 0, 100000) ?? 0,
        starts_at: b.starts_at ? new Date(b.starts_at).toISOString() : null, ends_at: b.ends_at ? new Date(b.ends_at).toISOString() : null,
        max_uses: b.max_uses === "" || b.max_uses == null ? null : num(b.max_uses, 1, 1e7), active: b.active !== false, note: txt(b.note, 200) || null,
      };
      if (!/^[A-Z0-9_-]{3,32}$/.test(row.code) || !row.value || (row.kind === "percent" && row.value > 100)) return json({ error: "invalid" }, 400, headers);
      const q = b.id ? db.from("discount_codes").update(row).eq("id", Number(b.id)) : db.from("discount_codes").insert(row);
      const { error } = await q;
      if (error) return json({ error: error.code === "23505" ? "exists" : "server" }, error.code === "23505" ? 409 : 500, headers);
      await audit("discount_save", row.code, row);
      return json({ ok: true }, 200, headers);
    }
    if (b.action === "discount_toggle" || b.action === "discount_delete") {
      const q = b.action === "discount_delete" ? db.from("discount_codes").delete().eq("id", Number(b.id)) : db.from("discount_codes").update({ active: !!b.active }).eq("id", Number(b.id));
      const { error } = await q;
      if (error) throw error;
      await audit(b.action, String(b.id));
      return json({ ok: true }, 200, headers);
    }

    /* ---------- Mağaza editörü: Inhalte laden/speichern über GitHub (Secret GITHUB_CONTENT_TOKEN) ---------- */
    if (["content_get", "content_put", "content_upload", "content_delete", "posts_list"].includes(b.action)) {
      const token = env("GITHUB_CONTENT_TOKEN"), repo = env("GITHUB_REPO") || "yildirimavam55-glitch/passport-io", branch = env("GITHUB_BRANCH") || "main";
      if (!token) return json({ error: "github_missing" }, 409, headers);
      const gh = (path: string, init: RequestInit = {}) => fetch(`https://api.github.com/repos/${repo}/contents/${path}`, {
        ...init, headers: { Authorization: `Bearer ${token}`, Accept: "application/vnd.github+json", "User-Agent": "passport-io-admin", "Content-Type": "application/json" },
      });
      const b64 = (s: string) => { const bytes = new TextEncoder().encode(s); let bin = ""; for (const x of bytes) bin += String.fromCharCode(x); return btoa(bin); };
      const unb64 = (s: string) => new TextDecoder().decode(Uint8Array.from(atob(s.replace(/\n/g, "")), (c) => c.charCodeAt(0)));
      if (b.action === "posts_list") {
        // Alle Ratgeber/Artikel (auch Entwürfe) direkt aus GitHub
        const r = await gh(`content/posts?ref=${branch}`);
        if (!r.ok) return json({ error: "github", status: r.status }, 502, headers);
        const list = ((await r.json()) as any[]).filter((f) => /[.]json$/.test(f.name)).slice(0, 200);
        const posts = await Promise.all(list.map(async (f) => {
          try {
            const c = await (await gh(`${f.path}?ref=${branch}`)).json();
            const d = JSON.parse(unb64(c.content)), tr = d.tr ?? d;
            const langs = Object.keys(d).filter((k) => k !== "tr" && d[k]?.title);
            return { id: f.name.replace(/[.]json$/, ""), title: tr.title ?? "", date: tr.date ?? "", category: tr.category ?? "", image: tr.image ?? "", draft: tr.draft === true, langs };
          } catch (_) { return { id: f.name.replace(/[.]json$/, ""), title: "?", error: true }; }
        }));
        return json({ posts: posts.sort((a: any, b: any) => String(b.date).localeCompare(String(a.date))) }, 200, headers);
      }
      if (b.action === "content_upload") {
        // Bild hochladen → img/uploads/<zeit>-<name>; nur Bilder bis 3 MB
        const name = txt(b.name, 80).toLowerCase().replace(/[^a-z0-9.-]+/g, "-").replace(/^-+|-+$/g, "");
        // Kein SVG: SVG-Dateien können Skripte enthalten und würden auf derselben Adresse wie der Shop ausgeliefert
        const ext = (name.match(/\.(jpe?g|png|webp|avif|gif)$/) || [])[1];
        const data = String(b.data ?? "");
        if (!ext || !/^[A-Za-z0-9+/=]+$/.test(data) || data.length > 4_200_000) return json({ error: "invalid_image" }, 400, headers);
        const path = `img/uploads/${Date.now()}-${name}`;
        const r = await gh(path, { method: "PUT", body: JSON.stringify({ message: `Bild hochgeladen: ${name}`, content: data, branch }) });
        if (!r.ok) return json({ error: "github", status: r.status }, 502, headers);
        await audit("content_upload", path);
        return json({ ok: true, path, url: path }, 200, headers); // relativ, die Seite liegt ggf. in einem Unterordner
      }
      // Erlaubte Dateien: content/<name>.json und content/posts/<name>.json (nicht auth.json/blog.json – werden erzeugt)
      const file = txt(b.file, 120);
      if (!/^content\/(posts\/)?[a-z0-9-]+\.json$/.test(file) || /^content\/(auth|blog)\.json$/.test(file)) return json({ error: "file" }, 400, headers);
      if (b.action === "content_delete") {
        // Nur Artikel dürfen gelöscht werden
        if (!/^content[/]posts[/][a-z0-9-]+[.]json$/.test(file)) return json({ error: "file" }, 400, headers);
        const cur = await gh(`${file}?ref=${branch}`);
        if (!cur.ok) return json({ error: "github", status: cur.status }, 502, headers);
        const { sha } = await cur.json();
        const r = await gh(file, { method: "DELETE", body: JSON.stringify({ message: `Artikel gelöscht: ${file} (${user.email})`, sha, branch }) });
        if (!r.ok) return json({ error: "github", status: r.status }, 502, headers);
        await audit("content_delete", file);
        return json({ ok: true }, 200, headers);
      }
      if (b.action === "content_get") {
        const r = await gh(`${file}?ref=${branch}`);
        if (r.status === 404) return json({ data: null, sha: null }, 200, headers);
        if (!r.ok) return json({ error: "github", status: r.status }, 502, headers);
        const d = await r.json();
        return json({ data: JSON.parse(unb64(d.content)), sha: d.sha }, 200, headers);
      }
      // content_put: JSON prüfen, höchstens 1,5 MB, nur Objekte
      if (!b.data || typeof b.data !== "object" || Array.isArray(b.data)) return json({ error: "invalid" }, 400, headers);
      const body = JSON.stringify(b.data, null, 2) + "\n";
      if (body.length > 1_500_000) return json({ error: "too_large" }, 400, headers);
      const r = await gh(file, { method: "PUT", body: JSON.stringify({ message: `Inhalt geändert: ${file} (Mağaza editörü, ${user.email})`, content: b64(body), sha: b.sha || undefined, branch }) });
      if (r.status === 409 || r.status === 422) return json({ error: "conflict" }, 409, headers);
      if (!r.ok) return json({ error: "github", status: r.status }, 502, headers);
      const d = await r.json();
      await audit("content_put", file);
      return json({ ok: true, sha: d.content?.sha }, 200, headers);
    }
    return json({ error: "unknown_action" }, 400, headers);
  } catch (err) {
    console.error(err);
    return json({ error: "server" }, 500, headers);
  }
});
