/* ==========================================================================
   pasaport.io – Pasaport Para (Guthaben) und „Freunde werben“
   --------------------------------------------------------------------------
   • Cashback: X % vom wirklich bezahlten Betrag (nach Rabatt, ohne eingelöstes Guthaben) als Pasaport Para.
     Standard 5 %, im Aktionszeitraum z. B. 10 %. Auch mit Rabattcode (Entscheidung 11/2026).
   • Vorgemerkt bis zum Ende der Erstattungsfrist (REFUND_DAYS), danach nutzbar; gültig validity_days (365) ab Gutschrift.
   • Wird nie ausgezahlt. Einlösen bis 100 % des Preises. Bei Erstattung/Storno: Cashback und Prämie verfallen,
     eingelöstes Guthaben kommt zurück.
   • Freunde werben: Freund friend_pct % Rabatt auf die erste Bestellung, Werbender referrer_eur € Pasaport Para,
     sobald die Bestellung des Freundes bezahlt ist.
   Einstellungen: site_settings key "wallet" (Panel → Pasaport Para). Buchungen: Tabelle wallet_ledger (EUR).
   ========================================================================== */
import { env } from "./http.ts";

export type WalletSettings = {
  enabled: boolean;
  cashback_pct: number;
  promo_pct: number; promo_from: string | null; promo_to: string | null;
  validity_days: number;
  referral_enabled: boolean;
  friend_pct: number;          // Rabatt für den geworbenen Freund (erste Bestellung)
  referrer_eur: number;        // Prämie für den Werbenden (Pasaport Para)
  friend_min_eur: number;      // Mindestbestellwert für den Freundesrabatt (0 = keiner)
  referral_max: number;        // höchstens so viele belohnte Empfehlungen je Person
};

export const DEFAULT_WALLET: WalletSettings = {
  enabled: true, cashback_pct: 5, promo_pct: 10, promo_from: null, promo_to: null, validity_days: 365,
  referral_enabled: true, friend_pct: 10, referrer_eur: 3, friend_min_eur: 0, referral_max: 50,
};

const num = (v: unknown, lo: number, hi: number, d: number) => { const n = Number(v); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, Math.round(n * 100) / 100)) : d; };
const date = (v: unknown) => { const d = v ? new Date(String(v)) : null; return d && !isNaN(d.getTime()) ? d.toISOString() : null; };
const r2 = (n: number) => Math.round(n * 100) / 100;
export const refundDays = () => Number(env("REFUND_DAYS") || 30);

export function cleanWallet(b: any): WalletSettings {
  return {
    enabled: !!b?.enabled,
    cashback_pct: num(b?.cashback_pct, 0, 30, 5),
    promo_pct: num(b?.promo_pct, 0, 50, 10), promo_from: date(b?.promo_from), promo_to: date(b?.promo_to),
    validity_days: Math.round(num(b?.validity_days, 30, 1095, 365)),
    referral_enabled: !!b?.referral_enabled,
    friend_pct: num(b?.friend_pct, 0, 50, 10),
    referrer_eur: num(b?.referrer_eur, 0, 50, 3),
    friend_min_eur: num(b?.friend_min_eur, 0, 500, 0),
    referral_max: Math.round(num(b?.referral_max, 0, 1000, 50)),
  };
}

export async function loadWallet(db: any): Promise<WalletSettings> {
  const { data } = await db.from("site_settings").select("value").eq("key", "wallet").maybeSingle();
  return { ...DEFAULT_WALLET, ...(data?.value ?? {}) };
}

/** Aktuell gültiger Cashback-Satz (Aktion hat Vorrang) */
export function cashbackPct(s: WalletSettings, at = Date.now()) {
  const inPromo = s.promo_from && s.promo_to && new Date(s.promo_from).getTime() <= at && at <= new Date(s.promo_to).getTime();
  return { pct: inPromo ? s.promo_pct : s.cashback_pct, promo: !!inPromo, promoTo: inPromo ? s.promo_to : null };
}

/** Öffentliche Angaben für die Seite (ohne Interna) */
export function publicWallet(s: WalletSettings) {
  const c = cashbackPct(s);
  return {
    enabled: s.enabled, pct: c.pct, basePct: s.cashback_pct, promo: c.promo, promoTo: c.promoTo, validityDays: s.validity_days, refundDays: refundDays(),
    referral: s.referral_enabled ? { friendPct: s.friend_pct, referrerEur: s.referrer_eur, minEur: s.friend_min_eur } : null,
  };
}

/** Kurs EUR → Währung (EZB-Kurs aus dem Preis-Zwischenspeicher); 0 = unbekannt */
export async function eurRate(db: any, currency: string) {
  if (!currency || currency === "EUR") return 1;
  const { data } = await db.from("price_cache").select("body").eq("id", "fx:EUR").maybeSingle();
  return Number(data?.body?.rates?.[currency]) || 0;
}

export async function balance(db: any, userId: string) {
  const { data } = await db.rpc("wallet_balance", { p_user: userId });
  const b = Array.isArray(data) ? data[0] : data;
  return { available: Number(b?.available ?? 0), pending: Number(b?.pending ?? 0), nextExpiry: b?.next_expiry ?? null, nextExpiryAmount: Number(b?.next_expiry_amount ?? 0) };
}

