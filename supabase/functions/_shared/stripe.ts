/* ==========================================================================
   pasaport.io – Stripe (ohne Bibliothek, direkt über die REST-Schnittstelle)
   --------------------------------------------------------------------------
   Secrets (trägt der Inhaber selbst in Supabase ein):
     PAYMENT_PROVIDER=stripe
     STRIPE_SECRET_KEY      sk_live_… bzw. sk_test_… (Testmodus → Test-eSIMs)
     STRIPE_WEBHOOK_SECRET  whsec_… (Webhook-Endpunkt …/functions/v1/stripe-webhook)
   Ablauf: Kasse legt Bestellungen „pending“ an → checkoutSession() → Kunde zahlt auf
   checkout.stripe.com → Webhook checkout.session.completed → Bestellungen „paid“,
   eSIM ausstellen bzw. Lounge-Buchung an den Partner, Pasaport Para gutschreiben.
   ========================================================================== */
import { env } from "./http.ts";

export const stripeOn = () => env("PAYMENT_PROVIDER") === "stripe" && !!env("STRIPE_SECRET_KEY");

/** Verschachtelte Werte als application/x-www-form-urlencoded (a[b][0][c]=…) */
function form(obj: Record<string, unknown>, prefix = "", out: string[] = []) {
  for (const [k, v] of Object.entries(obj)) {
    if (v === undefined || v === null) continue;
    const key = prefix ? `${prefix}[${k}]` : k;
    if (typeof v === "object") form(v as Record<string, unknown>, key, out);
    else out.push(`${encodeURIComponent(key)}=${encodeURIComponent(String(v))}`);
  }
  return out;
}

export async function stripeApi(path: string, params?: Record<string, unknown>, method = params ? "POST" : "GET", idem?: string) {
  const r = await fetch(`https://api.stripe.com/v1/${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${env("STRIPE_SECRET_KEY")}`,
      "Content-Type": "application/x-www-form-urlencoded",
      "Stripe-Version": "2024-06-20",
      ...(idem ? { "Idempotency-Key": idem } : {}),
    },
    body: params ? form(params).join("&") : undefined,
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`stripe ${r.status}: ${d?.error?.message || "error"}`);
  return d;
}

// Stripe-Sprachen der Kasse (sonst automatisch nach Browser)
const LOCALES: Record<string, string> = { tr: "tr", en: "en", de: "de", ru: "auto", ar: "auto", fr: "fr", es: "es", it: "it", pt: "pt-BR", nl: "nl", pl: "pl", ja: "ja", ko: "ko" };

// Hinweis über dem Bezahlknopf: sofortige Ausführung digitaler Inhalte (Widerrufsrecht) + Geld-zurück-Regel
const SUBMIT_NOTE: Record<string, string> = {
  tr: "Ödemeden sonra QR kodun hemen hesabında. eSIM'i yüklemediğin sürece {d} gün içinde paran iade edilir.",
  de: "Mit dem Bezahlen verlangst du die sofortige Bereitstellung des QR-Codes in deinem Konto. Solange die eSIM nicht installiert ist, bekommst du dein Geld innerhalb von {d} Tagen zurück.",
  en: "By paying you request immediate delivery of the QR code to your account. As long as the eSIM is not installed, you can get a refund within {d} days.",
  fr: "En payant, tu demandes la mise à disposition immédiate du QR code dans ton compte. Tant que l'eSIM n'est pas installée, tu es remboursé sous {d} jours.",
  es: "Al pagar solicitas la entrega inmediata del código QR en tu cuenta. Mientras la eSIM no esté instalada, te devolvemos el dinero en {d} días.",
  it: "Pagando richiedi la consegna immediata del codice QR nel tuo account. Finché l'eSIM non è installata, puoi avere il rimborso entro {d} giorni.",
  pt: "Ao pagar, você solicita a entrega imediata do QR code na sua conta. Enquanto a eSIM não for instalada, você recebe o reembolso em até {d} dias.",
  nl: "Door te betalen vraag je om directe levering van de QR-code in je account. Zolang de eSIM niet is geïnstalleerd, krijg je binnen {d} dagen je geld terug.",
  pl: "Płacąc, prosisz o natychmiastowe udostępnienie kodu QR na Twoim koncie. Dopóki eSIM nie jest zainstalowana, otrzymasz zwrot w ciągu {d} dni.",
  ru: "Оплачивая, вы просите сразу предоставить QR-код в вашем аккаунте. Пока eSIM не установлена, деньги можно вернуть в течение {d} дней.",
  ar: "بالدفع تطلب تسليم رمز QR فورًا في حسابك. طالما لم يتم تثبيت الـ eSIM يمكنك استرداد المال خلال {d} يومًا.",
  ja: "お支払いにより、QRコードをアカウントへすぐにお届けすることに同意します。eSIMを未インストールの場合、{d}日以内なら返金できます。",
  ko: "결제하면 QR 코드가 계정에 즉시 제공됩니다. eSIM을 설치하지 않았다면 {d}일 이내에 환불받을 수 있습니다.",
};

