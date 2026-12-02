/* ==========================================================================
   pasaport.io – Web Push an Partner-Geräte (ohne Zusatzbibliothek, nur Web Crypto)
   --------------------------------------------------------------------------
   Schlüssel: VAPID_PUBLIC_KEY (65 Byte, base64url) + VAPID_PRIVATE_KEY (32 Byte, base64url),
   optional VAPID_SUBJECT (mailto:…). Werden vom Workflow „Push-Schlüssel anlegen“ direkt in
   Supabase gespeichert – nie im Code/Chat.
   Verschlüsselung nach RFC 8291 (aes128gcm), Anmeldung beim Push-Dienst nach RFC 8292 (VAPID, ES256).
   ========================================================================== */
// deno-lint-ignore-file no-explicit-any
import { env } from "./http.ts";

const enc = new TextEncoder();
const b64u = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s: string) => { const t = s.replace(/-/g, "+").replace(/_/g, "/"); const p = atob(t + "===".slice((t.length + 3) % 4)); return Uint8Array.from(p, (c) => c.charCodeAt(0)); };
const cat = (...a: Uint8Array[]) => { const o = new Uint8Array(a.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of a) { o.set(x, i); i += x.length; } return o; };

export const pushOn = () => !!(env("VAPID_PUBLIC_KEY") && env("VAPID_PRIVATE_KEY"));
export const vapidPublic = () => env("VAPID_PUBLIC_KEY") || "";

async function hmac(key: Uint8Array, data: Uint8Array) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return new Uint8Array(await crypto.subtle.sign("HMAC", k, data));
}
// HKDF mit genau einem Block (alle benötigten Längen ≤ 32)
async function hkdf(salt: Uint8Array, ikm: Uint8Array, info: Uint8Array, len: number) {
  const prk = await hmac(salt, ikm);
  return (await hmac(prk, cat(info, new Uint8Array([1])))).slice(0, len);
}

let signKey: CryptoKey | null = null;
async function vapidKey() {
  if (signKey) return signKey;
  const pub = unb64u(vapidPublic());
  const jwk = { kty: "EC", crv: "P-256", d: env("VAPID_PRIVATE_KEY"), x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)), ext: true };
  signKey = await crypto.subtle.importKey("jwk", jwk, { name: "ECDSA", namedCurve: "P-256" }, false, ["sign"]);
  return signKey;
}
async function vapidHeader(endpoint: string) {
  const aud = new URL(endpoint).origin;
  const head = b64u(enc.encode(JSON.stringify({ typ: "JWT", alg: "ES256" })));
  const body = b64u(enc.encode(JSON.stringify({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: env("VAPID_SUBJECT") || "mailto:support@pasaport.io" })));
  const sig = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, await vapidKey(), enc.encode(`${head}.${body}`)));
  return `vapid t=${head}.${body}.${b64u(sig)}, k=${vapidPublic()}`;
}

/** Nachricht für ein Abo verschlüsseln (RFC 8291) */
async function encrypt(p256dh: string, authSecret: string, payload: Uint8Array) {
  const ua = unb64u(p256dh), auth = unb64u(authSecret);
  const eph = await crypto.subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, true, ["deriveBits"]) as CryptoKeyPair;
  const asPub = new Uint8Array(await crypto.subtle.exportKey("raw", eph.publicKey));
  const uaKey = await crypto.subtle.importKey("raw", ua, { name: "ECDH", namedCurve: "P-256" }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits({ name: "ECDH", public: uaKey }, eph.privateKey, 256));
  const ikm = await hkdf(auth, shared, cat(enc.encode("WebPush: info\0"), ua, asPub), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdf(salt, ikm, enc.encode("Content-Encoding: aes128gcm\0"), 16);
  const nonce = await hkdf(salt, ikm, enc.encode("Content-Encoding: nonce\0"), 12);
  const key = await crypto.subtle.importKey("raw", cek, "AES-GCM", false, ["encrypt"]);
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce }, key, cat(payload, new Uint8Array([2]))));
  const rs = new Uint8Array([0, 0, 0x10, 0]); // Datensatzgröße 4096
  return cat(salt, rs, new Uint8Array([asPub.length]), asPub, ct);
}

export type PushMsg = { title: string; body: string; url?: string; tag?: string; urgent?: boolean };

/** An alle Geräte eines Partners senden; abgelaufene Abos werden entfernt. Gibt Anzahl erfolgreicher Zustellungen zurück. */
export async function pushToPartner(db: any, partnerId: string, msg: PushMsg) {
  if (!pushOn() || !partnerId) return 0;
  const { data: subs } = await db.from("partner_push").select("*").eq("partner_id", partnerId).limit(20);
  let ok = 0;
  for (const s of subs ?? []) {
    try {
      const body = await encrypt(s.p256dh, s.auth, enc.encode(JSON.stringify(msg)));
      const r = await fetch(s.endpoint, {
        method: "POST",
        headers: { Authorization: await vapidHeader(s.endpoint), "Content-Encoding": "aes128gcm", "Content-Type": "application/octet-stream", TTL: "86400", Urgency: msg.urgent ? "high" : "normal" },
        body,
      });
      if (r.status === 404 || r.status === 410) { await db.from("partner_push").delete().eq("id", s.id); continue; }
      if (!r.ok) throw new Error(`push ${r.status}`);
      ok++;
      await db.from("partner_push").update({ last_ok_at: new Date().toISOString(), fails: 0 }).eq("id", s.id);
    } catch (err) {
      console.error("push", (err as Error).message);
      const fails = (s.fails ?? 0) + 1;
      if (fails >= 10) await db.from("partner_push").delete().eq("id", s.id);
      else await db.from("partner_push").update({ fails }).eq("id", s.id);
    }
  }
  return ok;
}
