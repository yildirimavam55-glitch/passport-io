/* Tagespass-Preis für frei gewählte Tage – gleiche Funktion wie js/daily-quote.js (Seite). Server rechnet damit bei der Bestellung nach. */
// deno-lint-ignore-file
// ==== dailyQuote – Beginn (identisch in js/daily-quote.js und supabase/functions/_shared/daily-quote.js) ====
// Tagespass mit frei gewählter Tageszahl (1–30): Preis aus den Ankern der Preisregel (3/5/7/10/15/30 Tage).
// Zwischen zwei Ankern linear, darunter/darüber anteilig nach Tagespreis; auf ,99 aufgerundet.
// Regeln: nie unter dem kleinsten Paketpreis (≥ Mindestpreis), 1/2 GB/Tag ≥ 1 € über jedem Datenpaket mit ≤ gleich viel
// Gesamtvolumen, und nie gleich teuer oder teurer als eine höhere GB/Tag-Stufe derselben Laufzeit (sonst nicht verfügbar).
// Einkauf + Marge steigen linear mit den Tagen – liegen beide Anker darüber, liegt auch der Zwischenwert darüber.
function dailyQuote(plans, daily, days, _noCross) {
  daily = Number(daily); days = Math.round(Number(days));
  if (!Array.isArray(plans) || !(days >= 1 && days <= 30)) return null;
  const anchors = plans.filter((p) => p && p.unlimited && Number(p.daily) === daily && /^ead:/.test(String(p.id))).sort((a, b) => a.days - b.days);
  if (!anchors.length) return null;
  const r2 = (n) => Math.round(n * 100) / 100;
  const ceil99 = (n) => { const c = Math.ceil(n - 1e-9) - 0.01; return r2(c >= n - 1e-9 ? c : c + 1); };
  const exact = anchors.find((a) => a.days === days);
  let price;
  if (exact) price = Number(exact.price);
  else {
    const lo = [...anchors].reverse().find((a) => a.days < days), hi = anchors.find((a) => a.days > days);
    if (lo && hi) price = Math.min(Number(hi.price), ceil99(lo.price + ((hi.price - lo.price) * (days - lo.days)) / (hi.days - lo.days)));
    else { const a = lo || hi; price = ceil99((a.price / a.days) * days); }
    const floor = Math.min(...plans.filter((p) => p && Number(p.price) > 0).map((p) => Number(p.price)));
    if (price < floor) price = floor;
    if (daily < 3) {
      const m = Math.max(0, ...plans.filter((p) => p && !p.unlimited && Number(p.gb) > 0 && Number(p.gb) <= daily * days).map((p) => Number(p.price)));
      if (m && price < m + 1) price = ceil99(m + 1);
    }
    // nie teurer als die nächstlängere Laufzeit (Staffel)
    const nextA = anchors.find((a) => a.days > days);
    if (nextA && price > Number(nextA.price)) price = Number(nextA.price);
  }
  if (!_noCross) {
    const higher = [...new Set(plans.filter((p) => p && p.unlimited && Number(p.daily) > daily).map((p) => Number(p.daily)))];
    for (const h of higher) { const q = dailyQuote(plans, h, days, true); if (q && q.price <= price) return null; }
  }
  const base = exact || anchors[0];
  const pkg = String(base.id).split(":")[1];
  return Object.assign({}, base, { id: exact ? exact.id : "ead:" + pkg + ":" + days, days, price: r2(price), popular: false });
}
// ==== dailyQuote – Ende ====
export { dailyQuote };
