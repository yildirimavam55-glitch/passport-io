/* ==========================================================================
   pasaport.io – Kundenkonto
   --------------------------------------------------------------------------
   Alle Anfragen außer coupon_check brauchen die Anmeldung (Authorization: Bearer <Sitzungs-Token>).
     GET                       → Profil, gebuchte eSIMs (mit aktuellem Verbrauch), Bestellungen
     POST {action:"profile"}   → Name, Sprache, Währung, Newsletter ändern
     POST {action:"order"}     → Bestellung anlegen; Preis kommt NUR aus der Preis-Schnittstelle
                                 Lounge/Fast Track: item "airport:<Angebots-ID>" + booking {date, time, flight, persons, names[], phone, note}
     POST {action:"coupon_check", code, item, planId, currency} → Rabattcode für den Warenkorb prüfen (ohne Anmeldung, zählt nicht)
     POST {action:"delete"}    → Konto und alle Daten löschen (DSGVO / KVKK)
     POST {action:"program_info", code?} → Pasaport Para / Freunde werben: öffentliche Sätze, Code gültig? (ohne Anmeldung)
     POST {action:"referral_claim", code} → als geworbener Freund eintragen (nur neue Konten ohne Bestellung)
     Bestellung: useWallet=true löst Pasaport Para ein (bis 100 %); Freundesrabatt wird automatisch abgezogen
   Zahlung: Solange kein Zahlungsanbieter angebunden ist (PAYMENT_PROVIDER leer),
   bleiben Bestellungen „pending“. Nur mit ALLOW_TEST_ORDERS=true wird eine Test-eSIM erzeugt.
   ========================================================================== */
import { dailyQuote } from "../_shared/daily-quote.js";
import { createClient } from "jsr:@supabase/supabase-js@2";
import { cors, env, json } from "../_shared/http.ts";
import { fulfillOrder, refresh } from "../_shared/esim-provider.ts";
import { dispatchForOrder, logItem, offerList, signedFiles, siteUrl } from "../_shared/airport.ts";
import { checkoutSession, stripeOn } from "../_shared/stripe.ts";
import { topupOffers } from "../_shared/topup.ts";
import { balance, eurRate, friendDiscountPct, loadWallet, onOrderPaid, publicWallet, referralCode } from "../_shared/wallet.ts";

const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
const LANGS = ["tr", "en", "de", "ar", "ru", "fr", "es", "it", "pt", "nl", "pl", "ja", "ko"];
// Geld-zurück-Frist für nicht installierte eSIMs (Secret REFUND_DAYS, Standard 30 – muss zu den Rechtstexten passen)
const refundDays = () => Number(env("REFUND_DAYS") || 30);
const CURS = (env("CURRENCIES") || "EUR,USD,GBP,TRY,CHF").split(",").map((s) => s.trim());

/** Tarif und Preis direkt aus der Preis-Schnittstelle (Grundregel: keine Preise aus dem Browser) */
async function findPlan(item: string, planId: string, currency: string) {
  const r = await fetch(`${env("SUPABASE_URL")}/functions/v1/prices?currency=${encodeURIComponent(currency)}`);
  if (!r.ok) throw new Error("Preise nicht erreichbar");
  const p = await r.json();
  const [type, id] = item.split(":");
  const E = p.esim ?? {};
  const plans = type === "country" ? E.countries?.[id]?.plans : type === "region" ? E.regions?.[id]?.plans : type === "global" ? E.global?.plans : null;
  let plan = (plans ?? []).find((x: { id: string }) => x.id === planId);
  // Tagespass mit frei gewählter Tageszahl (ead:<Paket>:<Tage>, 1–30): Preis serverseitig aus den Ankern nachrechnen
  const m = /^ead:([^:]+):(\d{1,2})$/.exec(planId);
  if (!plan && m && plans) {
    const anchor = plans.find((x: any) => x.daily && String(x.id).split(":")[1] === m[1]);
    const q = anchor ? dailyQuote(plans, anchor.daily, Number(m[2])) : null;
    if (q && q.id === planId) plan = q;
  }
  return plan ? { plan, currency: p.currency as string } : null;
}

