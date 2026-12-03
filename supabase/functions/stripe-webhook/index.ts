/* ==========================================================================
   pasaport.io – Stripe-Webhook (ohne Anmeldung, nur mit gültiger Stripe-Signatur)
   --------------------------------------------------------------------------
   Endpunkt in Stripe → Entwickler → Webhooks: https://<projekt>.supabase.co/functions/v1/stripe-webhook
   Ereignisse: checkout.session.completed, checkout.session.async_payment_succeeded,
               checkout.session.async_payment_failed, checkout.session.expired
   Bezahlt → Bestellung „paid“ → eSIM ausstellen bzw. Lounge-Buchung an den Partner → Pasaport Para.
   Abgelaufen/fehlgeschlagen → Bestellung „cancelled“, eingelöstes Guthaben zurück.
   Stripe-Testmodus (livemode=false) → Bestellungen sind Tests (Test-eSIM nur mit ALLOW_TEST_ORDERS=true).
   ========================================================================== */
import { createClient } from "jsr:@supabase/supabase-js@2";
import { env } from "../_shared/http.ts";
import { verifyWebhook } from "../_shared/stripe.ts";
import { fulfillOrder } from "../_shared/esim-provider.ts";
import { alertAdmin, dispatchForOrder } from "../_shared/airport.ts";
import { onOrderPaid } from "../_shared/wallet.ts";

const db = createClient(env("SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY"));
const ok = (body: unknown = { received: true }, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

async function markPaid(session: any) {
  const ids = String(session.metadata?.order_ids ?? "").split(",").filter(Boolean).slice(0, 10);
  const test = session.livemode === false;
  const pi = typeof session.payment_intent === "string" ? session.payment_intent : session.payment_intent?.id ?? null;
  for (const id of ids) {
    // Nur offene Bestellungen dieser Sitzung (doppelte Webhooks ändern nichts)
    const { data: o } = await db.from("orders").update({ status: "paid", paid_at: new Date().toISOString(), payment_provider: "stripe", payment_ref: pi, ...(test ? { test: true } : {}) })
      .eq("id", id).eq("status", "pending").eq("payment_session", session.id).select("id, product, test").maybeSingle();
    if (!o) continue;
    try {
      if (o.product === "esim") {
        if (o.test && env("ALLOW_TEST_ORDERS") !== "true") { await alertAdmin(db, "Stripe-Testzahlung ohne Test-eSIM", [["Bestellung", id.slice(0, 8)], ["Hinweis", "ALLOW_TEST_ORDERS=true setzen, damit Testzahlungen eine Test-eSIM bekommen"]]); }
        else await fulfillOrder(db, id, { test: !!o.test });
      } else {
        await db.from("airport_bookings").update({ test: !!o.test }).eq("order_id", id);
        await dispatchForOrder(db, id, "stripe");
      }
    } catch (err) {
      // Zahlung ist da, Ausstellen schlug fehl → Team informieren (Panel: „eSIM ausstellen“)
      console.error(err);
      await alertAdmin(db, "Bezahlt, aber nicht ausgestellt", [["Bestellung", id.slice(0, 8)], ["Grund", (err as Error).message]]).catch(() => {});
    }
    await onOrderPaid(db, id).catch((e) => console.error(e));
  }
}

async function cancelOpen(session: any) {
  const ids = String(session.metadata?.order_ids ?? "").split(",").filter(Boolean).slice(0, 10);
  for (const id of ids) {
    const { data: o } = await db.from("orders").update({ status: "cancelled", updated_at: new Date().toISOString() })
      .eq("id", id).eq("status", "pending").eq("payment_session", session.id).select("id, wallet_used").maybeSingle();
    if (!o) continue;
    if (Number(o.wallet_used) > 0) await db.rpc("wallet_restore", { p_order: id });
    await db.from("airport_bookings").update({ status: "cancelled" }).eq("order_id", id).eq("status", "new");
  }
}

Deno.serve(async (req) => {
  if (req.method !== "POST") return ok({ error: "method" }, 405);
  const secret = env("STRIPE_WEBHOOK_SECRET");
  if (!secret) return ok({ error: "not_configured" }, 503);
  const raw = await req.text();
  if (!(await verifyWebhook(raw, req.headers.get("stripe-signature") ?? "", secret))) return ok({ error: "signature" }, 400);
  const ev = JSON.parse(raw);
  const s = ev.data?.object ?? {};
  try {
    if (ev.type === "checkout.session.completed" && s.payment_status === "paid") await markPaid(s);
    else if (ev.type === "checkout.session.async_payment_succeeded") await markPaid(s);
    else if (ev.type === "checkout.session.expired" || ev.type === "checkout.session.async_payment_failed") await cancelOpen(s);
  } catch (err) {
    console.error(err);
    return ok({ error: "server" }, 500); // Stripe versucht es später erneut
  }
  return ok();
});
