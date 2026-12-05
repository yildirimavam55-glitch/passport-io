/* ==========================================================================
   pasaport.io – Partner-Portal (Lounge & Fast Track) · Sprache: Türkisch
   a) Login (Einladung aus dem Panel): eigene Rezervasyonlar (Açık / Tamamlanan / Kaçırılan),
      QR/Voucher hochladen, „Tamamlandı“, Push-Bildirimleri aufs Handy (Web Push, als App installiert)
   b) Geheimer Link aus der Nachricht (partner.html#t=<token>): genau eine Buchung, ohne Login
   Frist: QR spätestens X Stunden vor der Flugzeit (Panel → Ayarlar, Standard 3).
   Server: Funktion „partner“.
   ========================================================================== */
(async () => {
  "use strict";
  const app = document.getElementById("app");
  const top = document.querySelector(".pp-top");
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const hash = new URLSearchParams(location.hash.slice(1));
  const token = hash.get("t") || "";
  const authType = hash.get("type") || new URLSearchParams(location.search).get("type") || ""; // invite | recovery
  const L = {
    notFound: "Bu bağlantı geçersiz veya süresi dolmuş. Lütfen pasaport.io ekibine yaz.", noSetup: "Portal henüz bağlı değil.",
    booking: "Rezervasyon", orderNo: "Sipariş no", uploadFor: (n) => `Bu dosya ${n} numaralı siparişe eklenir.`, search: "Sipariş no ile ara (ör. PP-3F9A1C2B)", noMatch: "Bu numarayla rezervasyon bulunamadı.", lounge: "Lounge", fasttrack: "Fast Track", airport: "Havalimanı", terminal: "Terminal", date: "Uçuş tarihi", time: "Uçuş saati", flight: "Uçuş", persons: "Kişi", names: "İsimler", phone: "Telefon", note: "Müşteri notu", due: "Teslim",
    test: "TEST – bu bir deneme rezervasyonu, lütfen satın alma.",
    st: { new: "Yeni", sent: "Yeni", accepted: "Kabul edildi", delivered: "Teslim edildi", declined: "Reddedildi", failed: "Kaçırıldı", cancelled: "İptal" },
    accept: "Kabul ediyorum, ilgileniyorum", upload: "Voucher / QR kodunu yükle", uploadHint: "Fotoğraf, ekran görüntüsü veya PDF · en fazla 8 MB", uploading: "Yükleniyor …", checking: "QR kod kontrol ediliyor …",
    done: "Tamamlandı – müşteriye gönder", doneNote: "Not (isteğe bağlı, müşteriye gitmez)", decline: "Bu rezervasyonu yapamıyorum", reason: "Neden? (ör. lounge dolu, tarih uygun değil)", sendDecline: "Reddet ve ekibe bildir",
    thanks: "Teşekkürler! Voucher müşteriye iletildi.", declined: "Ekibe bildirildi. Teşekkürler.", closed: "Bu rezervasyon kapandı.", needFile: "Önce en az bir dosya yükle.",
    errType: "Yalnızca PNG, JPG, WEBP veya PDF.", errBig: "Dosya çok büyük (en fazla 8 MB).", errMany: "En fazla 10 dosya.", err: "Bir hata oldu. Tekrar dene.", remove: "Kaldır", files: "Yüklenen dosyalar",
    qrOk: "QR kod bulundu ✓", qrNo: "Bu görselde QR kod bulunamadı – doğru dosya mı? Gerekirse kaldırıp yenisini yükle.", qrPdf: "PDF – QR kodu lütfen kendin kontrol et.",
    // Login
    loginTitle: "Partner girişi", loginText: "pasaport.io'nun sana gönderdiği davetteki e-posta ile giriş yap.", email: "E-posta", password: "Şifre", login: "Giriş yap", forgot: "Şifremi unuttum",
    forgotSent: "Şifre belirleme bağlantısı e-postana gönderildi.", linkExpired: "Bu davet bağlantısının süresi dolmuş veya daha önce açılmış. E-postanı yazıp „Şifremi unuttum“a bas – yeni bağlantı gelir.", pwWeak: "Şifre kabul edilmedi: en az 8 karakter, büyük ve küçük harf ile rakam kullan; çok bilinen şifreler olmaz.", pwSame: "Yeni şifre eskisiyle aynı olamaz.", loginErr: "E-posta veya şifre hatalı.", setTitle: "Şifreni belirle", setText: "En az 8 karakter.", setBtn: "Kaydet ve devam et", setOk: "Şifre kaydedildi.",
    logout: "Çıkış", toSite: "Siteye git", notPartner: "Bu hesap partner olarak tanımlı değil. Lütfen pasaport.io ekibine yaz.", hello: "Merhaba",
    tabOpen: "Açık", tabDone: "Tamamlanan", tabMissed: "Kaçırılan", emptyOpen: "Şu an bekleyen rezervasyon yok 🎉", emptyDone: "Henüz tamamlanan yok.", emptyMissed: "Kaçırılan yok.",
    left: "kaldı", over: "Süre doldu", back: "← Tüm rezervasyonlar", deadlineInfo: (h) => `QR kodunu uçuştan en geç ${h} saat önce yükle.`,
    pushTitle: "Anlık bildirimler", pushText: "Yeni rezervasyon ve hatırlatmalar telefonuna gelsin.", pushOn: "Bildirimleri aç", pushActive: "Bildirimler açık ✓", pushTest: "Test bildirimi gönder", pushTestOk: "Test bildirimi gönderildi.",
    pushDenied: "Bildirimlere izin verilmedi. Telefon ayarlarından tarayıcı/uygulama için bildirimleri aç.", pushNo: "Bu tarayıcı bildirimleri desteklemiyor.", pushOff: "Bildirim sistemi henüz kurulmadı.",
    iosHint: "iPhone'da bildirim için: Safari'de <b>Paylaş</b> (□↑) → <b>Ana Ekrana Ekle</b>, sonra uygulamayı ana ekrandan aç ve burada „Bildirimleri aç“a dokun.",
  };

  let cfg = null;
  try { cfg = await fetch("content/auth.json", { cache: "no-cache" }).then((r) => (r.ok ? r.json() : null)); } catch (_) {}
  if (!cfg?.url) { app.innerHTML = `<div class="pp-card"><p class="pp-muted">${esc(L.noSetup)}</p></div>`; return; }
  const fn = `${cfg.url}/functions/v1/partner`;

  /* ---------- gemeinsame Helfer ---------- */
  const fmtDue = (d) => { try { return new Intl.DateTimeFormat("tr-TR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }).format(new Date(d)); } catch (_) { return d; } };
  const fmtDate = (d) => { try { return new Intl.DateTimeFormat("tr-TR", { weekday: "short", day: "numeric", month: "long" }).format(new Date(d + "T12:00:00")); } catch (_) { return d; } };
  const cls = (s) => (s === "delivered" || s === "accepted" ? "ok" : s === "sent" || s === "new" ? "warn" : "bad");
  const isOpen = (b) => !["delivered", "cancelled", "failed", "declined"].includes(b.status);
  const countdown = (iso) => {
    const ms = new Date(iso).getTime() - Date.now();
    if (ms <= 0) return { t: L.over, c: "bad" };
    const h = Math.floor(ms / 36e5), m = Math.floor((ms % 36e5) / 6e4), d = Math.floor(h / 24);
    return { t: `${d ? `${d} g ${h % 24} sa` : h ? `${h} sa ${m} dk` : `${m} dk`} ${L.left}`, c: ms < 36e5 ? "bad" : ms < 6 * 36e5 ? "warn" : "" };
  };
  const errText = (e) => ({ type: L.errType, too_big: L.errBig, too_many: L.errMany, no_file: L.needFile, closed: L.closed, not_found: L.notFound })[e.message] || L.err;

  // QR-Prüfung im Browser: BarcodeDetector (Android/Chrome) oder jsQR (selbst gehostet)
  let jsqrP = null;
  const loadJsQR = () => (jsqrP ||= new Promise((res) => { const s = document.createElement("script"); s.src = "vendor/js/jsQR.js"; s.onload = () => res(window.jsQR); s.onerror = () => res(null); document.head.appendChild(s); }));
  async function hasQR(file) {
    if (!/^image\//.test(file.type)) return null;
    try {
      const bmp = await createImageBitmap(file);
      if ("BarcodeDetector" in window) {
        try { const found = await new window.BarcodeDetector().detect(bmp); if (found.length) return true; } catch (_) {}
      }
      const jsQR = await loadJsQR(); if (!jsQR) return null;
      const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
      const c = document.createElement("canvas"); c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
      const x = c.getContext("2d", { willReadFrequently: true }); x.drawImage(bmp, 0, 0, c.width, c.height);
      const d = x.getImageData(0, 0, c.width, c.height);
      return !!jsQR(d.data, c.width, c.height, { inversionAttempts: "attemptBoth" });
    } catch (_) { return null; }
  }

  /* ---------- Buchungs-Ansicht (für Link und Login gleich) ---------- */
  function bookingHtml(b, st, opts = {}) {
    const open = isOpen(b);
    const rows = [[L.airport, `${b.airport}${b.airport_name ? " · " + b.airport_name : ""}`], b.terminal && [L.terminal, b.terminal], [L.date, fmtDate(b.travel_date)], b.travel_time && [L.time, b.travel_time], b.flight && [L.flight, b.flight], [L.persons, b.persons]].filter(Boolean);
    const cd = open && b.due_at ? countdown(b.due_at) : null;
    return `
      ${opts.back ? `<button class="pp-link" data-back>${esc(L.back)}</button>` : ""}
      ${b.test ? `<div class="pp-test">${esc(L.test)}</div>` : ""}
      <section class="pp-card">
        <p class="pp-ord">${esc(L.orderNo)} <b>${esc(b.order_no || "#" + b.id)}</b></p>
        <h1 class="pp-h">${esc(L[b.product] || b.product)} · ${esc(b.title || "")}</h1>
        <span class="pp-pill ${cls(b.status)}">${esc(L.st[b.status] || b.status)}</span>${cd ? ` <span class="pp-pill ${cd.c}">${esc(L.due)}: ${esc(fmtDue(b.due_at))} · ${esc(cd.t)}</span>` : ""}
        <dl class="pp-rows">${rows.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join("")}
          <dt>${esc(L.names)}</dt><dd><ol class="pp-names">${(b.names || []).map((n) => `<li>${esc(n)}</li>`).join("")}</ol></dd>
          ${b.phone ? `<dt>${esc(L.phone)}</dt><dd>${esc(b.phone)}</dd>` : ""}
          ${b.note ? `<dt>${esc(L.note)}</dt><dd>${esc(b.note)}</dd>` : ""}
        </dl>
        ${b.details ? `<p class="pp-muted" style="margin-top:12px">${esc(b.details)}</p>` : ""}
      </section>
      ${b.status === "delivered" ? `<section class="pp-card pp-done"><div class="pp-big">✓</div><h2 class="pp-h">${esc(L.thanks)}</h2></section>`
        : b.status === "declined" ? `<section class="pp-card pp-done"><h2 class="pp-h">${esc(L.declined)}</h2></section>`
        : !open ? `<section class="pp-card"><p>${esc(L.closed)}</p></section>` : `
      ${b.status === "sent" || b.status === "new" ? `<button class="pp-btn" data-accept ${st.busy ? "disabled" : ""}>${esc(L.accept)}</button>` : ""}
      <section class="pp-card">
        <p class="pp-muted pp-for">${esc(L.uploadFor(b.order_no || "#" + b.id))}</p>
        <label class="pp-drop" data-drop>
          <input type="file" accept="image/png,image/jpeg,image/webp,application/pdf" multiple data-file />
          <b>＋ ${esc(st.busy && st.mode === "up" ? (st.checking ? L.checking : L.uploading) : L.upload)}</b>
          <span class="pp-muted">${esc(L.uploadHint)}</span>
        </label>
        ${(b.files || []).length ? `<p class="pp-muted" style="margin-top:12px">${esc(L.files)}</p><div class="pp-files">${b.files.map((f) => `
          <div class="pp-file">${f.type === "application/pdf" ? `<a class="pp-pdf" href="${esc(f.url)}" target="_blank" rel="noopener">PDF</a>` : `<a href="${esc(f.url)}" target="_blank" rel="noopener"><img src="${esc(f.url)}" alt=""></a>`}<span>${esc(f.name)}</span>
          <em class="pp-qr ${f.qr === true ? "ok" : f.qr === false ? "bad" : ""}">${esc(f.qr === true ? L.qrOk : f.qr === false ? L.qrNo : f.type === "application/pdf" ? L.qrPdf : "")}</em>
          <button type="button" aria-label="${esc(L.remove)}" data-remove="${esc(f.path)}">×</button></div>`).join("")}</div>` : ""}
        <div class="pp-actions">
          <textarea data-note placeholder="${esc(L.doneNote)}" maxlength="1000"></textarea>
          <button class="pp-btn pp-btn--green" data-done ${st.busy || !(b.files || []).length ? "disabled" : ""}>${esc(L.done)}</button>
        </div>
        ${st.msg ? `<p class="pp-err">${esc(st.msg)}</p>` : ""}
      </section>
      <details class="pp-card"><summary>${esc(L.decline)}</summary>
        <div class="pp-actions"><textarea data-reason placeholder="${esc(L.reason)}" maxlength="500"></textarea><button class="pp-btn pp-btn--ghost" data-decline>${esc(L.sendDecline)}</button></div>
      </details>`}`;
  }

  /** Klicks/Uploads einer Buchungs-Ansicht verdrahten. call(body) schickt an den Server, key = {t} oder {id} */
  function wireBooking(state, call, key, rerender) {
    async function run(fnc, m = "") {
      if (state.busy) return; state.busy = true; state.mode = m; state.msg = ""; rerender();
      try { const d = await fnc(); if (d?.booking) state.onBooking(d.booking); }
      catch (e) { state.msg = errText(e); }
      state.busy = false; state.mode = ""; state.checking = false; rerender();
    }
    async function upload(files) {
      await run(async () => {
        let last = null;
        for (const f of [...files].slice(0, 10)) {
          if (!/^(image\/(png|jpeg|webp)|application\/pdf)$/.test(f.type)) throw new Error("type");
          if (f.size > 8 * 1024 * 1024) throw new Error("too_big");
          state.checking = true; rerender();
          const qr = await hasQR(f);
          state.checking = false; rerender();
          const fd = new FormData(); Object.entries(key).forEach(([k, v]) => fd.append(k, v)); fd.append("file", f, f.name);
          if (qr !== null) fd.append("qr", qr ? "1" : "0");
          last = await call(fd);
        }
        return last;
      }, "up");
    }
    return {
      click(e) {
        if (e.target.closest("[data-accept]")) return run(() => call({ ...key, action: "accept" }));
        const rm = e.target.closest("[data-remove]");
        if (rm) { e.preventDefault(); return run(() => call({ ...key, action: "remove", path: rm.dataset.remove })); }
        if (e.target.closest("[data-done]")) { const note = app.querySelector("[data-note]")?.value || ""; return run(() => call({ ...key, action: "done", note })); }
        if (e.target.closest("[data-decline]")) { const reason = app.querySelector("[data-reason]")?.value || ""; return run(() => call({ ...key, action: "decline", reason })); }
      },
      change(e) { if (e.target.matches("[data-file]") && e.target.files.length) upload(e.target.files); },
      drop(e) { if (e.dataTransfer.files.length) upload(e.dataTransfer.files); },
    };
  }
  const dragWire = (handlers) => {
    app.addEventListener("dragover", (e) => { const d = e.target.closest("[data-drop]"); if (d) { e.preventDefault(); d.classList.add("is-over"); } });
    app.addEventListener("dragleave", (e) => e.target.closest("[data-drop]")?.classList.remove("is-over"));
    app.addEventListener("drop", (e) => { const d = e.target.closest("[data-drop]"); if (d) { e.preventDefault(); d.classList.remove("is-over"); handlers().drop(e); } });
  };

  /* ==================== a) Geheimer Link ==================== */
  if (token) {
    if (!/^[A-Za-z0-9_-]{24,64}$/.test(token)) { app.innerHTML = `<div class="pp-card"><p>${esc(L.notFound)}</p></div>`; return; }
    const st = { busy: false, mode: "", msg: "", B: null, onBooking: (b) => (st.B = b) };
    const call = async (body) => {
      const r = await fetch(fn, { method: "POST", headers: body instanceof FormData ? {} : { "Content-Type": "application/json" }, body: body instanceof FormData ? body : JSON.stringify(body) });
      const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || "server"); return d;
    };
    const render = () => { app.innerHTML = bookingHtml(st.B, st); };
    const w = wireBooking(st, call, { t: token }, render);
    app.addEventListener("click", (e) => w.click(e));
    app.addEventListener("change", (e) => w.change(e));
    dragWire(() => w);
    try {
      const r = await fetch(`${fn}?t=${encodeURIComponent(token)}`); if (!r.ok) throw new Error();
      st.B = (await r.json()).booking; render();
    } catch (_) { app.innerHTML = `<div class="pp-card"><p>${esc(L.notFound)}</p></div>`; }
    return;
  }

  /* ==================== b) Login + eigene Übersicht ==================== */
  if (!cfg.anonKey) { app.innerHTML = `<div class="pp-card"><p class="pp-muted">${esc(L.noSetup)}</p></div>`; return; }
  await new Promise((res) => { const s = document.createElement("script"); s.src = "vendor/js/supabase.js"; s.onload = res; s.onerror = res; document.head.appendChild(s); });
  if (!window.supabase) { app.innerHTML = `<div class="pp-card"><p class="pp-muted">${esc(L.noSetup)}</p></div>`; return; }
  const sb = window.supabase.createClient(cfg.url, cfg.anonKey, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: "pp-partner-auth" } });
  const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent);
  const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
  const V = { session: null, me: null, tab: "open", detail: null, busy: false, mode: "", msg: "", checking: false, info: "", needPassword: authType === "invite" || authType === "recovery" };
  V.onBooking = (b) => { const i = (V.me?.bookings || []).findIndex((x) => x.bid === b.bid); if (i >= 0) V.me.bookings[i] = { ...V.me.bookings[i], ...b, due_at: V.me.bookings[i].due_at }; };

  const authed = async (body, method = "POST", qs = "") => {
    const { data } = await sb.auth.getSession();
    const tok = data.session?.access_token;
    const r = await fetch(fn + qs, { method, headers: { Authorization: `Bearer ${tok}`, apikey: cfg.anonKey, ...(body && !(body instanceof FormData) ? { "Content-Type": "application/json" } : {}) }, body: body ? (body instanceof FormData ? body : JSON.stringify(body)) : undefined });
    const d = await r.json().catch(() => ({})); if (!r.ok) throw new Error(d.error || "server"); return d;
  };
  const loadMe = async () => { try { V.me = await authed(null, "GET", "?me=1"); V.err = ""; } catch (e) { V.me = null; V.err = e.message; } };

  function topBar() {
    // Logo + „Siteye git“ führen zur Webseite (gleiche App, Scope ./)
    top.innerHTML = `<a class="pp-logo" href="./" aria-label="pasaport.io – ${esc(L.toSite)}"><img class="pp-mark" src="img/logo-mark.svg" alt="" width="24" height="24"><span>pasaport<em>.io<img class="logo-waves" src="img/logo-waves.svg" alt=""></em></span></a><span class="pp-topr"><a class="pp-link pp-site" href="./">${esc(L.toSite)}</a>${V.session ? `<button class="pp-link" data-logout>${esc(L.logout)}</button>` : `<span class="pp-tag">Partner</span>`}</span>`;
  }

  async function pushState() {
    if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
    if (Notification.permission === "denied") return "denied";
    try { const reg = await navigator.serviceWorker.getRegistration(); const sub = await reg?.pushManager.getSubscription(); return sub ? "on" : "off"; } catch (_) { return "off"; }
  }
  const b64ToBytes = (s) => { const t = s.replace(/-/g, "+").replace(/_/g, "/"); const raw = atob(t + "===".slice((t.length + 3) % 4)); return Uint8Array.from(raw, (c) => c.charCodeAt(0)); };
  async function enablePush() {
    if (!V.me?.push?.on || !V.me.push.key) { V.info = L.pushOff; return render(); }
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") { V.info = L.pushDenied; return render(); }
      const reg = await navigator.serviceWorker.register("sw.js");
      await navigator.serviceWorker.ready;
      const sub = (await reg.pushManager.getSubscription()) || (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(V.me.push.key) }));
      await authed({ action: "push_sub", sub: sub.toJSON() });
      V.info = L.pushActive; V.push = "on";
    } catch (_) { V.info = L.err; }
    render();
  }

  function listCard(b) {
    const cd = isOpen(b) && b.due_at ? countdown(b.due_at) : null;
    return `<button class="pp-item" data-open="${esc(b.bid)}">
      <span class="pp-item__no">${esc(b.order_no || "")}</span>
      <span class="pp-item__top"><b>${esc(L[b.product] || b.product)} · ${esc(b.airport)}</b><span class="pp-pill ${cls(b.status)}">${esc(L.st[b.status] || b.status)}</span></span>
      <span class="pp-item__mid">${esc(fmtDate(b.travel_date))}${b.travel_time ? ` · ${esc(b.travel_time)}` : ""}${b.flight ? ` · ${esc(b.flight)}` : ""} · ${esc(b.persons)} kişi</span>
      ${cd ? `<span class="pp-item__due ${cd.c}">${esc(L.due)} ${esc(fmtDue(b.due_at))} · ${esc(cd.t)}</span>` : ""}
      ${b.test ? `<span class="pp-item__test">TEST</span>` : ""}
    </button>`;
  }

  async function render() {
    topBar();
    if (V.needPassword && V.session) {
      app.innerHTML = `<form class="pp-card pp-form" data-setpw><h1 class="pp-h">${esc(L.setTitle)}</h1><p class="pp-muted">${esc(L.setText)}</p>
        <label>${esc(L.password)}<input type="password" name="pw" minlength="8" autocomplete="new-password" required></label>
        <button class="pp-btn pp-btn--green" ${V.busy ? "disabled" : ""}>${esc(L.setBtn)}</button>${V.msg ? `<p class="pp-err">${esc(V.msg)}</p>` : ""}</form>`;
      return;
    }
    if (!V.session) {
      app.innerHTML = `<form class="pp-card pp-form" data-login><h1 class="pp-h">${esc(L.loginTitle)}</h1><p class="pp-muted">${esc(L.loginText)}</p>
        <label>${esc(L.email)}<input type="email" name="email" autocomplete="username" required></label>
        <label>${esc(L.password)}<input type="password" name="pw" autocomplete="current-password" required></label>
        <button class="pp-btn pp-btn--green" ${V.busy ? "disabled" : ""}>${esc(L.login)}</button>
        <button type="button" class="pp-link" data-forgot>${esc(L.forgot)}</button>
        ${V.msg ? `<p class="pp-err">${esc(V.msg)}</p>` : ""}${V.info ? `<p class="pp-ok">${esc(V.info)}</p>` : ""}</form>`;
      return;
    }
    if (!V.me) { app.innerHTML = `<div class="pp-card"><p>${esc(V.err === "no_partner" ? L.notPartner : L.err)}</p></div>`; return; }
    if (V.detail) {
      const b = V.me.bookings.find((x) => x.bid === V.detail);
      if (b) { app.innerHTML = bookingHtml(b, V, { back: true }); return; }
      V.detail = null;
    }
    const all = V.me.bookings || [];
    const groups = { open: all.filter(isOpen).sort((a, b) => new Date(a.due_at) - new Date(b.due_at)), done: all.filter((b) => b.status === "delivered").reverse(), missed: all.filter((b) => ["failed", "declined", "cancelled"].includes(b.status)).reverse() };
    const q = (V.q || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^PP/, "");
    const list = q ? all.filter((b) => String(b.order_no || "").replace(/[^A-Z0-9]/g, "").replace(/^PP/, "").includes(q)) : groups[V.tab];
    const ps = V.push || (V.push = await pushState());
    app.innerHTML = `
      <section class="pp-card pp-hello"><h1 class="pp-h">${esc(L.hello)}, ${esc(V.me.partner.name)}</h1><p class="pp-muted">${esc(L.deadlineInfo(V.me.cutoff))}</p></section>
      <section class="pp-card pp-push">
        <div><b>🔔 ${esc(L.pushTitle)}</b><p class="pp-muted">${esc(ps === "on" ? L.pushActive : L.pushText)}</p></div>
        ${ps === "on" ? `<button class="pp-btn pp-btn--ghost pp-btn--sm" data-pushtest>${esc(L.pushTest)}</button>`
          : ps === "unsupported" ? (isIOS && !standalone ? `<p class="pp-hint">${L.iosHint}</p>` : `<p class="pp-muted">${esc(L.pushNo)}</p>`)
          : ps === "denied" ? `<p class="pp-err">${esc(L.pushDenied)}</p>` : `<button class="pp-btn pp-btn--green pp-btn--sm" data-pushon>${esc(L.pushOn)}</button>`}
        ${V.info ? `<p class="pp-ok">${esc(V.info)}</p>` : ""}
      </section>
      <input class="pp-search" type="search" data-search placeholder="${esc(L.search)}" value="${esc(V.q || "")}" autocomplete="off" inputmode="text" autocapitalize="characters">
      <div class="pp-tabs" role="tablist" ${q ? "hidden" : ""}>${[["open", L.tabOpen], ["done", L.tabDone], ["missed", L.tabMissed]].map(([k, l]) => `<button role="tab" aria-selected="${V.tab === k}" class="${V.tab === k ? "is-on" : ""}" data-tab="${k}">${esc(l)} <small>${groups[k].length}</small></button>`).join("")}</div>
      <div class="pp-list">${list.length ? list.map(listCard).join("") : `<p class="pp-muted pp-empty">${esc(q ? L.noMatch : { open: L.emptyOpen, done: L.emptyDone, missed: L.emptyMissed }[V.tab])}</p>`}</div>`;
  }

  const w = wireBooking(V, (body) => authed(body), { get id() { return V.detail; } }, render);
  // key mit Getter wird bei FormData/Objekt-Spread ausgewertet → aktuelle Buchung
  app.addEventListener("click", async (e) => {
    const o = e.target.closest("[data-open]"); if (o) { V.detail = o.dataset.open; V.msg = ""; scrollTo(0, 0); return render(); }
    if (e.target.closest("[data-back]")) { V.detail = null; await loadMe(); return render(); }
    const tb = e.target.closest("[data-tab]"); if (tb) { V.tab = tb.dataset.tab; return render(); }
    if (e.target.closest("[data-pushon]")) return enablePush();
    if (e.target.closest("[data-pushtest]")) { try { await authed({ action: "push_test" }); V.info = L.pushTestOk; } catch (_) { V.info = L.err; } return render(); }
    if (e.target.closest("[data-forgot]")) {
      const email = app.querySelector("[name=email]")?.value.trim();
      if (!email) { V.msg = L.email + "?"; return render(); }
      await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
      V.msg = ""; V.info = L.forgotSent; return render();
    }
    if (V.detail) return w.click(e);
  });
  top.addEventListener("click", async (e) => { if (e.target.closest("[data-logout]")) { await sb.auth.signOut(); V.session = null; V.me = null; V.detail = null; render(); } });
  app.addEventListener("change", (e) => { if (V.detail) w.change(e); });
  // Suche nach Auftragsnummer: genau ein Treffer → direkt öffnen
  app.addEventListener("input", (e) => {
    if (!e.target.matches("[data-search]")) return;
    V.q = e.target.value; const pos = e.target.selectionStart;
    render().then(() => {
      const inp = app.querySelector("[data-search]"); if (inp) { inp.focus(); try { inp.setSelectionRange(pos, pos); } catch (_) {} }
      const items = app.querySelectorAll(".pp-item");
      const norm = (x) => String(x || "").toUpperCase().replace(/[^A-Z0-9]/g, "").replace(/^PP/, "");
      const exact = (V.me?.bookings || []).find((b) => norm(b.order_no) === norm(V.q));
      if (exact && items.length === 1) { V.detail = exact.bid; V.q = ""; render(); }
    });
  });
  dragWire(() => w);
  app.addEventListener("submit", async (e) => {
    e.preventDefault();
    const f = e.target;
    if (f.matches("[data-login]")) {
      V.busy = true; V.msg = ""; V.info = ""; render();
      const { data, error } = await sb.auth.signInWithPassword({ email: f.email.value.trim(), password: f.pw.value });
      V.busy = false;
      if (error) { V.msg = L.loginErr; return render(); }
      V.session = data.session; await loadMe(); return render();
    }
    if (f.matches("[data-setpw]")) {
      const pw = f.pw.value; if (pw.length < 8) { V.msg = L.setText; return render(); }
      V.busy = true; render();
      const { error } = await sb.auth.updateUser({ password: pw });
      V.busy = false;
      if (error) {
        // echten Grund zeigen statt „Bir hata oldu“ (Supabase-Passwortregeln, abgelaufener Link …)
        const m = String(error.message || "").toLowerCase();
        console.warn("updateUser", error);
        if (/session|jwt|expired|not authenticated/.test(m)) { await sb.auth.signOut().catch(() => {}); V.session = null; V.needPassword = false; V.msg = L.linkExpired; }
        else if (/different from the old/.test(m)) V.msg = L.pwSame;
        else if (/weak|pwned|leaked|known to be|should contain|characters|at least/.test(m)) V.msg = L.pwWeak + (error.message ? ` (${error.message})` : "");
        else V.msg = `${L.err} (${error.message || error.code || error.status || "?"})`;
        return render();
      }
      V.needPassword = false; V.info = L.setOk; history.replaceState(null, "", location.pathname);
      await loadMe(); return render();
    }
  });

  const { data } = await sb.auth.getSession();
  V.session = data.session;
  // Link schon benutzt/abgelaufen (z. B. vom Mail-Scanner geöffnet) → Supabase hängt #error=…&error_code=otp_expired an
  const urlErr = hash.get("error_code") || hash.get("error") || new URLSearchParams(location.search).get("error_code");
  if (urlErr && !V.session) { V.needPassword = false; V.msg = L.linkExpired; history.replaceState(null, "", location.pathname); }
  sb.auth.onAuthStateChange((ev, s) => { V.session = s; if (ev === "PASSWORD_RECOVERY") { V.needPassword = true; render(); } });
  if (V.session) await loadMe();
  render();
  // Übersicht frisch halten (Countdown + neue Buchungen), nicht während einer Aktion
  setInterval(async () => { if (V.session && !V.busy && !V.detail) { await loadMe(); render(); } else if (V.detail && !V.busy) render(); }, 60e3);
  document.addEventListener("visibilitychange", async () => { if (!document.hidden && V.session && !V.busy) { await loadMe(); render(); } });
})();