/** Rabattcode prüfen (ohne ihn zu verbrauchen) – Betrag in der Bestellwährung; fester Rabatt und Mindestwert sind in EUR hinterlegt */
async function checkCoupon(raw: string, price: number, currency: string): Promise<{ code: string | null; discount: number; state?: string }> {
  const code = raw.toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 32);
  if (!code) return { code: null, discount: 0 };
  const { data: c } = await db.from("discount_codes").select("*").eq("code", code).maybeSingle();
  const now = Date.now();
  if (!c || !c.active || (c.starts_at && new Date(c.starts_at).getTime() > now) || (c.ends_at && new Date(c.ends_at).getTime() < now) || (c.max_uses && c.used_count >= c.max_uses)) return { code: null, discount: 0, state: "invalid" };
  // EUR → Bestellwährung (EZB-Kurs aus dem Zwischenspeicher)
  let rate = 1;
  if (currency !== "EUR") { const { data: fx } = await db.from("price_cache").select("body").eq("id", "fx:EUR").maybeSingle(); rate = Number(fx?.body?.rates?.[currency]) || 0; if (!rate) return { code: null, discount: 0, state: "invalid" }; }
  if (price < Number(c.min_amount || 0) * rate) return { code: null, discount: 0, state: "min_amount" };
  const discount = c.kind === "percent" ? price * (Number(c.value) / 100) : Number(c.value) * rate;
  return { code, discount: Math.min(price, Math.round(discount * 100) / 100) };
}

/** Rabattcode anwenden = prüfen und einmal als benutzt zählen */
async function applyCoupon(raw: string, price: number, currency: string): Promise<{ code: string | null; discount: number; state?: string }> {
  const r = await checkCoupon(raw, price, currency);
  if (!r.code) return r.state === "min_amount" ? { ...r, state: "invalid" } : r;
  const { data: ok } = await db.rpc("use_discount", { p_code: r.code });
  if (!ok) return { code: null, discount: 0, state: "invalid" };
  return r;
}

// Einfache Bremse gegen Durchprobieren von Codes (pro Instanz): 20 Prüfungen je IP in 10 Minuten
const checks = new Map<string, number[]>();
const tooMany = (ip: string) => { const now = Date.now(); const a = (checks.get(ip) || []).filter((x) => now - x < 6e5); a.push(now); checks.set(ip, a); if (checks.size > 5000) checks.clear(); return a.length > 20; };

/** Status und Restlaufzeit berechnen */
function view(e: Record<string, unknown>) {
  const exp = e.expires_at ? new Date(String(e.expires_at)) : null;
  const now = Date.now();
  let status = String(e.status);
  if (exp && exp.getTime() < now && status !== "cancelled") status = "expired";
  if (e.data_total_mb && Number(e.data_used_mb) >= Number(e.data_total_mb) && status === "active") status = "depleted";
  const daysLeft = exp ? Math.max(0, Math.ceil((exp.getTime() - now) / 86400000)) : null;
  return { ...e, status, days_left: daysLeft, provider_ref: undefined };
}