type Line = { id: string; title: string; amount: number };

/** Eine Stripe-Kasse für mehrere Bestellungen (gleiche Währung) */
export async function checkoutSession(o: { lines: Line[]; currency: string; email?: string; userId: string; lang: string; site: string; refundDays: number }) {
  const ids = o.lines.map((l) => l.id);
  const lang = LOCALES[o.lang] ? o.lang : "en";
  return await stripeApi("checkout/sessions", {
    mode: "payment",
    customer_email: o.email,
    client_reference_id: o.userId,
    locale: LOCALES[lang],
    line_items: Object.fromEntries(o.lines.map((l, i) => [i, {
      quantity: 1,
      price_data: { currency: o.currency.toLowerCase(), unit_amount: Math.round(l.amount * 100), product_data: { name: `pasaport.io · ${l.title}`.slice(0, 120) } },
    }])),
    metadata: { order_ids: ids.join(","), user_id: o.userId },
    payment_intent_data: { metadata: { order_ids: ids.join(","), user_id: o.userId }, description: `pasaport.io ${ids.map((x) => "PP-" + x.replace(/-/g, "").slice(0, 8).toUpperCase()).join(" ")}`.slice(0, 1000) },
    custom_text: { submit: { message: (SUBMIT_NOTE[lang] || SUBMIT_NOTE.en).replace("{d}", String(o.refundDays)) } },
    success_url: `${o.site}account.html?paid={CHECKOUT_SESSION_ID}`,
    cancel_url: `${o.site}account.html?paycancel=1`,
    expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
  }, "POST", `pp-${Math.floor(Date.now() / 60000)}-${ids.join("-")}`.slice(0, 255));
}

/** Rückzahlung (ganz oder teilweise) für eine Stripe-Zahlung */
export async function stripeRefund(paymentIntent: string, amount: number, orderId: string) {
  return await stripeApi("refunds", { payment_intent: paymentIntent, amount: Math.round(amount * 100), metadata: { order_id: orderId } }, "POST", `pp-refund-${orderId}`);
}

/** Webhook-Signatur prüfen (Stripe-Signature: t=…,v1=…), 5 Minuten Toleranz */
export async function verifyWebhook(raw: string, header: string, secret: string) {
  const parts = Object.fromEntries(header.split(",").map((p) => p.split("=", 2)).filter((p) => p.length === 2).map(([k, v]) => [k, v])) as Record<string, string>;
  const sigs = header.split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
  const t = Number(parts.t);
  if (!t || !sigs.length || Math.abs(Date.now() / 1000 - t) > 300) return false;
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${t}.${raw}`)));
  const hex = [...mac].map((b) => b.toString(16).padStart(2, "0")).join("");
  return sigs.some((s) => s.length === hex.length && [...s].reduce((acc, ch, i) => acc | (ch.charCodeAt(0) ^ hex.charCodeAt(i)), 0) === 0);
}