/** Persönlichen Empfehlungscode holen oder anlegen (8 Zeichen, ohne verwechselbare Zeichen) */
export async function referralCode(db: any, userId: string) {
  const { data } = await db.from("referral_codes").select("code").eq("user_id", userId).maybeSingle();
  if (data?.code) return data.code as string;
  const abc = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (let i = 0; i < 6; i++) {
    const rnd = crypto.getRandomValues(new Uint8Array(8));
    const code = "PP" + [...rnd.slice(0, 6)].map((x) => abc[x % abc.length]).join("");
    const { error } = await db.from("referral_codes").insert({ user_id: userId, code });
    if (!error) return code;
    if (error.code !== "23505") throw error;
    const { data: again } = await db.from("referral_codes").select("code").eq("user_id", userId).maybeSingle();
    if (again?.code) return again.code as string;
  }
  throw new Error("referral_code");
}

/**
 * Bestellung ist bezahlt/geliefert → Cashback gutschreiben und ggf. Empfehlungsprämie für den Werbenden.
 * Mehrfachaufruf ist harmlos (eindeutiger Index je Bestellung). Testbestellungen bekommen nichts.
 */
export async function onOrderPaid(db: any, orderId: string) {
  const s = await loadWallet(db);
  if (!s.enabled) return;
  const { data: o } = await db.from("orders").select("id, user_id, amount, currency, status, test, created_at, referral").eq("id", orderId).maybeSingle();
  if (!o || !o.user_id || o.test || !["paid", "fulfilled"].includes(o.status)) return;
  const rate = await eurRate(db, o.currency);
  const paidEur = rate ? Number(o.amount) / rate : 0;
  const availableAt = new Date(new Date(o.created_at).getTime() + refundDays() * 864e5);
  const expiresAt = new Date(availableAt.getTime() + s.validity_days * 864e5);
  const { pct, promo } = cashbackPct(s, new Date(o.created_at).getTime());
  const cb = r2((paidEur * pct) / 100);
  if (cb >= 0.01) {
    await db.from("wallet_ledger").insert({ user_id: o.user_id, kind: "cashback", amount_eur: cb, remaining_eur: cb, order_id: o.id, available_at: availableAt.toISOString(), expires_at: expiresAt.toISOString(), meta: { pct, promo } })
      .then(({ error }: any) => { if (error && error.code !== "23505") console.error(error); });
  }
  // Freunde werben: erste bezahlte Bestellung des geworbenen Freundes → Prämie für den Werbenden
  if (!s.referral_enabled || !(s.referrer_eur > 0)) return;
  const { data: ref } = await db.from("referrals").select("referred_id, referrer_id, status").eq("referred_id", o.user_id).maybeSingle();
  if (!ref || ref.status !== "signed") return;
  const { count } = await db.from("referrals").select("referred_id", { count: "exact", head: true }).eq("referrer_id", ref.referrer_id).eq("status", "rewarded");
  if ((count ?? 0) >= s.referral_max) return;
  const { error } = await db.from("wallet_ledger").insert({ user_id: ref.referrer_id, kind: "referral", amount_eur: s.referrer_eur, remaining_eur: s.referrer_eur, order_id: o.id, available_at: availableAt.toISOString(), expires_at: expiresAt.toISOString(), meta: { friend: o.user_id } });
  if (error && error.code !== "23505") { console.error(error); return; }
  await db.from("referrals").update({ status: "rewarded", order_id: o.id, rewarded_at: new Date().toISOString() }).eq("referred_id", o.user_id);
}

/** Bestellung erstattet oder storniert → Cashback/Prämie verfallen, eingelöstes Guthaben zurück */
export async function onOrderRefunded(db: any, orderId: string) {
  await db.from("wallet_ledger").update({ status: "void", remaining_eur: 0 }).eq("order_id", orderId).in("kind", ["cashback", "referral"]);
  await db.rpc("wallet_restore", { p_order: orderId });
  await db.from("referrals").update({ status: "void" }).eq("order_id", orderId);
}

/** Hat der Kunde Anspruch auf den Freundesrabatt? (geworben, noch keine bezahlte/laufende Empfehlungsbestellung) */
export async function friendDiscountPct(db: any, userId: string, s: WalletSettings) {
  if (!s.referral_enabled || !(s.friend_pct > 0)) return 0;
  const { data: ref } = await db.from("referrals").select("status").eq("referred_id", userId).maybeSingle();
  if (!ref || ref.status !== "signed") return 0;
  const { count } = await db.from("orders").select("id", { count: "exact", head: true }).eq("user_id", userId).in("status", ["paid", "fulfilled"]);
  if ((count ?? 0) > 0) return 0;
  const { count: used } = await db.from("orders").select("id", { count: "exact", head: true }).eq("user_id", userId).eq("referral", true).not("status", "in", "(cancelled,failed,refunded)");
  return (used ?? 0) > 0 ? 0 : s.friend_pct;
}