Deno.serve(async (req) => {
  const headers = cors(req);
  if (req.method === "OPTIONS") return new Response(null, { headers });

  // Warenkorb: Rabattcode vor der Anmeldung prüfen (zählt nicht als Nutzung, Preis kommt aus der Preis-Schnittstelle)
  if (req.method === "POST") {
    const pre = await req.clone().json().catch(() => ({}));
    if (pre?.action === "program_info") {
      const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "?";
      if (tooMany(ip)) return json({ error: "rate_limited" }, 429, headers);
      const s = await loadWallet(db);
      const c = String(pre.code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
      const { data: rc } = c ? await db.from("referral_codes").select("code").eq("code", c).maybeSingle() : { data: null };
      return json({ ...publicWallet(s), codeValid: !!rc && s.referral_enabled }, 200, headers);
    }
    if (pre?.action === "coupon_check") {
      const ip = (req.headers.get("x-forwarded-for") ?? "").split(",")[0].trim() || "?";
      if (tooMany(ip)) return json({ error: "rate_limited" }, 429, headers);
      const currency = CURS.includes(String(pre.currency)) ? String(pre.currency) : "EUR";
      const found = await findPlan(String(pre.item ?? ""), String(pre.planId ?? ""), currency).catch(() => null);
      if (!found) return json({ state: "invalid" }, 200, headers);
      const r = await checkCoupon(String(pre.code ?? ""), Number(found.plan.price), found.currency);
      return json(r.code ? { state: "ok", code: r.code, discount: r.discount, currency: found.currency } : { state: r.state || "invalid" }, 200, headers);
    }
  }

  // Angemeldete Person aus dem Token bestimmen
  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: auth, error: authErr } = token ? await db.auth.getUser(token) : { data: { user: null }, error: true };
  const user = auth?.user;
  if (authErr || !user) return json({ error: "unauthorized" }, 401, headers);

  try {
    if (req.method === "GET") {
      const [{ data: profile }, { data: esims }, { data: orders }, { data: refunds }, { data: tickets }] = await Promise.all([
        db.from("profiles").select("full_name, language, currency, marketing, created_at").eq("id", user.id).single(),
        db.from("esims").select("*").eq("user_id", user.id).order("created_at", { ascending: false }),
        db.from("orders").select("id, product, item_key, title, amount, currency, status, test, created_at, discount, wallet_used, referral").eq("user_id", user.id).order("created_at", { ascending: false }).limit(50),
        db.from("refund_requests").select("order_id, status, created_at, decided_at").eq("user_id", user.id),
        db.from("support_requests").select("id, subject, status, created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(20),
      ]);
      // Lounge & Fast Track: Buchungen; Voucher-Links erst nach der Zustellung (7 Tage gültig, bei jedem Aufruf neu)
      const { data: bks } = await db.from("airport_bookings").select("id, order_id, product, airport, title, travel_date, travel_time, flight, persons, status, files, test, created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(30);
      const bookings = await Promise.all((bks ?? []).map(async (x) => ({ ...x, files: x.status === "delivered" ? await signedFiles(db, x.files) : [] })));
      // Verbrauch beim Anbieter auffrischen (höchstens alle 10 Minuten je eSIM; Profile in Arbeit alle 20 Sekunden)
      const fresh = await Promise.all((esims ?? []).map(async (e) => {
        const wait = e.status === "processing" ? 20 * 1000 : 10 * 60 * 1000;
        const stale = !e.usage_checked_at || Date.now() - new Date(e.usage_checked_at).getTime() > wait;
        if (!stale || !e.provider_ref || ["expired", "cancelled"].includes(e.status)) return e;
        const u = await refresh(e.provider_ref).catch((err) => { console.error(err); return null; });
        if (!u) return e;
        const patch = { ...u, usage_checked_at: new Date().toISOString() };
        await db.from("esims").update(patch).eq("id", e.id);
        return { ...e, ...patch };
      }));
      // Pasaport Para + Freunde werben
      const ws = await loadWallet(db);
      const [bal, { data: ledger }, code, { data: invited }, friendPct] = await Promise.all([
        balance(db, user.id),
        db.from("wallet_ledger").select("kind, amount_eur, remaining_eur, status, available_at, expires_at, order_id, note, created_at").eq("user_id", user.id).order("created_at", { ascending: false }).limit(40),
        ws.referral_enabled ? referralCode(db, user.id) : Promise.resolve(null),
        db.from("referrals").select("status, created_at").eq("referrer_id", user.id),
        friendDiscountPct(db, user.id, ws),
      ]);
      const wallet = {
        ...bal, program: publicWallet(ws), history: ledger ?? [], friendPct,
        referral: code ? { code, invited: (invited ?? []).length, rewarded: (invited ?? []).filter((x) => x.status === "rewarded").length } : null,
      };
      return json({
        user: { email: user.email, providers: user.app_metadata?.providers ?? [], created_at: user.created_at },
        profile, esims: fresh.map(view), orders, refunds: refunds ?? [], tickets: tickets ?? [], bookings,
        refundDays: refundDays(), wallet,
      }, 200, headers);
    }

    if (req.method !== "POST") return json({ error: "method" }, 405, headers);
    const body = await req.json().catch(() => ({}));

    if (body.action === "profile") {
      const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
      if (typeof body.full_name === "string") patch.full_name = body.full_name.trim().slice(0, 120);
      if (LANGS.includes(body.language)) patch.language = body.language;
      if (CURS.includes(body.currency)) patch.currency = body.currency;
      if (typeof body.marketing === "boolean") patch.marketing = body.marketing;
      const { error } = await db.from("profiles").update(patch).eq("id", user.id);
      if (error) throw error;
      return json({ ok: true }, 200, headers);
    }

    if (body.action === "referral_claim") {
      // Nur neue Konten (≤ 30 Tage, noch keine bezahlte Bestellung), nicht der eigene Code, nur einmal
      const ws = await loadWallet(db);
      if (!ws.referral_enabled) return json({ error: "disabled" }, 409, headers);
      // Wegwerf-Adressen können nicht geworben werden (Schutz gegen Selbst-Einladungen)
      if (await db.rpc("email_blocked", { p_email: user.email }).then((r: any) => r.data === true, () => false)) return json({ error: "not_new" }, 409, headers);
      const c = String(body.code ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
      const { data: rc } = c ? await db.from("referral_codes").select("user_id, code").eq("code", c).maybeSingle() : { data: null };
      if (!rc) return json({ error: "invalid" }, 400, headers);
      if (rc.user_id === user.id) return json({ error: "own_code" }, 409, headers);
      if (Date.now() - new Date(user.created_at).getTime() > 30 * 864e5) return json({ error: "not_new" }, 409, headers);
      const { count } = await db.from("orders").select("id", { count: "exact", head: true }).eq("user_id", user.id).in("status", ["paid", "fulfilled", "refunded"]);
      if ((count ?? 0) > 0) return json({ error: "not_new" }, 409, headers);
      const { error } = await db.from("referrals").insert({ referred_id: user.id, referrer_id: rc.user_id, code: rc.code });
      if (error) return json({ error: error.code === "23505" ? "already" : "server" }, error.code === "23505" ? 409 : 500, headers);
      return json({ ok: true, friendPct: ws.friend_pct }, 200, headers);
    }

    if (body.action === "order" && String(body.item ?? "").startsWith("airport:")) {
      // Lounge / Fast Track über Partner: Preis aus der Partner-Preisliste + Preisregel (nie aus dem Browser)
      const since = new Date(Date.now() - 3600 * 1000).toISOString();
      const { count } = await db.from("orders").select("id", { count: "exact", head: true }).eq("user_id", user.id).gte("created_at", since);
      if ((count ?? 0) >= 10) return json({ error: "rate_limited" }, 429, headers);
      const testMode = env("ALLOW_TEST_ORDERS") === "true";
      const offerId = String(body.item).slice(8, 50);
      const currency = CURS.includes(body.currency) ? body.currency : "EUR";
      const { offers, settings } = await offerList(db, currency, { ids: [offerId], withCost: true });
      const offer = offers[0];
      if (!offer) return json({ error: "plan_not_found" }, 400, headers);
      if (!settings.enabled && !testMode) return json({ error: "unavailable" }, 409, headers);
      const bk = body.booking ?? {};
      const date = String(bk.date ?? "");
      const time = /^([01]\d|2[0-3]):[0-5]\d$/.test(String(bk.time ?? "")) ? String(bk.time) : null;
      const persons = Math.round(Number(bk.persons));
      const names = (Array.isArray(bk.names) ? bk.names : []).map((x: unknown) => String(x ?? "").trim().replace(/\s+/g, " ").slice(0, 80)).filter((x: string) => x.length >= 3);
      const flight = String(bk.flight ?? "").toUpperCase().replace(/\s+/g, "").slice(0, 12);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !time) return json({ error: "invalid_date" }, 400, headers);
      // Mindestvorlauf: Abflug (Näherung TR-Zeit) minus Vorlauf des Angebots
      const dep = new Date(`${date}T${time}:00+03:00`).getTime();
      if (!Number.isFinite(dep) || dep - Date.now() < offer.lead_hours * 3600e3) return json({ error: "too_soon", lead_hours: offer.lead_hours }, 400, headers);
      if (dep - Date.now() > 365 * 864e5) return json({ error: "invalid_date" }, 400, headers);
      if (!(persons >= 1 && persons <= offer.max_persons) || names.length !== persons) return json({ error: "invalid_persons" }, 400, headers);
      if (flight && !/^[A-Z0-9]{2,3}\d{1,5}[A-Z]?$/.test(flight)) return json({ error: "invalid_flight" }, 400, headers);
      const price = Math.round(offer.price * persons * 100) / 100;
      const disc = await applyCoupon(String(body.coupon ?? ""), price, offer.currency);
      const amount = Math.max(0, Math.round((price - disc.discount) * 100) / 100);
      const { data: order, error } = await db.from("orders").insert({
        user_id: user.id, customer_email: user.email, product: offer.product, item_key: `airport:${offer.airport}`, plan_id: offer.id,
        title: `${offer.title} · ${persons}×`, amount, currency: offer.currency, plan_meta: { airport: offer.airport, persons, date },
        coupon: disc.code, discount: disc.discount, ...(testMode && !env("PAYMENT_PROVIDER") ? { status: "paid", test: true } : {}),
      }).select().single();
      if (error) throw error;
      const { data: booking, error: bErr } = await db.from("airport_bookings").insert({
        order_id: order.id, user_id: user.id, offer_id: offer.id, partner_id: offer.partner_id ?? null, product: offer.product, airport: offer.airport, title: offer.title,
        travel_date: date, travel_time: time, flight: flight || null, persons, names, customer_email: user.email,
        customer_phone: String(bk.phone ?? "").replace(/[^\d+ ]/g, "").slice(0, 30) || null, customer_note: String(bk.note ?? "").trim().slice(0, 1000) || null,
        cost: Math.round(Number(offer.cost) * persons * 100) / 100, cost_currency: offer.cost_currency, test: order.test,
        log: [logItem("kunde", "Buchung angelegt")],
      }).select("id, status").single();
      if (bErr) throw bErr;
      if (stripeOn()) {
        // Bezahlt wird gesammelt über {action:"pay"} (Stripe-Kasse); der Webhook schickt die Buchung dann an den Partner
        return json({ order, booking, coupon: disc.state, payment: { status: "pending" } }, 200, headers);
      }
      if (env("PAYMENT_PROVIDER")) return json({ order, booking, coupon: disc.state, payment: { status: "not_implemented" } }, 501, headers);
      if (!testMode) return json({ order, booking, coupon: disc.state, payment: { status: "provider_missing" } }, 409, headers);
      // Testmodus: als bezahlt behandeln → an den Partner nur, wenn im Panel „Testbestellungen senden“ an ist
      const sent = await dispatchForOrder(db, order.id, "kunde (test)");
      return json({ order, booking: { ...booking, status: sent ? "sent" : booking.status }, coupon: disc.state }, 200, headers);
    }

    if (body.action === "topup_options" || body.action === "topup_order") {
      // Nachladen auf eine vorhandene eSIM (gleiche eSIM, kein neuer QR-Code). Treuepreis aus _shared/topup.ts.
      // Kein Rabattcode, kein Freundesrabatt, kein Einlösen von Pasaport Para (Entscheidung Emre 12/2026).
      const esimId = String(body.esim_id ?? "").slice(0, 60);
      const { data: esim } = await db.from("esims").select("*").eq("id", esimId).eq("user_id", user.id).maybeSingle();
      if (!esim || !esim.iccid || ["expired", "cancelled", "failed"].includes(esim.status)) return json({ error: "not_found" }, 404, headers);
      const { data: src } = esim.order_id ? await db.from("orders").select("item_key").eq("id", esim.order_id).maybeSingle() : { data: null };
      if (!src?.item_key || /^(topup|airport):/.test(src.item_key)) return json({ offers: [], pct: 0 }, 200, headers);
      const currency = CURS.includes(body.currency) ? body.currency : "EUR";
      const r = await topupOffers(db, esim, src.item_key, currency);
      if (body.action === "topup_options") return json({ offers: r.offers, pct: r.settings.discount_pct, currency: r.currency, pay: stripeOn() }, 200, headers);

      const o = r.offers.find((x: any) => x.code === String(body.code ?? ""));
      if (!o) return json({ error: "plan_not_found" }, 400, headers);
      if (!stripeOn()) return json({ error: "provider_missing" }, 409, headers);
      const since = new Date(Date.now() - 3600 * 1000).toISOString();
      const { count } = await db.from("orders").select("id", { count: "exact", head: true }).eq("user_id", user.id).gte("created_at", since);
      if ((count ?? 0) >= 10) return json({ error: "rate_limited" }, 429, headers);
      const { data: order, error } = await db.from("orders").insert({
        user_id: user.id, customer_email: user.email, product: "esim", item_key: `topup:${esim.id}`, plan_id: `eat:${o.code}`,
        title: `+${o.gb} GB · ${o.days}`, amount: o.price, currency: r.currency,
        plan_meta: { gb: o.gb, days: o.days, esim_id: esim.id, topup: true, was: o.was },
      }).select().single();
      if (error) throw error;
      return json({ order, payment: { status: "pending" } }, 200, headers);
    }

    if (body.action === "order") {
      // Schutz vor Missbrauch: höchstens 10 Bestellungen pro Stunde und Konto
      const since = new Date(Date.now() - 3600 * 1000).toISOString();
      const { count } = await db.from("orders").select("id", { count: "exact", head: true }).eq("user_id", user.id).gte("created_at", since);
      if ((count ?? 0) >= 10) return json({ error: "rate_limited" }, 429, headers);
      const item = String(body.item ?? "").slice(0, 60), planId = String(body.planId ?? "").slice(0, 80);
      const currency = CURS.includes(body.currency) ? body.currency : "EUR";
      const found = await findPlan(item, planId, currency);
      if (!found) return json({ error: "plan_not_found" }, 400, headers);
      const { plan } = found;
      // Freundesrabatt (Freunde werben) – automatisch bei der ersten Bestellung; mit Rabattcode nicht kombinierbar, der höhere gilt
      const ws = await loadWallet(db);
      const fPct = await friendDiscountPct(db, user.id, ws);
      const rate = await eurRate(db, found.currency);
      const friendOk = fPct > 0 && rate > 0 && Number(plan.price) >= ws.friend_min_eur * rate;
      const friendDisc = friendOk ? Math.round(Number(plan.price) * fPct) / 100 : 0;
      // Rabattcode prüfen (nur serverseitig): aktiv, im Zeitraum, Nutzungen frei, Mindestbestellwert erreicht
      const couponCheck = body.coupon && friendDisc > 0 ? await checkCoupon(String(body.coupon), Number(plan.price), found.currency) : null;
      const useFriend = friendDisc > 0 && !(couponCheck?.code && couponCheck.discount > friendDisc);
      const disc = useFriend ? { code: null, discount: friendDisc, state: body.coupon ? "replaced" : undefined } : await applyCoupon(String(body.coupon ?? ""), Number(plan.price), found.currency);
      let amount = Math.max(0, Math.round((Number(plan.price) - disc.discount) * 100) / 100);
      const { data: order, error } = await db.from("orders").insert({
        user_id: user.id, customer_email: user.email, product: "esim", item_key: item, plan_id: plan.id,
        // Tagespass: „2 GB/day · 7“ (die Seite übersetzt „GB/day“ und „· 7“ in die Kundensprache)
        title: `${plan.daily ? plan.daily + " GB/day" : plan.unlimited ? "Unlimited" : plan.gb + " GB"} · ${plan.days}`, amount, currency: found.currency,
        plan_meta: { gb: plan.gb, days: plan.days, unlimited: !!plan.unlimited, ...(plan.daily ? { daily: plan.daily } : {}) },
        coupon: disc.code, discount: disc.discount, referral: useFriend,
      }).select().single();
      if (error) throw error;
      // Pasaport Para einlösen (bis 100 %): gesperrt verbuchen, Betrag der Bestellung entsprechend senken
      let walletUsed = 0;
      if (body.useWallet && ws.enabled && amount > 0 && rate > 0) {
        const { data: usedEur } = await db.rpc("wallet_redeem", { p_user: user.id, p_max: Math.round((amount / rate) * 100) / 100, p_order: order.id });
        const ue = Number(usedEur) || 0;
        if (ue > 0) {
          walletUsed = Math.min(amount, Math.round(ue * rate * 100) / 100);
          amount = Math.max(0, Math.round((amount - walletUsed) * 100) / 100);
          await db.from("orders").update({ amount, wallet_used: walletUsed, wallet_used_eur: ue }).eq("id", order.id);
          Object.assign(order, { amount, wallet_used: walletUsed, wallet_used_eur: ue });
        }
      }
      // Ganz mit Guthaben bezahlt → ohne Zahlungsanbieter sofort ausstellen (echte eSIM, außer im Testmodus)
      if (amount <= 0 && walletUsed > 0) {
        await db.from("orders").update({ status: "paid", paid_at: new Date().toISOString(), payment_provider: "wallet" }).eq("id", order.id);
        const done = await fulfillOrder(db, order.id, { test: env("ALLOW_TEST_ORDERS") === "true" });
        await onOrderPaid(db, order.id);
        return json({ order: done.order, coupon: disc.state, esim: done.esim ? view(done.esim) : null, wallet: walletUsed }, 200, headers);
      }

      if (stripeOn()) {
        // Bezahlt wird gesammelt über {action:"pay"}; eingelöstes Guthaben bleibt gesperrt, bis die Kasse bezahlt oder abläuft
        return json({ order, coupon: disc.state, payment: { status: "pending" }, wallet: walletUsed }, 200, headers);
      }
      if (env("PAYMENT_PROVIDER")) return json({ order, coupon: disc.state, payment: { status: "not_implemented" } }, 501, headers);
      if (env("ALLOW_TEST_ORDERS") !== "true") {
        // ohne Zahlungsanbieter bleibt die Bestellung offen → eingelöstes Guthaben sofort zurückgeben
        if (walletUsed > 0) { await db.rpc("wallet_restore", { p_order: order.id }); await db.from("orders").update({ amount: amount + walletUsed, wallet_used: 0, wallet_used_eur: 0 }).eq("id", order.id); }
        return json({ order, coupon: disc.state, payment: { status: "provider_missing" } }, 409, headers);
      }

      // Testmodus: ohne Zahlung sofort eine Test-eSIM ausstellen – NIE eine echte (kostenpflichtige) eSIM
      const done = await fulfillOrder(db, order.id, { test: true });
      return json({ order: { ...done.order, test: true }, coupon: disc.state, esim: done.esim ? view(done.esim) : null, wallet: walletUsed }, 200, headers);
    }

    if (body.action === "pay") {
      // Stripe-Kasse für die eben angelegten, offenen Bestellungen dieses Kontos (gleiche Währung)
      if (!stripeOn()) return json({ error: "provider_missing" }, 409, headers);
      const ids = (Array.isArray(body.orders) ? body.orders : []).map((x: unknown) => String(x).slice(0, 60)).slice(0, 10);
      if (!ids.length) return json({ error: "invalid" }, 400, headers);
      const { data: list } = await db.from("orders").select("id, title, amount, currency, status, created_at").eq("user_id", user.id).in("id", ids);
      const open = (list ?? []).filter((o) => o.status === "pending" && Number(o.amount) > 0 && Date.now() - new Date(o.created_at).getTime() < 3600e3);
      if (!open.length || new Set(open.map((o) => o.currency)).size > 1) return json({ error: "invalid" }, 400, headers);
      const lang = LANGS.includes(body.lang) ? body.lang : "en";
      // „5 GB · 30“ → „5 GB · 30 Tage“, „2 GB/day“ → „2 GB/Tag“ (Name auf der Stripe-Kasse und Quittung)
      const DW: Record<string, [string, string]> = { tr: ["gün", "gün"], en: ["days", "day"], de: ["Tage", "Tag"], ar: ["يوم", "يوم"], ru: ["дн.", "день"], fr: ["jours", "jour"], es: ["días", "día"], it: ["giorni", "giorno"], pt: ["dias", "dia"], nl: ["dagen", "dag"], pl: ["dni", "dzień"], ja: ["日", "日"], ko: ["일", "일"] };
      const [dw, d1] = DW[LANGS.includes(body.lang) ? body.lang : "en"];
      const nice = (t: string) => String(t).replace("GB/day", `GB/${d1}`).replace(/· (\d{1,3})$/, `· $1 ${dw}`);
      const s = await checkoutSession({ lines: open.map((o) => ({ id: o.id, title: nice(o.title), amount: Number(o.amount) })), currency: open[0].currency, email: user.email, userId: user.id, lang, site: siteUrl(), refundDays: refundDays() });
      await db.from("orders").update({ payment_provider: "stripe", payment_session: s.id }).in("id", open.map((o) => o.id));
      return json({ url: s.url, session: s.id }, 200, headers);
    }

    if (body.action === "pay_status") {
      // Rückkehr von der Stripe-Kasse: Stand der Bestellungen dieser Sitzung (der Webhook stellt aus)
      const sid = String(body.session ?? "").slice(0, 120);
      const { data: rows } = await db.from("orders").select("id, status").eq("user_id", user.id).eq("payment_session", sid);
      return json({ orders: rows ?? [], paid: (rows ?? []).length > 0 && (rows ?? []).every((o: any) => ["paid", "fulfilled"].includes(o.status)) }, 200, headers);
    }

    if (body.action === "refund_request") {
      // Nur eigene, bezahlte Bestellungen innerhalb der Frist, deren eSIM noch nicht installiert/aktiv ist
      const orderId = String(body.orderId ?? "").slice(0, 60);
      const { data: order } = await db.from("orders").select("id, user_id, status, created_at").eq("id", orderId).maybeSingle();
      if (!order || order.user_id !== user.id) return json({ error: "not_found" }, 404, headers);
      if (!["paid", "fulfilled"].includes(order.status)) return json({ error: "not_refundable" }, 409, headers);
      if (Date.now() - new Date(order.created_at).getTime() > refundDays() * 864e5) return json({ error: "too_late" }, 409, headers);
      const { data: es } = await db.from("esims").select("status, activated_at").eq("order_id", order.id);
      if ((es ?? []).some((e) => !["processing", "ready", "cancelled"].includes(e.status) || e.activated_at)) return json({ error: "esim_used" }, 409, headers);
      const { data: vb } = await db.from("airport_bookings").select("status").eq("order_id", order.id).maybeSingle();
      if (vb?.status === "delivered") return json({ error: "voucher_delivered" }, 409, headers);
      const { error } = await db.from("refund_requests").insert({ order_id: order.id, user_id: user.id, customer_email: user.email, reason: String(body.reason ?? "").trim().slice(0, 1000) || null });
      if (error) return json({ error: error.code === "23505" ? "already_requested" : "server" }, error.code === "23505" ? 409 : 500, headers);
      return json({ ok: true }, 200, headers);
    }

    if (body.action === "support") {
      // Höchstens 5 Anfragen pro Stunde und Konto
      const since = new Date(Date.now() - 3600 * 1000).toISOString();
      const { count } = await db.from("support_requests").select("id", { count: "exact", head: true }).eq("user_id", user.id).gte("created_at", since);
      if ((count ?? 0) >= 5) return json({ error: "rate_limited" }, 429, headers);
      const message = String(body.message ?? "").trim().slice(0, 4000);
      if (message.length < 5) return json({ error: "invalid" }, 400, headers);
      const orderId = String(body.orderId ?? "").slice(0, 60);
      const { data: own } = orderId ? await db.from("orders").select("id").eq("id", orderId).eq("user_id", user.id).maybeSingle() : { data: null };
      const { error } = await db.from("support_requests").insert({
        user_id: user.id, email: user.email, subject: String(body.subject ?? "").trim().slice(0, 160) || null, message, order_id: own?.id ?? null, page: "account",
      });
      if (error) throw error;
      return json({ ok: true }, 200, headers);
    }

    if (body.action === "delete") {
      // Löscht das Konto; Profil und eSIM-Einträge werden mitgelöscht. Bestellungen bleiben wegen der
      // gesetzlichen Aufbewahrungspflicht für Rechnungsdaten erhalten, sind aber vom Konto getrennt.
      await db.from("airport_bookings").update({ customer_phone: null, customer_note: null }).eq("user_id", user.id);
      const { error } = await db.auth.admin.deleteUser(user.id);
      if (error) throw error;
      return json({ ok: true }, 200, headers);
    }

    return json({ error: "unknown_action" }, 400, headers);
  } catch (err) {
    console.error(err);
    return json({ error: "server" }, 500, headers);
  }
});
