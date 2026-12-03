/* ==========================================================================
   pasaport.io – Kundenkonto (nur auf account.html geladen)
   Anmeldung: E-Mail + Passwort mit 6-stelligem Code, Google, Apple (Supabase Auth)
   Profil: gebuchte eSIMs mit QR-Code, Verbrauch, Restlaufzeit; Bestellungen; Einstellungen
   Wird von app.js mit window.PP_ACCOUNT(ctx) gestartet.
   ========================================================================== */
window.PP_ACCOUNT = function (ctx) {
  "use strict";
  const { root, A, esc, icon, flag, LANG, LOCALE, LANGS, CUR, ESIM, toast, cfg } = ctx;
  const T = ctx.t || ((k) => k);
  // Kopfzeile: „Anmelden“ ↔ „Mein Konto“ (nach Google/Apple-Anmeldung entsteht die Sitzung erst hier)
  const navState = (inn) => document.querySelectorAll(".nav__login, .nav__account").forEach((n) => { n.textContent = T(inn ? "myAccount" : "login"); });
  // Tarifname aus der Bestellung in die Kundensprache: „2 GB/day · 7“ → „2 GB/Tag · 7 Tage“, „Unlimited“ → „Unbegrenzt“
  const planTitle = (t) => String(t).replace(/^([0-9.]+) GB[/]day/, (m, g) => A("perDay", { gb: g })).replace(/^Unlimited/, A("unlimited")).replace(/·\s*(\d+)$/, (m, n) => "· " + A("days", { n }));
  const $ = (s, el = root) => el.querySelector(s);
  const $$ = (s, el = root) => [...el.querySelectorAll(s)];
  const params = new URLSearchParams(location.search);
  const here = location.origin + location.pathname;
  const fmtDate = (d) => { try { return new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "long", year: "numeric" }).format(new Date(d)); } catch (_) { return d; } };
  const fmtTime = (d) => { try { return new Intl.DateTimeFormat(LOCALE, { hour: "2-digit", minute: "2-digit" }).format(new Date(d)); } catch (_) { return ""; } };
  const money = (n, c) => { try { return new Intl.NumberFormat(LOCALE, { style: "currency", currency: c, currencyDisplay: "narrowSymbol" }).format(n); } catch (_) { return `${n} ${c}`; } };
  const gb = (mb) => { const v = Number(mb || 0) / 1024; return `${v >= 10 ? v.toFixed(0) : v.toFixed(v ? 1 : 0).replace(/\.0$/, "")} GB`.replace(".", LOCALE.startsWith("en") ? "." : ","); };
  const countryName = (c) => ESIM.countries.find((x) => x.code === c)?.name || (c || "").toUpperCase();

  if (!cfg?.url || !cfg?.anonKey || !window.supabase) {
    root.innerHTML = `<div class="acct-card acct-card--center"><h1 class="acct-title">${esc(A("title"))}</h1><p class="acct-sub">${esc(A("notConfigured"))}</p></div>`;
    return;
  }
  const sb = window.supabase.createClient(cfg.url, cfg.anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } });
  // Nur Anmeldewege zeigen, die in Supabase wirklich eingeschaltet sind (sonst landet man auf einer Fehlerseite)
  let enabled = { google: false, apple: false };
  const providersReady = fetch(`${cfg.url}/auth/v1/settings`, { headers: { apikey: cfg.anonKey } })
    .then((r) => r.json()).then((s) => { enabled = { google: !!s.external?.google, apple: !!s.external?.apple }; }).catch(() => {});
  // Fehler aus einer abgebrochenen Google/Apple-Anmeldung (…#error=…) verständlich anzeigen
  const oauthError = new URLSearchParams(location.hash.slice(1)).get("error_description") || params.get("error_description");

  // Alte Kauf-Links (account.html?buy=…&plan=…) bestellen nicht mehr direkt – ein fremder Link könnte sonst
  // nach der Anmeldung eine Bestellung auslösen. Sie legen das Paket nur in den Warenkorb und öffnen ihn.
  if (params.get("buy") && params.get("plan")) {
    try {
      const c = JSON.parse(localStorage.getItem("pp_cart") || "[]");
      if (Array.isArray(c) && c.length < 10) c.push({ item: String(params.get("buy")).slice(0, 60), plan: String(params.get("plan")).slice(0, 80), at: Date.now() });
      localStorage.setItem("pp_cart", JSON.stringify(c));
    } catch (_) {}
    location.replace("index.html?cart=1");
    return;
  }
  // Kasse aus dem Warenkorb: account.html?cart=1 – Artikel und geprüfter Rabattcode liegen im Browser (app.js)
  const readLS = (k) => { try { return JSON.parse(localStorage.getItem(k) || "null"); } catch (_) { return null; } };
  if (params.has("cart")) {
    const items = (readLS("pp_cart") || []).filter((x) => x && x.item && x.plan).slice(0, 10);
    const c = readLS("pp_cart_coupon");
    const useWallet = readLS("pp_use_wallet") !== "0";
    if (items.length) { try { sessionStorage.setItem("pp_buy", JSON.stringify({ cart: items.map((x) => ({ item: x.item, plan: x.plan })), coupon: c?.code, couponFor: c?.for, useWallet })); } catch (_) {} }
    history.replaceState(null, "", location.pathname + location.hash);
  }
  const pendingBuy = () => { try { return JSON.parse(sessionStorage.getItem("pp_buy") || "null"); } catch (_) { return null; } };
  // Rückkehr von der Stripe-Kasse: ?paid=<Sitzung> bzw. ?paycancel=1
  const paidSession = params.get("paid"), payCancel = params.has("paycancel");
  if (paidSession || payCancel) history.replaceState(null, "", location.pathname + location.hash);
  // Bezahlte Artikel aus dem Warenkorb nehmen (Liste wurde vor der Weiterleitung gemerkt)
  const dropPaidFromCart = () => {
    try {
      const pay = JSON.parse(sessionStorage.getItem("pp_paying") || "null"); if (!pay) return;
      const left = readLS("pp_cart") || [];
      for (const it of pay.items || []) { const at = left.findIndex((x) => x.item === it.item && x.plan === it.plan); if (at >= 0) left.splice(at, 1); }
      localStorage.setItem("pp_cart", JSON.stringify(left));
      if (pay.coupon) localStorage.removeItem("pp_cart_coupon");
      sessionStorage.removeItem("pp_paying");
    } catch (_) {}
  };
  // Offene Bestellungen gesammelt bei Stripe bezahlen → Weiterleitung zur Kasse
  async function goPay(orderIds, items, coupon) {
    toast(A("payRedirect"));
    const r = await api("POST", { action: "pay", orders: orderIds, lang: LANG });
    if (!r.url) throw new Error(r.error || "server");
    try { sessionStorage.setItem("pp_paying", JSON.stringify({ items, coupon: !!coupon, session: r.session })); } catch (_) {}
    location.href = r.url;
    return true;
  }

  /* ---------- Fehlertexte ---------- */
  const errText = (e) => {
    const m = String(e?.message || e || "").toLowerCase();
    if (/invalid login|invalid credentials/.test(m)) return A("errInvalid");
    if (/disposable_email/.test(m)) return A("errDisposable");
    if (/captcha/.test(m)) return A("errCaptcha");
    if (/already registered|already exists|user_already_exists/.test(m)) return A("errExists");
    if (/password/.test(m) && /(weak|short|least|characters)/.test(m)) return A("errWeak");
    if (/token|otp|expired|invalid code/.test(m)) return A("errCode");
    if (/rate|too many|security purposes/.test(m)) return A("errRate");
    if (/fetch|network/.test(m)) return A("errNetwork");
    return A("errGeneric");
  };
  const userErr = (text) => Object.assign(new Error(text), { user: true }); // Meldung direkt anzeigen
  const strong = (p) => p.length >= 8 && /[a-zA-ZğüşöçıİĞÜŞÖÇ\p{L}]/u.test(p) && /\d/.test(p);

  /* ---------- Bausteine ---------- */
  const field = (name, type, label, extra = "") => `
    <label class="acct-field"><span>${esc(label)}</span>
      <input name="${name}" type="${type}" ${extra} required>
    </label>`;
  const pwField = (name, label, auto) => `
    <label class="acct-field"><span>${esc(label)}</span>
      <span class="acct-pw"><input name="${name}" type="password" autocomplete="${auto}" minlength="8" required>
      <button type="button" class="acct-eye" data-eye aria-label="${esc(A("showPassword"))}">${eye}</button></span>
    </label>`;
  const eye = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/></svg>`;
  const socialHtml = () => !enabled.google && !enabled.apple ? "" : `
    <div class="acct-social">
      ${enabled.google ? `<button type="button" class="acct-oauth" data-oauth="google"><svg viewBox="0 0 24 24"><path fill="#EA4335" d="M12 10.2v3.9h5.4c-.2 1.3-1.6 3.8-5.4 3.8-3.2 0-5.9-2.7-5.9-6s2.7-6 5.9-6c1.9 0 3.1.8 3.8 1.5l2.6-2.5C16.8 3.4 14.6 2.4 12 2.4 6.7 2.4 2.4 6.7 2.4 12s4.3 9.6 9.6 9.6c5.5 0 9.2-3.9 9.2-9.4 0-.6-.1-1.1-.2-1.6H12Z"/></svg>${esc(A("google"))}</button>` : ""}
      ${enabled.apple ? `<button type="button" class="acct-oauth acct-oauth--apple" data-oauth="apple"><svg viewBox="0 0 24 24"><path fill="currentColor" d="M16.4 12.7c0-2.4 2-3.6 2.1-3.7-1.1-1.7-2.9-1.9-3.5-1.9-1.5-.2-2.9.9-3.7.9-.8 0-1.9-.9-3.2-.8-1.6 0-3.1 1-4 2.4-1.7 3-.4 7.4 1.2 9.8.8 1.2 1.8 2.5 3 2.4 1.2 0 1.7-.8 3.1-.8 1.5 0 1.9.8 3.2.8 1.3 0 2.2-1.2 3-2.4.9-1.4 1.3-2.7 1.3-2.8-.1 0-2.5-1-2.5-3.9ZM14 5.6c.7-.8 1.1-1.9 1-3-1 0-2.1.7-2.8 1.5-.6.7-1.2 1.8-1 2.9 1 .1 2.1-.6 2.8-1.4Z"/></svg>${esc(A("apple"))}</button>` : ""}
    </div>
    <div class="acct-or"><span>${esc(A("or"))}</span></div>`;
  /* ---------- Bot-Schutz: Lockfeld + Mindestzeit + optional Cloudflare Turnstile ---------- */
  // Lockfeld „website“ ist für Menschen unsichtbar; Bots füllen es aus. Turnstile nur, wenn auth.json einen Schlüssel hat
  // (GitHub-Variable TURNSTILE_SITE_KEY + in Supabase Auth → Bot and Abuse Protection eingeschaltet).
  const TS_KEY = cfg?.turnstile || "";
  const guard = () => `<input class="acct-hp" name="pp_hpf" type="text" tabindex="-1" autocomplete="off" aria-hidden="true">${TS_KEY ? `<div class="acct-captcha"></div>` : ""}`;
  let tsLoad = null;
  const tsReady = () => (tsLoad ||= new Promise((res, rej) => {
    if (window.turnstile) return res();
    const sc = document.createElement("script");
    sc.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"; sc.async = true;
    sc.onload = () => res(); sc.onerror = () => { tsLoad = null; rej(new Error("captcha")); };
    document.head.appendChild(sc);
  }));
  async function captchaMount() {
    const box = TS_KEY && root.querySelector(".acct-captcha");
    if (!box || box.dataset.w) return;
    try { await tsReady(); box.dataset.w = window.turnstile.render(box, { sitekey: TS_KEY, language: LANG, theme: document.documentElement.dataset.theme === "light" ? "light" : "dark", size: "flexible" }); } catch (_) {}
  }
  const captcha = () => {
    if (!TS_KEY) return undefined;
    const box = root.querySelector(".acct-captcha");
    const t = box?.dataset.w && window.turnstile ? window.turnstile.getResponse(box.dataset.w) : "";
    if (!t) throw userErr(A("errCaptcha"));
    return t;
  };
  const captchaReset = () => { const box = root.querySelector(".acct-captcha"); if (box?.dataset.w) try { window.turnstile.reset(box.dataset.w); } catch (_) {} };
  const isBot = (f, kind) => (f.pp_hpf && f.pp_hpf.value) || (kind !== "login" && Date.now() - (state.shownAt || 0) < 1500); // Login: gespeicherte Passwörter sind schnell

  const shell = (title, sub, body, foot = "") => `
    <div class="acct-card">
      <a class="acct-logo" href="index.html" aria-label="pasaport.io"><svg class="logo__mark"><use href="#i-pass"/></svg></a>
      <h1 class="acct-title">${esc(title)}</h1>
      ${sub ? `<p class="acct-sub">${sub}</p>` : ""}
      ${pendingBuy() ? `<p class="acct-note">${esc(A("buyLogin"))}</p>` : ""}
      ${body}
      <p class="acct-msg" role="alert" aria-live="polite"></p>
      ${foot ? `<div class="acct-foot">${foot}</div>` : ""}
    </div>`;
  const say = (text, ok) => { const m = $(".acct-msg"); if (m) { m.textContent = text || ""; m.classList.toggle("is-ok", !!ok); } };
  const busy = (form, on) => { const b = $("button[type=submit]", form); if (b) { b.disabled = on; b.classList.toggle("is-busy", on); } };
  const go = (view, data) => { state.data = data || {}; location.hash = view; render(); };
  const state = { view: "", data: {}, account: null, tab: ["esims", "orders", "wallet", "profile"].includes(new URLSearchParams(location.search).get("tab")) ? new URLSearchParams(location.search).get("tab") : "esims" };

  /* ---------- Ansichten: Anmeldung ---------- */
  const views = {
    login: () => shell(A("loginTitle"), esc(A("loginSub")), `${socialHtml()}
      <form data-form="login" novalidate>
        ${field("email", "email", A("email"), 'autocomplete="email" inputmode="email"')}
        ${pwField("password", A("password"), "current-password")}
        <a class="acct-link acct-forgot" href="#forgot">${esc(A("forgot"))}</a>
        ${guard()}
        <button class="btn btn--green acct-submit" type="submit">${esc(A("login"))}</button>
      </form>`, `${esc(A("noAccount"))} <a class="acct-link" href="#register">${esc(A("register"))}</a>`),

    register: () => shell(A("registerTitle"), esc(A("registerSub")), `${socialHtml()}
      <form data-form="register" novalidate>
        ${field("name", "text", A("name"), 'autocomplete="name" maxlength="120"')}
        ${field("email", "email", A("email"), 'autocomplete="email" inputmode="email"')}
        ${pwField("password", A("password"), "new-password")}
        <p class="acct-hint">${esc(A("passwordHint"))}</p>
        <label class="acct-check"><input type="checkbox" name="terms"> <span>${esc(A("termsAccept"))}</span></label>
        <label class="acct-check"><input type="checkbox" name="marketing"> <span>${esc(A("marketing"))}</span></label>
        ${guard()}
        <button class="btn btn--green acct-submit" type="submit">${esc(A("register"))}</button>
      </form>`, `${esc(A("haveAccount"))} <a class="acct-link" href="#login">${esc(A("login"))}</a>`),

    verify: () => shell(A("verifyTitle"), A("verifySub", { email: `<b>${esc(state.data.email || "")}</b>` }), `
      <form data-form="verify" novalidate>
        <label class="acct-field"><span>${esc(A("code"))}</span>
          <input name="code" class="acct-code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]*" maxlength="8" required></label>
        <button class="btn btn--green acct-submit" type="submit">${esc(A("verify"))}</button>
      </form>
      ${TS_KEY ? `<div class="acct-captcha"></div>` : ""}
      <button type="button" class="acct-link acct-resend" data-resend="signup">${esc(A("resend"))}</button>`,
      `<a class="acct-link" href="#login">${esc(A("back"))}</a>`),

    forgot: () => shell(A("forgotTitle"), esc(A("forgotSub")), `
      <form data-form="forgot" novalidate>
        ${field("email", "email", A("email"), 'autocomplete="email" inputmode="email"')}
        ${guard()}
        <button class="btn btn--green acct-submit" type="submit">${esc(A("sendCode"))}</button>
      </form>`, `<a class="acct-link" href="#login">${esc(A("back"))}</a>`),

    reset: () => shell(A("resetTitle"), state.data.email ? A("resetSub", { email: `<b>${esc(state.data.email)}</b>` }) : esc(A("resetSubLink")), `
      <form data-form="reset" novalidate>
        ${state.data.email ? `<label class="acct-field"><span>${esc(A("code"))}</span><input name="code" class="acct-code" inputmode="numeric" autocomplete="one-time-code" maxlength="8" required></label>` : ""}
        ${pwField("password", A("newPassword"), "new-password")}
        <p class="acct-hint">${esc(A("passwordHint"))}</p>
        <button class="btn btn--green acct-submit" type="submit">${esc(A("savePassword"))}</button>
      </form>
      ${state.data.email && TS_KEY ? `<div class="acct-captcha"></div>` : ""}
      ${state.data.email ? `<button type="button" class="acct-link acct-resend" data-resend="recovery">${esc(A("resend"))}</button>` : ""}`,
      `<a class="acct-link" href="#login">${esc(A("back"))}</a>`),
  };

  /* ---------- Ansicht: Profil ---------- */
  const statusLabel = (s) => A("status_" + s);
  // Nachladen: nur echte eSIMs mit ICCID, die noch laufen (nicht abgelaufen/storniert, keine Tagespässe)
  const canTopup = (e) => e.iccid && !e.test && !e.unlimited && ["ready", "installed", "active", "depleted"].includes(e.status);
  function esimCard(e) {
    const total = Number(e.data_total_mb || 0), used = Math.min(total || Infinity, Number(e.data_used_mb || 0));
    const pct = total ? Math.round((used / total) * 100) : 0;
    const left = Math.max(0, total - used);
    const live = ["active", "installed"].includes(e.status);
    return `
      <article class="esim ${"esim--" + esc(e.status)}">
        <header class="esim__head">
          ${e.country && e.country.length === 2 ? `<img class="esim__flag" src="${flag(e.country)}" alt="">` : `<span class="esim__flag esim__flag--globe">${icon("globe")}</span>`}
          <div><h3>${esc(countryName(e.country))}</h3><p>${esc(e.plan_name ? planTitle(e.plan_name) : "")}</p></div>
          <span class="esim__badge">${esc(statusLabel(e.status))}</span>
        </header>
        ${e.test ? `<p class="esim__test">${esc(A("testBadge"))}</p>` : ""}
        ${e.status === "processing" ? `<p class="esim__test">${esc(A("processingNote"))}</p>` : ""}
        ${e.unlimited ? `
        <div class="esim__usage">
          <div class="esim__bar esim__bar--unl" aria-hidden="true"><i style="width:100%"></i></div>
          <div class="esim__nums"><span>${esc(A("dataUsedUnl", { used: gb(Number(e.data_used_mb || 0)) }))}</span><b>${esc(A("unlimited"))}</b></div>
        </div>` : `
        <div class="esim__usage">
          <div class="esim__bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><i style="width:${pct}%"></i></div>
          <div class="esim__nums"><span>${esc(A("dataUsed", { used: gb(used), total: gb(total) }))}</span><b>${esc(A("dataLeft", { left: gb(left) }))}</b></div>
        </div>`}
        <dl class="esim__facts">
          <div><dt>${esc(A("remaining"))}</dt><dd>${e.days_left != null ? esc(A("daysLeft", { n: e.days_left })) : esc(A("validity", { n: e.validity_days || "–" }))}</dd></div>
          <div><dt>${esc(A("validUntilLabel"))}</dt><dd>${e.expires_at ? esc(fmtDate(e.expires_at)) : esc(A("startsOnUse"))}</dd></div>
          <div><dt>ICCID</dt><dd class="esim__mono">${esc(e.iccid || "–")}</dd></div>
        </dl>
        <div class="esim__actions">
          ${e.lpa && !["expired", "cancelled"].includes(e.status) ? `<button type="button" class="btn btn--green btn--sm" data-qr="${esc(e.id)}">${icon("qr")} ${esc(A("showQr"))}</button>` : ""}
          ${canTopup(e) ? `<button type="button" class="btn btn--line btn--sm" data-topup="${esc(e.id)}">${icon("plus")} ${esc(A("topupBtn"))}</button>` : ""}
          <a class="btn btn--line btn--sm" href="install.html">${esc(A("install"))}</a>
        </div>
        ${e.usage_checked_at && live ? `<p class="esim__upd">${esc(A("updated", { time: fmtTime(e.usage_checked_at) }))}</p>` : ""}
      </article>`;
  }
  /* ---------- Pasaport Para + Freunde werben ---------- */
  function walletView(a, W) {
    const P = W.program || {}, eur = (v) => money(v, "EUR");
    const link = W.referral ? `${location.origin}${location.pathname.replace(/account\.html$/, "")}?ref=${W.referral.code}` : "";
    const kindTxt = (h) => A("wk_" + h.kind) + (h.status === "void" ? ` · ${A("wVoid")}` : "");
    const rowSt = (h) => h.amount_eur > 0 && h.status === "active" && new Date(h.available_at) > new Date() ? ` · ${A("wPendingUntil", { date: fmtDate(h.available_at) })}` : h.amount_eur > 0 && h.expires_at && h.status === "active" ? ` · ${A("wValidUntil", { date: fmtDate(h.expires_at) })}` : "";
    const canClaim = !W.friendPct && P.referral && (a.orders || []).every((o) => !["paid", "fulfilled", "refunded"].includes(o.status)) && Date.now() - new Date(a.user.created_at).getTime() < 30 * 864e5;
    return `
      <div class="wallet">
        <section class="acct-panel wallet__card">
          <p class="wallet__label">${icon("wallet")} ${esc(A("walletName"))}</p>
          <p class="wallet__bal">${esc(eur(W.available))}</p>
          <p class="acct-hint">${esc(A("wAvailable"))}${W.pending > 0 ? ` · <b>${esc(eur(W.pending))}</b> ${esc(A("wPending"))}` : ""}${W.nextExpiry && W.nextExpiryAmount > 0 ? ` · ${esc(A("wExpires", { v: eur(W.nextExpiryAmount), date: fmtDate(W.nextExpiry) }))}` : ""}</p>
          ${P.enabled ? `<p class="wallet__how">${esc(P.promo ? A("wHowPromo", { pct: P.pct, base: P.basePct, date: fmtDate(P.promoTo) }) : A("wHow", { pct: P.pct }))}</p>
          <ul class="wallet__rules"><li>${esc(A("wRule1", { days: P.refundDays }))}</li><li>${esc(A("wRule2", { months: Math.round((P.validityDays || 365) / 30.4) }))}</li><li>${esc(A("wRule3"))}</li></ul>` : ""}
          ${W.friendPct ? `<p class="cart__msg cart__msg--ok">${icon("check")} ${esc(A("refYouGet", { pct: W.friendPct }))}</p>` : ""}
        </section>
        ${W.referral ? `
        <section class="acct-panel wallet__ref">
          <h3>${esc(A("refTitle"))}</h3>
          <p class="acct-hint">${esc(A("refText", { pct: P.referral?.friendPct ?? 10, eur: eur(P.referral?.referrerEur ?? 3) }))}</p>
          <div class="wallet__code"><code>${esc(W.referral.code)}</code><button type="button" class="btn btn--green btn--sm" data-ref-share="${esc(link)}">${icon("share")} ${esc(A("refShare"))}</button><button type="button" class="btn btn--line btn--sm" data-ref-copy="${esc(link)}">${esc(A("refCopy"))}</button></div>
          <p class="acct-hint">${esc(A("refStats", { n: W.referral.invited, r: W.referral.rewarded }))}</p>
        </section>` : ""}
        ${canClaim ? `
        <form class="acct-panel" data-form="refclaim">
          <h3>${esc(A("refHave"))}</h3>
          <label class="acct-field"><span>${esc(A("refCode"))}</span><input name="code" maxlength="16" autocomplete="off"></label>
          <button class="btn btn--line acct-submit" type="submit">${esc(A("refRedeem"))}</button>
          <p class="acct-msg" role="status"></p>
        </form>` : ""}
        <section class="acct-panel">
          <h3>${esc(A("wHistory"))}</h3>
          ${(W.history || []).length ? `<ul class="wallet__hist">${W.history.map((h) => `<li class="${h.status === "void" ? "is-void" : ""}"><span>${esc(kindTxt(h))}<small>${esc(fmtDate(h.created_at))}${esc(rowSt(h))}${h.note ? " · " + esc(h.note) : ""}</small></span><b class="${h.amount_eur < 0 ? "is-neg" : ""}">${h.amount_eur > 0 ? "+" : "−"}${esc(eur(Math.abs(h.amount_eur)))}</b></li>`).join("")}</ul>` : `<p class="acct-hint">${esc(A("wEmpty"))}</p>`}
        </section>
      </div>`;
  }

  /* ---------- Hilfe: Lina, Geräte-Check, Ratgeber ---------- */
  const GUIDES = ["what-is-esim", "esim-activate", "esim-compatible-phone", "esim-countries", "esim-settings", "esim-technical"];
  const LINA_Q = ["esim-not-working", "data-roaming", "when-activate"];
  function helpView() {
    const posts = (ctx.BLOG?.posts || []);
    const guides = GUIDES.map((id) => posts.find((p) => p.id === id)).filter((p) => p && p.title);
    const faqs = ctx.AI?.faqs || [];
    const qs = LINA_Q.map((id) => faqs.find((f) => f.id === id)).filter(Boolean);
    const lina = ctx.PERSONA?.name || "Lina";
    // Bild: Handy mit QR-Code und Haken (eigene Zeichnung, kein Fremdbild)
    const art = `<svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="54" fill="rgba(46,245,138,.10)"/>
      <rect x="36" y="14" width="48" height="92" rx="10" fill="#0e1512" stroke="#2ef58a" stroke-width="2.5"/><rect x="52" y="19" width="16" height="4" rx="2" fill="#2ef58a" opacity=".5"/>
      <g fill="#2ef58a"><rect x="45" y="36" width="12" height="12" rx="2"/><rect x="63" y="36" width="12" height="12" rx="2"/><rect x="45" y="54" width="12" height="12" rx="2"/>
      <rect x="63" y="54" width="4" height="4"/><rect x="71" y="54" width="4" height="4"/><rect x="67" y="58" width="4" height="4"/><rect x="63" y="62" width="4" height="4"/><rect x="71" y="62" width="4" height="4"/></g>
      <g fill="#0e1512"><rect x="48" y="39" width="6" height="6"/><rect x="66" y="39" width="6" height="6"/><rect x="48" y="57" width="6" height="6"/></g>
      <rect x="45" y="76" width="30" height="4" rx="2" fill="#2ef58a" opacity=".35"/><rect x="45" y="84" width="20" height="4" rx="2" fill="#2ef58a" opacity=".2"/>
      <circle cx="86" cy="86" r="15" fill="#2ef58a"/><path d="m79 86 5 5 9-10" fill="none" stroke="#0a0d0c" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    const devArt = `<svg viewBox="0 0 120 120" aria-hidden="true"><circle cx="60" cy="60" r="54" fill="rgba(46,245,138,.10)"/>
      <rect x="34" y="14" width="48" height="92" rx="10" fill="#0e1512" stroke="#2ef58a" stroke-width="2.5"/><rect x="50" y="19" width="16" height="4" rx="2" fill="#2ef58a" opacity=".5"/>
      <rect x="44" y="40" width="28" height="22" rx="4" fill="none" stroke="#2ef58a" stroke-width="2.5"/><path d="M50 46h16M50 51h16M50 56h10" stroke="#2ef58a" stroke-width="2" stroke-linecap="round" opacity=".7"/>
      <circle cx="84" cy="80" r="14" fill="none" stroke="#2ef58a" stroke-width="3"/><path d="m94 90 8 8" stroke="#2ef58a" stroke-width="4" stroke-linecap="round"/><path d="m78 80 4 4 7-8" fill="none" stroke="#2ef58a" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    return `
      <div class="acct-help">
        <div class="acct-swipe" tabindex="0">
        <a class="acct-install acct-swipe__card" href="install.html">
          <span class="acct-install__art">${art}</span>
          <span class="acct-install__txt"><b>${esc(A("helpInstallTitle"))}</b><span>${esc(A("helpInstallText"))}</span><span class="acct-install__go">${esc(A("helpInstallBtn"))} ${icon("arrow")}</span></span>
        </a>
        <button type="button" class="acct-install acct-swipe__card" data-open-device-check>
          <span class="acct-install__art">${devArt}</span>
          <span class="acct-install__txt"><b>${esc(A("helpDeviceTitle"))}</b><span>${esc(A("helpDeviceText"))}</span><span class="acct-install__go">${esc(A("helpDeviceBtn"))} ${icon("arrow")}</span></span>
        </button>
        </div>
        <section class="acct-lina">
          <div class="acct-lina__head">
            <img class="acct-lina__av" src="img/lina-avatar.webp" alt="" width="40" height="40" loading="lazy">
            <div class="acct-lina__txt"><p class="acct-lina__hi">${esc(A("helpLinaHi", { name: lina }))}</p><p>${esc(A("helpLinaText"))}</p></div>
            <a class="acct-lina__btn" href="index.html#assistant" data-lina-open aria-label="${esc(A("helpLinaBtn", { name: lina }))}">${icon("chat")}<span>${esc(A("helpLinaBtn", { name: lina }))}</span></a>
          </div>
          ${qs.length ? `<div class="acct-lina__qs">${qs.map((f) => `<a href="index.html?faq=${encodeURIComponent(f.id)}#assistant" data-lina-open="${esc(f.id)}">${esc(f.question)}</a>`).join("")}</div>` : ""}
        </section>
        ${guides.length ? `
        <section class="acct-guides">
          <div class="acct-guides__head"><h3>${esc(A("helpGuidesTitle"))}</h3><a class="link-arrow" href="blog.html">${esc(A("helpGuidesAll"))} ${icon("arrow")}</a></div>
          <div class="acct-guides__grid">${guides.map((p) => `
            <a class="acct-guide" href="blog.html?p=${encodeURIComponent(p.id)}">
              <span class="acct-guide__meta">${esc(p.category || "")}${p.readTime ? ` · ${esc(p.readTime)}` : ""}</span>
              <b>${esc(p.title)}</b>
              ${icon("chev-r")}
            </a>`).join("")}</div>
        </section>` : ""}
      </div>`;
  }

  function profileView() {
    const a = state.account, p = a.profile || {}, name = (p.full_name || "").split(" ")[0];
    const W = a.wallet || null;
    const tabs = [["esims", A("tabEsims")], ["orders", A("tabOrders")], ...(W?.program?.enabled || W?.referral ? [["wallet", A("tabWallet")]] : []), ["profile", A("tabProfile")]];
    let body = "";
    if (state.tab === "esims") {
      body = a.esims.length ? `<div class="esim-grid">${a.esims.map(esimCard).join("")}</div>`
        : `<div class="acct-empty">${icon("sim")}<h3>${esc(A("emptyTitle"))}</h3><p>${esc(A("emptyText"))}</p><a class="btn btn--green" href="index.html#esim">${esc(A("emptyCta"))}</a></div>`;
    } else if (state.tab === "wallet" && W) {
      body = walletView(a, W);
    } else if (state.tab === "orders") {
      // Retoure: nur bezahlte Bestellungen innerhalb der Frist, deren eSIM noch nicht installiert ist
      const refundable = (o) => {
        if (!["paid", "fulfilled"].includes(o.status)) return false;
        if (Date.now() - new Date(o.created_at).getTime() > (a.refundDays || 30) * 864e5) return false;
        if ((a.bookings || []).some((x) => x.order_id === o.id && x.status === "delivered")) return false;
        return !(a.esims || []).some((e) => e.order_id === o.id && (!["processing", "ready", "cancelled"].includes(e.status) || e.activated_at));
      };
      body = a.orders.length ? `<div class="orders">${a.orders.map((o) => {
        const rr = (a.refunds || []).find((r) => r.order_id === o.id);
        const bk = (a.bookings || []).find((x) => x.order_id === o.id);
        const isAir = String(o.item_key || "").startsWith("airport:");
        return `
        <div class="order order--wrap"><div><b>${esc(isAir ? `${A("bkTitle")} · ${(o.item_key || "").split(":")[1]}` : countryName((o.item_key || "").split(":")[1]))}</b><span>${esc(fmtDate(o.created_at))} · ${esc(planTitle(o.title || ""))}</span><span class="order__no">${esc(A("orderNo"))} <b>PP-${esc(String(o.id).replace(/-/g, "").slice(0, 8).toUpperCase())}</b></span></div>
        <div class="order__right"><b>${esc(money(o.amount, o.currency))}</b>${Number(o.wallet_used) > 0 ? `<span class="acct-hint">${esc(A("walletUsedLine", { v: money(o.wallet_used, o.currency) }))}</span>` : ""}${o.referral ? `<span class="acct-hint">${esc(A("refDiscountLine"))}</span>` : ""}<span class="order__st order__st--${esc(o.status)}">${esc(A("order_" + o.status))}${o.test ? " · Test" : ""}</span></div>
        ${bk ? `<div class="order__voucher"><span class="order__st order__st--${bk.status === "delivered" ? "fulfilled" : bk.status === "failed" ? "failed" : "pending"}">${esc(A("bk_" + bk.status))}</span> <span class="acct-hint">${esc(bk.travel_date)}${bk.travel_time ? " · " + esc(bk.travel_time) : ""}${bk.flight ? " · " + esc(bk.flight) : ""} · ${bk.persons}×</span>
          ${(bk.files || []).length ? `<div class="order__files">${bk.files.map((f, i) => `<a class="btn btn--green btn--sm" href="${esc(f.url)}" target="_blank" rel="noopener">${icon("qr")} ${esc(A("voucherOpen"))}${bk.files.length > 1 ? " " + (i + 1) : ""}</a>`).join("")}</div><p class="acct-hint">${esc(A("voucherHint"))}</p>` : ""}</div>` : ""}
        ${rr ? `<p class="order__refund order__refund--${esc(rr.status)}">${esc(A("refund_" + rr.status))}</p>`
          : refundable(o) ? `<details class="order__more"><summary>${esc(A("refundBtn"))}</summary>
            <form data-form="refund" data-order="${esc(o.id)}" class="acct-panel acct-panel--inline">
              <p class="acct-hint">${esc(A("refundText", { days: a.refundDays || 30 }))}</p>
              <label class="acct-field"><span>${esc(A("refundReason"))}</span><input name="reason" maxlength="1000"></label>
              <button class="btn btn--line btn--sm acct-submit" type="submit">${esc(A("refundSend"))}</button>
              <p class="acct-msg" role="status"></p>
            </form></details>` : ""}
        </div>`; }).join("")}</div>`
        : `<div class="acct-empty"><p>${esc(A("ordersEmpty"))}</p></div>`;
    } else {
      const provs = (a.user.providers || []).map((x) => (x === "email" ? A("email") : x[0].toUpperCase() + x.slice(1))).join(", ");
      body = `
        <form class="acct-panel" data-form="support">
          <h3>${esc(A("supportTitle"))}</h3>
          <p class="acct-hint">${esc(A("supportText"))}</p>
          <label class="acct-field"><span>${esc(A("supportSubject"))}</span><input name="subject" maxlength="160"></label>
          <label class="acct-field"><span>${esc(A("supportMessage"))}</span><textarea name="message" rows="4" maxlength="4000" required></textarea></label>
          <button class="btn btn--dark acct-submit" type="submit">${esc(A("supportSend"))}</button>
          <p class="acct-msg" role="status"></p>
          ${(a.tickets || []).length ? `<p class="acct-hint"><b>${esc(A("supportHistory"))}:</b> ${(a.tickets || []).map((tk) => `${esc(fmtDate(tk.created_at))} · ${esc(tk.subject || "–")} (${esc(A("ticket_" + tk.status))})`).join(" · ")}</p>` : ""}
        </form>
        <form class="acct-panel" data-form="profile">
          <h3>${esc(A("profileTitle"))}</h3>
          <label class="acct-field"><span>${esc(A("name"))}</span><input name="full_name" maxlength="120" value="${esc(p.full_name || "")}" autocomplete="name"></label>
          <label class="acct-field"><span>${esc(A("email"))}</span><input value="${esc(a.user.email || "")}" disabled></label>
          <div class="acct-row">
            <label class="acct-field"><span>${esc(A("language"))}</span><select name="language">${LANGS.languages.map((l) => `<option value="${l.code}" ${(p.language || LANG) === l.code ? "selected" : ""}>${esc(l.name)}</option>`).join("")}</select></label>
            <label class="acct-field"><span>${esc(A("currency"))}</span><select name="currency">${(LANGS.currencies || []).map((c) => `<option value="${c.code}" ${(p.currency || CUR) === c.code ? "selected" : ""}>${c.code}</option>`).join("")}</select></label>
          </div>
          <label class="acct-check"><input type="checkbox" name="marketing" ${p.marketing ? "checked" : ""}> <span>${esc(A("marketing"))}</span></label>
          <button class="btn btn--dark acct-submit" type="submit">${esc(A("save"))}</button>
          <p class="acct-msg" role="status"></p>
        </form>
        <form class="acct-panel" data-form="password">
          <h3>${esc(A("securityTitle"))}</h3>
          <p class="acct-hint">${esc(A("connected"))}: <b>${esc(provs || "–")}</b> · ${esc(A("memberSince", { date: fmtDate(a.user.created_at) }))}</p>
          ${pwField("password", A("newPassword"), "new-password")}
          <p class="acct-hint">${esc(A("passwordHint"))}</p>
          <button class="btn btn--line acct-submit" type="submit">${esc(A("changePassword"))}</button>
          <p class="acct-msg" role="status"></p>
        </form>
        <form class="acct-panel acct-panel--danger" data-form="delete">
          <h3>${esc(A("deleteTitle"))}</h3>
          <p class="acct-hint">${esc(A("deleteText"))}</p>
          <label class="acct-field"><span>${esc(A("deleteConfirm", { word: A("deleteWord") }))}</span><input name="confirm" autocomplete="off"></label>
          <button class="btn acct-danger acct-submit" type="submit">${esc(A("deleteBtn"))}</button>
          <p class="acct-msg" role="status"></p>
        </form>`;
    }
    return `
      <div class="acct-dash">
        <header class="acct-dash__head">
          <div><p class="kicker kicker--dark">${esc(A("title"))}</p><h1 class="h2">${esc(name ? A("hello", { name }) : A("helloNoName"))}</h1><p class="acct-sub">${esc(a.user.email || "")}</p></div>
          <button type="button" class="btn btn--line btn--sm" data-logout>${esc(A("logout"))}</button>
        </header>
        <div class="faq__filters acct-tabs" role="tablist">${tabs.map(([id, l]) => `<button type="button" role="tab" data-tab="${id}" class="${state.tab === id ? "is-active" : ""}" aria-selected="${state.tab === id}">${esc(l)}${id === "esims" && a.esims.length ? ` <small>${a.esims.length}</small>` : ""}</button>`).join("")}</div>
        <div class="acct-body">${body}</div>
        ${state.tab === "esims" || state.tab === "orders" ? helpView() : ""}
      </div>`;
  }

  /* ---------- QR-Code-Fenster ---------- */
  function openQr(e) {
    let svg = "";
    try { const q = window.qrcode(0, "M"); q.addData(e.lpa); q.make(); svg = q.createSvgTag({ cellSize: 6, margin: 2, scalable: true }); } catch (_) { svg = ""; }
    const ios = /iPhone|iPad/.test(navigator.userAgent);
    const m = document.createElement("div");
    m.className = "modal";
    m.innerHTML = `
      <div class="modal__backdrop" data-close></div>
      <div class="modal__panel qr-panel" role="dialog" aria-modal="true" aria-label="${esc(A("qrTitle"))}">
        <button class="modal__close icon-btn" type="button" data-close aria-label="${esc(A("close"))}">${icon("x")}</button>
        <h3 class="h3">${esc(A("qrTitle"))}</h3>
        <p class="modal__lead">${esc(A("qrSub"))}</p>
        ${e.test ? `<p class="esim__test">${esc(A("testBadge"))}</p>` : ""}
        <div class="qr-box">${svg}</div>
        ${ios ? `<a class="btn btn--dark qr-ios" href="https://esimsetup.apple.com/esim_qrcode_provisioning?carddata=${encodeURIComponent(e.lpa)}">${esc(A("iosInstall"))}</a>` : ""}
        <dl class="qr-codes">
          ${[["smdp", e.smdp_address], ["activation", e.activation_code]].filter(([, v]) => v).map(([k, v]) => `
            <div><dt>${esc(A(k))}</dt><dd><code>${esc(v)}</code><button type="button" class="acct-copy" data-copy="${esc(v)}">${esc(A("copy"))}</button></dd></div>`).join("")}
        </dl>
        <p class="modal__tip">${esc(A("qrWarn"))}</p>
        <a class="link-arrow" href="install.html">${esc(A("install"))} ${icon("arrow")}</a>
      </div>`;
    document.body.appendChild(m);
    document.body.style.overflow = "hidden";
    const close = () => { m.remove(); document.body.style.overflow = ""; };
    m.addEventListener("click", async (ev) => {
      if (ev.target.closest("[data-close]")) return close();
      const c = ev.target.closest("[data-copy]");
      if (c) {
        try { await navigator.clipboard.writeText(c.dataset.copy); c.textContent = A("copied"); setTimeout(() => (c.textContent = A("copy")), 1500); }
        catch (_) { const r = document.createRange(); r.selectNodeContents(c.previousElementSibling); getSelection().removeAllRanges(); getSelection().addRange(r); }
      }
    });
    document.addEventListener("keydown", function k(ev) { if (ev.key === "Escape") { close(); document.removeEventListener("keydown", k); } });
  }

  /* ---------- Daten nachladen (gleiche eSIM, Treuepreis) ---------- */
  async function openTopup(e) {
    const m = document.createElement("div");
    m.className = "modal";
    m.innerHTML = `
      <div class="modal__backdrop" data-close></div>
      <div class="modal__panel topup-panel" role="dialog" aria-modal="true" aria-label="${esc(A("topupTitle"))}">
        <button class="modal__close icon-btn" type="button" data-close aria-label="${esc(A("close"))}">${icon("x")}</button>
        <h3 class="h3">${esc(A("topupTitle"))}</h3>
        <p class="modal__lead">${esc(countryName(e.country))}${e.iccid ? ` · …${esc(String(e.iccid).slice(-4))}` : ""}</p>
        <div class="topup-list" data-tl><p class="acct-hint">${esc(A("topupLoading"))}</p></div>
      </div>`;
    document.body.appendChild(m);
    document.body.style.overflow = "hidden";
    const close = () => { m.remove(); document.body.style.overflow = ""; };
    const box = m.querySelector("[data-tl]");
    let r;
    try { r = await api("POST", { action: "topup_options", esim_id: e.id, currency: CUR }); }
    catch (err) { box.innerHTML = `<p class="acct-hint">${esc(errText(err))}</p>`; }
    if (r) {
      const offers = r.offers || [];
      box.innerHTML = !offers.length ? `<p class="acct-hint">${esc(A("topupNone"))}</p>` : `
        <p class="topup-note">${icon("check")} ${esc(A("topupNote", { pct: r.pct }))}</p>
        ${!r.pay ? `<p class="esim__test">${esc(A("topupNoPay"))}</p>` : ""}
        ${offers.map((o) => `
          <button type="button" class="topup-opt" data-tcode="${esc(o.code)}" ${r.pay ? "" : "disabled"}>
            <span class="topup-opt__gb">+${esc(o.gb)} GB</span>
            <span class="topup-opt__d">${esc(A("days", { n: o.days }))}</span>
            <span class="topup-opt__p"><s>${esc(money(o.was, r.currency))}</s><b>${esc(money(o.price, r.currency))}</b></span>
            <span class="topup-opt__badge">−${esc(r.pct)} %</span>
          </button>`).join("")}`;
    }
    m.addEventListener("click", async (ev) => {
      if (ev.target.closest("[data-close]")) return close();
      const b = ev.target.closest("[data-tcode]");
      if (!b || b.disabled) return;
      m.querySelectorAll("[data-tcode]").forEach((x) => (x.disabled = true));
      try {
        const o = await api("POST", { action: "topup_order", esim_id: e.id, code: b.dataset.tcode, currency: CUR });
        if (!o.order) throw new Error(o.error || "server");
        await goPay([o.order.id], [], false);
      } catch (err) { toast(err.message === "provider_missing" ? A("topupNoPay") : errText(err)); m.querySelectorAll("[data-tcode]").forEach((x) => (x.disabled = false)); }
    });
    document.addEventListener("keydown", function k(ev) { if (ev.key === "Escape") { close(); document.removeEventListener("keydown", k); } });
  }

  /* ---------- Server: Konto-Funktion ---------- */
  async function api(method, body) {
    const { data: { session } } = await sb.auth.getSession();
    if (!session) throw new Error("unauthorized");
    const r = await fetch(cfg.accountUrl, { method, headers: { Authorization: `Bearer ${session.access_token}`, apikey: cfg.anonKey, "Content-Type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
    const d = await r.json().catch(() => ({}));
    if (!r.ok && r.status !== 409) throw Object.assign(new Error(d.error || "server"), { status: r.status, data: d });
    return { status: r.status, ...d };
  }
  let loading = false;
  async function loadAccount() {
    if (loading) return; loading = true;
    root.innerHTML = `<div class="acct-loading">${esc(A("loading"))}</div>`;
    try { state.account = await api("GET"); }
    catch (e) { loading = false; if (e.message === "unauthorized" || e.status === 401) { await sb.auth.signOut(); return go("login"); } root.innerHTML = `<div class="acct-card"><p class="acct-sub">${esc(errText(e))}</p></div>`; return; }
    loading = false;
    // Freunde werben: Code aus dem Einladungslink (index.html?ref=…) nach der Anmeldung eintragen
    const ref = readLS("pp_ref");
    if (ref?.code) {
      try { localStorage.removeItem("pp_ref"); } catch (_) {}
      try { const r = await api("POST", { action: "referral_claim", code: ref.code }); if (r.ok) { toast(A("refClaimed", { pct: r.friendPct })); state.account = await api("GET"); } } catch (_) {}
    }
    const b = pendingBuy();
    if (b) {
      try { sessionStorage.removeItem("pp_buy"); } catch (_) {}
      toast(A("buying"));
      // Lounge / Fast Track (Partner): eine Buchung mit Reisedaten – Preis und Vorlauf prüft der Server
      if (b.airport) {
        try {
          const r = await api("POST", { action: "order", item: "airport:" + b.airport.offer, currency: CUR, booking: b.airport.booking });
          if (r.payment?.status === "pending" && r.order?.id) { await goPay([r.order.id], [], false); return; }
          if (r.status === 409) toast(A(r.error === "unavailable" ? "bookingUnavailable" : "payMissing"));
          else { toast(A("bookingDone")); state.tab = "orders"; }
          state.account = await api("GET");
        } catch (e) { toast(e.message === "too_soon" ? A("bookingTooSoon") : /^invalid/.test(e.message) ? A("bookingInvalid") : errText(e)); }
        state.view = "profile"; render(); return;
      }
      // Ein Artikel (alter Weg) oder der ganze Warenkorb – je Artikel eine Bestellung, Rabattcode nur für den gewählten Artikel
      const list = b.cart || [{ item: b.item, plan: b.plan }];
      let couponLeft = b.coupon, done = 0; const okIdx = [], payIds = [], payItems = [];
      try {
        for (const [k, it] of list.entries()) {
          const useCoupon = couponLeft && (!b.cart || !b.couponFor || it.plan === b.couponFor);
          const r = await api("POST", { action: "order", item: it.item, planId: it.plan, currency: CUR, coupon: useCoupon ? couponLeft : undefined, useWallet: b.useWallet !== false });
          if (useCoupon) { couponLeft = undefined; if (r.coupon === "invalid") toast(A("couponInvalid")); if (r.coupon === "replaced") toast(A("couponReplaced")); }
          if (r.status === 409) { toast(A("payMissing")); break; }
          if (r.payment?.status === "pending" && r.order?.id) { payIds.push(r.order.id); payItems.push(list[k]); continue; }
          if (r.esim) { done++; okIdx.push(k); }
        }
        // Stripe: alle offenen Bestellungen in EINER Kasse bezahlen
        if (payIds.length) { await goPay(payIds, payItems, b.coupon && !couponLeft); return; }
        if (done) {
          toast(A("buyDone")); state.account = await api("GET");
          // Bestellte Artikel aus dem Warenkorb nehmen (der Rest bleibt für später)
          if (b.cart) {
            try {
              const left = readLS("pp_cart") || [];
              for (const k of okIdx) { const at = left.findIndex((x) => x.item === list[k].item && x.plan === list[k].plan); if (at >= 0) left.splice(at, 1); }
              localStorage.setItem("pp_cart", JSON.stringify(left));
              if (!couponLeft) localStorage.removeItem("pp_cart_coupon");
            } catch (_) {}
          }
        }
      } catch (e) { toast(errText(e)); }
    }
    if (paidSession) await waitPaid(paidSession);
    else if (payCancel) toast(A("payCancelled"));
    state.view = "profile";
    render();
  }

  // Nach der Zahlung: kurz warten, bis der Stripe-Webhook die Bestellung als bezahlt markiert und die eSIM ausgestellt hat
  async function waitPaid(sid) {
    toast(A("payWait"));
    for (let i = 0; i < 15; i++) {
      try { const r = await api("POST", { action: "pay_status", session: sid }); if (r.paid) break; } catch (_) {}
      await new Promise((ok) => setTimeout(ok, 2000));
    }
    let esim = true; try { esim = (JSON.parse(sessionStorage.getItem("pp_paying") || "null")?.items || [1]).length > 0; } catch (_) {}
    dropPaidFromCart();
    try { state.account = await api("GET"); } catch (_) {}
    state.tab = esim ? "esims" : "orders"; toast(A(esim ? "payDone" : "bookingDone"));
  }

  /* ---------- Darstellung und Ereignisse ---------- */
  function render() {
    const v = (location.hash || "").slice(1);
    if (state.account) { root.innerHTML = profileView(); return; }
    state.view = views[v] ? v : "login";
    root.innerHTML = views[state.view]();
    state.shownAt = Date.now();
    captchaMount();
    $("input:not([type=checkbox],.acct-hp)")?.focus({ preventScroll: true });
  }

  root.addEventListener("click", async (e) => {
    const eyeBtn = e.target.closest("[data-eye]");
    if (eyeBtn) { const i = eyeBtn.previousElementSibling; i.type = i.type === "password" ? "text" : "password"; return; }
    const o = e.target.closest("[data-oauth]");
    if (o) {
      const { error } = await sb.auth.signInWithOAuth({ provider: o.dataset.oauth, options: { redirectTo: here } });
      if (error) say(errText(error));
      return;
    }
    const rs = e.target.closest("[data-resend]");
    if (rs) {
      if (rs.disabled) return;
      const email = state.data.email;
      let captchaToken; try { captchaToken = captcha(); } catch (err) { say(err.message); return; }
      const { error } = rs.dataset.resend === "signup" ? await sb.auth.resend({ type: "signup", email, options: { captchaToken } }) : await sb.auth.resetPasswordForEmail(email, { redirectTo: here + "#reset", captchaToken });
      captchaReset();
      say(error ? errText(error) : A("resent"), !error);
      rs.disabled = true; let s = 60;
      const tick = setInterval(() => { s--; rs.textContent = s > 0 ? A("resendIn", { s }) : A("resend"); if (s <= 0) { clearInterval(tick); rs.disabled = false; } }, 1000);
      return;
    }
    const tab = e.target.closest("[data-tab]");
    if (tab) { state.tab = tab.dataset.tab; render(); return; }
    const rs2 = e.target.closest("[data-ref-share]");
    if (rs2) {
      const url = rs2.dataset.refShare;
      if (navigator.share) { try { await navigator.share({ title: "pasaport.io", text: A("refShareText", { pct: state.account?.wallet?.program?.referral?.friendPct ?? 10 }), url }); return; } catch (_) { return; } }
      try { await navigator.clipboard.writeText(url); toast(A("refCopied")); } catch (_) {}
      return;
    }
    const rc = e.target.closest("[data-ref-copy]");
    if (rc) { try { await navigator.clipboard.writeText(rc.dataset.refCopy); toast(A("refCopied")); } catch (_) {} return; }
    const qr = e.target.closest("[data-qr]");
    if (qr) { const es = state.account.esims.find((x) => x.id === qr.dataset.qr); if (es) openQr(es); return; }
    const tp = e.target.closest("[data-topup]");
    if (tp) { const es = state.account.esims.find((x) => x.id === tp.dataset.topup); if (es) openTopup(es); return; }
    if (e.target.closest("[data-logout]")) { await sb.auth.signOut(); state.account = null; go("login"); }
  });

  root.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target, kind = f.dataset.form, d = Object.fromEntries(new FormData(f));
    const msg = (t, ok) => { const m = $(".acct-msg", f.closest(".acct-panel") || root); if (m) { m.textContent = t; m.classList.toggle("is-ok", !!ok); } };
    const email = String(d.email || "").trim().toLowerCase();
    busy(f, true);
    try {
      if (["login", "register", "forgot"].includes(kind) && isBot(f, kind)) {
        // Bot: so tun, als hätte es geklappt – keine Anfrage an Supabase
        if (kind === "login") throw new Error("invalid login");
        return go(kind === "register" ? "verify" : "reset", { email });
      }
      if (kind === "login") {
        const { error } = await sb.auth.signInWithPassword({ email, password: d.password, options: { captchaToken: captcha() } });
        if (error) {
          if (/not confirmed/i.test(error.message)) { await sb.auth.resend({ type: "signup", email }); go("verify", { email }); say(A("errNotConfirmed")); return; }
          throw error;
        }
        await loadAccount();
      } else if (kind === "register") {
        if (!f.terms.checked) throw userErr(A("errTerms"));
        if (!strong(d.password)) throw userErr(A("errWeak"));
        const { data, error } = await sb.auth.signUp({ email, password: d.password, options: { captchaToken: captcha(), emailRedirectTo: here, data: { full_name: String(d.name || "").trim(), language: LANG, marketing: !!f.marketing.checked } } });
        if (error) throw error;
        if (data.session) return loadAccount();                       // E-Mail-Bestätigung ausgeschaltet
        if (data.user && !data.user.identities?.length) throw new Error("already registered");
        go("verify", { email });
      } else if (kind === "verify") {
        const { error } = await sb.auth.verifyOtp({ email: state.data.email, token: String(d.code).trim(), type: "email" });
        if (error) throw error;
        await loadAccount();
      } else if (kind === "forgot") {
        const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: here + "#reset", captchaToken: captcha() });
        if (error) throw error;
        go("reset", { email });
      } else if (kind === "reset") {
        if (!strong(d.password)) throw userErr(A("errWeak"));
        if (state.data.email) { const { error } = await sb.auth.verifyOtp({ email: state.data.email, token: String(d.code).trim(), type: "recovery" }); if (error) throw error; }
        const { error } = await sb.auth.updateUser({ password: d.password });
        if (error) throw error;
        toast(A("passwordSaved"));
        await loadAccount();
      } else if (kind === "profile") {
        await api("POST", { action: "profile", full_name: d.full_name, language: d.language, currency: d.currency, marketing: !!f.marketing.checked });
        state.account.profile = { ...state.account.profile, full_name: d.full_name, language: d.language, currency: d.currency, marketing: !!f.marketing.checked };
        msg(A("saved"), true);
        // Gewählte Sprache und Währung auch für die Webseite übernehmen
        try { localStorage.setItem("pp_lang", d.language); localStorage.setItem("pp_cur", d.currency); } catch (_) {}
        if (d.language !== LANG) setTimeout(() => (location.href = `${location.pathname}?lang=${d.language}&keep=1`), 600);
      } else if (kind === "password") {
        if (!strong(d.password)) throw userErr(A("errWeak"));
        const { error } = await sb.auth.updateUser({ password: d.password });
        if (error) throw error;
        f.reset(); msg(A("passwordSaved"), true);
      } else if (kind === "refund") {
        const res = await api("POST", { action: "refund_request", orderId: f.dataset.order, reason: d.reason });
        if (res.error) throw new Error(res.error); // 409-Antworten (Frist, bereits beantragt …) werfen in api() nicht
        toast(A("refundSent"));
        state.account = await api("GET"); render();
      } else if (kind === "refclaim") {
        const res = await api("POST", { action: "referral_claim", code: d.code }).catch((e) => ({ error: e.message }));
        if (res.error) throw userErr(A({ invalid: "refErrInvalid", own_code: "refErrOwn", not_new: "refErrNotNew", already: "refErrAlready" }[res.error] || "errGeneric"));
        toast(A("refClaimed", { pct: res.friendPct }));
        state.account = await api("GET"); render();
      } else if (kind === "support") {
        await api("POST", { action: "support", subject: d.subject, message: d.message });
        f.reset(); msg(A("supportSent"), true);
      } else if (kind === "delete") {
        if (String(d.confirm || "").trim().toLocaleUpperCase(LOCALE) !== A("deleteWord").toLocaleUpperCase(LOCALE)) throw userErr(A("deleteConfirm", { word: A("deleteWord") }));
        await api("POST", { action: "delete" });
        await sb.auth.signOut();
        state.account = null; toast(A("deleted")); go("login");
      }
    } catch (err) {
      const known = !!err.user;
      const apiMsg = { too_late: "errTooLate", esim_used: "errEsimUsed", already_requested: "errAlready", rate_limited: "errRate", invalid: "errGeneric" }[err.message];
      (["profile", "password", "delete", "refund", "support", "refclaim"].includes(kind) ? msg : say)(known ? err.message : apiMsg ? A(apiMsg) : errText(err));
      if (["login", "register", "forgot"].includes(kind)) captchaReset(); // Turnstile-Token gilt nur einmal
    } finally { busy(f, false); }
  });

  // Lina direkt im Konto als Chat-Fenster öffnen (statt zur Startseite zu springen)
  root.addEventListener("click", (e) => {
    const b = e.target.closest("[data-lina-open]");
    if (b && window.PP_LINA) { e.preventDefault(); window.PP_LINA.open(b.dataset.linaOpen || ""); }
  });
  window.addEventListener("hashchange", () => { if (!state.account) render(); });
  sb.auth.onAuthStateChange((event, session) => {
    navState(!!session);
    if (event === "PASSWORD_RECOVERY") { state.account = null; go("reset", {}); }        // Link aus der E-Mail statt Code
    else if (event === "SIGNED_IN" && session && !state.account && state.view !== "reset") loadAccount();
  });
  Promise.all([sb.auth.getSession(), providersReady]).then(([{ data: { session } }]) => {
    if (session) return loadAccount();
    render();
    if (oauthError) say(errText(oauthError));
  });
};
