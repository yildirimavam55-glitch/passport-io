/* ==========================================================================
   pasaport.io – Seiten-Baukasten
   Lädt die Inhalte aus /content/*.json und baut daraus die Seite.
   Reihenfolge und Sichtbarkeit der Bereiche: content/site.json -> "sections".
   ========================================================================== */
(async () => {
  "use strict";
  // Schutz vor Clickjacking: Die Seite darf nicht in fremden Rahmen (iframes) laufen.
  // (GitHub Pages erlaubt keine eigenen Sicherheits-Header wie X-Frame-Options.)
  if (window.top !== window.self) { try { window.top.location = window.self.location.href; } catch (_) { document.documentElement.innerHTML = ""; } return; }
  // Bild lädt nicht (z. B. Platzhalter weg): Bild ausblenden, statt Alt-Text oben links in der Karte zu zeigen
  document.addEventListener("error", (e) => { if (e.target?.tagName === "IMG") e.target.classList.add("is-broken"); }, true);

  /* ---------------- Sprache & Inhalte laden ----------------
     Jede Datei in content/ enthält alle Sprachen: { "tr": {...}, "en": {...}, "de": {...} }.
     Die Standardsprache (content/languages.json → default, Türkisch) ist vollständig;
     andere Sprachen enthalten nur die Texte. Fehlt ein Text, gilt die Standardsprache.
     Sprache = ?lang=… (Umschalter) › gespeicherte Wahl › Sprache des Geräts › Standard. */
  const PAGE = document.body.dataset.page || "home";
  // Schutz gegen Einbetten in fremde Seiten (Clickjacking) – GitHub Pages kann dafür keine Header setzen
  // Ausnahme: die Live-Vorschau im eigenen Mağaza editörü (gleiche Herkunft, ?editor=1)
  const sameOriginParent = (() => { try { return window.parent !== window && window.parent.location.origin === location.origin; } catch (_) { return false; } })();
  const EDITOR = sameOriginParent && new URLSearchParams(location.search).get("editor") === "1";
  if (window.top !== window.self && !EDITOR) { try { window.top.location = window.self.location.href; } catch (_) { document.documentElement.innerHTML = ""; return; } }
  // Im Editor: noch nicht gespeicherte Entwürfe (sessionStorage „pp_draft:<datei>“) statt der veröffentlichten Datei
  const draft = (p) => { if (!EDITOR) return null; try { const s = sessionStorage.getItem("pp_draft:" + p); return s ? JSON.parse(s) : null; } catch (_) { return null; } };
  const getJSON = (p) => { const d = draft(p); if (d) return Promise.resolve(d); return fetch(p, { cache: "no-cache" }).then((r) => { if (!r.ok) throw new Error(`${p}: HTTP ${r.status}`); return r.json(); }); };
  const KEY = (o) => (o && typeof o === "object" ? (o.id ?? o.code) : undefined);
  function merge(base, over) {
    if (over === undefined || over === null) return base;
    if (Array.isArray(base)) {
      if (!Array.isArray(over)) return base;
      if (base.length && typeof base[0] === "object") {
        if (KEY(base[0]) !== undefined) return base.map((b) => merge(b, over.find((o) => KEY(o) === KEY(b))));
        return base.map((b, i) => merge(b, over[i]));
      }
      return over;
    }
    if (base && typeof base === "object") { const out = { ...base }; for (const k of Object.keys(over)) out[k] = merge(base[k], over[k]); return out; }
    return over;
  }
  let PRICES_P = null, PRICES_LATE = null, RAW_AI, RAW_UI, RAW_SYN = {}, SITE, ESIM, AI, BLOG, REVIEWS, INSTALL, UI, LANGS, LANG, LOCALE, CUR, RTL = false, PRICES = null, POST = null, ACC = null, AUTH = null, CONTENT_PAGE = null;
  /* Preise: zuletzt geladene Liste (je Währung, bis 15 min) sofort zeigen und im Hintergrund auffrischen;
     sonst auf die Schnittstelle warten (max. 8 s), bei Ausfall höchstens 2 h alte Liste statt „Preis folgt“. */
  const PRICE_FRESH = 15 * 60e3, PRICE_FALLBACK = 2 * 3600e3;
  const priceCache = (cur, data) => {
    try {
      if (data) { localStorage.setItem("pp_prices_" + cur, JSON.stringify({ t: Date.now(), data })); return null; }
      return JSON.parse(localStorage.getItem("pp_prices_" + cur) || "null");
    } catch (_) { return null; }
  };
  function fetchPrices(apiUrl) {
    const cur = CUR, cached = priceCache(cur);
    const net = (async () => {
      const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), 8000);
      try {
        const u = new URL(apiUrl || "api/prices.json", location.href);
        u.searchParams.set("currency", cur);
        const r = await fetch(u, { cache: "no-cache", signal: ctl.signal });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const data = await r.json();
        if (!data || !data.esim) throw new Error("Ungültige Antwort");
        if (data.source !== "mock") priceCache(cur, data);
        return data;
      } finally { clearTimeout(timer); }
    })();
    if (cached?.data?.esim && Date.now() - cached.t < PRICE_FRESH) { PRICES_LATE = net.catch(() => null); return Promise.resolve(cached.data); }
    return net.catch((err) => {
      console.warn("Preise nicht verfügbar:", err.message);
      return cached?.data?.esim && Date.now() - cached.t < PRICE_FALLBACK ? cached.data : null;
    });
  }
  const POST_ID = PAGE === "blog" ? (new URLSearchParams(location.search).get("p") || "").replace(/[^a-z0-9-]/gi, "") : "";
  try {
    LANGS = await getJSON("content/languages.json");
    const params = new URLSearchParams(location.search);
    const store = (k, v) => { try { if (v) localStorage.setItem(k, v); return localStorage.getItem(k); } catch (_) { return null; } };
    const devLangs = navigator.languages?.length ? navigator.languages : [navigator.language || ""];
    // Sprache
    const codes = LANGS.languages.map((l) => l.code);
    const pick = (c) => { c = String(c || "").toLowerCase().split(/[-_]/)[0]; return codes.includes(c) ? c : null; };
    // Sprache: Link (?lang=) gilt nur für diesen Besuch; dauerhaft gemerkt wird nur die Wahl im Umschalter (&keep=1).
    // Ohne beides gilt die Sprache des Handys/Browsers – z. B. spanisches Handy in Frankreich → Spanisch.
    const keep = params.get("keep") === "1";
    const fromUrl = pick(params.get("lang"));
    const session = (k, v) => { try { if (v) sessionStorage.setItem(k, v); return sessionStorage.getItem(k); } catch (_) { return null; } };
    const visitLang = pick(session("pp_lang_visit", fromUrl));
    const savedLang = pick(store("pp_lang", keep ? fromUrl : null));
    LANG = fromUrl || visitLang || savedLang || devLangs.map(pick).find(Boolean) || LANGS.default;
    if (keep) { params.delete("keep"); history.replaceState(null, "", location.pathname + (params.toString() ? "?" + params : "") + location.hash); }
    const meta = LANGS.languages.find((l) => l.code === LANG);
    LOCALE = meta.locale || LANG;
    RTL = meta.dir === "rtl";
    document.documentElement.lang = LANG;
    document.documentElement.dir = meta.dir || "ltr";
    if (meta.font) {
      // Schrift mit arabischen Zeichen nachladen (Schibsted Grotesk hat keine)
      document.head.insertAdjacentHTML("beforeend", `<link rel="stylesheet" href="css/fonts-${String(meta.font).toLowerCase().replace(/[^a-z0-9]+/g, "-")}.css">`); // selbst gehostet
      document.documentElement.style.setProperty("--font", `"${meta.font}", "Schibsted Grotesk", system-ui, sans-serif`);
    }
    // Japanisch/Koreanisch: lateinische Zeichen in der Hausschrift, Schriftzeichen aus den Systemschriften des Geräts (keine großen Schriftdateien)
    if (meta.fontFallback) document.documentElement.style.setProperty("--font", `"PP Lira", "Schibsted Grotesk", ${meta.fontFallback}, system-ui, sans-serif`);
    // Währung: ?cur=… › gespeicherte Wahl › Land des Geräts › Standard der Sprache
    const curCodes = (LANGS.currencies || []).map((c) => c.code);
    const pickCur = (c) => { c = String(c || "").toUpperCase(); return curCodes.includes(c) ? c : null; };
    const curUrl = pickCur(params.get("cur"));
    const region = devLangs.map((l) => (String(l).split(/[-_]/)[1] || "").toUpperCase()).find(Boolean);
    const savedCur = pickCur(store("pp_cur", keep ? curUrl : null)) || pickCur(session("pp_cur_visit", curUrl));
    CUR = curUrl || savedCur || pickCur(LANGS.regionCurrency?.[region]) || pickCur(meta.currency) || curCodes[0] || "EUR";
    // Fehlende Texte: erst Englisch, dann Standardsprache (neue Sprachen zeigen so nie Türkisch statt Englisch)
    const loc = (d) => d && merge(LANG === LANGS.default ? d[LANGS.default] : merge(d[LANGS.default], d.en), d[LANG]);
    const synP = getJSON("content/lina-synonyms.json").catch(() => ({})); // Umgangssprache → einheitliche Begriffe (Lina)
    const siteP = getJSON("content/site.json");
    // Preise sofort anfragen, sobald die Adresse bekannt ist – parallel zu den übrigen Inhalten
    siteP.then((s) => { PRICES_P = fetchPrices(loc(s)?.api?.pricesUrl); }).catch(() => {});
    const raw = await Promise.all([
      siteP, ...["esim", "assistant", "blog", "reviews", "ui"].map((n) => getJSON(`content/${n}.json`)),
      PAGE === "install" ? getJSON("content/install.json") : null,
      POST_ID ? getJSON(`content/posts/${POST_ID}.json`).catch(() => null) : null, // Artikel (fehlt er → Übersicht)
    ]);
    [SITE, ESIM, AI, BLOG, REVIEWS, UI, INSTALL, POST] = raw.map(loc);
    [RAW_AI, RAW_UI] = [raw[2], raw[5]]; // Lina antwortet in der Sprache der Frage – dafür alle Sprachen
    RAW_SYN = await synP;

    if (POST) POST.id = POST_ID;
    if (PAGE === "page") {
      const pid = (params.get("p") || "").replace(/[^a-z0-9-]/gi, "");
      const all = loc(await getJSON("content/pages.json"));
      CONTENT_PAGE = (all.pages || []).find((x) => x.id === pid) || (all.pages || [])[0] || null;
    }
    if (PAGE === "account") {
      // Texte des Kundenkontos und öffentliche Supabase-Angaben (auth.json wird beim Veröffentlichen erzeugt)
      [ACC, AUTH] = await Promise.all([getJSON("content/account.json").then(loc), getJSON("content/auth.json").catch(() => null)]);
    }
  } catch (err) {
    document.getElementById("page").innerHTML = `<p style="padding:120px 24px;text-align:center">İçerik yüklenemedi · Content could not be loaded.</p>`;
    console.error(err);
    return;
  }
  /* Oberflächentext: t("priceFrom", { p: "4 €" }) – Texte in content/ui.json */
  const t = (k, v = {}) => String(UI[k] ?? k).replace(/\{(\w+)\}/g, (m, x) => (x in v ? v[x] : m));

  /* ---------------- Helfer ---------------- */
  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  /* Preis im Format der Sprache, in der Währung, die die Schnittstelle geliefert hat (kurzes Zeichen: $, €, ₺, £) */
  // Kurzes, international bekanntes Zeichen (manche Sprachen schreiben sonst „US$“ oder „UK£“)
  const SYM = (c) => { try { return new Intl.NumberFormat("en", { style: "currency", currency: c, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((p) => p.type === "currency")?.value || c; } catch (_) { return c; } };
  const eur = (n, fixed) => {
    const cur = PRICES?.currency || CUR || "EUR";
    try {
      return new Intl.NumberFormat(LOCALE, { style: "currency", currency: cur, currencyDisplay: "narrowSymbol", minimumFractionDigits: fixed || !Number.isInteger(Number(n)) ? 2 : 0, maximumFractionDigits: 2 })
        .formatToParts(Number(n)).map((p) => (p.type === "currency" ? SYM(cur) : p.value)).join("");
    } catch (_) { return `${Number(n).toFixed(2)} ${cur}`; }
  };
  const esc = (s = "") => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const icon = (id) => `<svg><use href="#i-${id}"/></svg>`;
  /* Anker-Links (#esim) zeigen auf Unterseiten zurück zur Startseite */
  const href = (u = "") => (PAGE !== "home" && u.startsWith("#") ? "index.html" + u : u);
  const flag = (code) => `img/flags/1x1/${String(code).toLowerCase().replace(/[^a-z-]/g, "")}.svg`; // selbst gehostet (flag-icons, MIT)
  /* Zahlungslogos (Simple Icons, monochrom) */
  const PAY = { applepay: "Apple Pay", googlepay: "Google Pay", klarna: "Klarna", paypal: "PayPal", visa: "Visa", mastercard: "Mastercard", americanexpress: "American Express" };
  // Logos liegen selbst gehostet in img/pay (kein Drittanbieter-CDN, keine IP-Weitergabe)
  const payLogo = (slug) => `<img class="pay-logo pay-logo--${esc(slug)}" src="img/pay/${esc(slug)}.svg" alt="${esc(PAY[slug] || slug)}" title="${esc(PAY[slug] || slug)}" loading="lazy">`;
  /* Für Suche & Assistent: Kleinschreibung, ohne Akzente (ü→u, ş→s, ı→i …), nur Buchstaben/Ziffern */
  // Japanisch/Koreanisch haben keine (bzw. andere) Wortgrenzen: dort Zeichenpaare (Bigramme) als „Wörter“
  const CJK_RUN = /([\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]+)/gu;
  const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
  const cjkPairs = (s) => (CJK.test(s) ? s.replace(CJK_RUN, (run) => { const c = [...run]; return " " + (c.length < 3 ? run : c.slice(0, -1).map((x, i) => x + c[i + 1]).join(" ")) + " "; }).replace(/\s+/g, " ").trim() : s);
  const normFor = (loc) => (s) => cjkPairs(String(s).toLocaleLowerCase(loc).replace(/ı/g, "i").replace(/ß/g, "ss").normalize("NFD").replace(/[̀-ًͯ-ٰٟ]/g, "").normalize("NFC").replace(/ى/g, "ي").replace(/ة/g, "ه").replace(/ё/g, "е").replace(/[^\p{L}\p{N} ]+/gu, " ").replace(/\s+/g, " ").trim());
  const bigTok = (w) => w.length > 3 || CJK.test(w); // zählt als „richtiges“ Wort (CJK-Zeichenpaare immer)
  const norm = normFor(LOCALE);
  /* Ländernamen kommen automatisch in der Sprache des Besuchers (Browser); Suche kennt alle Sprachen */
  const regionNames = (loc) => { try { return new Intl.DisplayNames([loc], { type: "region" }); } catch (_) { return null; } };
  const DN = regionNames(LOCALE), ALT = LANGS.languages.map((l) => regionNames(l.locale)).filter(Boolean);
  ESIM.countries.forEach((c) => {
    const C = c.code.toUpperCase(), orig = c.name;
    try { c.name = DN?.of(C) || orig; } catch (_) {}
    c.names = [...new Set([orig, c.name, ...ALT.map((d) => { try { return d.of(C); } catch (_) { return ""; } }), C === "TR" ? "Turkey" : ""].filter(Boolean).map(norm))];
  });
  /* Bild-URL in passender Größe (Unsplash) – eigene Uploads bleiben unverändert */
  // Bilder: eigene Fotos liegen als img/photos/<id>.webp in 3 Breiten (600/1200/2000) – passende wählen.
  // Unsplash-Links (nur bis „Bilder lokal speichern“ sie umgestellt hat) weiter wie bisher.
  const img = (url, w = 800, h) => {
    if (!url) return "";
    const m = /^img\/photos\/(.+)\.webp$/.exec(url);
    if (m) { const need = w * Math.min(2, window.devicePixelRatio || 1); return `img/photos/${m[1]}-${need <= 600 ? 600 : need <= 1200 ? 1200 : 2000}.webp`; }
    return url.includes("images.unsplash.com") ? `${url.split("?")[0]}?auto=format&fit=crop&q=75&w=${w}${h ? `&h=${h}` : ""}` : url;
  };
  /* Mini-Markdown für Antworten: **fett**, [Link](url), "- " Aufzählung, Leerzeile = Absatz */
  const md = (s = "") => {
    if (/<[a-z][\s\S]*>/i.test(s)) return s; // bereits HTML
    // Links nur zu sicheren Zielen (keine javascript:-Adressen aus Inhalten)
    const safeHref = (u) => (/^(https?:\/\/|mailto:|tel:|#|[a-z0-9_./-]+(\?[^"]*)?(#.*)?$)/i.test(u) && !/^\s*(javascript|data|vbscript):/i.test(u) ? u : "#");
    const inline = (t) => esc(t).replace(/\*\*(.+?)\*\*/g, "<b>$1</b>").replace(/\[(.+?)\]\((.+?)\)/g, (_, txt, url) => `<a href="${safeHref(url)}"${/^https?:/i.test(url) ? ' rel="noopener" target="_blank"' : ""}>${txt}</a>`);
    return s.trim().split(/\n{2,}/).map((block) => {
      const lines = block.split("\n");
      const h = /^(#{2,3}) (.+)$/.exec(block.trim());
      if (h && lines.length === 1) return `<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`;
      if (lines.every((l) => /^\s*[-*] /.test(l))) return `<ul>${lines.map((l) => `<li>${inline(l.replace(/^\s*[-*] /, ""))}</li>`).join("")}</ul>`;
      if (lines.every((l) => /^\s*\d+[.)] /.test(l))) return `<ol>${lines.map((l) => `<li>${inline(l.replace(/^\s*\d+[.)] /, ""))}</li>`).join("")}</ol>`;
      if (lines.every((l) => /^> /.test(l))) return `<blockquote>${lines.map((l) => inline(l.slice(2))).join("<br>")}</blockquote>`;
      return `<p>${lines.map(inline).join("<br>")}</p>`;
    }).join("");
  };

  /* ================================================================
     PREISE – GRUNDREGEL: Jeder Preis auf der Seite kommt aus der Preis-Schnittstelle.
     Keine Preise in Inhalten, im Admin oder im Code. Ist die Schnittstelle nicht
     erreichbar, steht dort „Preis folgt“ – niemals ein ausgedachter Wert.
     Adresse: content/site.json → api.pricesUrl (lokal: Testdaten in api/prices.json,
     live: Supabase-Funktion supabase/functions/prices, die die Anbieter-APIs abfragt).
     ================================================================ */
  const NA = SITE.api?.unavailableText || t("priceNA");
  // Preise (schon während der Inhalte angefragt, siehe fetchPrices)
  PRICES = await (PRICES_P || fetchPrices(SITE.api?.pricesUrl));

  const minPrice = (plans) => (plans && plans.length ? Math.min(...plans.map((p) => p.price)) : null);
  /* Pakete zu einem Schlüssel: "country:tr", "region:eu", "global" */
  const plansOf = (key) => {
    if (!PRICES) return [];
    const [type, id] = key.split(":"), E = PRICES.esim || {};
    if (type === "country") return E.countries?.[id]?.plans || [];
    if (type === "region") return E.regions?.[id]?.plans || [];
    if (type === "global") return E.global?.plans || [];
    return [];
  };
  /* Länder von Regionen – ausschließlich aus der Anbieter-API (pro Paket kann die Abdeckung abweichen) */
  const coverText = (key, fallback = null) => {
    const ns = plansOf(key).map((p) => Number(p.countries) || 0).filter(Boolean);
    if (!ns.length) return fallback == null ? null : String(fallback);
    const lo = Math.min(...ns), hi = Math.max(...ns);
    return lo === hi ? String(hi) : `${lo}–${hi}`;
  };
  const countryName = (code) => { const c = String(code).toUpperCase() === "UK" ? "GB" : String(code).toUpperCase(); try { return DN?.of(c) || c; } catch (_) { return c; } };
  const countryNames = (codes) => [...new Set(codes || [])].map(countryName).sort((a, b) => a.localeCompare(b, LOCALE));
  // Anbieter-Details je Ziel (Netze, Länder …) – einmal pro Seite nachgeladen
  const DETAILS = {};
  const itemDetails = (key) => DETAILS[key] ??= (async () => {
    try {
      if (!SITE.api?.pricesUrl) return {};
      const u = new URL(SITE.api.pricesUrl, location.href);
      u.searchParams.set("item", key);
      const r = await fetch(u, { headers: { Accept: "application/json" } });
      const d = r.ok ? await r.json() : null;
      return Object.fromEntries((d?.plans || []).map((x) => [x.id, x.meta || null]));
    } catch (_) { return {}; }
  })();
  // Länderliste als aufklappbare Zeile: „Albanien, Belgien … +32 weitere“ → alle
  const countryListHtml = (codes, shown = 8) => {
    const names = countryNames(codes);
    if (!names.length) return "";
    const head = names.slice(0, shown).join(", ");
    return names.length <= shown ? `<span class="cov__names">${esc(head)}</span>`
      : `<details class="cov"><summary><span class="cov__names">${esc(head)}</span> <span class="cov__more">${esc(t("covMore", { n: names.length - shown }))}</span></summary><p class="cov__all">${esc(names.join(", "))}</p></details>`;
  };
  // Global: Zahl im Titel („Eine eSIM für 120 Länder“) durch die Live-Zahl ersetzen; Kennzahlen wie bei Regionen
  const globalTitle = (title) => {
    const ns = plansOf("global").map((p) => Number(p.countries) || 0).filter(Boolean);
    return ns.length && title ? String(title).replace(/[0-9]+/, String(Math.max(...ns))) : title || "";
  };
  const globalFacts = () => {
    const ps = plansOf("global"), gbs = ps.filter((p) => !p.unlimited).map((p) => Number(p.gb));
    const cov = coverText("global");
    const days = Math.max(0, ...ps.map((p) => Number(p.days) || 0));
    return [cov && `<li><b>${esc(cov)}</b> ${esc(t("factCountries"))}</li>`,
      gbs.length && `<li><b>${esc(Math.min(...gbs) === Math.max(...gbs) ? `${gbs[0]} GB` : `${Math.min(...gbs)}–${Math.max(...gbs)} GB`)}</b> ${esc(t("factData"))}</li>`,
      days && `<li><b>${esc(t("upToDays", { n: days }))}</b> ${esc(t("factDays"))}</li>`].filter(Boolean).join("");
  };
  /* Preis zu einem Schlüssel: "esim" (günstigste eSIM), "lounge", "fasttrack", "vignette", "country:tr" … */
  const priceOf = (key) => {
    if (!PRICES || !key) return null;
    if (key === "esim") {
      const E = PRICES.esim || {};
      return minPrice([
        ...Object.values(E.countries || {}).flatMap((c) => c.plans || []),
        ...Object.values(E.regions || {}).flatMap((c) => c.plans || []),
        ...(E.global?.plans || []),
      ]);
    }
    if (["lounge", "fasttrack", "vignette"].includes(key)) return PRICES[key]?.from ?? null;
    return minPrice(plansOf(key));
  };
  /* Preis-Baustein – wird automatisch aktualisiert, sobald Preise (nach-)geladen sind */
  /* tpl = Vorlage aus ui.json mit {p}, z. B. t("priceFrom") → „ab {p}“ / „{p}'dan başlayan“ */
  const withPrice = (tpl, v) => (tpl ? tpl.replace("{p}", eur(v)) : eur(v));
  const P = (key, tpl = "", inline = false) => {
    const v = priceOf(key);
    const na = inline ? '<span class="price__skel"></span>' : esc(NA);
    return `<span class="price${v == null ? " price--na" : ""}${inline ? " price--inline" : ""}" data-price="${esc(key)}" data-tpl="${esc(tpl)}">${v == null ? na : esc(withPrice(tpl, v))}</span>`;
  };
  /* Texte aus dem Admin dürfen Platzhalter enthalten: {fiyat:esim}, {price:lounge}, {preis:country:tr} … */
  // Link auf einen im Panel ausgeschalteten Bereich (z. B. „#airport“) → Menüpunkt/Kachel ausblenden
  const offLink = (url = "") => {
    const id = /^#([a-z]+)$/i.exec(url || "")?.[1];
    return !!id && (SITE.sections || []).some((x) => x.type === id && x.enabled === false);
  };
  // Dachzeile über Überschriften – leer gelassen im Panel = keine Zeile
  const kick = (text, cls = "kicker") => (text ? `<p class="${cls}">${esc(text)}</p>` : "");
  const fill = (text = "") => esc(text).replace(/\{(?:preis|price|fiyat):([a-z]+(?::[a-z0-9-]+)?)\}/gi, (_, k) => P(k.toLowerCase(), "", true));
  /* Angebot sichtbar? Solange keine Preise da sind: ja (mit „Preis folgt“). Sonst nur, wenn die API es führt. */
  const offered = (key) => !PRICES || plansOf(key).length > 0;
  const popularPlan = (plans) => plans.find((p) => p.popular) || plans[Math.min(2, plans.length - 1)];
  // Volumen-Beschriftung: „5 GB“ oder „Unbegrenzt“ (Unlimited-Tarife von eSIM Go)
  // Tempo nach dem Tagesvolumen lesbar: „512 Kbps“ → „512 kbit/s“, „1 Mbps“ → „1 Mbit/s“ (Einheit je Sprache)
  const speedTxt = (f) => {
    const m = String(f || "").match(/([0-9]+(?:[.][0-9]+)?)[ ]*(k|m)/i); if (!m) return "";
    const k = Number(m[1]) * (m[2].toLowerCase() === "m" ? 1000 : 1);
    return k >= 1000 ? t("speedM", { n: String(Math.round(k / 100) / 10).replace(".", ",") }) : t("speedK", { n: k });
  };
  // Tagespass (daily = GB pro Tag): „2 GB/Tag“; altes Unlimited ohne Tagesvolumen: „Unbegrenzt“
  const vol = (p) => (p.daily ? t("perDay", { gb: String(p.daily).replace(".", ",") }) : p.unlimited ? t("unlimited") : `${p.gb} GB`);
  const volDays = (p) => (p.daily ? t("perDayDays", { gb: String(p.daily).replace(".", ","), days: p.days }) : p.unlimited ? t("unlimitedDays", { days: p.days }) : t("gbDays", { gb: p.gb, days: p.days }));
  /* Länderzahl live und genau aus der Anbieter-API (z. B. 202, Entscheidung Emre 12/2026); ohne API bleibt die Zahl aus dem Text.
     Ein „+“ hinter der Zahl entfällt, weil die Zahl dann exakt ist („190+“ → „202“). */
  const liveCountries = () => {
    const n = Object.values(PRICES?.esim?.countries || {}).filter((c) => (c.plans || []).length).length;
    return n >= 50 ? n : null;
  };
  const ccount = (html) => String(html).replace(/(?<![#0-9])([0-9]{2,3})(\+?)(?![0-9;])/, (m, num, plus) => { const n = liveCountries(); return `<data data-ccount>${n ?? num}</data>${n ? "" : plus}`; });
  function refreshPrices() {
    const n = liveCountries();
    if (n) $$("[data-ccount]").forEach((s) => { s.textContent = n; });
    $$("[data-price]").forEach((s) => {
      const v = priceOf(s.dataset.price);
      s.classList.toggle("price--na", v == null);
      if (v == null) s.innerHTML = s.classList.contains("price--inline") ? '<span class="price__skel"></span>' : esc(NA);
      else s.textContent = withPrice(s.dataset.tpl, v);
    });
  }
  // Zuerst gezeigte, gespeicherte Preise: frische Liste nachtragen, sobald sie da ist
  PRICES_LATE?.then((d) => { if (d?.esim && JSON.stringify(d.esim) !== JSON.stringify(PRICES?.esim)) { PRICES = d; refreshPrices(); } });
  if (!PRICES) {
    // Im Hintergrund erneut versuchen und Preise nachtragen
    let tries = 0;
    const retry = setInterval(async () => {
      tries++;
      PRICES = await fetchPrices(SITE.api?.pricesUrl);
      if (PRICES) { clearInterval(retry); refreshPrices(); }
      else if (tries >= 5) clearInterval(retry);
    }, 8000);
  }

  /* Markenfarben aus dem CMS */
  if (SITE.theme) {
    SITE.theme.green && document.documentElement.style.setProperty("--green", SITE.theme.green);
    SITE.theme.dark && document.documentElement.style.setProperty("--dark", SITE.theme.dark);
  }

  /* ---------------- Toast ---------------- */
  let toastTimer;
  const toast = (msg) => {
    const t = $("#toast");
    t.textContent = msg; t.hidden = false;
    t.style.animation = "none"; void t.offsetWidth; t.style.animation = "";
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 3400);
  };

  /* ================================================================
     BEREICHE (jeder Bereich = render() liefert HTML, init() macht ihn interaktiv)
     ================================================================ */
  const sections = {};

  /* ---------- HERO ---------- */
  sections.hero = {
    render: (c = SITE.hero) => `
      <section class="hero" id="top">
        <div class="hero__bg" aria-hidden="true"><img class="hero__img" src="${img(c.image, 2200)}" alt="" fetchpriority="high" /><div class="hero__shade"></div></div>
        <div class="container hero__content">
          ${kick(c.kicker, "kicker")}
          <h1 class="hero__title">${ccount(fill(c.title))}<span>${fill(c.subtitle)}</span></h1>
          ${searchForm("search--hero", c.searchPlaceholder, c.searchButton)}
          <div class="hero__meta">
            <ul class="hero__facts">
              ${(c.facts || []).map((f) => `<li>${f.icon === "trustpilot" ? `<span class="tp-mini">${icon("star")}</span>` : icon(f.icon || "check")}${fill(f.text)}</li>`).join("")}
            </ul>
            ${(c.payments || []).length ? `<div class="hero__pay" role="group" aria-label="${esc(c.paymentsLabel || t("payMethods"))}">${c.payments.map(payLogo).join("")}</div>` : ""}
          </div>
        </div>
        <div class="strip">
          <div class="container strip__inner">
            ${(c.products || []).filter((p) => !offLink(p.url)).map((p) => {
              const inner = `<span class="strip__label">${esc(p.label)}</span><span class="strip__text">${p.url === "#esim" ? ccount(fill(p.text)) : fill(p.text)}</span><span class="strip__price">${p.comingSoon ? esc(p.soonText || "") : P(p.priceKey, t("priceFrom"))}</span>`;
              return p.comingSoon || !p.url
                ? `<div class="strip__item strip__item--soon" id="vignette">${inner}</div>`
                : `<a href="${esc(p.url)}" class="strip__item">${inner}</a>`;
            }).join("")}
          </div>
        </div>
      </section>`,
  };

  /* ---------- NETZBETREIBER (Laufband) ----------
     Namen kommen aus der Anbieter-API (prices ?networks=1), nur bekannte Marken.
     Ohne Daten bleibt der Bereich unsichtbar – es wird nie etwas erfunden. */
  sections.networks = {
    render: () => `<section class="nets" id="networks" hidden aria-label="${esc(t("netTitle"))}">
        <div class="container"><p class="nets__title">${esc(t("netTitle"))}</p></div>
        <div class="nets__viewport"><div class="nets__track"></div></div>
        <div class="container"><p class="nets__note">${esc(t("netNote"))}</p></div>
      </section>`,
    init: async (el) => {
      if (!SITE.api?.pricesUrl || !el) return;
      try {
        const u = new URL(SITE.api.pricesUrl, location.href);
        u.searchParams.set("networks", "1");
        const r = await fetch(u, { headers: { Accept: "application/json" } });
        const list = (r.ok ? (await r.json())?.networks : null) || [];
        if (list.length < 4) return;
        const items = list.map((x) => `<span class="nets__item">${esc(x.n)}</span>`).join("");
        const track = el.querySelector(".nets__track");
        track.innerHTML = `<div class="nets__group">${items}</div><div class="nets__group" aria-hidden="true">${items}</div>`;
        track.style.setProperty("--nets-dur", Math.max(25, list.length * 3) + "s");
        el.hidden = false;
      } catch (_) { /* ohne Daten kein Laufband */ }
    },
  };

  /* ---------- VERTRAUEN: Einwände ausräumen (Teil von „So funktioniert's“) ----------
     Geld-zurück-Text kommt aus EINER Stelle (ui.json „moneyBack“). Drei Darstellungen zur Auswahl:
     site.json howto.trustVariant = "a" (Leiste) | "b" (Garantie-Karte) | "c" (Geld-zurück-Banner); Vorschau: ?trust=b */
  const trustItems = () => [
    ["phone", t("promNumT"), t("promNumD")],
    ["shield", t("promMoneyT"), `${t("moneyBack")}. ${t("promMoneyD")}`],
    ["check", t("promSubT"), t("promSubD")],
    ["chat", t("promHelpT"), t("promHelpD")],
  ];
  const trustBlock = (v) => {
    const items = trustItems();
    const head = `<p class="kicker kicker--dark">${esc(t("promKicker"))}</p><h3 class="trust__title">${esc(t("promTitle"))}</h3>`;
    if (v === "b") return `
      <div class="trust trust--b">
        <div class="trust__seal">${icon("shield")}</div>
        <div class="trust__head">${head}</div>
        <div class="trust__grid">${items.map(([ic, ti, tx]) => `<div class="trust__item"><span class="trust__ic">${icon(ic)}</span><div><b>${esc(ti)}</b><p>${esc(tx)}</p></div></div>`).join("")}</div>
      </div>`;
    if (v === "c") {
      const [, mT] = items[1];
      return `
      <div class="trust trust--c">
        <div class="trust__hero"><span class="trust__seal">${icon("shield")}</span><div><p class="kicker">${esc(t("promKicker"))}</p><b class="trust__big">${esc(mT)}</b><p>${esc(t("moneyBack"))}</p></div></div>
        <ul class="trust__list">${[items[0], items[2], items[3]].map(([ic, ti, tx]) => `<li><span class="trust__ic">${icon(ic)}</span><div><b>${esc(ti)}</b><p>${esc(tx)}</p></div></li>`).join("")}</ul>
        <a class="trust__para" href="account.html?tab=wallet" data-pp-trust hidden><span class="trust__coin" data-pp-tpct></span><span class="trust__paratx"><small>Pasaport Para</small><b data-pp-ttitle></b><span data-pp-ttext></span></span>${icon("arrow")}</a>
      </div>`;
    }
    return `
      <div class="trust trust--a">
        <div class="trust__head">${head}</div>
        <div class="trust__bar">${items.map(([ic, ti, tx]) => `<details class="trust__pill"><summary><span class="trust__ic">${icon(ic)}</span><b>${esc(ti)}</b>${icon("plus")}</summary><p>${esc(tx)}</p></details>`).join("")}</div>
      </div>`;
  };

  /* ---------- BELIEBTE REISEZIELE ---------- */
  const popular = () => ESIM.countries.filter((c) => c.popular && offered("country:" + c.code));
  // „Preis-Leistung“: das Datenpaket oberhalb von „Beliebt“ mit dem günstigsten Preis pro GB (meist 20 GB)
  const valuePlan = (plans, pop) => {
    const up = plans.filter((p) => !p.unlimited && p !== pop && p.gb > (pop?.gb || 0) && p.gb <= 50);
    return up.sort((a, b) => a.price / a.gb - b.price / b.gb || a.gb - b.gb)[0] || null;
  };
  const perGb = (p) => (p.unlimited || !p.gb ? "" : t("perGb", { p: eur(Math.round((p.price / p.gb) * 100) / 100) }));
  // Zwei Pakete für die aufgeklappte Karte: „Beliebt“ + „Preis-Leistung“ (ohne größeres Paket: günstigstes Unlimited)
  const destPicks = (plans, pop) => {
    const val = valuePlan(plans, pop);
    const unl = plans.filter((p) => p.unlimited && p !== pop).sort((a, b) => (b.daily || 0) - (a.daily || 0) || a.price - b.price)[0];
    return [pop, val || unl].filter(Boolean);
  };
  sections.destinations = {
    render: (c = SITE.destinations) => `
      <section class="section" id="esim">
        <div class="container">
          <div class="head-split">
            <div>${kick(c.kicker, "kicker kicker--dark")}<h2 class="h2">${esc(c.title)}</h2></div>
            ${c.showSearch ? searchForm("search--inline", c.searchPlaceholder) : ""}
          </div>
        </div>
        <div class="rail" id="popular-rail" tabindex="0" role="region" aria-label="${esc(t("railLabel"))}">
          ${popular().map((d, i) => {
            const plans = plansOf("country:" + d.code);
            const pop = plans.length ? popularPlan(plans) : null;
            return `
            <button class="dest" type="button" data-country="${esc(d.code)}">
              <img src="${img(d.image, 1000, 800)}" alt="${esc(d.name)}" loading="${i < 4 ? "eager" : "lazy"}">
              ${d.tag ? `<span class="dest__tag">${esc(d.tag)}</span>` : ""}
              <span class="dest__body">
                <span class="dest__name"><img class="dest__flag" src="${flag(d.code)}" alt="">${esc(d.name)}</span>
                <span class="dest__price">${P("country:" + d.code, t("priceFrom"))}</span>
                <span class="dest__more">
                  ${pop ? destPicks(plans, pop).map((p, k) => `<span class="dest__plan"><span class="dest__pl"><b>${esc(volDays(p))}</b>${k === 0 ? `<em>${esc(t("popular"))}</em>` : !p.unlimited ? `<em class="is-value">${esc(t("bestValue"))}</em>` : ""}</span><span class="dest__pp">${eur(p.price)}${perGb(p) && k > 0 ? `<small>${esc(perGb(p))}</small>` : ""}</span></span>`).join("") : ""}
                  <span class="dest__cta">${esc(t("viewPlans"))} ${icon("arrow")}</span>
                </span>
              </span>
            </button>`; }).join("")}
        </div>
        <div class="container rail-foot">
          <span class="rail-foot__hint">${esc(c.hint || t("destFeatures"))}</span>
          <div class="rail-nav">
            <button class="icon-btn" type="button" data-rail-prev aria-label="${esc(t("prev"))}">${icon("chev-l")}</button>
            <button class="icon-btn" type="button" data-rail-next aria-label="${esc(t("next"))}">${icon("chev-r")}</button>
          </div>
        </div>
      </section>`,
    init(el) {
      const rail = $("#popular-rail", el);
      const cards = $$(".dest", rail);
      // Pfeile + Ziehen mit der Maus
      wireRail(rail, $("[data-rail-prev]", el), $("[data-rail-next]", el));
      // Öffnen beim Darüberfahren läuft komplett über CSS (:hover) – kein Verschieben, kein Verrutschen.
      // Auf Touch-Geräten: erstes Antippen öffnet die Karte, zweites Antippen zeigt die Pakete.
      const touch = !matchMedia("(hover: hover)").matches;
      rail.addEventListener("click", (e) => {
        const d = e.target.closest(".dest");
        if (!d) return;
        if (touch && !d.classList.contains("is-open")) {
          cards.forEach((c) => { c.classList.toggle("is-open", c === d); c.setAttribute("aria-expanded", c === d); });
          return;
        }
        openPlans(ESIM.countries.find((x) => x.code === d.dataset.country));
      });
      // Handy: Die Karte, die gerade im Blick ist, ist aufgeklappt – beim Hereinkommen die erste,
      // beim Wischen nach rechts jeweils die aktuelle (die am weitesten sichtbare Karte).
      const phone = touch && matchMedia("(max-width: 760px)").matches;
      if (phone && cards.length) {
        const setOpen = (d) => cards.forEach((c) => { const on = c === d; if (c.classList.contains("is-open") !== on) { c.classList.toggle("is-open", on); c.setAttribute("aria-expanded", on); } });
        const current = () => {
          const b = rail.getBoundingClientRect();
          let best = null, bestW = 0;
          cards.forEach((c) => { const r = c.getBoundingClientRect(), w = Math.min(r.right, b.right) - Math.max(r.left, b.left); if (w > bestW + 1) { best = c; bestW = w; } });
          return best;
        };
        let raf = 0;
        const sync = () => { cancelAnimationFrame(raf); raf = requestAnimationFrame(() => setOpen(current())); };
        rail.addEventListener("scroll", sync, { passive: true });
        addEventListener("resize", sync, { passive: true });
        new IntersectionObserver(([e]) => { if (e.isIntersecting) sync(); }, { threshold: 0.3 }).observe(rail);
      }
      // Hinweis: Sobald die Reihe sichtbar ist, öffnen sich die ersten Karten einmal nacheinander
      // (zeigt, dass es Details gibt). Endet danach oder sobald der Kunde die Reihe berührt; aus bei „Bewegung reduzieren“.
      if (cards.length > 1 && !phone) {
        const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
        let timer = null, step = 0, stopped = false;
        const peek = (d) => cards.forEach((c) => c.classList.toggle("is-peek", c === d));
        const inView = () => cards.filter((c) => { const r = c.getBoundingClientRect(), b = rail.getBoundingClientRect(); return r.left >= b.left - 4 && r.right <= b.right + 4; }).slice(0, 3);
        // Ein Durchlauf über bis zu drei Karten, danach Ruhe (nicht in Dauerschleife)
        const tick = () => { const v = inView(); if (!v.length || step >= v.length) return stop(); peek(v[step]); step++; };
        const start = () => { if (stopped || timer) return; if (calm) return stop(); setTimeout(() => { if (stopped) return; tick(); timer = setInterval(tick, 2200); }, 500); };
        const pause = () => { clearInterval(timer); timer = null; peek(null); };
        const stop = () => { stopped = true; pause(); };
        new IntersectionObserver(([e]) => (e.isIntersecting ? start() : pause()), { threshold: 0.6 }).observe(rail);
        ["pointerdown", "wheel", "touchstart", "keydown"].forEach((ev) => rail.addEventListener(ev, stop, { passive: true, once: true }));
        rail.addEventListener("pointerenter", (e) => { if (e.pointerType === "mouse") stop(); });
      }
    },
  };

  /* ---------- REGIONALE & GLOBALE PAKETE (Weltkarte) ---------- */
  const MAP_LIBS = [
    "vendor/js/d3-array.min.js",
    "vendor/js/d3-geo.min.js",
    "vendor/js/topojson-client.min.js",
  ];
  const MAP_DATA = "vendor/data/countries-110m.json";
  const loadScript = (src) => new Promise((ok, fail) => { const s = document.createElement("script"); s.src = src; s.onload = ok; s.onerror = fail; document.head.appendChild(s); });

  sections.packages = {
    render: (c = SITE.packages) => {
      const regions = [
        ...ESIM.regional.filter((r) => offered("region:" + r.id)).map((r) => ({ ...r, kind: "region" })),
        ...(plansOf("global").length || !PRICES ? [{ id: "global", kind: "global", name: c.globalName || "Global", note: c.globalText, title: c.globalTitle }] : []),
      ];
      return `
      <section class="section section--paper" id="packages">
        <div class="container">
          <div class="head-split">
            <div>${kick(c.kicker, "kicker kicker--dark")}<h2 class="h2">${esc(c.title)}</h2></div>
            <p class="head-split__note">${esc(c.note)}</p>
          </div>
          <div class="wmap">
            <div class="wmap__map">
              <svg class="wmap__svg" viewBox="0 0 960 470" role="img" aria-label="${esc(t("mapLabel"))}"><g class="wmap__land"></g><ellipse class="wmap__ring" cx="480" cy="235" rx="0" ry="0"></ellipse></svg>
              <span class="wmap__legend"><i></i> ${esc(t("mapLegend"))}</span>
            </div>
            <div class="wmap__side">
              <div class="wmap__tabs" role="tablist" aria-label="${esc(t("chooseRegion"))}">
                ${regions.map((r, i) => `<button type="button" role="tab" class="wtab ${i === 0 ? "is-active" : ""}" aria-selected="${i === 0}" data-tab="${i}">${esc(r.name)}<span class="wtab__bar"><span></span></span></button>`).join("")}
              </div>
              ${regions.map((r, i) => `
                <div class="wdetail" data-detail="${i}" ${i === 0 ? "" : "hidden"}>
                  ${r.kind === "global" ? `
                    <h3>${esc(globalTitle(r.title))}</h3>
                    <p class="wdetail__note">${esc(r.note)}</p>
                    <ul class="wdetail__facts">${globalFacts()}</ul>
                    <div class="wdetail__cov" data-cov="global"></div>
                    <div class="wdetail__foot">
                      <span class="wdetail__price">${P("global", t("priceFrom"))}</span>
                      <button class="btn btn--green" type="button" data-region="global" data-name="${esc(r.name)}">${esc(t("viewPlans"))} ${icon("arrow")}</button>
                    </div>` : `
                    <h3>${esc(r.name)}</h3>
                    <p class="wdetail__note">${esc(r.note)}</p>
                    <ul class="wdetail__facts"><li><b>${esc(coverText("region:" + r.id, r.countries))}</b> ${esc(t("factCountries"))}</li><li><b>${esc(r.data)}</b> ${esc(t("factData"))}</li><li><b>${esc(t("factDaysUpTo"))}</b> ${esc(t("factDays"))}</li></ul>
                    <div class="wdetail__cov" data-cov="${esc(r.id)}"></div>
                    <div class="wdetail__foot">
                      <span class="wdetail__price">${P("region:" + r.id, t("priceFrom"))}</span>
                      <button class="btn btn--green" type="button" data-region="${esc(r.id)}">${esc(t("viewPlans"))} ${icon("arrow")}</button>
                    </div>`}
                </div>`).join("")}
            </div>
          </div>
        </div>
      </section>`;
    },
    init(el) {
      const regions = [...ESIM.regional.filter((r) => offered("region:" + r.id)), ...(plansOf("global").length || !PRICES ? [{ id: "global" }] : [])];
      const tabs = $$(".wtab", el), details = $$(".wdetail", el);
      const svg = $(".wmap__svg", el), land = $(".wmap__land", el), ring = $(".wmap__ring", el);
      let paths = [], geo = null, cur = 0;
      const DURATION = 6000;
      let timer = null, stopped = matchMedia("(prefers-reduced-motion: reduce)").matches, visible = false;

      // Weltkarte zeichnen (echte Ländergrenzen, Natural-Earth-Daten)
      const ready = (async () => {
        try {
          for (const s of MAP_LIBS) await loadScript(s);
          const world = await fetch(MAP_DATA).then((r) => r.json());
          const all = topojson.feature(world, world.objects.countries).features.filter((f) => f.id !== "010"); // ohne Antarktis
          const projection = d3.geoNaturalEarth1().fitExtent([[8, 8], [952, 462]], { type: "FeatureCollection", features: all });
          const path = d3.geoPath(projection);
          land.innerHTML = all.map((f) => `<path d="${path(f)}" data-id="${f.id}"></path>`).join("");
          paths = $$("path", land);
          // Für den Kreis: bei Ländern mit Überseegebieten nur die größte Fläche berücksichtigen
          const main = (f) => {
            if (f.geometry.type !== "MultiPolygon") return f;
            let best = null, area = -1;
            f.geometry.coordinates.forEach((coords) => { const g = { type: "Polygon", coordinates: coords }; const a = d3.geoArea(g); if (a > area) { area = a; best = g; } });
            return { type: "Feature", geometry: best };
          };
          geo = { all, path, main };
          el.classList.add("wmap--ready");
        } catch (err) { console.warn("Weltkarte konnte nicht geladen werden", err); el.classList.add("wmap--fallback"); }
      })();

      // Länder des „Beliebt“-Pakets (bzw. des umfassendsten) anzeigen; weichen Pakete ab, Hinweis dazu
      const fillCov = async (r) => {
        const box = r ? $(`[data-cov="${r.id}"]`, el) : null;
        if (!box || box.dataset.ready) return;
        box.dataset.ready = "1";
        const key = r.id === "global" ? "global" : "region:" + r.id;
        const plans = plansOf(key); if (!plans.length) return;
        const d = await itemDetails(key);
        const ref = plans.find((p) => p.popular && d[p.id]?.loc) || plans.filter((p) => d[p.id]?.loc).sort((a, b) => (d[b.id].loc.length - d[a.id].loc.length))[0];
        if (!ref) return;
        const varies = new Set(plans.map((p) => Number(p.countries) || 0).filter(Boolean)).size > 1;
        // Kompakt: Länderliste aufklappbar (Pfeil), statt immer offen
        const n = d[ref.id].loc.length;
        box.innerHTML = `<details class="wcov"><summary>${icon("globe")}<span>${esc(t("covShow", { n }))}</span>${icon("chev-r")}</summary>
          ${varies ? `<p class="wdetail__covhead">${esc(t("covPopular", { n, vol: vol(ref) }))}</p>` : ""}
          <p class="wcov__all">${esc(countryNames(d[ref.id].loc).join(", "))}</p>
          ${varies ? `<p class="wdetail__covnote">${esc(t("covVaries"))}</p>` : ""}</details>`;
      };
      const highlight = (i) => {
        fillCov(regions[i]);
        if (!geo) return;
        const r = regions[i];
        const codes = r.id === "global" ? null : new Set(r.mapCodes || []);
        paths.forEach((p) => p.classList.toggle("is-on", !codes || codes.has(p.dataset.id)));
        if (!codes) { ring.classList.add("is-hidden"); return; }
        const feats = geo.all.filter((f) => codes.has(f.id)).map(geo.main);
        if (!feats.length) { ring.classList.add("is-hidden"); return; }
        const [[x0, y0], [x1, y1]] = geo.path.bounds({ type: "FeatureCollection", features: feats });
        const pad = 26;
        ring.classList.remove("is-hidden");
        ring.style.cx = `${(x0 + x1) / 2}px`; ring.style.cy = `${(y0 + y1) / 2}px`;
        ring.style.rx = `${(x1 - x0) / 2 * 1.18 + pad}px`; ring.style.ry = `${(y1 - y0) / 2 * 1.18 + pad}px`;
      };

      const show = (i) => {
        cur = (i + tabs.length) % tabs.length;
        tabs.forEach((t, k) => { t.classList.toggle("is-active", k === cur); t.setAttribute("aria-selected", k === cur); });
        details.forEach((d, k) => (d.hidden = k !== cur));
        el.classList.toggle("wmap--auto", !stopped);
        const bar = $(".wtab__bar span", tabs[cur]); bar.style.animation = "none"; void bar.offsetWidth; bar.style.animation = "";
        const tabsBox = $(".wmap__tabs", el);
        if (tabsBox.scrollWidth > tabsBox.clientWidth) tabsBox.scrollTo({ left: tabs[cur].offsetLeft - 16, behavior: "smooth" });
        ready.then(() => highlight(cur));
      };
      const schedule = () => { clearTimeout(timer); if (!stopped && visible) timer = setTimeout(() => { show(cur + 1); schedule(); }, DURATION); };
      tabs.forEach((t, i) => t.addEventListener("click", () => { stopped = true; clearTimeout(timer); show(i); }));
      const box = $(".wmap", el);
      box.addEventListener("mouseenter", () => { clearTimeout(timer); el.classList.add("wmap--paused"); });
      box.addEventListener("mouseleave", () => { el.classList.remove("wmap--paused"); if (!stopped) { show(cur); schedule(); } });
      new IntersectionObserver(([e]) => { visible = e.isIntersecting; if (visible) { show(cur); schedule(); } else clearTimeout(timer); }, { threshold: 0.4 }).observe(box);
      show(0);

      el.addEventListener("click", (e) => {
        const r = e.target.closest("[data-region]");
        if (r) openPlans(r.dataset.region === "global" ? { id: "global", name: r.dataset.name || "Global" } : ESIM.regional.find((x) => x.id === r.dataset.region));
        const g = e.target.closest("[data-global]");
        if (g) { const p = plansOf("global")[+g.dataset.global]; if (p?.id) cartAdd({ item: "global", plan: p.id }); }
      });
    },
  };

  /* ---------- WAS IST EINE eSIM ---------- */
  // Kleine Handy-Bildschirme für die drei Schritte (Pakete und Preise kommen aus der Schnittstelle)
  function stepScreen(i, s, c) {
    if (i === 0) {
      // Gleiche zwei Pakete wie auf der Länderkarte: „Beliebt“ + „Preis-Leistung“ (live aus der API)
      const d = popular()[0];
      const all = d ? plansOf("country:" + d.code) : [];
      const pop = all.length ? popularPlan(all) : null;
      const items = pop ? destPicks(all, pop).map((p, k) => ({ ...p, tag: k === 0 ? t("popular") : p.unlimited ? "" : t("bestValue"), tagKind: k === 0 ? "pop" : "value" })) : [];
      return phoneScreen({ title: d ? d.name : s.title, type: "plans", items });
    }
    if (i === 1) return phoneScreen({ type: "qr", caption: s.title });
    return phoneScreen({ type: "done", title: s.title, caption: c.imageCaption || "" });
  }
  // 7-Sekunden-Animation „Was ist eine eSIM?“ (reines CSS, Schleife; Texte in allen Sprachen aus ui.json)
  // 1 Plastik-SIM fällt weg → 2 SIM ist im Handy eingebaut → 3 Tarif per QR-Code laden → 4 landen, online, Nummer bleibt
  function esimAnim(c) {
    const caps = [1, 2, 3, 4].map((n) => t("eaCap" + n));
    const qr = [[0,0],[0,1],[1,0],[2,2],[3,1],[3,3],[4,0],[4,4],[2,4],[1,3]].map(([x, y]) => `<rect x="${14 + x * 6}" y="${14 + y * 6}" width="5" height="5" rx="1"/>`).join("");
    const finder = (x, y) => `<rect x="${x}" y="${y}" width="16" height="16" rx="3" fill="none" stroke="currentColor" stroke-width="3"/><rect x="${x + 5}" y="${y + 5}" width="6" height="6" rx="1"/>`;
    return `
      <div class="eanim" data-eanim role="img" aria-label="${esc(c.title + ": " + caps.join(" "))}">
        <div class="eanim__stage" aria-hidden="true">
          <div class="ea-glow"></div>
          <div class="ea-sim">
            <svg viewBox="0 0 64 84"><path d="M8 2h34l20 20v54a6 6 0 0 1-6 6H8a6 6 0 0 1-6-6V8a6 6 0 0 1 6-6Z" fill="#e9ecef"/><rect x="14" y="30" width="36" height="30" rx="5" fill="#d4a93c"/><path d="M14 45h36M32 30v30M23 30v8M41 52v8" stroke="#a9822a" stroke-width="2"/></svg>
            <i class="ea-x"></i>
          </div>
          <div class="ea-qr">
            <svg viewBox="0 0 56 56" fill="currentColor"><rect x="1" y="1" width="54" height="54" rx="8" fill="#fff"/>${finder(6, 6)}${finder(34, 6)}${finder(6, 34)}${qr}<rect x="36" y="36" width="6" height="6" rx="1"/><rect x="44" y="44" width="6" height="6" rx="1"/><rect x="44" y="34" width="5" height="5" rx="1"/></svg>
            <i class="ea-scan"></i>
          </div>
          <svg class="ea-plane" viewBox="0 0 24 24"><path d="M21 15.5v-2l-8-5V3.5a1.5 1.5 0 0 0-3 0V8.5l-8 5v2l8-2.5V18l-2 1.5V21l3.5-1 3.5 1v-1.5L13 18v-5Z" fill="currentColor"/></svg>
          <div class="ea-phone">
            <span class="ea-island"></span>
            <div class="ea-chip"><svg viewBox="0 0 40 40"><rect x="6" y="6" width="28" height="28" rx="6" fill="#d4a93c"/><path d="M6 20h28M20 6v28M13 6v8M27 26v8" stroke="#8f6d1f" stroke-width="2"/></svg><b>eSIM</b></div>
            <div class="ea-dl"><i></i></div>
            <div class="ea-ok"><span>${icon("check")}</span><b>${esc(t("eaAdded"))}</b></div>
            <div class="ea-net">
              <div class="ea-bars"><i></i><i></i><i></i><i></i><b>5G</b></div>
              <div class="ea-line">${icon("phone")}<span>${esc(t("eaNum"))}</span>${icon("check")}</div>
              <div class="ea-line">${icon("globe")}<span>${esc(t("eaData"))}</span>${icon("check")}</div>
            </div>
          </div>
        </div>
        <div class="eanim__text" aria-hidden="true">
          <div class="eanim__caps">${caps.map((x, i) => `<p class="ea-cap" style="--i:${i}"><em>${i + 1}</em>${esc(x)}</p>`).join("")}</div>
          <div class="eanim__bar">${caps.map((_, i) => `<i><b class="ea-seg${i + 1}"></b></i>`).join("")}</div>
        </div>
      </div>`;
  }
  // Vertrauen direkt unter den beliebten Ländern (Geld zurück, Geräte-Check, Anleitung)
  sections.trust = {
    render: (c = SITE.howto) => `
      <section class="section section--tight" id="trust">
        <div class="container">
          ${trustBlock(new URLSearchParams(location.search).get("trust") || c.trustVariant || "a")}
          <div class="how__actions how2__actions">
            <button class="btn btn--line" type="button" data-open-device-check>${icon("phone")} ${esc(c.button)}</button>
            ${c.guideLink ? `<a class="link-arrow" href="install.html">${esc(c.guideLink)} ${icon("arrow")}</a>` : ""}
          </div>
        </div>
      </section>`,
  };
  // Pasaport Para (Cashback + Freunde werben) – Sätze live aus program_info, ausgeblendet wenn aus
  sections.wallet = {
    render: () => `
      <section class="section section--tight" id="pasaport-para" hidden>
        <div class="container">
          <div class="ppara">
            <div class="ppara__coin" aria-hidden="true">${icon("wallet")}<b data-pp-pct></b></div>
            <div class="ppara__body">
              <p class="kicker">Pasaport Para</p>
              <h2 class="h2 ppara__title" data-pp-title></h2>
              <p class="ppara__text" data-pp-text></p>
              <ul class="ppara__pts">
                <li>${icon("check")} <span data-pp-p1></span></li>
                <li>${icon("check")} <span data-pp-p2></span></li>
                <li data-pp-ref hidden>${icon("check")} <span data-pp-p3></span></li>
              </ul>
              <a class="btn btn--green ppara__cta" href="account.html?tab=wallet">${esc(t("ppCta"))} ${icon("arrow")}</a>
            </div>
          </div>
        </div>
      </section>`,
  };
  sections.howto = {
    render: (c = SITE.howto) => `
      <section class="section" id="howto">
        <div class="container">
          <div class="how2__head">
            ${kick(c.kicker, "kicker kicker--dark")}
            <h2 class="h2">${esc(c.title)}</h2>
            <p class="lead">${esc(c.text)}</p>
          </div>
          ${esimAnim(c)}
          <div class="eanim__cta"><button class="btn btn--green" type="button" data-find-package>${icon("search")} ${esc(t("eaFind"))}</button></div>
          ${trustBlock(new URLSearchParams(location.search).get("trust") || c.trustVariant || "a")}
          <div class="how__actions how2__actions">
            <button class="btn btn--line" type="button" data-open-device-check>${icon("phone")} ${esc(c.button)}</button>
            ${c.guideLink ? `<a class="link-arrow" href="install.html">${esc(c.guideLink)} ${icon("arrow")}</a>` : ""}
          </div>
        </div>
      </section>`,
    init(el) {
      // „Finde dein Paket“: nach oben zur Suche im Startbild, Feld öffnen (zeigt beliebte Länder)
      $("[data-find-package]", el)?.addEventListener("click", () => {
        const input = $(".hero .search__input") || $(".search__input");
        if (!input) return;
        const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
        input.closest("form").scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "center" });
        setTimeout(() => input.focus({ preventScroll: true }), calm ? 0 : 650);
      });
      // Animation nur abspielen, solange sie sichtbar ist
      const anim = $("[data-eanim]", el);
      if (anim) new IntersectionObserver(([e]) => anim.classList.toggle("is-play", e.isIntersecting), { threshold: 0.35 }).observe(anim);
      // Wischkarten: Punkte zeigen, welcher Schritt gerade sichtbar ist
      const track = $("[data-steps]", el), dots = $$("[data-dot]", el);
      if (!track || !dots.length) return;
      const cards = [...track.children];
      const sync = () => {
        const mid = track.getBoundingClientRect().left + track.clientWidth / 2;
        let best = 0, dist = Infinity;
        cards.forEach((k, i) => { const r = k.getBoundingClientRect(); const d = Math.abs(r.left + r.width / 2 - mid); if (d < dist) { dist = d; best = i; } });
        dots.forEach((d, i) => d.classList.toggle("is-active", i === best));
      };
      track.addEventListener("scroll", () => requestAnimationFrame(sync), { passive: true });
      dots.forEach((d, i) => d.addEventListener("click", () => {
        const r = cards[i].getBoundingClientRect(), tr = track.getBoundingClientRect();
        track.scrollBy({ left: r.left + r.width / 2 - (tr.left + tr.width / 2), behavior: "smooth" });
      }));
    },
  };

  /* ---------- LOUNGE & FAST TRACK ---------- */
  sections.airport = {
    render: (c = SITE.airport) => `
      <section class="section section--dark" id="airport">
        <div class="container">
          <div class="head-split">
            <div>${kick(c.kicker, "kicker")}<h2 class="h2">${esc(c.title)}</h2></div>
            <p class="head-split__note head-split__note--light">${esc(c.note)}</p>
          </div>
          <div class="airport">
            ${(c.cards || []).map((k) => `
              <article class="airport__card" tabindex="0" aria-expanded="false" data-product="${esc(k.priceKey || "")}">
                <img src="${img(k.image, 1200)}" alt="" loading="lazy" />
                <span class="airport__plus" aria-hidden="true">${icon("plus")}</span>
                <div class="airport__body">
                  <h3>${esc(k.title)}</h3>
                  <p class="airport__price">${P(k.priceKey, t("priceFromPerson"))}</p>
                  <div class="airport__more">
                    <p class="airport__text">${esc(k.text)}</p>
                    <ul class="ticks">${(k.ticks || []).map((t) => `<li>${icon("check")}${esc(t)}</li>`).join("")}</ul>
                    <a href="#ap-from" class="btn btn--green btn--sm airport__cta" data-pick="${esc(k.priceKey || "")}">${esc(k.button)} ${icon("arrow")}</a>
                  </div>
                </div>
              </article>`).join("")}
          </div>
          <form class="airport-search" data-airport-search>
            <div class="airport-search__field">
              <label for="ap-from">${esc(t("airportLabel"))}</label>
              <input id="ap-from" type="text" placeholder="${esc(t("airportPlaceholder"))}" list="airports" />
              <datalist id="airports">${(c.airports || []).map((a) => `<option value="${esc(a)}"></option>`).join("")}</datalist>
            </div>
            <div class="airport-search__field"><label for="ap-date">${esc(t("departDate"))}</label><input id="ap-date" type="date" /></div>
            <div class="airport-search__field airport-search__field--sm"><label for="ap-pax">${esc(t("persons"))}</label><select id="ap-pax"><option>1</option><option selected>2</option><option>3</option><option>4</option><option>5+</option></select></div>
            <div class="airport-search__toggle" role="group" aria-label="${esc(t("product"))}"><label><input type="checkbox" value="lounge" checked /> ${esc(t("catLounge"))}</label><label><input type="checkbox" value="fasttrack" /> ${esc(t("catFasttrack"))}</label></div>
            <button class="btn btn--green" type="submit">${esc(c.searchButton)}</button>
          </form>
        </div>
      </section>`,
    init(el) {
      $("#ap-date", el).valueAsDate = new Date(Date.now() + 7 * 864e5);
      // Karten wie bei den eSIM-Reisezielen: Darüberfahren (CSS) oder Antippen öffnet die Details
      const cards = $$(".airport__card", el);
      const touch = !matchMedia("(hover: hover)").matches;
      const openCard = (card) => cards.forEach((c) => { const on = c === card && !c.classList.contains("is-open"); c.classList.toggle("is-open", on); c.setAttribute("aria-expanded", on); });
      el.addEventListener("click", (e) => {
        const pick = e.target.closest("[data-pick]");
        if (pick) {
          // Zur Suche springen und das passende Produkt vorauswählen
          e.preventDefault();
          $$(".airport-search__toggle input", el).forEach((i) => (i.checked = i.value === pick.dataset.pick));
          $(".airport-search", el).scrollIntoView({ behavior: "smooth", block: "center" });
          setTimeout(() => $("#ap-from", el).focus({ preventScroll: true }), 500);
          return;
        }
        const card = e.target.closest(".airport__card");
        if (card && (touch || !card.matches(":hover"))) openCard(card);
      });
      el.addEventListener("keydown", (e) => {
        const card = e.target.closest?.(".airport__card");
        if (card && e.target === card && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); openCard(card); }
      });
      // Angebote der Partner (Lounge/Fast Track ohne Anbieter-API) – Preise kommen nur vom Server (Preisregel)
      let OFFERS = null;
      const loadOffers = async () => {
        if (OFFERS) return OFFERS;
        if (!SITE.api?.pricesUrl) return (OFFERS = { enabled: false, offers: [] });
        try {
          const u = new URL(SITE.api.pricesUrl, location.href);
          u.searchParams.set("airport", "1"); u.searchParams.set("currency", CUR);
          const r = await fetch(u, { cache: "no-cache" });
          OFFERS = r.ok ? await r.json() : { enabled: false, offers: [] };
        } catch (_) { OFFERS = { enabled: false, offers: [] }; }
        return OFFERS;
      };
      const norm = (s) => String(s || "").toLocaleLowerCase(LOCALE).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/ı/g, "i");
      const results = document.createElement("div");
      results.className = "ap-results"; results.setAttribute("aria-live", "polite");
      $("[data-airport-search]", el).after(results);
      const fmt = (n, c) => { try { return new Intl.NumberFormat(LOCALE, { style: "currency", currency: c, currencyDisplay: "narrowSymbol" }).format(n); } catch (_) { return `${n} ${c}`; } };
      let last = null;
      const renderOffers = (list, q) => {
        if (!list.length) { results.innerHTML = `<p class="ap-empty">${esc(t("apNone", { ap: q.ap }))}</p>`; return; }
        results.innerHTML = list.map((o) => `
          <article class="ap-offer" data-offer="${esc(o.id)}">
            <div class="ap-offer__main">
              <p class="ap-offer__kind">${esc(t(o.product === "fasttrack" ? "catFasttrack" : "catLounge"))} · ${esc(o.airport)}${o.airport_name ? " · " + esc(o.airport_name) : ""}${o.terminal ? " · " + esc(o.terminal) : ""}</p>
              <h3>${esc(o.title)}</h3>
              ${o.details ? `<p class="ap-offer__details">${esc(o.details)}</p>` : ""}
              <p class="ap-offer__note">${esc(t("apLead", { h: o.lead_hours }))}</p>
            </div>
            <div class="ap-offer__buy">
              <p class="ap-offer__price"><b>${esc(fmt(o.price, o.currency))}</b> <span>${esc(t("apPerPerson"))}</span></p>
              ${q.pax > 1 ? `<p class="ap-offer__total">${esc(t("apTotal", { n: Math.min(q.pax, o.max_persons), price: fmt(Math.round(o.price * Math.min(q.pax, o.max_persons) * 100) / 100, o.currency) }))}</p>` : ""}
              <button type="button" class="btn btn--green btn--sm" data-book="${esc(o.id)}">${esc(t("apBook"))}</button>
            </div>
          </article>`).join("");
      };
      const bookForm = (o, q) => {
        const pax = Math.min(q.pax, o.max_persons);
        return `<form class="ap-book" data-book-form="${esc(o.id)}">
          <div class="ap-book__row">
            <label>${esc(t("departDate"))}<input name="date" type="date" required value="${esc(q.date)}"></label>
            <label>${esc(t("apTime"))}<input name="time" type="time" required></label>
            <label>${esc(t("apFlight"))}<input name="flight" placeholder="TK1234" maxlength="9" autocapitalize="characters"></label>
            <label>${esc(t("persons"))}<select name="persons">${Array.from({ length: o.max_persons }, (_, i) => `<option ${i + 1 === pax ? "selected" : ""}>${i + 1}</option>`).join("")}</select></label>
          </div>
          <div class="ap-book__names">${Array.from({ length: pax }, (_, i) => `<label>${esc(t("apName", { n: i + 1 }))}<input name="name" required minlength="3" maxlength="80" autocomplete="${i ? "off" : "name"}"></label>`).join("")}</div>
          <div class="ap-book__row">
            <label>${esc(t("apPhone"))}<input name="phone" type="tel" autocomplete="tel" maxlength="30"></label>
            <label class="ap-book__wide">${esc(t("apNote"))}<input name="note" maxlength="300"></label>
          </div>
          <p class="ap-book__hint">${esc(t("apHint"))}</p>
          <button class="btn btn--green" type="submit">${esc(t("apContinue"))} ${icon("arrow")}</button>
        </form>`;
      };
      results.addEventListener("click", (e) => {
        const b = e.target.closest("[data-book]");
        if (!b || !last) return;
        const o = last.list.find((x) => x.id === b.dataset.book);
        const card = b.closest(".ap-offer");
        $$(".ap-book", results).forEach((f) => f.remove());
        card.insertAdjacentHTML("afterend", bookForm(o, last.q));
        $(".ap-book input[name=time]", results)?.focus();
      });
      results.addEventListener("change", (e) => {
        // Anzahl der Namensfelder an die Personenzahl anpassen
        if (!e.target.matches(".ap-book select[name=persons]")) return;
        const box = $(".ap-book__names", results), n = Number(e.target.value), have = $$("input", box);
        const vals = have.map((i) => i.value);
        box.innerHTML = Array.from({ length: n }, (_, i) => `<label>${esc(t("apName", { n: i + 1 }))}<input name="name" required minlength="3" maxlength="80" value="${esc(vals[i] || "")}"></label>`).join("");
      });
      results.addEventListener("submit", (e) => {
        const f = e.target.closest("[data-book-form]");
        if (!f) return;
        e.preventDefault();
        const fd = new FormData(f);
        const booking = { date: fd.get("date"), time: fd.get("time"), flight: String(fd.get("flight") || "").toUpperCase().replace(/\s+/g, ""), persons: Number(fd.get("persons")), names: fd.getAll("name").map((x) => String(x).trim()), phone: fd.get("phone"), note: fd.get("note") };
        // Bestellt wird erst nach der Anmeldung im Konto (Preis prüft der Server)
        try { sessionStorage.setItem("pp_buy", JSON.stringify({ airport: { offer: f.dataset.bookForm, booking } })); } catch (_) {}
        location.href = "account.html";
      });
      $("[data-airport-search]", el).addEventListener("submit", async (e) => {
        e.preventDefault();
        const ap = $("#ap-from", el).value.trim();
        if (!ap) { $("#ap-from", el).focus(); toast(t("chooseAirport")); return; }
        const d = await loadOffers();
        if (!d.enabled || !d.offers?.length) { toast(t("airportSearching", { ap })); return; }
        const prods = $$(".airport-search__toggle input:checked", el).map((i) => i.value);
        const q = { ap, date: $("#ap-date", el).value, pax: parseInt($("#ap-pax", el).value, 10) || 1 };
        // Treffer über IATA-Code oder Namen (z. B. „IST“, „İstanbul“, „Istanbul Airport (IST)“)
        const code = (ap.match(/\b([A-Za-z]{3})\b\)?\s*$/) || [])[1]?.toUpperCase();
        const words = norm(ap).replace(/\(.*?\)/g, " ").split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !/^(airport|havalimani|havaalani|flughafen|international|uluslararasi|terminal)$/.test(w));
        const list = d.offers.filter((o) => (!prods.length || prods.includes(o.product)) && (o.airport === code || o.airport === ap.toUpperCase() || (words.length && words.some((w) => norm(o.airport_name).includes(w) || norm(o.airport) === w))));
        last = { list, q };
        renderOffers(list, q);
        results.scrollIntoView({ behavior: "smooth", block: "nearest" });
      });
    },
  };

  /* ---------- BEWERTUNGEN ---------- */
  // Immer genau 5 Sterne; bei Kommawerten (z. B. 4,8) wird der letzte Stern anteilig gefüllt
  const stars = (n) => {
    const v = Math.max(0, Math.min(5, Number(String(n).replace(",", ".")) || 0));
    return Array.from({ length: 5 }, (_, i) => {
      const f = Math.max(0, Math.min(1, v - i));
      return f >= 1 ? `<span>${icon("star")}</span>` : f <= 0 ? `<span class="is-empty">${icon("star")}</span>` : `<span class="tp-part" style="--p:${Math.round(f * 100)}%">${icon("star")}</span>`;
    }).join("");
  };
  sections.reviews = {
    render: (c = SITE.reviews) => `
      <section class="section section--tight" id="reviews">
        <!-- TRUSTPILOT: Hier später das offizielle TrustBox-Widget (z. B. „Carousel“) einsetzen. Werte = DEMO. -->
        <div class="container reviews-bar" id="trustpilot-widget">
          <div class="reviews-bar__score">
            <span class="reviews-bar__num">${esc(c.score)}</span>
            <div>
              <div class="tp-stars" role="img" aria-label="${esc(t("starsOf", { n: c.score }))}">${stars(c.score)}</div>
              <p><b>${esc(c.label)}</b> · ${esc(t("reviewsOn", { count: c.count }))}${previewOn ? ` <span class="demo-tag">${esc(t("reviewsDemo"))}</span>` : ""}</p>
            </div>
          </div>
          <a href="${esc(c.linkUrl)}" class="link-arrow" target="_blank" rel="noopener">${esc(c.linkText)} ${icon("arrow-ur")}</a>
        </div>
        <div class="marquee" role="region" aria-label="${esc(t("reviewsLabel"))}">
          <div class="marquee__track">
            ${[0, 1].map((copy) => (REVIEWS.items || []).map((r) => `
              <article class="review" ${copy ? 'aria-hidden="true"' : ""}>
                <div class="tp-stars tp-stars--sm" role="img" aria-label="${esc(t("starsOf", { n: r.stars }))}">${stars(r.stars)}</div>
                <h4>${esc(r.title)}</h4>
                <p>${esc(r.text)}</p>
                <span class="review__foot"><b>${esc(r.name)}</b> · ${esc(r.date)}</span>
              </article>`).join("")).join("")}
          </div>
        </div>
      </section>`,
    init(el) {
      // Geschwindigkeit an die Anzahl der Bewertungen anpassen (ca. 7 s pro Karte)
      const n = (REVIEWS.items || []).length || 1;
      $(".marquee__track", el).style.animationDuration = `${n * 7}s`;
    },
  };

  /* ---------- DIGITALER ASSISTENT + FAQ ---------- */
  const PERSONA = AI.persona || { name: t("assistantFallbackName"), role: "", image: "", intro: "", badge: "" };
  // Laufende Fragenleiste unter Lina: zuerst die Hilfe-Themen (Geräte-Check, Anleitung, Paketberatung),
  // dann Schnellfragen und die meistgefragten FAQ. Zwei Reihen laufen gegeneinander; Antippen = Lina antwortet.
  function questionBand() {
    const seen = new Set(), items = [];
    const push = (text, attr, ic) => { const k = String(text || "").trim().toLocaleLowerCase(LOCALE); if (!k || seen.has(k)) return; seen.add(k); items.push({ text, attr, ic }); };
    (AI.banners || []).forEach((b) => push(b.title, `data-action="${esc(b.action)}"`, b.icon || "chat"));
    const linked = new Set((AI.banners || []).map((b) => b.action)); // FAQ, die schon ein Hilfe-Thema öffnet, nicht doppelt zeigen
    [...(AI.faqs || [])].filter((f) => !linked.has(f.id)).sort((a, b) => (b.views || 0) - (a.views || 0)).slice(0, 10).forEach((f) => push(f.question, `data-faq="${esc(f.id)}"`, "chat"));
    // Schnellfragen nur zum Auffüllen – sie sind meist dieselben Themen wie die FAQ und wirkten doppelt
    if (items.length < 8) (AI.suggestions || []).slice(0, 8 - items.length).forEach((s) => push(s, `data-suggest="${esc(s)}"`, "chat"));
    if (!items.length) return "";
    const rows = [items.filter((_, i) => i % 2 === 0), items.filter((_, i) => i % 2 === 1)].filter((r) => r.length);
    const chip = (it, dup) => `<button type="button" class="qchip" ${it.attr}${dup ? ' tabindex="-1" aria-hidden="true"' : ""}>${icon(it.ic)}<span>${esc(it.text)}</span></button>`;
    return `
      <div class="qband">
        <p class="qband__title"><span class="dot"></span> ${esc(t("popularAsk"))}</p>
        ${rows.map((r, i) => `
          <div class="qband__row${i ? " qband__row--rev" : ""}">
            <div class="qband__track" style="--qdur:${Math.max(28, r.length * 7)}s">${r.map((it) => chip(it)).join("")}${r.map((it) => chip(it, true)).join("")}</div>
          </div>`).join("")}
      </div>`;
  }
  sections.assistant = {
    render: (c = SITE.assistant) => `
      <section class="section section--paper" id="assistant">
        <div class="container">
          <div class="hbanner">
            <div class="hbanner__card">
              <div class="hbanner__head">
                <span class="hbanner__ic hbanner__ic--lina"><img src="img/lina-avatar.webp" alt="" width="46" height="46"></span>
                <h2 class="hbanner__title">${esc(c.title)}</h2>
                <p class="hbanner__badge"><span class="dot"></span> ${esc(t("hbBadge", { name: PERSONA.name }))}</p>
              </div>
              <div class="hb-side">
                <div class="hb-side__lina">
                  <img class="hb-side__img" src="img/lina-wave.webp" alt="${esc(PERSONA.name)}" width="900" height="861" loading="lazy" decoding="async">
                  <div class="hb-side__bubble"><b>${esc(t("hbHello"))}</b><p>${esc(t("hbIntro", { name: PERSONA.name }))}</p></div>
                </div>
                <p class="hb-side__label">${esc(t("linaQuick"))}</p>
                <div class="hb-side__quick">${["which-package", "esim-not-working", "when-activate", "how-to-buy"].map((id) => (AI.faqs || []).find((f) => f.id === id)).filter(Boolean).map((f) => `<button type="button" data-quick-faq="${esc(f.id)}"><span>${esc(f.question)}</span>${icon("chev-r")}</button>`).join("")}</div>
              </div>
              <div class="assistant">
                <div class="assistant__head">
                  <img class="assistant__avatar" src="${img(PERSONA.image, 120, 120)}" alt="">
                  <div><b>${esc(PERSONA.name)}</b><small><span class="dot"></span> ${esc(t("linaOnline"))}</small></div>
                </div>
                <div class="assistant__log" id="assistant-log" aria-live="polite"></div>
                <form class="assistant__form" id="assistant-form" autocomplete="off">
                  <input type="text" id="assistant-input" placeholder="${esc(t("askPlaceholder"))}" aria-label="${esc(t("askLabel"))}" />
                  <button type="submit" class="assistant__send" aria-label="${esc(t("send"))}">${icon("send")}</button>
                </form>
              </div>
              <ul class="hbanner__links">
                <li><button type="button" data-open-device-check>${icon("phone")}<span>${esc(t("hbDevice"))}</span>${icon("chev-r")}</button></li>
                <li><a href="install.html">${icon("qr")}<span>${esc(t("hbGuide"))}</span>${icon("chev-r")}</a></li>
                <li><a href="#faq">${icon("chat")}<span>${esc(t("hbFaq"))}</span>${icon("chev-r")}</a></li>
                <li><button type="button" data-handoff>${icon("mail")}<span>${esc(t("hbTeam"))}</span>${icon("chev-r")}</button></li>
              </ul>
            </div>
          </div>
          <div class="faq" id="faq">
            <div class="faq__side">
              <h3 class="h3">${esc(c.faqTitle)}</h3>
              <p>${esc(c.faqText)}</p>
              <div class="faq__filters" id="faq-filters" role="tablist" aria-label="${esc(t("faqCats"))}"></div>
            </div>
            <div class="faq__list" id="faq-list"></div>
          </div>
        </div>
      </section>`,
    init: (el) => {
      const api = initAssistant(el);
      // Vorbereitete Fragen links (Desktop) beantworten im Chat rechts
      el.addEventListener("click", (e) => {
        const q = e.target.closest("[data-quick-faq]");
        if (q && api) { api.faq(q.dataset.quickFaq); if (matchMedia("(max-width: 900px)").matches) $("#assistant-log", el)?.scrollIntoView({ block: "nearest", behavior: "smooth" }); }
      });
      return api;
    },
  };

  /* ---------- BLOG ---------- */
  // Artikel-Adresse und -Bild (ohne eigenes Bild: Bild des Reiseziels aus esim.json)
  const postUrl = (p) => p.url && p.url !== "#" ? p.url : `blog.html?p=${encodeURIComponent(p.id || "")}`;
  const postImage = (p) => p.image || ESIM.countries.find((c) => c.code === p.country)?.image || SITE.hero?.image;
  const postDate = (d) => { try { return new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "long", year: "numeric" }).format(new Date(d)); } catch (_) { return d || ""; } };
  const mdFill = (s) => md(s).replace(/\{(?:preis|price|fiyat):([a-z]+(?::[a-z0-9-]+)?)\}/gi, (_, k) => P(k.toLowerCase(), "", true));

  /* ---------- UNTERSEITE: MAGAZIN (Übersicht + Artikel) ---------- */
  sections.blogPage = {
    render: () => {
      const all = BLOG.posts || [];
      if (!POST) {
        const cats = [...new Set(all.map((p) => p.category).filter(Boolean))];
        return `<div class="mag-page">
          <section class="guide-hero mag-hero">
            <div class="container">
              <a class="guide-back" href="index.html">${icon("chev-l")} ${esc(t("home"))}</a>
              ${kick(SITE.blog?.kicker, "kicker")}
              <h1 class="guide-hero__title">${esc(SITE.blog?.title || "")}</h1>
              <p class="guide-hero__intro">${esc(t("blogIntro"))}</p>
            </div>
          </section>
          <section class="section mag">
            <div class="container">
              <div class="faq__filters mag__filters">
                <button type="button" class="is-active" data-cat="">${esc(t("blogAll"))}</button>
                ${cats.map((c) => `<button type="button" data-cat="${esc(c)}">${esc(c)}</button>`).join("")}
              </div>
              <div class="mag__grid">
                ${all.map((p) => `
                  <a class="mag-card" href="${esc(postUrl(p))}" data-cat="${esc(p.category || "")}">
                    <div class="post__img"><img src="${img(postImage(p), 800)}" alt="" loading="lazy"></div>
                    <span class="post__meta"><b>${esc(p.category || "")}</b> · ${esc(t("readTime", { t: p.readTime || "" }))}</span>
                    <h2>${esc(p.title)}</h2>
                    <p>${esc(p.excerpt || "")}</p>
                  </a>`).join("")}
              </div>
            </div>
          </section></div>`;
      }
      const meta = all.find((p) => p.id === POST.id) || {};
      const country = POST.country ? ESIM.countries.find((c) => c.code === POST.country) : null;
      const related = all.filter((p) => p.id !== POST.id).slice(0, 3);
      const cta = country
        ? `<div class="art-cta">
             <div><p class="kicker">${esc(t("blogCtaKicker"))}</p><h3>${esc(t("plansFor", { country: country.name }))}</h3><p>${P("country:" + country.code, t("priceFrom"))}</p></div>
             <button class="btn btn--green" type="button" data-plans="${esc(country.code)}">${esc(t("blogCtaEsim"))} ${icon("arrow")}</button>
           </div>`
        : `<div class="art-cta">
             <div><p class="kicker">${esc(t("blogCtaKicker"))}</p><h3>${esc(t(POST.cta === "airport" ? "blogCtaAirportTitle" : "blogCtaEsimTitle"))}</h3><p>${POST.cta === "airport" ? P("lounge", t("priceFromPerson")) : P("esim", t("priceFrom"))}</p></div>
             <a class="btn btn--green" href="index.html#${POST.cta === "airport" ? "airport" : "esim"}">${esc(t(POST.cta === "airport" ? "blogCtaAirport" : "blogCtaEsim"))} ${icon("arrow")}</a>
           </div>`;
      return `
        <article class="art">
          <header class="guide-hero art-hero">
            <div class="container art__narrow">
              <a class="guide-back" href="blog.html">${icon("chev-l")} ${esc(t("blogAll"))}</a>
              <p class="kicker">${esc(POST.category || meta.category || "")}</p>
              <h1 class="guide-hero__title">${esc(POST.title || meta.title || "")}</h1>
              <p class="guide-hero__intro">${esc(POST.excerpt || meta.excerpt || "")}</p>
              <p class="art__meta">${esc(postDate(POST.date))} · ${esc(t("readTime", { t: POST.readTime || meta.readTime || "" }))}</p>
            </div>
          </header>
          <div class="container art__narrow">
            <figure class="art__img"><img src="${img(postImage({ ...meta, ...POST }), 1400)}" alt="" fetchpriority="high"></figure>
            <div class="art__body">${mdFill(POST.body || "")}</div>
            ${cta}
          </div>
          ${related.length ? `
          <section class="section art-more">
            <div class="container">
              <h2 class="h3">${esc(t("blogRelated"))}</h2>
              <div class="mag__grid">
                ${related.map((p) => `
                  <a class="mag-card" href="${esc(postUrl(p))}">
                    <div class="post__img"><img src="${img(postImage(p), 800)}" alt="" loading="lazy"></div>
                    <span class="post__meta"><b>${esc(p.category || "")}</b> · ${esc(t("readTime", { t: p.readTime || "" }))}</span>
                    <h2>${esc(p.title)}</h2>
                  </a>`).join("")}
              </div>
            </div>
          </section>` : ""}
        </article>`;
    },
    init(el) {
      el.addEventListener("click", (e) => {
        const f = e.target.closest("[data-cat]");
        if (f && f.tagName === "BUTTON") {
          $$(".mag__filters button", el).forEach((b) => b.classList.toggle("is-active", b === f));
          $$(".mag-card", el).forEach((c) => (c.hidden = !!f.dataset.cat && c.dataset.cat !== f.dataset.cat));
          return;
        }
        const p = e.target.closest("[data-plans]");
        if (p) openPlans(ESIM.countries.find((c) => c.code === p.dataset.plans));
      });
    },
  };

  /* ---------- UNTERSEITE: INHALTS- UND RECHTSSEITEN (content/pages.json) ---------- */
  sections.contentPage = {
    render: () => !CONTENT_PAGE ? "" : `
      <article class="art legal">
        <header class="guide-hero art-hero">
          <div class="container art__narrow">
            <a class="guide-back" href="index.html">${icon("chev-l")} ${esc(t("home"))}</a>
            <h1 class="guide-hero__title">${esc(CONTENT_PAGE.title)}</h1>
          </div>
        </header>
        <div class="container art__narrow"><div class="art__body">${md(CONTENT_PAGE.body || "")}</div></div>
      </article>`,
  };

  /* ---------- UNTERSEITE: KUNDENKONTO (Logik in js/account.js) ---------- */
  sections.accountPage = {
    render: () => `<section class="acct-page"><div class="container" id="account-root"><div class="acct-loading">${esc(ACC?.loading || "…")}</div></div></section>`,
    async init(el) {
      const A = (k, v = {}) => String(ACC?.[k] ?? k).replace(/\{(\w+)\}/g, (m, x) => (x in v ? v[x] : m));
      const cfg = AUTH?.url && AUTH?.anonKey ? { ...AUTH, accountUrl: AUTH.accountUrl || `${AUTH.url}/functions/v1/account` } : null;
      try {
        if (cfg) await Promise.all([
          loadScript("vendor/js/supabase.js"),
          loadScript("vendor/js/qrcode.js"),
        ]);
        await loadScript(`js/account.js?v=${encodeURIComponent(document.querySelector('script[src*="app.js"]')?.src.split("v=")[1] || "1")}`);
        window.PP_ACCOUNT({ root: $("#account-root", el), A, ACC, esc, icon, flag, LANG, LOCALE, LANGS, CUR, ESIM, toast, cfg, t, AI, BLOG, PERSONA, img });
      } catch (err) {
        console.error(err);
        $("#account-root", el).innerHTML = `<p class="acct-sub">${esc(A("errNetwork"))}</p>`;
      }
    },
  };

  sections.blog = {
    render: (c = SITE.blog) => `
      <section class="section" id="blog">
        <div class="container">
          <div class="head-split">
            <div>${kick(c.kicker, "kicker kicker--dark")}<h2 class="h2">${esc(c.title)}</h2></div>
            <a href="${esc(c.linkUrl)}" class="link-arrow">${esc(c.linkText)} ${icon("arrow")}</a>
          </div>
          <div class="blog">
            ${(BLOG.posts || []).slice(0, 3).map((p, i) => `
              <a class="post ${i === 0 ? "post--lead" : ""}" href="${esc(postUrl(p))}">
                <div class="post__img"><img src="${img(postImage(p), i === 0 ? 1200 : 700)}" alt="" loading="lazy"></div>
                <span class="post__meta"><b>${esc(p.category)}</b> · ${esc(t("readTime", { t: p.readTime }))}</span>
                <h3>${esc(p.title)}</h3>
                ${i === 0 ? `<p>${esc(p.excerpt)}</p>` : ""}
              </a>`).join("")}
          </div>
        </div>
      </section>`,
  };

  /* ---------- NEWSLETTER ---------- */
  sections.newsletter = {
    render: (c = SITE.newsletter) => `
      <section class="cta">
        <div class="container cta__inner">
          <div><h2>${esc(c.title)}</h2><p>${esc(c.text)}</p></div>
          <div>
            <form class="cta__form" data-newsletter>
              <input type="email" name="email" required placeholder="${esc(c.placeholder)}" aria-label="${esc(t("emailLabel"))}" />
              <input type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" class="handoff__hp">
              <button class="btn btn--green" type="submit">${esc(c.button)}</button>
            </form>
            <p class="cta__consent">${esc(t("newsletterConsent"))}</p>
          </div>
        </div>
      </section>`,
    init(el) {
      // Anmeldung wird gespeichert (Panel → Bülten); Einwilligungstext wird mitgespeichert
      $("[data-newsletter]", el).addEventListener("submit", async (e) => {
        e.preventDefault();
        const f = e.currentTarget, btn = $("button", f);
        btn.disabled = true;
        try {
          const url = SITE.api?.questionsUrl;
          if (url) {
            const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "newsletter", email: f.email.value.trim(), website: f.website.value, lang: LANG, page: location.pathname, consent: t("newsletterConsent") }) });
            if (!r.ok && r.status !== 204) throw new Error(String(r.status));
          }
          f.parentElement.innerHTML = `<p class="cta__ok">${esc(SITE.newsletter.success)}</p>`;
        } catch (_) { btn.disabled = false; f.email.setCustomValidity(t("newsletterError")); f.email.reportValidity(); setTimeout(() => f.email.setCustomValidity(""), 3000); }
      });
    },
  };

  /* ---------- UNTERSEITE: eSIM-INSTALLATIONSANLEITUNG ---------- */
  // Zeichnet einen Handy-Bildschirm (iOS- oder Android-Stil) aus den Daten eines Schritts
  function phoneScreen(s = {}) {
    const android = s.style === "android";
    const toggle = (v) => `<span class="ptoggle ${v === "on" ? "is-on" : ""}"></span>`;
    const tapDot = `<span class="ptap" aria-hidden="true"></span>`;
    let body = "";
    if (s.type === "qr") {
      body = `<div class="pscan"><div class="pscan__frame">${icon("qr")}<span class="pscan__line"></span></div><p>${esc(s.caption || "")}</p></div>`;
    } else if (s.type === "plans") {
      body = `<div class="plist">${(s.items || []).map((p) => `
        <div class="prow ${p.popular ? "is-tap" : ""}">
          <span class="prow__label"><b>${esc(vol(p))}</b>${p.tag ? `<em class="prow__tag prow__tag--${p.tagKind}">${esc(p.tag)}</em>` : `<small>${esc(t("days", { n: p.days }))}</small>`}</span>
          <span class="prow__value price">${eur(p.price)}</span>
        </div>`).join("")}</div>`;
    } else if (s.type === "done") {
      body = `<div class="pdone"><span class="pdone__icon">${icon("check")}</span><b>${esc(s.title)}</b><p>${icon("wifi")} ${esc(s.caption || "")}</p></div>`;
    } else {
      body = `<div class="plist">${(s.items || []).map((it) => `
        <div class="prow ${it.tap ? "is-tap" : ""} ${it.accent ? "is-accent" : ""} ${it.selected ? "is-selected" : ""}">
          ${it.color ? `<span class="prow__icon" style="background:${esc(it.color)}"></span>` : ""}
          ${s.type === "choice" && !it.toggle ? `<span class="pradio ${it.selected ? "is-on" : ""}"></span>` : ""}
          <span class="prow__label">${esc(it.label)}${android && it.value ? `<small>${esc(it.value)}</small>` : ""}</span>
          ${!android && it.value ? `<span class="prow__value">${esc(it.value)}</span>` : ""}
          ${it.toggle ? toggle(it.toggle) : s.type !== "choice" && !it.accent ? `<span class="prow__chev">${icon("chev-r")}</span>` : ""}
          ${it.tap ? tapDot : ""}
        </div>`).join("")}</div>`;
    }
    const showTitle = !["qr", "done"].includes(s.type);
    return `
      <div class="pmock ${android ? "pmock--android" : "pmock--ios"}" aria-hidden="true">
        <div class="pmock__screen">
          <div class="pmock__status"><span>9:41</span><span class="pmock__isl"></span><span>${icon("wifi")}</span></div>
          ${showTitle ? `<div class="pmock__head">${android ? "" : `<span class="pmock__back">${icon("chev-l")}</span>`}<b>${esc(s.title || "")}</b></div>` : ""}
          ${body}
        </div>
      </div>`;
  }

  sections.installGuide = {
    render: (c = INSTALL) => `<div class="guide-page">
      <section class="guide-hero">
        <div class="container">
          <a class="guide-back" href="index.html#assistant">${icon("chev-l")} ${esc(t("backHelp"))}</a>
          ${kick(c.kicker, "kicker")}
          <h1 class="guide-hero__title">${esc(c.title)}</h1>
          <p class="guide-hero__intro">${esc(c.intro)}</p>
          <div class="guide-tabs" role="tablist" aria-label="${esc(t("choosePhone"))}">
            ${(c.platforms || []).map((p, i) => `<button type="button" role="tab" class="guide-tab ${i === 0 ? "is-active" : ""}" aria-selected="${i === 0}" data-platform="${esc(p.id)}"><b>${esc(p.label)}</b><small>${esc(p.sub || "")}</small></button>`).join("")}
          </div>
        </div>
      </section>
      <section class="section guide">
        <div class="container">
          <div class="guide-before">
            <h2 class="h3">${esc(c.beforeTitle)}</h2>
            <ul>${(c.before || []).map((b) => `<li>${icon("check")}<span>${esc(b)}</span></li>`).join("")}</ul>
          </div>
          ${(c.platforms || []).map((p, pi) => `
            <div class="gcar" data-panel="${esc(p.id)}" ${pi === 0 ? "" : "hidden"} role="tabpanel">
              <div class="gcar__track" tabindex="0" role="region" aria-label="${esc(p.label)}">
                ${(p.steps || []).map((st, i) => `<figure class="gcar__slide${i ? "" : " is-active"}" data-i="${i}">${phoneScreen(st.screen)}</figure>`).join("")}
              </div>
              <div class="gcar__nav">
                <button type="button" class="gcar__btn" data-dir="-1" aria-label="${esc(t("prevStep"))}" disabled>${icon("chev-l")}</button>
                <div class="gcar__mid">
                  <span class="gcar__count">${esc(t("stepOf", { i: 1, n: (p.steps || []).length }))}</span>
                  <span class="gcar__bar"><i style="width:${100 / Math.max(1, (p.steps || []).length)}%"></i></span>
                </div>
                <button type="button" class="gcar__btn" data-dir="1" aria-label="${esc(t("nextStep"))}">${icon("chev-r")}</button>
              </div>
              <div class="gcar__texts" aria-live="polite">
                ${(p.steps || []).map((st, i) => `
                  <article class="gcar__text" data-i="${i}" ${i ? "hidden" : ""}>
                    <h3>${esc(st.title)}</h3>
                    <div class="gstep__text">${md(st.text)}</div>
                    ${st.tip ? `<div class="gstep__tip">${icon("bulb")}<div>${md(st.tip)}</div></div>` : ""}
                  </article>`).join("")}
              </div>
            </div>`).join("")}

          <div class="guide-trouble">
            <h2 class="h3">${esc(c.troubleTitle)}</h2>
            <div class="faq__list">
              ${(c.trouble || []).map((t, i) => `
                <div class="faq__item">
                  <button class="faq__q" type="button" aria-expanded="false" aria-controls="tr-${i}"><span>${esc(t.q)}</span>${icon("plus")}</button>
                  <div class="faq__a" id="tr-${i}"><div><div>${md(t.a)}</div></div></div>
                </div>`).join("")}
            </div>
          </div>

          <div class="guide-help">
            ${AI.persona?.image ? `<img src="${img(AI.persona.image, 200, 200)}" alt="">` : ""}
            <div><h3>${esc(c.helpTitle)}</h3><p>${esc(c.helpText)}</p></div>
            <a class="btn btn--green" href="index.html#assistant">${icon("chat")} ${esc(c.helpButton)}</a>
          </div>
        </div>
      </section></div>`,
    init(el) {
      const tabs = $$(".guide-tab", el);
      // Wisch-Galerie je Gerät: Bilder nach rechts/links, Pfeile darunter, darunter die Beschreibung des aktuellen Schritts
      const cars = $$(".gcar", el).map((car) => {
        const track = $(".gcar__track", car), slides = $$(".gcar__slide", car), texts = $$(".gcar__text", car);
        const [prev, next] = $$(".gcar__btn", car), count = $(".gcar__count", car), bar = $(".gcar__bar i", car);
        const n = slides.length; let cur = 0;
        const show = (i) => {
          if (i === cur && slides[i].classList.contains("is-active")) return;
          cur = i;
          slides.forEach((s, k) => s.classList.toggle("is-active", k === i));
          texts.forEach((x, k) => (x.hidden = k !== i));
          count.textContent = t("stepOf", { i: i + 1, n });
          bar.style.width = `${((i + 1) / n) * 100}%`;
          prev.disabled = i === 0; next.disabled = i === n - 1;
        };
        let target = null, unlock = 0; // während des Sprungs per Pfeil keine Zwischenschritte anzeigen
        const go = (i, smooth = true) => {
          i = Math.max(0, Math.min(n - 1, i));
          target = i; clearTimeout(unlock); unlock = setTimeout(() => (target = null), 1500);
          const r = slides[i].getBoundingClientRect(), tr = track.getBoundingClientRect();
          track.scrollBy({ left: r.left + r.width / 2 - (tr.left + tr.width / 2), behavior: smooth ? "smooth" : "auto" });
          show(i);
        };
        let raf = 0;
        track.addEventListener("scroll", () => {
          cancelAnimationFrame(raf);
          raf = requestAnimationFrame(() => {
            const mid = track.getBoundingClientRect().left + track.clientWidth / 2;
            let best = 0, dist = Infinity;
            slides.forEach((s, k) => { const r = s.getBoundingClientRect(); const d = Math.abs(r.left + r.width / 2 - mid); if (d < dist) { dist = d; best = k; } });
            if (target !== null) { if (best !== target) return; target = null; }
            show(best);
          });
        }, { passive: true });
        prev.addEventListener("click", () => go(cur - 1));
        next.addEventListener("click", () => go(cur + 1));
        slides.forEach((s, k) => s.addEventListener("click", () => go(k)));
        const rtl = document.documentElement.dir === "rtl";
        track.addEventListener("keydown", (e) => {
          if (e.key === "ArrowRight") { e.preventDefault(); go(cur + (rtl ? -1 : 1)); }
          if (e.key === "ArrowLeft") { e.preventDefault(); go(cur + (rtl ? 1 : -1)); }
        });
        // Handy-Bild in fester Größe zeichnen und als Ganzes auf die Breite des Platzes verkleinern (Texte im Bild bleiben im Verhältnis)
        const fit = () => { const w = slides[0]?.offsetWidth; if (w) slides.forEach((s) => { const m = s.firstElementChild; if (m) m.style.zoom = (w / 270).toFixed(3); }); };
        fit(); addEventListener("resize", fit, { passive: true });
        return { car, reset: () => { fit(); go(0, false); } };
      });
      const pick = (id) => {
        tabs.forEach((t) => { const on = t.dataset.platform === id; t.classList.toggle("is-active", on); t.setAttribute("aria-selected", on); });
        $$("[data-panel]", el).forEach((p) => (p.hidden = p.dataset.panel !== id));
        cars.find((c) => c.car.dataset.panel === id)?.reset();
      };
      tabs.forEach((t) => t.addEventListener("click", () => pick(t.dataset.platform)));
      // Gerät automatisch vorwählen
      const ua = navigator.userAgent;
      if (/Android/i.test(ua)) pick(/SM-|Samsung/i.test(ua) ? "samsung" : "pixel");
      el.addEventListener("click", (e) => {
        const q = e.target.closest(".faq__q"); if (!q) return;
        const open = q.getAttribute("aria-expanded") !== "true";
        q.setAttribute("aria-expanded", open); q.nextElementSibling.classList.toggle("is-open", open);
      });
    },
  };

  /* ================================================================
     SEITE ZUSAMMENBAUEN
     ================================================================ */
  // Vorschau-Hinweis (solange Bewertungen, Preise und Bilder Platzhalter sind)
  const previewOn = SITE.preview?.enabled;
  if (previewOn) document.body.insertAdjacentHTML("afterbegin", `<div class="preview-bar">${esc(SITE.preview.text)}${PRICES?.source === "mock" ? esc(t("previewMock")) : ""}</div>`);

  // Seitentitel, Beschreibung und Sprachversionen für Suchmaschinen (hreflang)
  document.title = POST ? `${POST.title} | pasaport.io` : CONTENT_PAGE ? `${CONTENT_PAGE.title} | pasaport.io` : PAGE === "account" ? `${ACC?.title || "Account"} | pasaport.io` : t(PAGE === "install" ? "installMetaTitle" : PAGE === "blog" ? "blogMetaTitle" : "metaTitle");
  document.querySelector('meta[name="description"]')?.setAttribute("content", POST ? (POST.excerpt || "") : PAGE === "blog" ? t("blogIntro") : t("metaDescription"));
  if (POST) {
    // Artikel-Angaben für Suchmaschinen (strukturierte Daten)
    const ld = { "@context": "https://schema.org", "@type": "Article", headline: POST.title, description: POST.excerpt, inLanguage: LANG, datePublished: POST.date, dateModified: POST.date,
      image: [img(postImage(POST), 1400)], author: { "@type": "Organization", name: "pasaport.io" }, publisher: { "@type": "Organization", name: "pasaport.io" },
      mainEntityOfPage: location.origin + location.pathname + `?p=${POST.id}&lang=${LANG}` };
    document.head.insertAdjacentHTML("beforeend", `<script type="application/ld+json">${JSON.stringify(ld).replace(/</g, "\\u003c")}</script>`);
  }
  // Links im Umschalter: Wahl dauerhaft merken (keep=1)
  const prefUrl = (k, v) => { const u = new URL(location.href); v ? u.searchParams.set(k, v) : u.searchParams.delete(k); u.searchParams.set("keep", "1"); return u.pathname + u.search + u.hash; };
  const langUrl = (code) => prefUrl("lang", code);
  // Angezeigte Währung = die, in der die Schnittstelle tatsächlich geliefert hat
  const SHOWN_CUR = PRICES?.currency || CUR;
  // Flagge je Sprache (languages.json → flag) und Münz-Symbol je Währung (→ icon, sonst Währungszeichen)
  const LANG_META = LANGS.languages.find((l) => l.code === LANG) || {};
  const langFlag = (l) => (l.flag ? `<img class="lang__flag" src="${flag(l.flag)}" alt="" width="20" height="20">` : icon("globe"));
  const coin = (code) => (LANGS.currencies || []).find((c) => c.code === code)?.icon || SYM(code);
  const curName = (c) => { try { const n = new Intl.DisplayNames([LOCALE], { type: "currency" }).of(c.code); return n ? n.charAt(0).toLocaleUpperCase(LOCALE) + n.slice(1) : c.name; } catch (_) { return c.name; } };
  const cleanUrl = (code) => { const q = new URLSearchParams(); if (POST) q.set("p", POST.id); if (code) q.set("lang", code); const s = q.toString(); return location.origin + location.pathname + (s ? "?" + s : ""); };
  document.head.insertAdjacentHTML("beforeend", `<link rel="canonical" href="${esc(cleanUrl(LANG))}">`);
  document.head.insertAdjacentHTML("beforeend", [...LANGS.languages.map((l) => `<link rel="alternate" hreflang="${esc(l.code)}" href="${esc(cleanUrl(l.code))}">`),
    `<link rel="alternate" hreflang="x-default" href="${esc(cleanUrl(null))}">`].join(""));
  // Feste Texte im HTML-Gerüst (Geräte-Check) übersetzen
  $$("[data-i18n]").forEach((n) => (n.textContent = t(n.dataset.i18n)));
  $$("[data-i18n-html]").forEach((n) => (n.innerHTML = t(n.dataset.i18nHtml)));
  $$("[data-i18n-placeholder]").forEach((n) => (n.placeholder = t(n.dataset.i18nPlaceholder)));
  $$("[data-i18n-aria]").forEach((n) => n.setAttribute("aria-label", t(n.dataset.i18nAria)));
  // Ankündigungsleiste
  if (SITE.announcement?.enabled && SITE.announcement.text) {
    $("#announce").innerHTML = `<div class="announce">${SITE.announcement.link ? `<a href="${esc(href(SITE.announcement.link))}">${esc(SITE.announcement.text)}</a>` : esc(SITE.announcement.text)}</div>`;
  }

  // Navigation
  const brand = `<span>${esc(SITE.brand.name)}<em>${esc(SITE.brand.suffix)}<svg class="logo__waves" aria-hidden="true"><use href="#i-waves"/></svg></em></span>`;
  // Angemeldet? (Supabase legt die Sitzung unter sb-<projekt>-auth-token ab – ohne die Bibliothek zu laden)
  const sbRef = (() => { try { return new URL(SITE.api?.pricesUrl || "").hostname.split(".")[0]; } catch (_) { return ""; } })();
  const signedIn = (() => { try { return !!(sbRef && localStorage.getItem(`sb-${sbRef}-auth-token`)); } catch (_) { return false; } })();
  // Sprache/Währung als Liste (Leiste, Menü und Fußzeile nutzen dieselben Einträge)
  const langItems = () => LANGS.languages.map((l) => `<li><a href="${esc(prefUrl("lang", l.code))}" hreflang="${esc(l.code)}" lang="${esc(l.code)}" aria-current="${l.code === LANG}"><span class="lang__item">${langFlag(l)}<span dir="${esc(l.dir || "ltr")}">${esc(l.name)}</span></span> <small>${esc(l.code.toUpperCase())}</small></a></li>`).join("");
  const curItems = () => (LANGS.currencies || []).map((c) => `<li><a href="${esc(prefUrl("cur", c.code))}" aria-current="${c.code === SHOWN_CUR}"><span class="lang__item"><b class="coin">${esc(coin(c.code))}</b>${esc(curName(c))}</span> <small>${esc(c.code)}</small></a></li>`).join("");
  const curNow = (LANGS.currencies || []).find((c) => c.code === SHOWN_CUR);
  const prefRows = (cls) => `
    <details class="${cls}"><summary><span>${esc(t("language"))}</span><span class="pref__val">${langFlag(LANG_META)}<span>${esc(LANG_META.name)}</span>${icon("chev-r")}</span></summary><ul class="pref__list">${langItems()}</ul></details>
    <details class="${cls}"><summary><span>${esc(t("currency"))}</span><span class="pref__val"><b class="coin coin--sm">${esc(coin(SHOWN_CUR))}</b><span>${esc(curNow ? curName(curNow) : SHOWN_CUR)}</span>${icon("chev-r")}</span></summary><ul class="pref__list">${curItems()}</ul></details>`;
  $("#nav").innerHTML = `
    <div class="nav__inner container">
      <a href="index.html" class="logo" aria-label="pasaport.io – ${esc(t("home"))}"><svg class="logo__mark"><use href="#i-pass"/></svg>${brand}</a>
      <nav class="nav__links" aria-label="${esc(t("mainNav"))}">
        ${(SITE.nav || []).filter((n) => !offLink(n.url)).map((n) => `<a href="${esc(href(n.url))}">${esc(n.label)}${n.badge ? ` <small>${esc(n.badge)}</small>` : ""}</a>`).join("")}
        <a href="account.html" class="nav__account">${esc(t(signedIn ? "myAccount" : "login"))}</a>
        <button type="button" class="nav__app" data-app-install hidden>${icon("phone")}<span>${esc(t("appInstall"))}</span></button>
        ${(() => { try { return localStorage.getItem("pp-partner-auth") ? `<a class="nav__app" href="partner.html">${icon("lock")}<span>Partner portalı</span></a>` : ""; } catch (_) { return ""; } })()}
        <div class="nav__theme" role="group" aria-label="${esc(t("themeMode"))}"><span>${esc(t("themeMode"))}</span>
          <div class="nav__seg"><button type="button" data-theme-set="dark">${esc(t("themeDarkShort"))}</button><button type="button" data-theme-set="light">${esc(t("themeLightShort"))}</button></div>
        </div>
        ${prefRows("pref pref--menu")}
      </nav>
      <div class="nav__actions">
        <button class="theme-btn" type="button" data-theme-toggle aria-label="${esc(t(document.documentElement.dataset.theme === "dark" ? "themeLight" : "themeDark"))}">
          <svg class="i-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><circle cx="12" cy="12" r="4.2"/><path d="M12 2.5v2.2M12 19.3v2.2M4.6 4.6l1.6 1.6M17.8 17.8l1.6 1.6M2.5 12h2.2M19.3 12h2.2M4.6 19.4l1.6-1.6M17.8 6.2l1.6-1.6"/></svg>
          <svg class="i-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"><path d="M20.4 14.6A8.5 8.5 0 0 1 9.4 3.6a8.5 8.5 0 1 0 11 11Z"/></svg>
        </button>
        <div class="lang">
          <button class="nav__locale" type="button" aria-haspopup="true" aria-expanded="false" aria-label="${esc(LANG.toUpperCase())} ${esc(coin(SHOWN_CUR))} – ${esc(t("language"))} / ${esc(t("currency"))}">${langFlag(LANG_META)}<span>${esc(LANG.toUpperCase())}</span><b class="coin coin--sm">${esc(coin(SHOWN_CUR))}</b></button>
          <div class="lang__menu" hidden>
            <div class="lang__group">
              <p class="lang__title">${esc(t("language"))}</p>
              <ul>${langItems()}</ul>
            </div>
            <div class="lang__group">
              <p class="lang__title">${esc(t("currency"))}</p>
              <ul>${curItems()}</ul>
            </div>
          </div>
        </div>
        <a href="account.html" class="nav__login">${esc(t(signedIn ? "myAccount" : "login"))}</a>
        <button class="nav__burger" type="button" aria-label="${esc(t("menuOpen"))}" aria-expanded="false">${icon("menu")}</button>
      </div>
    </div>`;
  /* ---------- Warenkorb ----------
     Inhalt im Browser (localStorage), Preise immer frisch aus der Preis-Schnittstelle.
     Der Rabattcode wird im Warenkorb geprüft (zählt nicht) und erst bei der Bestellung verbraucht – für einen Artikel (den teuersten). */
  const CART_KEY = "pp_cart", COUPON_KEY = "pp_cart_coupon";
  const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k) || "null") ?? d; } catch (_) { return d; } }, set: (k, v) => { try { v == null ? localStorage.removeItem(k) : localStorage.setItem(k, JSON.stringify(v)); } catch (_) {} } };
  let cart = (store.get(CART_KEY, []) || []).filter((x) => x && x.item && x.plan).slice(0, 10);
  let coupon = store.get(COUPON_KEY, null); // { code, state, discount, for }
  const cartName = (e) => {
    const [type, id] = e.item.split(":");
    if (type === "country") return ESIM.countries.find((c) => c.code === id)?.name || id.toUpperCase();
    if (type === "region") return ESIM.regional.find((r) => r.id === id)?.name || id;
    return ESIM.regional.find((r) => r.kind === "global")?.name || t("cartGlobal");
  };
  const cartPlan = (e) => {
    const list = plansOf(e.item), hit = list.find((p) => p.id === e.plan);
    if (hit || typeof window.dailyQuote !== "function") return hit || null;
    const m = /^ead:([^:]+):(\d{1,2})$/.exec(e.plan), a = m && list.find((p) => p.daily && String(p.id).split(":")[1] === m[1]);
    const q = a ? window.dailyQuote(list, a.daily, Number(m[2])) : null;
    return q && q.id === e.plan ? q : null;
  };
  const cartBadge = () => { const b = $(".cart-btn__n"); if (b) { b.textContent = cart.length; b.hidden = !cart.length; } };
  const cartSave = () => { store.set(CART_KEY, cart); cartBadge(); };
  const BAG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 8h14l-1.2 11.2a2 2 0 0 1-2 1.8H8.2a2 2 0 0 1-2-1.8L5 8Z"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8"/></svg>`;
  $(".nav__login")?.insertAdjacentHTML("beforebegin", `<button class="cart-btn" type="button" data-cart-open aria-label="${esc(t("cartTitle"))}">${BAG}<b class="cart-btn__n" hidden>0</b></button>`);
  cartBadge();
  function cartAdd(e) {
    if (cart.length >= 10) { toast(t("cartFull")); return; }
    cart.push({ item: e.item, plan: e.plan, at: Date.now() });
    cartSave(); openCart(); toast(t("cartAdded"));
  }
  async function checkCoupon(code) {
    const priced = cart.map((e) => ({ e, p: cartPlan(e) })).filter((x) => x.p);
    if (!code) { coupon = null; store.set(COUPON_KEY, null); return; }
    if (!priced.length) { coupon = { code, state: "pending" }; store.set(COUPON_KEY, coupon); return; } // Code aus Pop-up merken, bis etwas im Warenkorb liegt
    const best = priced.reduce((a, b) => (b.p.price > a.p.price ? b : a));
    const url = (SITE.api?.pricesUrl || "").replace(/\/prices$/, "/account");
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "coupon_check", code, item: best.e.item, planId: best.e.plan, currency: PRICES?.currency || CUR }) });
      const d = await r.json().catch(() => ({}));
      coupon = d.state === "ok" ? { code: d.code, state: "ok", discount: d.discount, for: best.e.plan } : { code, state: r.status === 429 ? "busy" : d.state || "invalid" };
    } catch (_) { coupon = { code, state: "error" }; }
    store.set(COUPON_KEY, coupon?.state === "ok" ? coupon : null);
  }
  // Pasaport Para + Freunde werben: öffentliche Sätze (Cashback %, Freundesrabatt) einmal je Sitzung laden
  let PROGRAM = (() => { try { return JSON.parse(sessionStorage.getItem("pp_program") || "null"); } catch (_) { return null; } })();
  const loadProgram = async (code) => {
    const url = (SITE.api?.pricesUrl || "").replace(/\/prices$/, "/account");
    if (!url) return null;
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ action: "program_info", code: code || undefined }) });
      const d = await r.json(); if (!r.ok) return null;
      PROGRAM = d; try { sessionStorage.setItem("pp_program", JSON.stringify(d)); } catch (_) {}
      return d;
    } catch (_) { return null; }
  };
  // Startseiten-Bereich Pasaport Para mit den Live-Sätzen füllen
  const fillPara = (d) => {
    if (!d?.enabled || !(d.pct > 0)) return;
    // Abschluss im Vertrauensblock („Darauf kannst du dich verlassen“)
    $$("[data-pp-trust]").forEach((a) => {
      $("[data-pp-tpct]", a).textContent = `${d.pct} %`;
      $("[data-pp-ttitle]", a).textContent = t(d.promo ? "ppTitlePromo" : "ppTitle", { pct: d.pct });
      $("[data-pp-ttext]", a).textContent = t("ppP1", { days: d.validityDays || 365 });
      a.hidden = false;
    });
    const sec = $("#pasaport-para"); if (!sec) return;
    $("[data-pp-pct]", sec).textContent = `${d.pct} %`;
    $("[data-pp-title]", sec).textContent = t(d.promo ? "ppTitlePromo" : "ppTitle", { pct: d.pct });
    $("[data-pp-text]", sec).textContent = t("ppText", { pct: d.pct });
    $("[data-pp-p1]", sec).textContent = t("ppP1", { days: d.validityDays || 365 });
    $("[data-pp-p2]", sec).textContent = t("ppP2");
    if (d.referral) { $("[data-pp-p3]", sec).textContent = t("ppP3", { fp: d.referral.friendPct, re: eur(d.referral.referrerEur, 1) }); $("[data-pp-ref]", sec).hidden = false; }
    sec.hidden = false;
  };
  // erst nach dem Aufbau der Startseite (Bereiche werden später gerendert)
  setTimeout(() => { if ($("#pasaport-para, [data-pp-trust]")) (PROGRAM ? Promise.resolve(PROGRAM) : loadProgram()).then(fillPara); }, 0);

  // Einladungslink index.html?ref=CODE → Code merken (30 Tage), Begrüßung mit dem Freundesrabatt
  (() => {
    const code = (new URLSearchParams(location.search).get("ref") || "").toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 16);
    if (!code) return;
    loadProgram(code).then((d) => {
      if (!d?.codeValid || !d.referral) return;
      store.set("pp_ref", { code, at: Date.now() });
      setTimeout(() => toast(t("refWelcome", { pct: d.referral.friendPct })), 1200);
    });
  })();
  const refCode = () => { const r = store.get("pp_ref"); return r?.code && Date.now() - (r.at || 0) < 30 * 864e5 ? r.code : null; };
  const useWallet = () => store.get("pp_use_wallet") !== "0";

  function cartHTML() {
    const rows = cart.map((e, i) => ({ e, i, p: cartPlan(e) }));
    const sum = rows.reduce((s, r) => s + (r.p?.price || 0), 0);
    const disc = coupon?.state === "ok" && rows.some((r) => r.e.plan === coupon.for) ? Math.min(coupon.discount, sum) : 0;
    const missing = rows.some((r) => !r.p);
    const flagOf = (e) => (e.item.startsWith("country:") ? `<img class="cart__flag" src="${flag(e.item.slice(8))}" alt="">` : `<span class="cart__flag cart__flag--globe">${icon("globe")}</span>`);
    const msg = { invalid: "couponBad", min_amount: "couponMin", busy: "couponBusy", error: "couponError" }[coupon?.state];
    return `
      <header class="cart__head"><h3>${esc(t("cartTitle"))}${cart.length ? ` <small>(${cart.length})</small>` : ""}</h3><button class="icon-btn" type="button" data-cart-close aria-label="${esc(t("close"))}">${icon("x")}</button></header>
      ${cart.length ? `
      <ul class="cart__items">${rows.map(({ e, i, p }) => `
        <li class="cart__item">
          ${flagOf(e)}
          <div class="cart__info"><b>${esc(cartName(e))}</b><span>${p ? `${esc(vol(p))} · ${esc(t("days", { n: p.days }))}` : esc(t("cartGone"))}</span></div>
          <strong class="cart__price">${p ? eur(p.price) : "–"}</strong>
          <button class="cart__rm" type="button" data-cart-rm="${i}" aria-label="${esc(t("cartRemove"))}" title="${esc(t("cartRemove"))}">${icon("x")}</button>
        </li>`).join("")}</ul>
      <div class="cart__foot">
        <form class="cart__coupon" data-cart-coupon>
          <input id="cart-code" name="code" aria-label="${esc(t("couponToggle"))}" maxlength="32" autocomplete="off" placeholder="${esc(t("couponPlaceholder"))}" value="${esc(coupon?.code || "")}">
          ${coupon?.state === "ok" ? `<button type="button" class="btn btn--line" data-coupon-rm>${esc(t("cartRemove"))}</button>` : `<button type="submit" class="btn btn--line">${esc(t("couponApply"))}</button>`}
        </form>
        ${coupon?.state === "ok" ? `<p class="cart__msg cart__msg--ok">${icon("check")} ${esc(t("couponOk", { code: coupon.code }))}</p>` : msg ? `<p class="cart__msg cart__msg--bad">${esc(t(msg))}</p>` : ""}
        <dl class="cart__sum">
          <div><dt>${esc(t("cartSubtotal"))}</dt><dd>${eur(sum, 1)}</dd></div>
          ${disc ? `<div class="is-disc"><dt>${esc(t("cartDiscount"))}</dt><dd>−${eur(disc, 1)}</dd></div>` : ""}
          <div class="is-total"><dt>${esc(t("cartTotal"))}</dt><dd>${eur(Math.max(0, Math.round((sum - disc) * 100) / 100), 1)}</dd></div>
        </dl>
        ${refCode() && PROGRAM?.referral ? `<p class="cart__msg cart__msg--ok">${icon("check")} ${esc(t("refCartHint", { pct: PROGRAM.referral.friendPct }))}</p>` : ""}
        ${PROGRAM?.enabled ? `<label class="cart__wallet"><input type="checkbox" data-use-wallet ${useWallet() ? "checked" : ""}> <span>${icon("wallet")} ${esc(t("walletUse"))}</span></label>
        <p class="cart__earn">${icon("wallet")} <span>${esc(t(PROGRAM.promo ? "walletEarnPromo" : "walletEarn", { pct: PROGRAM.pct, v: eur(Math.round(Math.max(0, sum - disc) * PROGRAM.pct) / 100, 1) }))}</span></p>` : ""}
        <button class="btn btn--dark cart__go" type="button" data-cart-checkout ${missing || !PRICES ? "disabled" : ""}>${esc(t("checkout"))}</button>
        <ul class="cart__trust">
          <li>${icon("shield")} ${esc(t("moneyBack"))}</li>
          <li>${icon("qr")} ${esc(t("cartTrustQr"))}</li>
          <li>${icon("lock")} ${esc(t("cartTrustSafe"))}</li>
        </ul>
      </div>` : `
      <div class="cart__empty">${BAG}<p>${esc(t("cartEmpty"))}</p><a class="btn btn--dark" href="${esc(href("#esim"))}" data-cart-close>${esc(t("cartShop"))}</a></div>`}`;
  }
  function openCart() {
    let el = $("#cart");
    if (!el) {
      el = document.createElement("div"); el.id = "cart"; el.className = "cart";
      el.innerHTML = `<div class="cart__backdrop" data-cart-close></div><aside class="cart__panel" role="dialog" aria-modal="true" aria-label="${esc(t("cartTitle"))}"></aside>`;
      document.body.appendChild(el);
      el.addEventListener("click", async (ev) => {
        if (ev.target.closest("[data-cart-close]")) return closeCart();
        const rm = ev.target.closest("[data-cart-rm]");
        if (rm) { cart.splice(+rm.dataset.cartRm, 1); cartSave(); if (coupon?.state === "ok") await checkCoupon(coupon.code); return draw(); }
        if (ev.target.closest("[data-coupon-rm]")) { coupon = null; store.set(COUPON_KEY, null); return draw(); }
        const uw = ev.target.closest("[data-use-wallet]");
        if (uw) { store.set("pp_use_wallet", uw.checked ? "1" : "0"); return; }
        if (ev.target.closest("[data-cart-checkout]")) {
          // Zur Kasse → Kundenkonto (Anmeldung, dann Bestellung; Preise prüft der Server über die Preis-Schnittstelle)
          location.href = "account.html?cart=1";
        }
      });
      el.addEventListener("submit", async (ev) => {
        ev.preventDefault();
        const code = String(new FormData(ev.target).get("code") || "").toUpperCase().replace(/[^A-Z0-9_-]/g, "").slice(0, 32);
        const b = $("button[type=submit]", ev.target); if (b) b.disabled = true;
        await checkCoupon(code); draw();
      });
    }
    const draw = () => { $(".cart__panel", el).innerHTML = cartHTML(); };
    el._draw = draw; draw();
    el.hidden = false; document.body.style.overflow = "hidden";
    requestAnimationFrame(() => el.classList.add("is-open"));
    if (coupon?.state === "ok" || coupon?.state === "pending") checkCoupon(coupon.code).then(draw);
    if (!PROGRAM) loadProgram().then((d) => d && draw());
  }
  function closeCart() { const el = $("#cart"); if (!el) return; el.classList.remove("is-open"); document.body.style.overflow = ""; setTimeout(() => (el.hidden = true), 250); }
  document.addEventListener("click", (e) => { if (e.target.closest("[data-cart-open]")) openCart(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("#cart") && !$("#cart").hidden) closeCart(); });
  if (new URLSearchParams(location.search).has("cart") && PAGE !== "account") setTimeout(openCart, 300);

  /* ---------- Pop-up: Aktion mit Rabattcode (wenn im Panel aktiv) – sonst Newsletter ----------
     Einstellungen: Panel → „Pop-up & kampanya“ (Supabase site_settings). Weggeklickt = X Tage Ruhe; nach Anmeldung nie wieder.
     Nicht auf Konto-Seite; ?popup=preview zeigt es sofort (Vorschau aus dem Panel). */
  (async function popupInit() {
    const preview = new URLSearchParams(location.search).get("popup") === "preview";
    const url = SITE.api?.questionsUrl;
    if (!url || PAGE === "account") return;
    const seen = store.get("pp_popup", {}) || {};
    let cfg;
    try { cfg = await (await fetch(url + "?popup=1")).json(); } catch (_) { return; }
    if (!cfg?.type) return;
    if (!preview) {
      if (cfg.type === "newsletter" && store.get("pp_nl_done", false)) return;
      if (seen[cfg.id] && Date.now() < seen[cfg.id]) return;
    }
    const pct = (v) => new Intl.NumberFormat(LOCALE, { style: "percent", maximumFractionDigits: 0 }).format(v / 100);
    const amount = (o) => (o.kind === "percent" ? pct(o.value) : new Intl.NumberFormat(LOCALE, { style: "currency", currency: "EUR", maximumFractionDigits: 2 }).format(o.value));
    const until = (iso) => new Intl.DateTimeFormat(LOCALE, { day: "numeric", month: "long" }).format(new Date(iso));
    const GIFT = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="8" width="18" height="13" rx="2"/><path d="M3 12h18M12 8v13M12 8c-1.5-3-5-4-5.5-1.5S9.5 8 12 8Zm0 0c1.5-3 5-4 5.5-1.5S14.5 8 12 8Z"/></svg>`;
    const useCode = (code) => { coupon = { code, state: "pending" }; store.set(COUPON_KEY, coupon); };
    const codeBox = (code) => `<div class="popup__code"><span class="mono">${esc(code)}</span><button class="btn btn--line" type="button" data-pop-copy="${esc(code)}">${esc(t("popCopy"))}</button></div>`;
    let body;
    if (cfg.type === "promo") {
      const title = cfg.title?.[LANG] || t("popPromoTitle", { v: amount(cfg) });
      const text = cfg.text?.[LANG] || t("popPromoText");
      body = `<span class="popup__kicker">${GIFT} ${esc(t("popPromoKicker"))}</span>
        <h3 id="popup-title">${esc(title)}</h3><p>${esc(text)}</p>
        ${codeBox(cfg.code)}
        <p class="popup__small">${cfg.endsAt ? esc(t("popUntil", { d: until(cfg.endsAt) })) : ""}${cfg.minAmount ? `${cfg.endsAt ? " · " : ""}${esc(t("popMin", { v: amount({ kind: "fixed", value: cfg.minAmount }) }))}` : ""}</p>
        <button class="btn btn--green popup__go" type="button" data-pop-use="${esc(cfg.code)}">${esc(t("popPromoCta"))}</button>`;
    } else {
      const offer = cfg.offer;
      body = `<span class="popup__kicker">${GIFT} ${esc(t("popNlKicker"))}</span>
        <h3 id="popup-title">${esc(offer ? t("popNlTitleOffer", { v: amount(offer) }) : t("popNlTitle"))}</h3>
        <p>${esc(offer ? t("popNlTextOffer") : t("popNlText"))}</p>
        <form class="popup__form" data-pop-form novalidate>
          <input type="email" name="email" required autocomplete="email" inputmode="email" placeholder="${esc(SITE.newsletter?.placeholder || "E-Mail")}" aria-label="${esc(SITE.newsletter?.placeholder || "E-Mail")}">
          <input type="text" name="website" class="handoff__hp" tabindex="-1" autocomplete="off" aria-hidden="true">
          <button class="btn btn--green" type="submit">${esc(offer ? t("popNlCtaOffer") : t("popNlCta"))}</button>
        </form>
        <p class="popup__small">${esc(t("newsletterConsent"))}</p>`;
    }
    const el = document.createElement("div");
    el.className = "popup"; el.hidden = true;
    el.innerHTML = `<div class="popup__backdrop" data-pop-close></div>
      <div class="popup__panel" role="dialog" aria-modal="true" aria-labelledby="popup-title">
        <button class="icon-btn popup__x" type="button" data-pop-close aria-label="${esc(t("close"))}">${icon("x")}</button>
        <div class="popup__body">${body}</div>
        <button class="popup__no" type="button" data-pop-close>${esc(t("popNo"))}</button>
      </div>`;
    document.body.appendChild(el);
    const close = (remember = true) => {
      if (remember && !preview) { seen[cfg.id] = Date.now() + (cfg.everyDays || 7) * 864e5; store.set("pp_popup", seen); }
      el.classList.remove("is-open"); document.body.style.overflow = ""; setTimeout(() => el.remove(), 250);
    };
    const open = () => {
      // nicht über einem offenen Fenster (Paket, Warenkorb, Handy-Check) – dann später erneut versuchen
      if (document.querySelector(".modal:not([hidden]), #cart.is-open") && !preview) return setTimeout(open, 4000);
      el.hidden = false; document.body.style.overflow = "hidden";
      requestAnimationFrame(() => el.classList.add("is-open"));
      setTimeout(() => $("input[type=email], [data-pop-use]", el)?.focus({ preventScroll: true }), 300);
    };
    el.addEventListener("click", async (e) => {
      if (e.target.closest("[data-pop-close]")) return close();
      const cp = e.target.closest("[data-pop-copy]");
      if (cp) { try { await navigator.clipboard.writeText(cp.dataset.popCopy); } catch (_) {} useCode(cp.dataset.popCopy); cp.textContent = t("popCopied"); return; }
      const use = e.target.closest("[data-pop-use]");
      if (use) {
        useCode(use.dataset.popUse); close(); toast(t("popApplied"));
        // zur Suche im Startbild springen und sie öffnen (Länderliste) – verzögert, sonst schließt derselbe Klick die Liste gleich wieder
        const input = $(".hero .search__input") || $(".search__input");
        if (input) {
          const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
          input.closest("form").scrollIntoView({ behavior: calm ? "auto" : "smooth", block: "center" });
          setTimeout(() => { input.focus({ preventScroll: true }); input.dispatchEvent(new Event("focus")); }, calm ? 50 : 650);
        }
      }
    });
    el.addEventListener("keydown", (e) => { if (e.key === "Escape") close(); });
    el.addEventListener("submit", async (e) => {
      e.preventDefault();
      const f = e.target, email = f.email.value.trim();
      if (!/^[^\s@]+@[^\s@]+\.[a-z]{2,}$/i.test(email)) { f.email.setCustomValidity(t("newsletterError")); f.email.reportValidity(); setTimeout(() => f.email.setCustomValidity(""), 2500); return; }
      const btn = $("button[type=submit]", f); btn.disabled = true;
      try {
        const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "newsletter", email, lang: LANG, page: "popup:" + PAGE, consent: t("newsletterConsent"), website: f.website.value }) });
        if (!r.ok && r.status !== 204) throw new Error(String(r.status));
        const d = r.status === 204 ? {} : await r.json().catch(() => ({}));
        store.set("pp_nl_done", true);
        if (d.code) useCode(d.code);
        $(".popup__body", el).innerHTML = d.code
          ? `<span class="popup__kicker">${GIFT} ${esc(t("popNlKicker"))}</span><h3 id="popup-title">${esc(t("popDoneTitle"))}</h3><p>${esc(t("popDoneText", { v: amount(d) }))}</p>${codeBox(d.code)}<button class="btn btn--green popup__go" type="button" data-pop-use="${esc(d.code)}">${esc(t("popPromoCta"))}</button>`
          : `<h3 id="popup-title">${esc(t("popThanks"))}</h3><p>${esc(t("popThanksText"))}</p>`;
        $(".popup__no", el).textContent = t("close");
      } catch (_) { btn.disabled = false; f.email.setCustomValidity(t("newsletterError")); f.email.reportValidity(); setTimeout(() => f.email.setCustomValidity(""), 2500); }
    });
    setTimeout(open, preview ? 300 : Math.max(0, Number(cfg.delay) || 0) * 1000);
  })();

  // Hell/Dunkel: Standard Dunkel, Wahl wird gespeichert. Schalter im Menü (Handy/Tablet) bzw. Knopf in der Leiste (Desktop)
  const root = document.documentElement, themeBtn = $("[data-theme-toggle]");
  const syncTheme = () => {
    const mode = root.dataset.theme === "light" ? "light" : "dark";
    themeBtn?.setAttribute("aria-label", t(mode === "dark" ? "themeLight" : "themeDark"));
    $$("[data-theme-set]").forEach((b) => b.setAttribute("aria-pressed", b.dataset.themeSet === mode));
  };
  const setTheme = (mode) => {
    root.classList.add("theme-anim");
    root.dataset.theme = mode;
    try { localStorage.setItem("pp_theme", mode); } catch (_) {}
    syncTheme();
    setTimeout(() => root.classList.remove("theme-anim"), 500);
  };
  themeBtn?.addEventListener("click", () => setTheme(root.dataset.theme === "dark" ? "light" : "dark"));
  $$("[data-theme-set]").forEach((b) => b.addEventListener("click", () => setTheme(b.dataset.themeSet)));
  syncTheme();
  // Web-App: Service Worker + „App installieren“ (Android/Chrome: Systemdialog; iPhone: kurze Anleitung „Teilen → Zum Home-Bildschirm“)
  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "localhost")) {
    const regSW = () => navigator.serviceWorker.register("sw.js").catch(() => {});
    document.readyState === "complete" ? regSW() : addEventListener("load", regSW);
  }
  {
    const standalone = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
    const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
    const appBtns = $$("[data-app-install]");
    const showApp = (on) => appBtns.forEach((b) => { b.hidden = !on; });
    let deferredInstall = null;
    if (!standalone && isIOS) showApp(true);
    addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); deferredInstall = e; if (!standalone) showApp(true); });
    addEventListener("appinstalled", () => { deferredInstall = null; showApp(false); });
    const appHint = () => {
      $(".app-hint")?.remove();
      const h = document.createElement("div");
      h.className = "app-hint"; h.setAttribute("role", "dialog"); h.setAttribute("aria-label", t("appInstall"));
      // Texte aus ui.json (eigene Inhalte, enthalten <b>)
      h.innerHTML = `<img src="img/app/icon-192-v2.png" alt="" width="48" height="48"><div><b>${esc(t("appInstall"))}</b><p>${t(isIOS ? "appIos" : "appOther")}</p></div><button type="button" class="icon-btn" data-app-close aria-label="${esc(t("close"))}">${icon("x")}</button>`;
      h.addEventListener("click", (e) => { if (e.target.closest("[data-app-close]")) h.remove(); });
      document.body.append(h);
    };
    appBtns.forEach((b) => b.addEventListener("click", async () => {
      $(".nav__burger[aria-expanded='true']")?.click();
      if (deferredInstall) { deferredInstall.prompt(); try { await deferredInstall.userChoice; } catch (_) {} deferredInstall = null; showApp(false); return; }
      appHint();
    }));
  }
  // Sprachumschalter
  const langBox = $(".lang"), langBtn = $(".nav__locale"), langMenu = $(".lang__menu");
  const setLangMenu = (open) => {
    // Handy: Panel direkt unter der Navigation (auch wenn oben noch ein Hinweis steht)
    if (open && matchMedia("(max-width: 640px)").matches) {
      const top = Math.max(8, Math.round($("#nav").getBoundingClientRect().bottom + 6));
      langMenu.style.top = `${top}px`; langMenu.style.maxHeight = `${innerHeight - top - 12}px`;
    } else { langMenu.style.top = ""; langMenu.style.maxHeight = ""; }
    langMenu.hidden = !open; langBox.classList.toggle("is-open", open); langBtn.setAttribute("aria-expanded", open);
  };
  langBtn.addEventListener("click", (e) => { e.stopPropagation(); setLangMenu(langMenu.hidden); });
  document.addEventListener("click", (e) => { if (!langBox.contains(e.target)) setLangMenu(false); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") setLangMenu(false); });

  // Bereiche in der Reihenfolge aus dem CMS
  const page = $("#page");
  const active = PAGE === "install" ? [{ type: "installGuide" }]
    : PAGE === "blog" ? [{ type: "blogPage" }]
    : PAGE === "account" ? [{ type: "accountPage" }]
    : PAGE === "page" ? [{ type: "contentPage" }]
    : (SITE.sections || []).filter((s) => s.enabled !== false && sections[s.type]);
  page.innerHTML = active.map((s) => sections[s.type].render()).join("");
  active.forEach((s, i) => sections[s.type].init?.(page.children[i]));

  /* ---------- Lina als Kreis in der Ecke + kleine Sprechblase „Wie kann ich helfen?“ ----------
     Startseite: erscheint nach dem Startbild, verschwindet, solange der Hilfe-Bereich sichtbar ist, Klick springt dorthin.
     Kundenkonto: immer sichtbar, Klick öffnet das Chat-Fenster in der Ecke. Sprechblase lässt sich wegklicken (7 Tage Ruhe). */
  (() => {
    const help = $("#assistant"), inAccount = PAGE === "account";
    if ((!help && !inAccount) || SITE.linaBubble === false) return;
    const tipOff = (() => { try { return Date.now() - Number(localStorage.getItem("pp_lina_tip") || 0) < 7 * 864e5; } catch (_) { return false; } })();
    const w = document.createElement("div");
    w.className = "lina-fab";
    w.innerHTML = `${tipOff ? "" : `<div class="lina-fab__tip"><button type="button" class="lina-fab__say" data-fab-open>${esc(t("linaHelp"))}</button><button type="button" class="lina-fab__x" data-fab-x aria-label="${esc(t("close"))}">${icon("x")}</button></div>`}
      <button type="button" class="lina-fab__btn" data-fab-open aria-label="${esc(t("linaBubble"))}">${icon("chat")}<img src="img/lina-avatar.webp" alt="" width="56" height="56"><i class="lina-fab__dot"></i></button>`;
    document.body.appendChild(w);
    // immer sichtbar (ganze Seite), nur nicht über offenen Fenstern/Warenkorb/Menü
    let helpOn = false;
    if (help) new IntersectionObserver(([e]) => { helpOn = e.isIntersecting; }, { threshold: 0.35 }).observe(help);
    const sync = () => w.classList.toggle("is-shown", !document.querySelector(".modal:not([hidden]), .cart.is-open, .nav.is-open"));
    addEventListener("scroll", sync, { passive: true }); sync();
    // Menü auf/zu, Fenster, Warenkorb: sofort nachziehen
    new MutationObserver(sync).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
    if (inAccount) setTimeout(sync, 1500);
    w.addEventListener("click", (e) => {
      if (e.target.closest("[data-fab-x]")) { w.querySelector(".lina-fab__tip")?.remove(); try { localStorage.setItem("pp_lina_tip", String(Date.now())); } catch (_) {} return; }
      if (!e.target.closest("[data-fab-open]")) return;
      w.querySelector(".lina-fab__tip")?.remove();
      // Im Hilfe-Bereich: dort ins Eingabefeld; sonst Chat-Fenster in der Ecke
      if (!inAccount && helpOn) { $("#assistant #assistant-input")?.focus(); return; }
      if (window.PP_LINA) return window.PP_LINA.toggle();
    });
  })();

  // Inhalte beim Scrollen sanft einblenden (wie bei Apple/Samsung); bei „Bewegung reduzieren“ aus
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  $$(".hero__content > *").forEach((n, i) => n.style.setProperty("--d", `${0.15 + i * 0.12}s`));
  // Startbild: Tiefenwirkung beim Wegscrollen (nur wo der Browser es direkt kann)
  if (!calm && window.CSS?.supports?.("animation-timeline: view()")) document.documentElement.classList.add("has-scrolly");
  // Inhalte erscheinen beim Hineinscrollen nacheinander (alle Browser, einmalig – wie große Shops)
  if ("IntersectionObserver" in window && !calm) {
    document.documentElement.classList.add("has-reveal");
    const io = new IntersectionObserver((list) => list.forEach((e) => {
      if (e.isIntersecting) { e.target.classList.add("is-in"); io.unobserve(e.target); }
    }), { rootMargin: "0px 0px -10% 0px", threshold: 0.08 });
    const mark = (sel, cls = "reveal") => $$(sel).forEach((n) => { if (n.closest(".hero, .modal, .cart") || n.classList.contains("reveal")) return; n.classList.add(cls); io.observe(n); });
    const stagger = (sel) => $$(sel).forEach((n, i) => n.style.setProperty("--d", `${Math.min(i, 5) * 0.07}s`));
    stagger(".blog > .post"); stagger(".trust__item, .trust li");
    mark("main section .h2, main section .lead, main section .kicker, #page .head-split, .how2__head, .eanim, .eanim__cta, .wmap, .airport-search, .reviews-bar, .marquee, .nets, .helpdesk, .hbanner__card, .faq__side, .faq__list, .blog > .post, .cta__inner, .newsletter, .footer__grid, .trust, .how__actions");
    mark(".rail, .trust__grid, .trust ul, .how2__track, .ap-grid", "reveal-kids");
  }
  // Navigation liegt transparent über dem Hero, wenn er an erster Stelle steht
  const nav = $("#nav");
  const heroFirst = active[0]?.type === "hero";
  if (heroFirst && !$("#announce").children.length && !previewOn) nav.classList.add("nav--over");
  const onScroll = () => nav.classList.toggle("is-scrolled", window.scrollY > 40);
  window.addEventListener("scroll", onScroll, { passive: true }); onScroll();
  $(".nav__burger").addEventListener("click", (e) => { const o = nav.classList.toggle("is-open"); e.currentTarget.setAttribute("aria-expanded", o); });
  $$(".nav__links a").forEach((a) => a.addEventListener("click", () => nav.classList.remove("is-open")));

  // Footer
  const F = SITE.footer;
  $("#footer").innerHTML = `
    <div class="container">
      <div class="footer__grid">
        <div class="footer__brand"><a href="index.html" class="logo"><svg class="logo__mark"><use href="#i-pass"/></svg>${brand}</a><p>${esc(F.tagline)}</p>
          ${AI.contactEmail ? `<p class="footer__contact">${icon("mail")} <a href="mailto:${esc(AI.contactEmail)}">${esc(AI.contactEmail)}</a></p>` : ""}</div>
        ${(F.columns || []).map((col, i) => `<div class="fcol"><h4><button type="button" class="fcol__btn" aria-expanded="false" aria-controls="fcol-${i}" data-fcol>${esc(col.title)}${icon("chev-r")}</button></h4><div class="fcol__links" id="fcol-${i}">${(col.links || []).map((l) => `<a href="${esc(href(l.url))}">${esc(l.label)}</a>`).join("")}</div></div>`).join("")}
      </div>
      ${(F.payments || []).length ? `<div class="footer__pay" role="group" aria-label="${esc(t("payMethods"))}">${F.payments.map(payLogo).join("")}</div>` : ""}
      <div class="footer__prefs">${prefRows("pref pref--foot")}</div>
      <div class="footer__bottom"><nav>${(F.legal || []).map((l) => `<a href="${esc(href(l.url))}">${esc(l.label)}</a>`).join("")}</nav><span>${esc(F.copyright)}</span></div>
    </div>`;

  // Fußzeile auf dem Handy: Spalten auf-/zuklappen
  $("#footer").addEventListener("click", (e) => {
    const b = e.target.closest("[data-fcol]"); if (!b) return;
    const on = b.getAttribute("aria-expanded") !== "true";
    b.setAttribute("aria-expanded", String(on)); b.closest(".fcol").classList.toggle("is-open", on);
  });

  // Suchfelder & Geräte-Check verdrahten
  $$("[data-search]").forEach(wireSearch);
  // Geräte-Check: auch für später gezeichnete Knöpfe (z. B. im Kundenkonto); ?device=1 öffnet ihn direkt
  document.addEventListener("click", (e) => { const b = e.target.closest("[data-open-device-check]"); if (b && $("#device-modal")) { e.preventDefault(); openDeviceCheck(); } });
  if (new URLSearchParams(location.search).get("device") === "1" && $("#device-modal")) setTimeout(openDeviceCheck, 400);

  /* ================================================================
     BAUSTEINE
     ================================================================ */
  function searchForm(mod, placeholder, button) {
    return `
      <form class="search ${mod}" role="search" data-search autocomplete="off">
        <svg class="search__icon"><use href="#i-search"/></svg>
        <input type="text" class="search__input" placeholder="${esc(placeholder)}" aria-label="${esc(placeholder)}" />
        ${button ? `<button class="btn btn--green search__btn" type="submit">${esc(button)}</button>` : ""}
        <ul class="search__results" role="listbox" hidden></ul>
      </form>`;
  }

  function wireSearch(form) {
    const index = [
      ...ESIM.countries.map((c) => ({ ...c, kind: t("kindCountry") })),
      ...ESIM.regional.map((r) => ({ ...r, names: [norm(r.name)], kind: t("kindRegion", { n: coverText("region:" + r.id, r.countries) }) })),
    ];
    const input = $(".search__input", form), list = $(".search__results", form);
    let items = [], active = -1;
    // Treffer auch bei Eingabe in anderen Sprachen (z. B. „Turkey“, „Türkei“, „Türkiye“)
    const score = (it, nq) => {
      const n = norm(it.name);
      if (n.startsWith(nq)) return 4;
      if (n.split(" ").some((w) => w.startsWith(nq))) return 3;
      if ((it.names || []).some((a) => a.startsWith(nq) || a.split(" ").some((w) => w.startsWith(nq)))) return 2;
      // „U.S. Virgin Islands“ ~ „US Virgin Islands“, „St. Vincent & Grenadines“ ~ „St Vincent & the Grenadines“
      const words = nq.split(" ").filter(Boolean), flat = nq.replace(/ /g, "");
      if ([n, ...(it.names || [])].some((a) => a.replace(/ /g, "").startsWith(flat) || words.every((q) => a.split(" ").some((w) => w.startsWith(q))))) return 2;
      return n.includes(nq) ? 1 : 0;
    };
    const find = (q) => {
      const nq = norm(q);
      if (!nq) {
        let seen = [];
        try { seen = JSON.parse(localStorage.getItem("pp_recent") || "[]"); } catch (_) {}
        const rec = seen.map((id) => (id.startsWith("c:") ? ESIM.countries.find((c) => c.code === id.slice(2)) : ESIM.regional.find((r) => r.id === id.slice(2)))).filter(Boolean)
          .map((x) => ({ ...x, kind: t("recentSeen") }));
        const pop = popular().filter((c) => !rec.some((r) => r.code && r.code === c.code)).map((c) => ({ ...c, kind: t("popular") }));
        return [...rec, ...pop].slice(0, 6);
      }
      return index.map((it) => ({ it, s: score(it, nq) }))
        .filter((x) => x.s).sort((a, b) => b.s - a.s || a.it.name.localeCompare(b.it.name, LOCALE)).slice(0, 8).map((x) => x.it);
    };
    const mark = (name, q) => { const i = name.toLowerCase().indexOf(q.toLowerCase()); return !q || i < 0 ? esc(name) : esc(name.slice(0, i)) + "<mark>" + esc(name.slice(i, i + q.length)) + "</mark>" + esc(name.slice(i + q.length)); };
    const render = () => {
      const q = input.value.trim();
      items = find(q); active = -1;
      list.innerHTML = items.length ? items.map((it, i) => `
        <li role="option" data-i="${i}" aria-selected="false">
          <img class="r-thumb" src="${it.image ? img(it.image, 120, 90) : flag(it.code)}" alt="" loading="lazy">
          <span class="r-name">${mark(it.name, q)}<span class="r-type">${esc(it.kind)}</span></span>
          <span class="r-price">${P((it.code ? "country:" + it.code : "region:" + it.id), t("priceFrom"))}</span>
        </li>`).join("") : `<li class="r-empty">${esc(t("noResult", { q }))}</li>`;
      list.hidden = false;
    };
    const setActive = (i) => { const lis = $$("li[data-i]", list); if (!lis.length) return; active = (i + lis.length) % lis.length; lis.forEach((li, k) => li.setAttribute("aria-selected", k === active)); lis[active].scrollIntoView({ block: "nearest" }); };
    const choose = (it) => { list.hidden = true; input.value = it.name; openPlans(it); };
    input.addEventListener("focus", render);
    input.addEventListener("input", render);
    input.addEventListener("keydown", (e) => {
      if (e.key === "ArrowDown") { e.preventDefault(); setActive(active + 1); }
      else if (e.key === "ArrowUp") { e.preventDefault(); setActive(active - 1); }
      else if (e.key === "Escape") list.hidden = true;
    });
    list.addEventListener("mousedown", (e) => { const li = e.target.closest("li[data-i]"); if (li) { e.preventDefault(); choose(items[+li.dataset.i]); } });
    form.addEventListener("submit", (e) => { e.preventDefault(); if (!items.length) render(); const it = items[active >= 0 ? active : 0]; if (it && input.value.trim()) choose(it); else input.focus(); });
    document.addEventListener("click", (e) => { if (!form.contains(e.target)) list.hidden = true; });
  }

  function wireRail(rail, prev, next) {
    // Bei Rechts-nach-links (Arabisch) läuft der Slider andersherum; scrollLeft ist dann ≤ 0
    const dir = RTL ? -1 : 1;
    const step = () => (rail.firstElementChild?.offsetWidth || 260) * 2 + 28;
    const update = () => { if (!prev) return; const pos = Math.abs(rail.scrollLeft); prev.disabled = pos < 4; next.disabled = pos + rail.clientWidth >= rail.scrollWidth - 4; };
    prev?.addEventListener("click", () => rail.scrollBy({ left: -step() * dir }));
    next?.addEventListener("click", () => rail.scrollBy({ left: step() * dir }));
    rail.addEventListener("scroll", update, { passive: true });
    window.addEventListener("resize", update);
    update();
    // Mit der Maus ziehen (Desktop)
    let down = false, x0 = 0, l0 = 0, moved = false;
    rail.addEventListener("pointerdown", (e) => { if (e.pointerType !== "mouse") return; down = true; moved = false; x0 = e.clientX; l0 = rail.scrollLeft; });
    window.addEventListener("pointermove", (e) => {
      if (!down) return;
      const dx = e.clientX - x0;
      if (!moved && Math.abs(dx) > 5) { moved = true; rail.style.scrollSnapType = "none"; rail.style.scrollBehavior = "auto"; }
      if (moved) rail.scrollLeft = l0 - dx;
    });
    window.addEventListener("pointerup", () => { if (!down) return; down = false; rail.style.scrollSnapType = ""; rail.style.scrollBehavior = ""; });
    rail.addEventListener("click", (e) => { if (moved) { e.stopPropagation(); e.preventDefault(); moved = false; } }, true);
    rail.addEventListener("dragstart", (e) => e.preventDefault());
  }

  /* ---------- Paketauswahl ---------- */
  function openPlans(item) {
    if (!item) return;
    const KEY = item.code ? "country:" + item.code : item.id === "global" ? "global" : "region:" + item.id;
    // „Zuletzt angesehen“ (nur in diesem Browser, max. 4) – erscheint zuerst in der Suche
    try { const id = item.code ? "c:" + item.code : "r:" + item.id; localStorage.setItem("pp_recent", JSON.stringify([id, ...JSON.parse(localStorage.getItem("pp_recent") || "[]").filter((x) => x !== id)].slice(0, 4))); } catch (_) {}
    // Pakete und Preise ausschließlich aus der Preis-Schnittstelle
    // Datenpakete zuerst (nach Preis), dann Unlimited (nach Laufzeit); Reiter nur, wenn es beides gibt
    const all = plansOf(KEY);
    const plans = [
      ...all.filter((p) => !p.unlimited).sort((a, b) => a.gb - b.gb || a.days - b.days || a.price - b.price),
      ...all.filter((p) => p.unlimited).sort((a, b) => (a.daily || 0) - (b.daily || 0) || a.days - b.days || a.price - b.price),
    ];
    // Tagespässe: Auswahl „1 / 2 / 3 GB pro Tag“ im Reiter Unbegrenzt (Standard: 3 GB = wie Airalo, sonst das größte)
    const dailies = [...new Set(all.filter((p) => p.daily).map((p) => Number(p.daily)))].sort((a, b) => a - b);
    let dSel = dailies.includes(3) ? 3 : dailies[dailies.length - 1];
    // Freie Tageswahl (1–30) statt fester Zeilen: Preis über dailyQuote (gleiche Rechnung wie auf dem Server)
    const DQ = typeof window.dailyQuote === "function" ? window.dailyQuote : null;
    const DAY_CHIPS = [3, 5, 7, 10, 15, 30];
    const quoteOf = (g, d) => (DQ ? DQ(all, g, d) : all.find((p) => Number(p.daily) === g && p.days === d) || null);
    let dDays = 7;
    if (dailies.length && !quoteOf(dSel, dDays)) dDays = DAY_CHIPS.find((d) => quoteOf(dSel, d)) || 7;
    const dayPick = !!(dailies.length && DQ);
    // Transparenz: was nach dem Tagesvolumen passiert (Tempo aus der Anbieter-API)
    // Kurz und neutral unter der GB/Tag-Auswahl; ausführlich steht es oben unter „Netz & Drosselung“
    const dailyShort = (g) => { const sp = speedTxt(all.find((p) => Number(p.daily) === g && p.fup)?.fup); return sp ? t("sumUnl", { hs: String(g).replace(".", ","), fup: sp }) : t("detDataUnlPlain"); };
    const noPrefix = (x) => String(x).replace(/^[^:：]{1,28}\s?[:：]\s*/, "");
    const dailyNote = (g) => { const sp = speedTxt(all.find((p) => Number(p.daily) === g && p.fup)?.fup); const gb = String(g).replace(".", ","); return sp ? t("dailyNote", { gb, speed: sp }) : t("dailyNotePlain", { gb }); };
    const hasData = plans.some((p) => !p.unlimited), hasUnl = plans.some((p) => p.unlimited);
    const pre = Math.max(0, plans.findIndex((p) => p.popular));
    const bestVal = valuePlan(plans, plans[pre]);
    // Hinweis im Reiter Unbegrenzt: Datenpakete sind günstiger (beliebtes Datenpaket, sonst Preis-Leistung) – live aus unseren Preisen
    const tipPlan = hasData ? plans.find((p) => !p.unlimited && p.popular) || (bestVal && !bestVal.unlimited ? bestVal : null) : null;
    const modal = document.createElement("div");
    modal.className = "modal";
    modal.innerHTML = `
      <div class="modal__backdrop" data-close-modal></div>
      <div class="modal__panel modal__panel--plans" role="dialog" aria-modal="true" aria-label="${esc(t("plansAria", { name: item.name }))}">
        <button class="modal__close icon-btn" type="button" data-close-modal aria-label="${esc(t("close"))}">${icon("x")}</button>
        <div class="modal__hero">
          ${item.image ? `<img src="${img(item.image, 1000, 340)}" alt="">` : item.code ? `<img class="modal__hero-flag" src="img/flags/4x3/${esc(String(item.code).toLowerCase())}.svg" alt="">` : ""}
          <h3>${item.code ? `<img class="dest__flag" src="${flag(item.code)}" alt="">` : ""}${esc(item.name)}</h3>
        </div>
        <p class="modal__lead">${!item.code && coverText(KEY) ? esc(t("modalCountries", { n: coverText(KEY) })) : ""}${esc(t("modalLead"))}</p>
        ${plans.length ? `<details class="plan-info" data-pinfo hidden></details>
          ${hasData && hasUnl ? `<div class="plan-tabs" role="tablist">
            <button type="button" role="tab" class="plan-tab ${plans[pre].unlimited ? "" : "is-active"}" aria-selected="${!plans[pre].unlimited}" data-ptab="data">${esc(t("tabData"))}</button>
            <button type="button" role="tab" class="plan-tab ${plans[pre].unlimited ? "is-active" : ""}" aria-selected="${!!plans[pre].unlimited}" data-ptab="unl">${icon("wifi")} ${esc(t("tabUnlimited"))}</button>
          </div>` : ""}
          ${dailies.length > 1 ? `<div class="plan-daily" data-dailybar role="group" aria-label="${esc(t("perDayPick"))}" ${plans[pre].unlimited || !hasData ? "" : "hidden"}><span>${esc(t("perDayPick"))}</span>${dailies.map((g) => `<button type="button" class="${g === dSel ? "is-active" : ""}" data-daily="${g}">${esc(t("perDay", { gb: String(g).replace(".", ",") }))}</button>`).join("")}</div>` : ""}
          ${dailies.length ? `<p class="plan-dnote" data-dnote ${plans[pre].unlimited || !hasData ? "" : "hidden"}>${icon("info")} <span>${esc(dailyShort(dSel))}</span></p>` : ""}
          ${dayPick ? `<div class="plan-days" data-daypick ${plans[pre].unlimited || !hasData ? "" : "hidden"}>
            <span class="plan-days__l">${esc(t("dayPickLabel"))}</span>
            <div class="plan-days__chips">${DAY_CHIPS.map((d) => `<button type="button" data-dpick="${d}">${d}</button>`).join("")}</div>
            <div class="plan-days__step">
              <button type="button" data-dstep="-1" aria-label="${esc(t("dayMinus"))}">−</button>
              <output data-dval aria-live="polite"></output>
              <button type="button" data-dstep="1" aria-label="${esc(t("dayPlus"))}">+</button>
            </div>
            <div class="plan-days__sum" data-dsum></div>
          </div>` : ""}
          ${tipPlan && hasUnl ? `<p class="plan-hint plan-dtip" ${plans[pre].unlimited ? "" : "hidden"}><span>${esc(t("dailyTip", { vol: vol(tipPlan), days: tipPlan.days, price: eur(tipPlan.price) }))}</span> <button type="button" class="plan-dtip__go" data-ptab="data">${esc(t("dailyTipGo"))}</button></p>` : ""}
          <div class="plan-list" role="radiogroup" aria-label="${esc(t("dataVolume"))}">
          ${plans.map((p, i) => dayPick && p.daily ? "" : `
            <div class="plan-row" data-kind="${p.unlimited ? "unl" : "data"}" ${p.daily ? `data-dg="${p.daily}"` : ""} ${(hasData && hasUnl && !!p.unlimited !== !!plans[pre].unlimited) || (p.daily && dailies.length > 1 && Number(p.daily) !== dSel) ? "hidden" : ""}>
              <label class="plan ${i === pre ? "is-active" : ""} ${p.unlimited ? "plan--unl" : ""}">
                <input type="radio" name="plan" value="${i}" ${i === pre ? "checked" : ""}>
                ${p.daily && dailies.length > 1
                  ? `<span class="plan__gb">${esc(t("days", { n: p.days }))}</span><span class="plan__days">${esc(t("pricePerDay", { p: eur(Math.round((p.price / p.days) * 100) / 100) }))}${!item.code && p.countries ? ` · ${esc(t("countriesN", { n: p.countries }))}` : ""}</span>`
                  : `<span class="plan__gb">${esc(vol(p))}</span><span class="plan__days">${esc(t("days", { n: p.days }))}${!item.code && p.countries ? ` · ${esc(t("countriesN", { n: p.countries }))}` : ""}</span>`}
                ${p.popular ? `<span class="plan__pop">${esc(t("popular"))}</span>` : p === bestVal ? `<span class="plan__pop plan__pop--value">${esc(t("bestValue"))}</span>` : ""}
                <span class="plan__price">${eur(p.price)}</span>
                <button type="button" class="plan__info" data-info="${i}" aria-expanded="false" aria-controls="pd-${i}" aria-label="${esc(t("detToggle"))}" title="${esc(t("detToggle"))}">${icon("chev-r")}</button>
              </label>
              <div class="plan-det" id="pd-${i}" hidden></div>
            </div>`).join("")}
        </div>
        <div class="plan-foot">
          <button class="btn btn--dark plan-buy" type="button" style="width:100%">${BAG} ${esc(t("addToCart"))} · <span>${eur(plans[pre].price)}</span></button>
          <p class="plan-earn" data-earn hidden></p>
          <p class="plan-note">${icon("shield")} ${esc(t("moneyBack"))}</p>
        </div>`
        : `<div class="device-result__none">${esc(SITE.api?.modalUnavailableText || t("modalUnavailable"))}</div>`}
      </div>`;
    document.body.appendChild(modal);
    document.body.style.overflow = "hidden";
    const close = () => { modal.remove(); document.body.style.overflow = ""; document.removeEventListener("keydown", onKey); };
    const onKey = (e) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    modal.addEventListener("click", (e) => {
      if (e.target.closest("[data-close-modal]")) return close();
      const info = e.target.closest("[data-info]");
      if (info) { e.preventDefault(); e.stopPropagation(); toggleDetails(info); return; }
      const dp = e.target.closest("[data-dpick],[data-dstep]");
      if (dp && dayPick) {
        dDays = dp.dataset.dpick ? Number(dp.dataset.dpick) : Math.min(30, Math.max(1, dDays + Number(dp.dataset.dstep)));
        syncDays();
        return;
      }
      const dg = e.target.closest("[data-daily]");
      if (dg && dayPick) {
        if (dg.classList.contains("is-off")) return;
        dSel = Number(dg.dataset.daily);
        $$("[data-daily]", modal).forEach((b) => b.classList.toggle("is-active", b === dg));
        const dn = $("[data-dnote] span", modal); if (dn) dn.textContent = dailyShort(dSel); renderInfo("unl");
        syncDays();
        return;
      }
      if (dg) {
        dSel = Number(dg.dataset.daily);
        $$("[data-daily]", modal).forEach((b) => b.classList.toggle("is-active", b === dg));
        const dn = $("[data-dnote] span", modal); if (dn) dn.textContent = dailyShort(dSel); renderInfo("unl");
        const rows = $$(".plan-row[data-dg]", modal);
        rows.forEach((l) => (l.hidden = Number(l.dataset.dg) !== dSel));
        // gleiche Laufzeit wie vorher auswählen, sonst die erste
        const cur = plans[+($("input[name=plan]:checked", modal)?.value ?? -1)];
        const next = rows.find((l) => !l.hidden && plans[+$("input", l).value].days === cur?.days) || rows.find((l) => !l.hidden);
        if (next) { const inp = $("input", next); inp.checked = true; inp.dispatchEvent(new Event("change", { bubbles: true })); }
        return;
      }
      const tab = e.target.closest("[data-ptab]");
      if (!tab) return;
      // Reiter wechseln: passende Tarife zeigen und den ersten (bzw. beliebten) auswählen
      const kind = tab.dataset.ptab;
      $$(".plan-tab", modal).forEach((b) => { const on = b.dataset.ptab === kind; b.classList.toggle("is-active", on); b.setAttribute("aria-selected", on); });
      const rows = $$(".plan-row", modal);
      rows.forEach((l) => (l.hidden = l.dataset.kind !== kind || (!!l.dataset.dg && dailies.length > 1 && Number(l.dataset.dg) !== dSel)));
      const bar = $("[data-dailybar]", modal);
      if (bar) bar.hidden = kind !== "unl";
      const dnote = $("[data-dnote]", modal);
      if (dnote) dnote.hidden = kind !== "unl";
      const hint = $(".plan-hint", modal);
      if (hint) hint.hidden = kind !== "unl";
      const dpk = $("[data-daypick]", modal);
      if (dpk) dpk.hidden = kind !== "unl";
      unlTab = kind === "unl";
      renderInfo(kind);
      if (dayPick && unlTab) { syncDays(); return; }
      const first = rows.find((l) => !l.hidden && plans[+$("input", l).value].popular) || rows.find((l) => !l.hidden);
      if (first) { const inp = $("input", first); inp.checked = true; inp.dispatchEvent(new Event("change", { bubbles: true })); }
    });
    modal.addEventListener("change", (e) => {
      if (e.target.name !== "plan") return;
      $$(".plan", modal).forEach((l) => l.classList.toggle("is-active", l.contains(e.target)));
      const buy = $(".plan-buy", modal); if (buy) buy.disabled = false;
      $(".plan-buy span", modal).textContent = eur(plans[+e.target.value].price);
    });
    // Tages-Wähler: Tage, Stufen-Verfügbarkeit, Preis und Kaufknopf abgleichen
    let unlTab = !!(plans[pre]?.unlimited || !hasData);
    function syncDays() {
      const box = $("[data-daypick]", modal);
      if (!box) return;
      $$("[data-dpick]", box).forEach((b) => b.classList.toggle("is-active", Number(b.dataset.dpick) === dDays));
      $("[data-dstep='-1']", box).disabled = dDays <= 1;
      $("[data-dstep='1']", box).disabled = dDays >= 30;
      $("[data-dval]", box).textContent = t("days", { n: dDays });
      $$("[data-daily]", modal).forEach((b) => b.classList.toggle("is-off", !quoteOf(Number(b.dataset.daily), dDays)));
      const q = quoteOf(dSel, dDays);
      // Ergebnis als große, ausgewählte Karte (Stil wie bei großen Anbietern)
      $("[data-dsum]", box).innerHTML = q
        ? `<div class="unl-card__top"><b>${icon("wifi")} ${esc(t("tabUnlimited"))}</b><span class="unl-card__price">${eur(q.price)}</span></div>
           <p class="unl-card__note">${esc(dailyShort(dSel))}</p>
           <div class="unl-card__meta"><span>${esc(t("perDay", { gb: String(dSel).replace(".", ",") }))} · ${esc(t("days", { n: dDays }))}</span><span>${esc(t("pricePerDay", { p: eur(Math.round((q.price / dDays) * 100) / 100) }))}</span></div>`
        : `<span class="plan-days__na">${esc(t("dayNA"))}</span>`;
      const buy = $(".plan-buy", modal);
      if (unlTab && buy) { buy.disabled = !q; $("span", buy).textContent = q ? eur(q.price) : "–"; }
    }
    const curPlan = () => (dayPick && unlTab ? quoteOf(dSel, dDays) : plans[+($("input[name=plan]:checked", modal)?.value ?? pre)]);
    // Pasaport Para: „+ ca. X € zurück“ für den gewählten Tarif (Satz aus program_info, nichts fest im Code)
    const syncEarn = () => {
      const el = $("[data-earn]", modal); const p = curPlan();
      if (!el) return;
      if (!PROGRAM?.enabled || !p || !(PROGRAM.pct > 0)) { el.hidden = true; return; }
      el.innerHTML = `${icon("wallet")} ${esc(t("planEarn", { v: eur(Math.round(p.price * PROGRAM.pct) / 100, 1), pct: PROGRAM.pct }))}`;
      el.hidden = false;
    };
    modal.addEventListener("click", () => setTimeout(syncEarn, 0));
    modal.addEventListener("change", () => setTimeout(syncEarn, 0));
    if (PROGRAM) syncEarn(); else loadProgram().then(syncEarn);
    if (dayPick && unlTab) syncDays();
    // In den Warenkorb (Rabattcode und Kasse kommen dort)
    $(".plan-buy", modal)?.addEventListener("click", () => {
      const plan = curPlan();
      if (!plan) return;
      close();
      cartAdd({ item: KEY, plan: plan.id });
    });
    // Fokus auf den vorgewählten Tarif, ohne dass das Fenster nach unten springt – Land und Bild bleiben oben sichtbar
    const sel = $("input:checked", modal);
    sel?.focus({ preventScroll: true });
    $(".modal__panel", modal).scrollTop = 0;
    const pl = $(".plan-list", modal), row = sel?.closest(".plan-list > *");
    if (pl && row) { pl.scrollTop = 0; const r = row.getBoundingClientRect(), b = pl.getBoundingClientRect(); if (r.bottom > b.bottom) pl.scrollTop = r.bottom - b.bottom + 12; }

    /* ---- Tarif-Details (aus der Anbieter-API, pro Land einmal nachgeladen) ---- */
    const itemKey = KEY;
    const loadDetails = () => itemDetails(itemKey);
    const placeName = (code) => { const c = String(code).toUpperCase() === "UK" ? "GB" : String(code).toUpperCase(); try { return DN?.of(c) || c; } catch (_) { return c; } };
    const detailRows = (p, m) => {
      const rows = [];
      const add = (k, v) => v && rows.push(`<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`);
      if (p.unlimited) add(t("detData"), m?.hs && m?.fup ? t("detDataUnl", { hs: String(m.hs).replace(".", ","), fup: m.fup }) : t("detDataUnlPlain"));
      else { add(t("detData"), t("detDataStd", { gb: p.gb })); add(t("detAfter"), m?.fup ? m.fup : t(m?.top === false ? "detAfterStop" : "detAfterTopup")); }
      add(t("detValidity"), t("detValidityTxt", { n: p.days }));
      if (m) {
        if (m.net?.length) add(t("detNetwork"), m.net.map((n) => (n.t ? `${n.n} (${n.t})` : n.n)).join(", "));
        if (m.spd) add(t("detSpeed"), m.spd.split("/").join(" · "));
        if (m.act) add(t("detActivation"), t(m.act === "network" ? "detActNetwork" : "detActInstall"));
        if (m.win) add(t("detWindow"), t("detWindowTxt", { n: m.win }));
        if (m.ip) add(t("detIp"), t("detIpTxt", { list: m.ip.split(/[/,]/).filter(Boolean).map(placeName).join(", ") }));
        if (typeof m.top === "boolean") add(t("detTopup"), t(m.top ? "yes" : "no"));
        if (!m.voice) add(t("detType"), t("detTypeTxt"));
      }
      if (m?.loc?.length) rows.push(`<div class="plan-det__cov"><dt>${esc(t("detCountries", { n: m.loc.length }))}</dt><dd>${countryListHtml(m.loc, 6)}</dd></div>`);
      return `<dl class="plan-det__list">${rows.join("")}</dl>${m ? "" : `<p class="plan-det__none">${esc(t("detNone"))}</p>`}`;
    };
    // Einmal oben: Netzbetreiber, Technik und Geschwindigkeitsregel – passend zum gewählten Reiter
    const SPD = ["2G", "3G", "4G", "LTE", "5G"];
    const renderInfo = async (kind) => {
      const box = $("[data-pinfo]", modal);
      if (!box) return;
      const d = await loadDetails();
      const metas = plans.filter((p) => (kind === "unl") === !!p.unlimited).map((p) => d[p.id]).filter(Boolean);
      if (!metas.length) { box.hidden = true; return; }
      const nets = [...new Map(metas.flatMap((m) => m.net || []).map((n) => [n.n.toLowerCase(), n.n])).values()].slice(0, 5);
      const top = metas.flatMap((m) => (m.spd || "").split("/")).filter(Boolean).sort((a, b) => SPD.indexOf(a) - SPD.indexOf(b)).pop();
      const fupM = metas.find((m) => m.hs && m.fup);
      const rows = [];
      if (nets.length || top) rows.push(`<div><dt>${esc(t("detNetwork"))}</dt><dd>${esc([nets.join(" · "), top].filter(Boolean).join(" · "))}</dd></div>`);
      rows.push(`<div><dt>${esc(t("infoLimit"))}</dt><dd>${esc(kind === "unl"
        ? (dailies.length ? noPrefix(dailyNote(dSel)) : fupM ? t("sumUnl", { hs: String(fupM.hs).replace(".", ","), fup: fupM.fup }) : t("detDataUnlPlain"))
        : t(metas.some((m) => m.top === false) ? "infoNoLimitStop" : "infoNoLimit"))}</dd></div>`);
      if (!item.code) {
        const locs = metas.map((m) => (m.loc || []).join(",")).filter(Boolean);
        if (locs.length && new Set(locs).size === 1) rows.push(`<div class="plan-det__cov"><dt>${esc(t("detCountries", { n: metas.find((m) => m.loc)?.loc.length }))}</dt><dd>${countryListHtml(metas.find((m) => m.loc).loc, 8)}</dd></div>`);
        else if (locs.length) rows.push(`<div><dt>${esc(t("factCountries"))}</dt><dd>${esc(t("covVaries"))}</dd></div>`);
      }
      // Oben als aufklappbare Zeile: Netz + Drosselung, Pfeil öffnet die Details
      const peek = [nets[0] ? nets[0] + (nets.length > 1 ? ` +${nets.length - 1}` : "") : "", top].filter(Boolean).join(" · ");
      box.innerHTML = `<summary><span class="plan-info__t">${icon("wifi")} ${esc(t("detNetwork"))} & ${esc(t("infoLimit"))}</span><span class="plan-info__peek">${esc(peek)}</span>${icon("chev-r")}</summary><dl>${rows.join("")}</dl>`;
      box.hidden = false;
    };
    renderInfo(plans[pre]?.unlimited ? "unl" : "data");
    async function toggleDetails(btn) {
      const i = +btn.dataset.info, box = $("#pd-" + i, modal), open = btn.getAttribute("aria-expanded") === "true";
      btn.setAttribute("aria-expanded", String(!open));
      box.hidden = open;
      if (open || box.dataset.ready) return;
      box.innerHTML = `<p class="plan-det__none">${esc(t("detLoading"))}</p>`;
      const d = await loadDetails();
      box.innerHTML = detailRows(plans[i], d[plans[i].id] || null);
      box.dataset.ready = "1";
    }
  }

  /* ---------- Geräte-Check ---------- */
  function openDeviceCheck() {
    const m = $("#device-modal"), input = $("#device-input");
    m.hidden = false; document.body.style.overflow = "hidden";
    input.value = ""; $("#device-result").innerHTML = "";
    setTimeout(() => input.focus(), 50);
  }
  const closeDevice = () => { $("#device-modal").hidden = true; document.body.style.overflow = ""; };
  if ($("#device-input")?.type === "text") {
  $("#device-modal").addEventListener("click", (e) => { if (e.target.closest("[data-close-modal]")) closeDevice(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && $("#device-modal") && !$("#device-modal").hidden) closeDevice(); });
  $("#device-input").addEventListener("input", (e) => {
    const q = norm(e.target.value), out = $("#device-result");
    if (q.length < 2) { out.innerHTML = ""; return; }
    // Wortanfänge vergleichen ("s24" findet "Galaxy S24", "8" aber nicht "iPhone 18"); "iphone15pro" ohne Leerzeichen geht auch
    const terms = q.split(" "), flat = q.replace(/ /g, "");
    const score = (d) => {
      const n = norm(d), words = n.split(" "), f = n.replace(/ /g, "");
      if (n === q || f === flat) return 3;
      if (terms.every((t) => words.some((w) => w.startsWith(t)))) return 2;
      return flat.length >= 4 && /\d/.test(flat) && /[a-z]/.test(flat) && f.includes(flat) ? 1 : 0;
    };
    const hits = [...(AI.devices || []).map((d) => ({ d, ok: true })), ...(AI.devicesNo || []).map((d) => ({ d, ok: false }))]
      .map((h) => ({ ...h, s: score(h.d) })).filter((h) => h.s).sort((a, b) => b.s - a.s || a.d.length - b.d.length).slice(0, 12);
    out.innerHTML = hits.length
      ? `<ul class="device-result__list">${hits.map((h) => h.ok
          ? `<li>${icon("check")}<span>${t("deviceOk", { d: esc(h.d) })}</span></li>`
          : `<li class="is-no">${icon("x")}<span>${t("deviceNo", { d: esc(h.d) })}</span></li>`).join("")}</ul>${hits.some((h) => h.ok) ? `<p class="device-result__note">${t("deviceRegion")}</p>` : ""}`
      : `<div class="device-result__none">${t("deviceNone", { q: esc(e.target.value) })}</div>`;
  });
  }

  /* ---------- Assistent ---------- */
  function initAssistant(el) {
    const log = $("#assistant-log", el);
    const faqs = AI.faqs || [];

    const add = (html, who = "bot", P) => {
      const m = document.createElement("div"); m.className = `msg msg--${who}`; m.innerHTML = html;
      if (P && P.code !== LANG) { m.lang = P.code; m.dir = P.dir; } // Antwort in anderer Sprache als die Seite
      log.appendChild(m); log.scrollTop = log.scrollHeight; return m;
    };
    const typing = () => { const t = add(`<span class="typing"><span></span><span></span><span></span></span>`); t.style.padding = "0"; return t; };

    // Treffer-Suche: Stichwörter (auch mit Endungen/Tippfehlern), Fragetext voll, Antworttext halb.
    // Häufige Wörter („esim“, „lounge“) zählen weniger als seltene.
    const same = (a, b) => {
      if (a === b) return true;
      const m = Math.min(a.length, b.length);
      if (m < 4) return false;
      let i = 0; while (i < m && a[i] === b[i]) i++;
      return i === m || i >= Math.max(5, m - 2);
    };
    const makeRanker = (list, nrm) => {
      const idx = list.map((f) => {
        const kws = (f.keywords || []).map((k) => nrm(k)).filter(Boolean).map((k) => ({ k, w: k.split(" ") }));
        const qw = nrm(f.question).split(" ").filter(bigTok);
        const aw = [...new Set(nrm(String(f.answer || "").replace(/\]\([^)]*\)/g, " ")).split(" ").filter(bigTok))];
        return { f, kws, qw, aw, words: new Set([...kws.flatMap((x) => x.w), ...qw]) };
      });
      const df = new Map();
      idx.forEach((e) => e.words.forEach((w) => df.set(w, (df.get(w) || 0) + 1)));
      const common = (w) => (df.get(w) || 0) > Math.max(3, idx.length * 0.1);
      const weight = (w) => { const ds = w.filter((x) => x.length > 2).map((x) => df.get(x) || 1); const d = ds.length ? Math.max(1, Math.min(...ds)) : 1; return 1 / (1 + Math.log2(d) / 3); };
      return (text) => {
        const nq = nrm(text), q = " " + nq + " ";
        const toks = nq.split(" ").filter(Boolean);
        return idx.map(({ f, kws, qw, aw }) => {
          let s = 0; const used = new Set();
          // Jedes Suchwort zählt pro FAQ nur einmal – viele Varianten desselben Stichworts blähen sonst auf
          const hit = (w) => { const t = w.map((x) => toks.findIndex((y) => (x.length < 4 ? y === x : same(y, x)))); return t.every((i) => i >= 0) ? t : null; };
          // Erst exakte Treffer, dann ähnliche – sonst „verbraucht“ ein ähnliches Stichwort das Wort vor dem exakten
          const isExact = ({ k, w }) => q.includes(" " + k + " ") || (w.length > 1 && (q.includes(" " + k) || q.includes(k + " ")));
          [...kws.filter(isExact), ...kws.filter((x) => !isExact(x))].forEach(({ k, w }) => {
            const weak = w.length === 1 && common(k);
            const exact = isExact({ k, w });
            const t = exact || (!weak && w.some(bigTok)) ? hit(w) : null;
            if (!t && !exact) return;
            if (t && t.every((i) => used.has(i))) return;
            (t || []).forEach((i) => used.add(i));
            s += (exact ? (weak ? 1 : 2 + w.length) : 0.5 + w.length) * (weak ? 1 : weight(w));
          });
          toks.forEach((t) => { if (!bigTok(t) || common(t)) return; if (qw.some((w) => same(t, w))) s += 1; else if (aw.some((w) => same(t, w))) s += 0.5; });
          return { f, s };
        }).sort((a, b) => b.s - a.s);
      };
    };

    // Umgangssprache → einheitliche Begriffe (content/lina-synonyms.json), auf Frage UND FAQ-Texte angewendet
    const canonFor = (rules, nrm) => {
      const list = Object.entries(rules || {}).filter(([k]) => !k.startsWith("_"))
        .flatMap(([vars, canon]) => vars.split("|").map((v) => [nrm(v), nrm(canon)]))
        .filter(([v]) => v).sort((a, b) => b[0].length - a[0].length);
      return (s) => { let x = " " + nrm(s) + " "; for (const [v, c] of list) if (x.includes(" " + v + " ")) x = x.split(" " + v + " ").join(" " + c + " "); return x.trim().replace(/\s+/g, " "); };
    };
    // Ein Paket pro Sprache: Texte (fehlende aus der Standardsprache), Suche und Wortschatz zur Spracherkennung
    const SCRIPT = { ar: /[\u0600-\u06ff]/, ru: /[\u0400-\u04ff]/, ko: /[\uac00-\ud7af\u1100-\u11ff\u3130-\u318f]/, ja: /[\u3040-\u30ff\u4e00-\u9fff]/ };
    const scriptOf = (s) => Object.keys(SCRIPT).find((c) => SCRIPT[c].test(s)) || "latn";
    const PACKS = LANGS.languages.map((l) => {
      const own = (RAW_AI && RAW_AI[l.code]) || {};
      const data = l.code === LANG ? AI : merge(l.code === LANGS.default ? RAW_AI[LANGS.default] : merge(RAW_AI[LANGS.default], RAW_AI.en), own);
      const ui = l.code === LANG ? UI : merge(l.code === LANGS.default ? RAW_UI[LANGS.default] : merge(RAW_UI[LANGS.default], RAW_UI.en), RAW_UI[l.code]);
      const nrm = l.code === LANG ? norm : normFor(l.locale);
      const vocab = new Set(nrm([own.greeting, own.fallback, ...(own.suggestions || []), ...(own.faqs || []).flatMap((f) => [f.question, f.answer, ...(f.keywords || [])])].join(" ")).split(" ").filter((w) => w.length > 1));
      return { code: l.code, dir: l.dir || "ltr", script: SCRIPT[l.code] ? l.code : "latn", data, ui, norm: nrm, vocab,
        rank: makeRanker(data.faqs || [], canonFor(RAW_SYN[l.code], nrm)), byId: Object.fromEntries((data.faqs || []).map((f) => [f.id, f])) };
    });
    const HOME = PACKS.find((p) => p.code === LANG);
    const packOf = (code) => PACKS.find((p) => p.code === code) || HOME;
    const tx = (P, k, v) => (P.ui && P.ui[k] != null ? String(P.ui[k]).replace(/\{(\w+)\}/g, (m, x) => (v && x in v ? v[x] : m)) : t(k, v));
    // Sprache der Frage: Schrift (Arabisch/Kyrillisch), sonst Wörter, die nur in einer Sprache vorkommen.
    // Unklar → die Sprache, deren Antworten am besten passen; im Zweifel die Seitensprache.
    const detect = (text, cands) => {
      const sc = cands.map((x) => ({ x, s: 0 }));
      [...new Set(cands[0].p.norm(text).split(" ").filter((w) => w.length > 1))].forEach((tok) => { const inL = sc.filter((y) => y.x.p.vocab.has(tok)); inL.forEach((y) => (y.s += 1 / inL.length)); });
      sc.sort((a, b) => b.s - a.s);
      return sc.length === 1 || (sc[0].s >= 0.5 && sc[0].s - (sc[1] ? sc[1].s : 0) >= 0.5) ? sc[0].x : null;
    };
    const search = (text) => {
      const sc = scriptOf(text);
      let res = PACKS.filter((p) => p.script === sc).map((p) => ({ p, r: p.rank(text) }));
      if (!res.length) res = [{ p: HOME, r: HOME.rank(text) }];
      const det = detect(text, res);
      if (det) return det;
      const own = res.find((x) => x.p === HOME);
      const best = res.reduce((a, b) => (b.r[0].s > a.r[0].s ? b : a));
      return !own || best.r[0].s - own.r[0].s >= (own.r[0].s >= 3 ? 2 : 1) ? best : own;
    };
    // Land in der Frage erkennen – in jeder unterstützten Sprache („Mısır'da“, „in Ägypten“, „in Egypt“)
    const findCountry = (text) => { const q = " " + norm(text) + " "; return ESIM.countries.find((c) => (c.names || [norm(c.name)]).some((n) => n.length > 2 && q.includes(" " + n + " "))); };

    // „Mit einem Menschen sprechen“: kurzes Formular → Anfrage landet im Verwaltungspanel (Destek talepleri).
    // Ohne konfigurierte Adresse bleibt der E-Mail-Link als Ausweg.
    const contact = () => {
      const url = SITE.api?.questionsUrl;
      if (!url) return add(`${esc(AI.contactText)}<div class="msg__action"><a class="btn btn--dark btn--sm" href="mailto:${esc(AI.contactEmail)}">${icon("mail")} ${esc(t("writeEmail"))}</a></div>`);
      add(`${esc(AI.contactText)}
        <form class="handoff" data-handoff-form novalidate>
          <input name="name" placeholder="${esc(t("handoffName"))}" maxlength="120" autocomplete="name">
          <input name="email" type="email" placeholder="${esc(t("handoffEmail"))}" maxlength="254" autocomplete="email" required>
          <textarea name="message" rows="3" placeholder="${esc(t("handoffMsg"))}" maxlength="4000" required></textarea>
          <input name="website" tabindex="-1" autocomplete="off" class="handoff__hp" aria-hidden="true">
          <button class="btn btn--dark btn--sm" type="submit">${icon("send")} ${esc(t("handoffSend"))}</button>
        </form>`);
    };
    el.addEventListener("submit", async (e) => {
      const f = e.target.closest("[data-handoff-form]");
      if (!f) return;
      e.preventDefault();
      const d = Object.fromEntries(new FormData(f));
      if (!/^\S+@\S+\.\S+$/.test(d.email || "") || String(d.message || "").trim().length < 5) { toast(t("handoffErr")); return; }
      f.querySelector("button").disabled = true;
      try {
        const r = await fetch(SITE.api.questionsUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ kind: "support", ...d, page: `${location.pathname} · ${LANG}` }) });
        if (!r.ok) throw new Error(String(r.status));
        f.outerHTML = `<p class="handoff__ok">${esc(t("handoffSent"))}</p>`;
      } catch (_) { f.querySelector("button").disabled = false; toast(t("handoffErr")); }
    });

    // Lina mit KI (optional, SITE.api.linaUrl): formuliert aus den passendsten FAQs eine Antwort in der Sprache der Frage.
    // Nur wenn die Stichwortsuche nicht ganz sicher ist; ist die KI aus oder langsam, bleibt es bei der Stichwortsuche.
    let aiOff = !SITE.api?.linaUrl;
    const askAI = async (text, hit) => {
      if (aiOff) return null;
      const ctl = new AbortController(); const timer = setTimeout(() => ctl.abort(), 9000);
      try {
        const ids = hit.r.filter((r) => r.s > 0).slice(0, 6).map((r) => r.f.id);
        const r = await fetch(SITE.api.linaUrl, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: text, lang: hit.p.code, ids }), signal: ctl.signal });
        if (r.status === 503) { aiOff = true; return null; } // KI nicht eingerichtet → für diesen Besuch nicht mehr fragen
        if (!r.ok) return null;
        return await r.json();
      } catch (_) { return null; } finally { clearTimeout(timer); }
    };

    // 3 Vorschläge: zuerst die Treffer der Suche, aufgefüllt mit den meistgefragten Themen
    const POPULAR = (packOf("tr").data.faqs || []).slice().sort((a, b) => (b.views || 0) - (a.views || 0)).map((f) => f.id);
    function unsure(P, ranked, skip = "") {
      const pick = ranked.filter((r) => r.s > 0 && r.f.id !== skip).map((r) => r.f);
      for (const id of POPULAR) { if (pick.length >= 3) break; const f = P.byId[id]; if (f && f.id !== skip && !pick.some((x) => x.id === id)) pick.push(f); }
      const btns = pick.slice(0, 3).map((f) => `<button type="button" data-faq="${esc(f.id)}" data-lang="${esc(P.code)}">${esc(f.question)}</button>`).join("");
      return `${esc(tx(P, "didYouMean"))}<div class="msg__related">${btns}</div><p class="msg__else">${esc(tx(P, "rephraseHint"))}</p>`
        + `<div class="msg__action"><button class="btn btn--line btn--sm" type="button" data-rephrase>${icon("search")} ${esc(tx(P, "rephraseBtn"))}</button><button class="btn btn--dark btn--sm" type="button" data-handoff>${icon("chat")} ${esc(tx(P, "talkTeam"))}</button></div>`;
    }
    function respond(text, forced, forcedLang) {
      const dots = typing();
      const hit = forced ? { p: packOf(forcedLang), r: [{ f: forced, s: 99 }] } : search(text);
      const top = hit.r[0];
      const useAI = !forced && !aiOff && !(top && top.s >= 5) && !findCountry(text);
      const started = Date.now();
      (useAI ? askAI(text, hit) : Promise.resolve(null)).then((ai) => setTimeout(() => {
        dots.remove();
        const P = hit.p, ranked = hit.r;
        if (ai && ai.answer) {
          const PA = P; // Antwortsprache = Sprache der Frage
          const steps = ((PA.byId[ai.faq] || {}).next || []).map((id) => PA.byId[id]).filter(Boolean);
          const rel = [...steps, ...ranked.filter((r) => r.s >= 2).map((r) => r.f)].filter((f, i, a) => f.id !== ai.faq && a.findIndex((x) => x.id === f.id) === i).slice(0, 4);
          const btns = rel.map((f) => `<button type="button" data-faq="${esc(f.id)}" data-lang="${esc(PA.code)}">${esc(f.question)}</button>`).join("");
          add(md(String(ai.answer).replace(/</g, "‹"))
            + (btns && !ai.handoff ? `<div class="msg__related">${btns}</div>` : "")
            + (ai.handoff
              ? unsure(PA, ranked, ai.faq)
              : `<div class="msg__feedback">${esc(tx(PA, "helpful"))} <button type="button" data-fb="yes">${esc(tx(PA, "yes"))}</button><button type="button" data-fb="no">${esc(tx(PA, "no"))}</button></div>`), "bot", PA);
          track(ai.handoff ? "assistant_unanswered" : "assistant_answer", { faq_id: ai.faq || "", lang: PA.code, ai: 1, ...(ai.handoff ? { question: text } : {}) });
          return;
        }
        const best = ranked[0];
        const second = ranked[1] ? ranked[1].s : 0;
        // Sicher: Score ≥ 3 – oder ≥ 2 mit deutlichem Abstand zum Zweitplatzierten
        const sure = best && (best.s >= 3 || (best.s >= 2 && best.s - second >= 1.5));
        const btn = (f) => `<button type="button" data-faq="${esc(f.id)}" data-lang="${esc(P.code)}">${esc(f.question)}</button>`;
        const country = forced ? null : findCountry(text);
        if (country && (!best || best.s < 6)) {
          const cp = priceOf("country:" + country.code);
          add(`${tx(P, "countryAnswer", { country: esc(country.name), price: cp != null ? tx(P, "countryPrice", { p: eur(cp) }) : "" })}<div class="msg__action"><button class="btn btn--green btn--sm" type="button" data-plans="${esc(country.code)}">${esc(tx(P, "plansFor", { country: country.name }))}</button></div>`, "bot", P);
        } else if (sure) {
          // Erst die hinterlegten nächsten Schritte (z. B. Roaming → Datenleitung → Netzwahl), dann ähnliche Fragen
          const steps = (best.f.next || []).map((id) => P.byId[id]).filter(Boolean);
          const related = [...steps, ...ranked.slice(1, 4).filter((r) => r.s >= 2).map((r) => r.f)].filter((f, i, a) => f.id !== best.f.id && a.findIndex((x) => x.id === f.id) === i).slice(0, 5);
          add(md(best.f.answer)
            + (related.length ? `<div class="msg__related">${related.map((f) => btn(f)).join("")}</div>` : "")
            + `<div class="msg__feedback">${esc(tx(P, "helpful"))} <button type="button" data-fb="yes">${esc(tx(P, "yes"))}</button><button type="button" data-fb="no">${esc(tx(P, "no"))}</button></div>`, "bot", P);
          track("assistant_answer", { faq_id: best.f.id, lang: P.code });
        } else {
          // Keine sichere Antwort: genau 3 Vorschläge („Meintest du …?“) + Bitte, die Frage genauer zu stellen
          add(unsure(P, ranked), "bot", P);
          track("assistant_unanswered", { question: text, lang: P.code });
        }
      }, Math.max(0, 450 + Math.random() * 450 - (Date.now() - started))));
    }
    const ask = (text, forced, lang) => { add(esc(text), "user"); respond(text, forced, lang); };

    el.addEventListener("click", (e) => {
      // Frage aus der Leiste: Chat in den Blick holen, dann fragen
      const fromBand = e.target.closest(".qband");
      if (fromBand && e.target.closest("[data-faq], [data-suggest]")) $(".assistant", el).scrollIntoView({ behavior: "smooth", block: "center" });
      const f = e.target.closest("[data-faq]"); if (f) { const P = packOf(f.dataset.lang); const it = P.byId[f.dataset.faq]; if (it) setTimeout(() => ask(it.question, it, P.code), fromBand ? 350 : 0); return; }
      const p = e.target.closest("[data-plans]"); if (p) { openPlans(ESIM.countries.find((c) => c.code === p.dataset.plans)); return; }
      const s = e.target.closest("[data-suggest]"); if (s) { const q = s.dataset.suggest || s.textContent.trim(); setTimeout(() => ask(q), fromBand ? 350 : 0); return; }
      const fb = e.target.closest("[data-fb]");
      if (fb) { fb.parentElement.innerHTML = fb.dataset.fb === "yes" ? esc(t("thanksFeedback")) : `${esc(t("pity"))} <button type="button" data-rephrase>${esc(t("rephraseBtn"))}</button> <button type="button" data-handoff>${esc(t("talkTeam"))}</button>`; return; }
      if (e.target.closest("[data-rephrase]")) { const i = $("#assistant-input", el); if (i) { i.focus(); i.placeholder = t("rephraseHint"); } return; }
      if (e.target.closest("[data-handoff]")) { add(esc(t("talkTeam")), "user"); setTimeout(contact, 350); return; }
      const b = e.target.closest("[data-action]");
      if (b) {
        if (b.dataset.action === "device-check") return openDeviceCheck();
        if (/\.html|^https?:|^\//.test(b.dataset.action)) { location.href = b.dataset.action; return; }
        const it = HOME.byId[b.dataset.action];
        $(".assistant", el).scrollIntoView({ behavior: "smooth", block: "center" });
        if (it) setTimeout(() => ask(it.question, it), 350);
      }
    });
    $("#assistant-form", el).addEventListener("submit", (e) => { e.preventDefault(); const i = $("#assistant-input", el); const v = i.value.trim(); if (!v) return; i.value = ""; ask(v); });
    add(esc(AI.greeting));
    // Frage aus einem Link (z. B. Kundenkonto): index.html?faq=<id>#assistant
    { const fid = !el.classList?.contains("lina-chat") && new URLSearchParams(location.search).get("faq"); const it = fid && HOME.byId[fid];
      if (it) setTimeout(() => { $(".assistant", el).scrollIntoView({ block: "center" }); ask(it.question, it); }, 700); }

    /* FAQ – automatisch nach Häufigkeit sortiert */
    const api = { ask, faq: (id) => { const it = HOME.byId[id]; if (it) ask(it.question, it); return !!it; } };
    if (!$("#faq-filters", el)) return api; // Chat ohne FAQ-Liste (z. B. Fenster im Kundenkonto)
    const CATS = [["all", t("catAll")], ["esim", t("catEsim")], ["probleme", t("catTrouble")], ["lounge", t("catLounge")], ["fasttrack", t("catFasttrack")], ["zahlung", t("catPayment")], ["allgemein", t("catGeneral")]]
      .filter(([id]) => id === "all" || faqs.some((f) => f.category === id));
    const sorted = [...faqs].sort((a, b) => (b.views || 0) - (a.views || 0));
    const hot = new Set(sorted.slice(0, 3).map((f) => f.id));
    const FIRST = 4, STEP = 8;
    let cat = "all", shown = FIRST;
    const filters = $("#faq-filters", el), list = $("#faq-list", el);
    filters.innerHTML = CATS.map(([id, label], i) => `<button type="button" role="tab" data-cat="${id}" class="${i ? "" : "is-active"}" aria-selected="${!i}">${esc(label)}</button>`).join("");
    filters.addEventListener("click", (e) => {
      const b = e.target.closest("[data-cat]"); if (!b) return;
      cat = b.dataset.cat; shown = FIRST;
      $$("button", filters).forEach((x) => { x.classList.toggle("is-active", x === b); x.setAttribute("aria-selected", x === b); });
      renderFaq();
    });
    function renderFaq() {
      const items = sorted.filter((f) => cat === "all" || f.category === cat);
      const limit = Math.min(shown, items.length), rest = items.length - limit;
      list.innerHTML = items.slice(0, limit).map((f) => `
        <div class="faq__item">
          <button class="faq__q" type="button" aria-expanded="false" aria-controls="faq-${esc(f.id)}"><span>${esc(f.question)}${hot.has(f.id) ? `<span class="faq__hot">${esc(t("hot"))}</span>` : ""}</span>${icon("plus")}</button>
          <div class="faq__a" id="faq-${esc(f.id)}"><div><div>${md(f.answer)}</div></div></div>
        </div>`).join("") + (rest > 0 || limit > FIRST ? `<div class="faq__more">${rest > 0 ? `<button class="btn btn--line" type="button" data-more>${esc(t("moreFaq", { n: rest }))}</button>` : ""}${limit > FIRST ? `<button class="faq__less" type="button" data-less>${esc(t("lessFaq"))}</button>` : ""}</div>` : "");
    }
    list.addEventListener("click", (e) => {
      if (e.target.closest("[data-more]")) { const n = shown; shown += STEP; renderFaq(); $$(".faq__q", list)[n]?.focus({ preventScroll: true }); return; }
      if (e.target.closest("[data-less]")) { shown = FIRST; renderFaq(); $("#faq", el).scrollIntoView({ behavior: "smooth", block: "start" }); return; }
      const q = e.target.closest(".faq__q"); if (!q) return;
      const open = q.getAttribute("aria-expanded") !== "true";
      q.setAttribute("aria-expanded", open); q.nextElementSibling.classList.toggle("is-open", open);
    });
    renderFaq();
    return api;
  }

  /* ---------- Startbild der App ausblenden (mind. 2,2 s sichtbar: Logo, Schreibmaschine, Wellen) ---------- */
  (() => {
    const sp = document.getElementById("splash");
    if (!sp || !document.documentElement.classList.contains("show-splash")) { sp?.remove(); return; }
    const out = () => { sp.classList.add("is-out"); setTimeout(() => { sp.remove(); document.documentElement.classList.remove("show-splash"); }, 520); };
    setTimeout(out, Math.max(0, 2200 - performance.now()));
    sp.addEventListener("click", out, { once: true }); // Tippen überspringt
  })();

  /* ---------- Besucherstatistik (ohne Cookies, Panel → Ziyaretçiler) ----------
     Seitenaufruf + alle 30 s „online“ (nur sichtbarer Tab). Keine Kennung im Browser, keine Cookies;
     die Funktion „stats“ bildet einen täglich wechselnden Hash. Lokale Entwicklung und ?nostats=1 senden nichts. */
  (() => {
    try {
      const base = SITE.api?.pricesUrl; if (!base || /^(localhost|127\.)/.test(location.hostname)) return;
      if (new URLSearchParams(location.search).has("nostats")) localStorage.setItem("pp_nostats", "1");
      if (localStorage.getItem("pp_nostats")) return; // eigene Besuche ausschließen
      const url = base.replace(/\/prices$/, "/stats");
      const appMode = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true;
      const dev = matchMedia("(max-width: 640px)").matches ? "m" : matchMedia("(max-width: 1024px)").matches ? "t" : "d";
      const iosDesk = /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1; // iPad meldet sich als Mac
      let tz = ""; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ""; } catch (_) {}
      let ref = ""; try { ref = document.referrer ? new URL(document.referrer).hostname : ""; } catch (_) {}
      const path = location.pathname.replace(/\/index\.html$/, "/") + (PAGE === "blog" && POST_ID ? `/${POST_ID}` : "");
      const send = (k) => {
        const body = JSON.stringify({ k, p: path, r: k === "pv" ? ref : "", l: LANG, d: dev, a: appMode, z: tz, o: iosDesk ? "ios" : "" });
        if (!(navigator.sendBeacon && navigator.sendBeacon(url, new Blob([body], { type: "text/plain" })))) fetch(url, { method: "POST", body, keepalive: true, headers: { "Content-Type": "text/plain" } }).catch(() => {});
      };
      send("pv");
      setInterval(() => { if (!document.hidden) send("ping"); }, 30e3);
      document.addEventListener("visibilitychange", () => { if (!document.hidden) send("ping"); });
    } catch (_) {}
  })();

  /* ---------- App-Leiste unten (nur installierte Web-App, Vorbild Instagram) ----------
     Nur im Standalone-Modus (vom Home-Bildschirm gestartet); Vorschau im Browser mit ?app=1.
     Start · Suche · Warenkorb · Lina · Konto. Ersetzt in der App den Lina-Kreis und den Warenkorb oben. */
  (() => {
    let preview = false;
    try { preview = new URLSearchParams(location.search).get("app") === "1" || sessionStorage.getItem("pp_app_preview") === "1"; if (preview) sessionStorage.setItem("pp_app_preview", "1"); } catch (_) {}
    const app = matchMedia("(display-mode: standalone)").matches || navigator.standalone === true || preview;
    if (!app || PAGE === "partner") return;
    document.documentElement.classList.add("is-app");
    const svg = (d) => `<svg viewBox="0 0 24 24" aria-hidden="true">${d}</svg>`;
    const I = {
      home: svg('<path d="M3.5 10.2 12 3.5l8.5 6.7V20a1 1 0 0 1-1 1h-5v-6.5h-5V21h-5a1 1 0 0 1-1-1z"/>'),
      search: svg('<circle cx="10.8" cy="10.8" r="6.8"/><path d="m16 16 4.5 4.5"/>'),
      cart: svg('<path d="M5 8h14l-1.2 11.2a2 2 0 0 1-2 1.8H8.2a2 2 0 0 1-2-1.8z"/><path d="M9 8V6.5a3 3 0 0 1 6 0V8"/>'),
      lina: svg('<path d="M20.5 12a8.5 8.5 0 0 1-12.6 7.4L3.5 20.5l1.1-4.2A8.5 8.5 0 1 1 20.5 12z"/>'),
      user: svg('<circle cx="12" cy="8.5" r="4"/><path d="M4 20.5c1.2-3.6 4.3-5.5 8-5.5s6.8 1.9 8 5.5"/>'),
    };
    const home = PAGE === "home" ? "" : "index.html";
    const bar = document.createElement("nav");
    bar.className = "appbar";
    bar.setAttribute("aria-label", "App");
    bar.innerHTML = `
      <a class="appbar__i ${PAGE === "home" ? "is-on" : ""}" href="${home || "#top"}" data-tab="home" aria-label="${esc(t("home"))}">${I.home}</a>
      <button class="appbar__i" type="button" data-tab="search" aria-label="${esc(t("tabSearch"))}">${I.search}</button>
      <button class="appbar__i" type="button" data-tab="cart" data-cart-open aria-label="${esc(t("cartTitle"))}">${I.cart}<b class="appbar__n" hidden>0</b></button>
      <button class="appbar__i" type="button" data-tab="lina" aria-label="${esc(t("linaBubble"))}">${I.lina}</button>
      <a class="appbar__i ${PAGE === "account" ? "is-on" : ""}" href="account.html" data-tab="user" aria-label="${esc(t("myAccount"))}">${I.user}</a>`;
    document.body.appendChild(bar);
    const findPackage = () => {
      const input = $(".hero .search__input") || $(".search__input");
      if (!input) return false;
      input.closest("form").scrollIntoView({ behavior: "smooth", block: "center" });
      setTimeout(() => input.focus({ preventScroll: true }), 450);
      return true;
    };
    bar.addEventListener("click", (e) => {
      const b = e.target.closest("[data-tab]"); if (!b) return;
      const tab = b.dataset.tab;
      if (tab === "home" && PAGE === "home") { e.preventDefault(); scrollTo({ top: 0, behavior: "smooth" }); }
      if (tab === "search") { if (!findPackage()) location.href = "index.html?find=1"; }
      if (tab === "lina") window.PP_LINA?.toggle();
    });
    // Warenkorb-Zahl spiegeln, aktiven Reiter je nach offenem Fenster
    const sync = () => {
      const n = $(".cart-btn__n"), nb = $(".appbar__n", bar);
      if (n && nb) { if (nb.textContent !== n.textContent) nb.textContent = n.textContent; if (nb.hidden !== n.hidden) nb.hidden = n.hidden; }
      const cartOn = !!document.querySelector(".cart.is-open"), linaOn = !!document.querySelector(".lina-chat:not([hidden])");
      bar.querySelectorAll("[data-tab]").forEach((x) => {
        const k = x.dataset.tab;
        x.classList.toggle("is-on", cartOn ? k === "cart" : linaOn ? k === "lina" : (k === "home" && PAGE === "home") || (k === "user" && PAGE === "account"));
      });
      bar.classList.toggle("is-hidden", !!document.querySelector(".modal:not([hidden]), .nav.is-open"));
    };
    // nur Klassen/hidden beobachten (keine Endlosschleife durch eigene Änderungen) + die Warenkorb-Zahl oben
    let q = 0; const later = () => { if (!q) q = requestAnimationFrame(() => { q = 0; sync(); }); };
    new MutationObserver(later).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class", "hidden"] });
    const cn = $(".cart-btn__n"); if (cn) new MutationObserver(later).observe(cn, { childList: true, characterData: true, subtree: true });
    sync();
    if (PAGE === "home" && new URLSearchParams(location.search).get("find") === "1") {
      history.replaceState(null, "", location.pathname);
      const tryFind = (k = 0) => { if (!findPackage() && k < 20) setTimeout(() => tryFind(k + 1), 250); };
      tryFind();
    }
  })();

  /* ---------- Lina als Chat-Fenster in der Ecke (Konto + Startseite): window.PP_LINA.open(faqId?) ---------- */
  let linaChat = null;
  window.PP_LINA = {
    open(faqId) {
      if (!linaChat) {
        const m = document.createElement("div");
        m.className = "lina-chat"; m.hidden = true;
        m.innerHTML = `
          <div class="lina-chat__panel" role="dialog" aria-label="${esc(PERSONA.name)}">
            <div class="assistant">
              <div class="assistant__head lina-chat__top">
                <img class="lina-chat__wave" src="img/lina-wave.webp" alt="" width="900" height="861" decoding="async">
                <span class="lina-chat__av"><img src="img/lina-avatar.webp" alt="" width="52" height="52"><i></i></span>
                <div class="lina-chat__who"><b>${esc(PERSONA.name)}</b><small><span class="dot"></span> ${esc(t("linaOnline"))}</small></div>
                <button class="icon-btn lina-chat__x" type="button" data-lina-close aria-label="${esc(t("close"))}">${icon("x")}</button>
              </div>
              <div class="assistant__log" id="assistant-log" aria-live="polite"></div>
              <div class="lina-chat__quick" data-quick>
                <p>${esc(t("linaQuick"))}</p>
                <div>${["which-package", "esim-not-working", "when-activate", "how-to-buy"].map((id) => (AI.faqs || []).find((f) => f.id === id)).filter(Boolean).map((f) => `<button type="button" data-quick-faq="${esc(f.id)}">${esc(f.question)}</button>`).join("")}</div>
              </div>
              <form class="assistant__form" id="assistant-form" autocomplete="off">
                <input type="text" id="assistant-input" placeholder="${esc(t("askPlaceholder"))}" aria-label="${esc(t("askLabel"))}" />
                <button type="submit" class="assistant__send" aria-label="${esc(t("send"))}">${icon("send")}</button>
              </form>
            </div>
          </div>`;
        document.body.appendChild(m);
        const close = () => { m.hidden = true; document.body.classList.remove("lina-open"); };
        m.addEventListener("click", (e) => {
          if (e.target.closest("[data-lina-close]")) return close();
          const q = e.target.closest("[data-quick-faq]");
          if (q) { $("[data-quick]", m)?.remove(); linaChat.api.faq(q.dataset.quickFaq); }
        });
        // Schnellfragen verschwinden, sobald selbst gefragt wird
        m.addEventListener("submit", () => $("[data-quick]", m)?.remove(), true);
        document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !m.hidden) close(); });
        linaChat = { m, close, api: initAssistant(m) };
      }
      linaChat.m.hidden = false; document.body.classList.add("lina-open");
      if (faqId) { $("[data-quick]", linaChat.m)?.remove(); setTimeout(() => linaChat.api.faq(faqId), 250); }
      else if (matchMedia("(min-width: 761px)").matches) setTimeout(() => $("#assistant-input", linaChat.m)?.focus(), 250);
    },
    toggle() { if (linaChat && !linaChat.m.hidden) linaChat.close(); else this.open(); },
  };

  /* Analytics-Haken (GA4, Plausible …): unbeantwortete Fragen zeigen, was im Assistenten noch fehlt */
  function track(event, data) {
    window.dataLayer?.push({ event, ...data });
    if (event === "assistant_unanswered") {
      try { const k = "pp_unanswered"; const a = JSON.parse(localStorage.getItem(k) || "[]"); a.push({ ...data, at: Date.now() }); localStorage.setItem(k, JSON.stringify(a.slice(-100))); } catch (_) {}
      // An Supabase melden, damit das Team daraus neue FAQ-Einträge macht
      const url = SITE.api?.questionsUrl;
      if (url) fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ question: data.question, page: `${location.pathname} · ${LANG}` }), keepalive: true }).catch(() => {});
    }
  }

  // Sprung zu einem Anker nach dem Aufbau (z. B. /#faq)
  if (location.hash) document.querySelector(location.hash)?.scrollIntoView();
})();
