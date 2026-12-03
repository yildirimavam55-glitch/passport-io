/* ==========================================================================
   eSIM-Anbieter-Adapter – zwei Anbieter
   --------------------------------------------------------------------------
   • eSIM Access  → Tarife mit festem Datenvolumen   (https://docs.esimaccess.com)
   • eSIM Go      → Unlimited-Tarife                 (https://docs.esim-go.com/api/v2_5)

   Secrets in Supabase (Edge Functions → Secrets) – nie im Browser, nie im Repository:
     ESIMACCESS_ACCESS_CODE   AccessCode aus console.esimaccess.com → Developer
     ESIMGO_API_KEY           API-Schlüssel aus sso.esim-go.com → Account Settings → API Details
     ESIMGO_CURRENCY          Währung eures eSIM-Go-Kontos (Standard USD)
   Ist keiner gesetzt, laufen Testdaten. Tarif-IDs tragen den Anbieter vorne: "ea:<packageCode>" / "eg:<bundle>".
   ========================================================================== */
// deno-lint-ignore-file no-explicit-any
import { env } from "./http.ts";

/** Tarif-Details aus der Anbieter-API (öffentlich unbedenklich, ohne Einkaufspreis) */
export type PlanMeta = {
  spd?: string;                                   // Netzgeschwindigkeit, z. B. "4G/5G"
  loc?: string[];                                 // Regionen/Global: abgedeckte Länder (ISO-2, groß), genau laut Anbieter
  net?: { n: string; t?: string }[];              // Netzbetreiber (Name, Technik)
  fup?: string | null;                            // Drosselung nach Verbrauch (Fair-Use), z. B. "384 Kbps"
  hs?: number | null;                             // Hochgeschwindigkeits-Volumen in GB (bei Unlimited: pro Tag, falls bekannt)
  hsDay?: boolean;                                // hs gilt pro Tag
  act?: "install" | "network" | null;             // Laufzeit startet bei Installation oder erster Verbindung im Zielland
  win?: number | null;                            // Tage, in denen aktiviert werden muss
  top?: boolean;                                  // aufladbar
  ip?: string | null;                             // Internet-Ausgang (Land), z. B. "HK"
  sms?: boolean; voice?: boolean;                 // nur Daten oder auch SMS/Telefonie
  desc?: string;                                  // Beschreibung des Anbieters
  tier?: string;                                  // Unlimited-Stufe (lite / essential / plus)
};
export type CatalogPlan = { id: string; gb: number; days: number; price: number; unlimited?: boolean; daily?: number; name?: string; countries?: number; popular?: boolean; meta?: PlanMeta };
export type MultiInfo = { n: number; locs: string[]; region: string | null; plans: number; daily: number };
export type Catalog = { countries: Record<string, { plans: CatalogPlan[] }>; regions: Record<string, { plans: CatalogPlan[] }>; global: { plans: CatalogPlan[] }; multi?: Record<string, MultiInfo> };
export type Provisioned = {
  iccid: string | null; lpa: string | null; smdp_address: string | null; activation_code: string | null;
  data_total_mb: number | null; validity_days: number; provider_ref: string; provider: string; test: boolean; unlimited: boolean; status: string;
};
export type Refresh = Record<string, unknown>;

const EA = "https://api.esimaccess.com/api/v1/open";
const EG = "https://api.esim-go.com/v2.5";
const MB = 1024 * 1024, GB = 1024 * MB;
export const accessOn = () => Boolean(env("ESIMACCESS_ACCESS_CODE"));
export const goOn = () => Boolean(env("ESIMGO_API_KEY"));
export const providerConfigured = () => accessOn() || goOn();
export const goCurrency = () => (env("ESIMGO_CURRENCY") || "USD").toUpperCase();

/* ---------- HTTP ---------- */
async function ea(path: string, body: unknown = {}) {
  const r = await fetch(EA + path, {
    method: "POST", body: JSON.stringify(body), signal: AbortSignal.timeout(25_000),
    headers: { "RT-AccessCode": env("ESIMACCESS_ACCESS_CODE").trim(), "Content-Type": "application/json" },
  });
  const j = await r.json().catch(() => null);
  if (!r.ok || !j?.success) { const e: any = new Error(`eSIM Access ${path}: ${j?.errorCode ?? r.status} ${j?.errorMsg ?? ""}`); e.code = j?.errorCode; throw e; }
  return j.obj;
}
async function eg(path: string, init: RequestInit = {}) {
  const r = await fetch(EG + path, {
    ...init, signal: AbortSignal.timeout(25_000),
    headers: { "X-API-Key": env("ESIMGO_API_KEY").trim(), "Content-Type": "application/json", Accept: "application/json" },
  });
  if (!r.ok) throw new Error(`eSIM Go ${path}: HTTP ${r.status} ${(await r.text()).slice(0, 200)}`);
  return r.json();
}

/* ---------- Region aus dem Tarifnamen (unsere Regionen: eu, asia, na, me, latam, af, carib, gcc, cn, sea, balkans, jpkr, oce, ukie, cas, global) ---------- */
const REGION_WORDS: [RegExp, string][] = [
  [/global|world|worldwide/i, "global"],
  // Kleine Regionen zuerst (12/2026) – sonst landen sie in „Asien“/„Naher Osten“ und werden dort verdrängt
  [/balkan/i, "balkans"], [/\bGCC\b/i, "gcc"], [/^China \(mainland/i, "cn"], [/^Asia \(7 areas\)|^Singapore & Malaysia/i, "sea"],
  [/^Japan & South Korea/i, "jpkr"], [/oceania|australia & new zealand/i, "oce"], [/ireland & uk/i, "ukie"], [/central asia/i, "cas"],
  [/middle east|mena|gulf/i, "me"], [/europe|\beu\b|euro/i, "eu"],
  [/north america|usa? ?(&|and|\+) ?canada/i, "na"], [/latin|south america|central america|cenam|americas/i, "latam"],
  // Karibik-Pakete: eigene Region (Länderliste kommt je Paket aus der API – enthält auch einige Länder Südamerikas)
  [/caribbean/i, "carib"],
  [/africa/i, "af"], [/asia|apac/i, "asia"],
];
const ISO2 = /^[a-z]{2}$/i;
const regionOf = (text: string) => REGION_WORDS.find(([re]) => re.test(text))?.[1] ?? null;

/** Tempo nach dem Tagesvolumen in kbit/s („512 Kbps“, „1 Mbps“, „1Mbps“) – 0 = unbekannt */
export const fupKbps = (f?: string | null) => { const m = String(f ?? "").match(/([0-9]+(?:[.][0-9]+)?)[ ]*(k|m)/i); return m ? Number(m[1]) * (m[2].toLowerCase() === "m" ? 1000 : 1) : 0; };

function add(cat: Catalog, kind: "country" | "region" | "global", key: string, plan: CatalogPlan) {
  const list = kind === "global" ? cat.global.plans : kind === "region" ? (cat.regions[key] ??= { plans: [] }).plans : (cat.countries[key] ??= { plans: [] }).plans;
  // Pro Volumen/Laufzeit nur EIN Tarif: Länder → günstigster, Regionen/Global → meiste Länder (dann günstigster)
  const same = list.findIndex((p) => p.gb === plan.gb && p.days === plan.days && !!p.unlimited === !!plan.unlimited && (p.daily ?? 0) === (plan.daily ?? 0));
  if (same < 0) return list.push(plan);
  const old = list[same];
  // Tagespässe: bei bis zu 10 % Preisunterschied die Variante mit dem schnelleren Tempo nach dem Tagesvolumen
  if (plan.daily && old.daily && (kind === "country" || (plan.countries ?? 0) === (old.countries ?? 0))) {
    const sp = (x: CatalogPlan) => fupKbps(x.meta?.fup);
    const lo = Math.min(plan.price, old.price), faster = sp(plan) !== sp(old) ? (sp(plan) > sp(old) ? plan : old) : (plan.price < old.price ? plan : old);
    const pick = faster.price <= lo * 1.1 ? faster : (plan.price < old.price ? plan : old);
    if (pick === plan) list[same] = plan;
    return;
  }
  const better = kind === "country" ? plan.price < old.price : (plan.countries ?? 0) > (old.countries ?? 0) || ((plan.countries ?? 0) === (old.countries ?? 0) && plan.price < old.price);
  if (better) list[same] = plan;
}

/** Einkaufspreise beider Anbieter; toEur rechnet Anbieterwährung → EUR (null = kein Kurs → Tarif fällt weg). */
/** Tagespässe: angebotene Volumen pro Tag (wie Airalo „Unbegrenzt“ = 3 GB/Tag) und Laufzeiten (Tage × Tagespreis) */
export const DAILY_GB = [1, 2, 3];
export const DAILY_DAYS = [3, 5, 7, 10, 15, 30];

/** eSIM Access: Datenpakete (dataType 1) + Tagespässe „Day Pass“ (dataType 2, Preis pro Tag, Kauf mit periodNum).
 *  Unlimited kommt seit 11/2026 nur noch aus den Tagespässen (eSIM Go ist aus dem Shop genommen). */
export async function esimAccessCatalog(toEur: (n: number, cur: string) => number | null): Promise<Catalog | null> {
  if (!accessOn()) return null;
  const base = { locationCode: "", type: "BASE", packageCode: "", iccid: "" };
  // Laut eSIM Access kommen Tagespässe mit dataType=2 – beide Listen holen und zusammenführen
  const [obj, daily] = await Promise.all([ea("/package/list", base), ea("/package/list", { ...base, dataType: 2 }).catch(() => null)]);
  const all = new Map<string, any>();
  for (const p of [...(obj?.packageList ?? []), ...(daily?.packageList ?? [])] as any[]) if (p?.packageCode && !all.has(p.packageCode)) all.set(p.packageCode, p);
  const cat: Catalog = { countries: {}, regions: {}, global: { plans: [] } };
  for (const p of all.values()) {
    const isDaily = Number(p.dataType) === 2;
    if (p.dataType != null && Number(p.dataType) !== 1 && !isDaily) continue;
    if ((p.durationUnit ?? "DAY") !== "DAY") continue;
    const gb = Math.round((Number(p.volume) / GB) * 100) / 100, days = Number(p.duration);
    const cost = toEur(Number(p.price) / 10000, p.currencyCode || "USD");   // price = USD × 10 000
    if (!cost || !(days > 0)) continue;
    // Datenpakete: 999 GB u. Ä. sind verkappte Unlimited-Tarife → weglassen
    if (!isDaily && (!(gb >= 1) || gb > 200)) continue;
    // Tagespässe: nur 1/2/3 GB pro Tag
    if (isDaily && !DAILY_GB.includes(gb)) continue;
    const locs = String(p.location ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    const ops = (p.locationNetworkList ?? []).flatMap((l: any) => (l.operatorList ?? []).map((o: any) => ({ n: String(o.operatorName ?? "").trim(), t: o.networkType ? String(o.networkType) : undefined }))).filter((o: any) => o.n);
    const meta: PlanMeta = {
      spd: p.speed ? String(p.speed) : undefined,
      net: locs.length === 1 ? [...new Map(ops.map((o: any) => [o.n, o])).values()].slice(0, 8) as any : undefined,
      fup: p.fupPolicy ? String(p.fupPolicy) : null,
      act: Number(p.activeType) === 2 ? "network" : Number(p.activeType) === 1 ? "install" : null,
      win: Number(p.unusedValidTime) || null,
      top: Number(p.supportTopUpType) >= 2,
      ip: p.ipExport ? String(p.ipExport).toUpperCase() : null,
      sms: Number(p.smsStatus) > 0, voice: false,
      loc: locs.length > 1 ? [...new Set(locs.map((x) => x.toUpperCase()).filter((x) => ISO2.test(x)))].sort() : undefined,
      ...(isDaily ? { hs: gb, hsDay: true } : {}),
    };
    // Tagespass → je Laufzeit ein Tarif (Tagespreis × Tage); ID ead:<Paket>:<Tage>
    const perDay = cost / Math.max(1, days);
    const plans: CatalogPlan[] = isDaily
      ? DAILY_DAYS.map((d) => ({ id: `ead:${p.packageCode}:${d}`, gb: 0, days: d, daily: gb, unlimited: true, price: Math.round(perDay * d * 100) / 100, meta }))
      : [{ id: `ea:${p.packageCode}`, gb, days, price: Math.round(cost * 100) / 100, meta }];
    // Übersicht aller Mehr-Länder-Pakete des Anbieters (Name ohne Volumen/Laufzeit) – zeigt, welche Regionen es gibt
    if (locs.length > 1) {
      const group = String(p.name ?? "").replace(/[0-9]+(?:[.][0-9]+)?[ ]*(?:GB|MB)(?:[/][ ]*Day)?/gi, "").replace(/[0-9]+[ ]*Days?/gi, "").replace(/[ ]{2,}/g, " ").trim() || "?";
      const m = ((cat.multi ??= {})[group] ??= { n: 0, locs: [], region: regionOf(`${p.name} ${p.description ?? ""}`), plans: 0, daily: 0 });
      const iso = [...new Set(locs.map((x) => x.toUpperCase()).filter((x) => ISO2.test(x)))].sort();
      if (iso.length > m.n) { m.n = iso.length; m.locs = iso; }
      if (isDaily) m.daily++; else m.plans++;
    }
    for (const plan of plans) {
      if (locs.length === 1 && ISO2.test(locs[0])) add(cat, "country", locs[0].toLowerCase(), plan);
      else {
        const reg = regionOf(`${p.name} ${p.description ?? ""}`);
        if (reg) add(cat, reg === "global" ? "global" : "region", reg, { ...plan, name: p.name, countries: locs.length });
      }
    }
  }
  return cat;
}

/** Unlimited-Stufe von eSIM Go (Secret ESIMGO_UNLIMITED_TIER = lite | essential | plus, Standard essential)
 *  lite = 1 GB/Tag, danach 512 kbit/s · essential = 1 GB/Tag, danach 1,28 Mbit/s · plus = 2 GB/Tag, danach 2 Mbit/s */
const TIER_PREFIX: Record<string, string> = { lite: "esim_UL_", essential: "esim_ULE_", plus: "esim_ULP_" };
export const goTier = () => { const t = (env("ESIMGO_UNLIMITED_TIER") || "essential").toLowerCase().trim(); return TIER_PREFIX[t] ? t : "essential"; };
const tierOf = (name: string) => /^esim_ULP_/i.test(name) ? "plus" : /^esim_ULE_/i.test(name) ? "essential" : /^esim_UL_/i.test(name) ? "lite" : null;
export async function esimGoCatalog(toEur: (n: number, cur: string) => number | null, tierSel?: string): Promise<Catalog | null> {
  if (!goOn()) return null;
  const cat: Catalog = { countries: {}, regions: {}, global: { plans: [] } };
  const cur = goCurrency();
  // tierSel "*" = alle Stufen getrennt einlesen (nur für den Unlimited-Vergleich im Panel)
  const wantTier = tierSel ?? goTier();
  const multi: Record<string, Catalog> = {};
  // Netzbetreiber stehen bei eSIM Go in countryNetworks: [{ country: { iso }, networks: [...] }]
  // Ländernamen aus Netznamen entfernen („O2 Germany“ → „O2“) und Dubletten zusammenfassen (beste Technik behalten)
  const netsOf = (b: any) => {
    const out = new Map<string, { n: string; t?: string }>();
    for (const cn of b.countryNetworks ?? []) {
      const land = String(cn.country?.name ?? "").trim();
      for (const n of cn.networks ?? []) {
        let name = String(n.brandName || n.name || "").trim();
        if (land && name.toLowerCase().endsWith(" " + land.toLowerCase())) name = name.slice(0, -land.length - 1).trim();
        if (!name) continue;
        const t = (n.speeds ?? []).join("/") || undefined, key = name.toLowerCase(), old = out.get(key);
        if (!old || (t && (!old.t || t.length > old.t.length))) out.set(key, { n: name, t });
      }
    }
    return [...out.values()];
  };
  for (let page = 1; page <= 40; page++) {
    const raw = await eg(`/catalogue?page=${page}&perPage=200`);
    const list: any[] = Array.isArray(raw) ? raw : raw?.bundles ?? [];
    for (const b of list) {
      if (!b.unlimited) continue;                                             // eSIM Go liefert bei uns nur Unlimited
      const tier = tierOf(String(b.name ?? ""));
      if (tier && wantTier !== "*" && tier !== wantTier) continue;           // nur die gewählte Unlimited-Stufe
      const into = wantTier === "*" ? (multi[tier ?? "other"] ??= { countries: {}, regions: {}, global: { plans: [] } }) : cat;
      const days = Number(b.duration), cost = toEur(Number(b.price), cur);
      if (!(days > 0) || !cost) continue;
      const isos = (b.countries ?? []).map((c: any) => String(c.iso ?? c.country?.iso ?? "").toLowerCase()).filter(Boolean);
      // Regionen führt eSIM Go oft als ein „Land“ (z. B. "Europe+"); die echten Länder stehen dann in roamingEnabled
      const roam = (b.roamingEnabled ?? []).map((r: any) => String(typeof r === "string" ? r : r?.iso ?? r?.country?.iso ?? "").toLowerCase()).filter((x: string) => ISO2.test(x));
      const realIsos = isos.filter((x: string) => ISO2.test(x));
      // nur wenn kein echtes Land angegeben ist – Länderpakete mit Roaming-Nachbarn bleiben Länderpakete
      const cover = realIsos.length > 1 ? realIsos : realIsos.length === 0 && roam.length > 1 ? roam : [];
      const al = (b.allowances ?? []) as any[];
      const data = al.find((a) => a.type === "DATA");
      const nets = netsOf(b);
      const text = `${b.description ?? ""} ${data?.description ?? ""}`;
      // Fair-Use steht im Allowance-Code, z. B. "ESIM_UL_7D_ALL_U1000MB512KBPS" = 1000 MB pro Tag in voller
      // Geschwindigkeit, danach 512 kbit/s (Unlimited-Tarife von eSIM Go setzen das Volumen täglich zurück)
      const code = text.match(/U([0-9]+(?:[.][0-9]+)?)(MB|GB)([0-9]+(?:[.][0-9]+)?)(KBPS|MBPS)/i);
      const hsm = code ? null : text.match(/([0-9]+(?:[.][0-9]+)?)[ ]*GB[ ]*(?:[/]|per|a)[ ]*day/i);
      const fupm = code ? null : text.match(/([0-9]+(?:[.][0-9]+)?)[ ]*(kbps|mbps)/i);
      const hsGb = code ? Math.round((Number(code[1]) / (code[2].toUpperCase() === "MB" ? 1000 : 1)) * 100) / 100 : hsm ? Number(hsm[1]) : null;
      // Geschwindigkeit lesbar: ab 1000 kbit/s in Mbit/s (1280 kbit/s → 1,28 Mbit/s; 2048 → 2 Mbit/s)
      const speedTxt = (v: string, unit: string) => {
        const kbps = Number(v) * (/^m/i.test(unit) ? 1000 : 1);
        if (kbps < 1000) return `${kbps} kbit/s`;
        const mb = kbps % 1024 === 0 ? kbps / 1024 : kbps / 1000;
        return `${String(Math.round(mb * 100) / 100).replace(".", ",")} Mbit/s`;
      };
      const fupTxt = code ? speedTxt(code[3], code[4]) : fupm ? speedTxt(fupm[1], fupm[2]) : null;
      // Fehlt der Code, gelten die festen Werte der Stufe (eSIM Go: lite 1 GB/512 kbit/s, essential 1 GB/1,28 Mbit/s, plus 2 GB/2 Mbit/s)
      const TIER_FUP: Record<string, [number, string]> = { lite: [1, "512 kbit/s"], essential: [1, "1,28 Mbit/s"], plus: [2, "2 Mbit/s"] };
      const tf = tier ? TIER_FUP[tier] : undefined;
      const meta: PlanMeta = {
        spd: (b.speed ?? []).join("/") || undefined,
        net: isos.length === 1 && ISO2.test(isos[0]) && !cover.length ? [...new Map(nets.map((o: any) => [o.n, o])).values()].slice(0, 8) as any : undefined,
        fup: fupTxt ?? tf?.[1] ?? null,
        hs: hsGb ?? tf?.[0] ?? null, hsDay: !!(code || hsm || tf), tier: tier ?? undefined,
        act: b.autostart ? "network" : "install",
        top: true, ip: null,
        sms: al.some((a) => a.type === "SMS"), voice: al.some((a) => a.type === "VOICE"),
        desc: [b.description, data?.description].filter(Boolean).join(" · ").slice(0, 300),
        loc: cover.length ? [...new Set(cover.map((x: string) => x.toUpperCase()))].sort() as string[] : undefined,
      };
      const plan: CatalogPlan = { id: `eg:${b.name}`, gb: 0, days, price: Math.round(cost * 100) / 100, unlimited: true, meta };
      // Ein Land nur bei echtem 2-Buchstaben-Code – eSIM Go führt Regionen teils als „Land“ (z. B. "Europe+", "Middle East")
      if (isos.length === 1 && ISO2.test(isos[0]) && !cover.length) add(into, "country", isos[0], plan);
      else {
        const reg = regionOf(`${b.description ?? ""} ${b.name ?? ""} ${isos.join(" ")} ${(b.countries ?? [])[0]?.region ?? ""}`);
        const n = cover.length || (b.roamingEnabled ?? []).length || undefined;
        if (reg) add(into, reg === "global" ? "global" : "region", reg, { ...plan, name: b.description, countries: n });
      }
    }
    const pages = Number(raw?.pageCount ?? 0);
    if (!list.length || (pages && page >= pages) || (!pages && list.length < 200)) break;
  }
  return wantTier === "*" ? (multi as any) : cat;
}

/** Alle Unlimited-Stufen von eSIM Go getrennt (lite / essential / plus) – nur für den Vergleich im Panel */
export const esimGoAllTiers = (toEur: (n: number, cur: string) => number | null) => esimGoCatalog(toEur, "*") as unknown as Promise<Record<string, Catalog> | null>;

/** eSIM Access „Day Pass“ (dataType 2): festes Volumen pro Tag, danach gedrosselt; Preis = Tagespreis × Tage.
 *  Nur für den Unlimited-Vergleich im Panel – im Shop werden sie (noch) nicht verkauft. */
export type DailyPass = { code: string; name: string; key: string; gbDay: number; costDay: number; fup: string | null; speed?: string; countries: number };
export async function esimAccessDaily(toEur: (n: number, cur: string) => number | null): Promise<DailyPass[] | null> {
  if (!accessOn()) return null;
  const base = { locationCode: "", type: "BASE", packageCode: "", iccid: "" };
  // Laut eSIM Access werden Tagespässe mit dataType=2 abgefragt; zur Sicherheit auch die normale Liste prüfen
  const lists = await Promise.all([ea("/package/list", { ...base, dataType: 2 }).catch(() => null), ea("/package/list", base).catch(() => null)]);
  const seen = new Set<string>(), out: DailyPass[] = [];
  for (const p of lists.flatMap((o: any) => (o?.packageList ?? []) as any[])) {
    if (Number(p.dataType) !== 2 || seen.has(p.packageCode)) continue;
    seen.add(p.packageCode);
    const dur = Math.max(1, Number(p.duration) || 1);
    const cost = toEur(Number(p.price) / 10000, p.currencyCode || "USD");   // price = USD × 10 000
    const gbDay = Math.round((Number(p.volume) / GB) * 100) / 100;
    if (!cost || !(gbDay > 0)) continue;
    const locs = String(p.location ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    let key: string | null = null;
    if (locs.length === 1 && ISO2.test(locs[0])) key = `country:${locs[0].toLowerCase()}`;
    else { const reg = regionOf(`${p.name} ${p.description ?? ""}`); if (reg) key = reg === "global" ? "global" : `region:${reg}`; }
    if (!key) continue;
    out.push({ code: String(p.packageCode), name: String(p.name ?? ""), key, gbDay, costDay: Math.round((cost / dur) * 10000) / 10000, fup: p.fupPolicy ? String(p.fupPolicy) : null, speed: p.speed ? String(p.speed) : undefined, countries: locs.length });
  }
  return out;
}

/** Zwei Kataloge zusammenführen und je Land einen „beliebten“ Tarif markieren (5 GB / 30 Tage, sonst Mitte) */
export function mergeCatalogs(...cats: (Catalog | null)[]): Catalog {
  const out: Catalog = { countries: {}, regions: {}, global: { plans: [] } };
  for (const c of cats) {
    if (!c) continue;
    for (const [k, v] of Object.entries(c.countries)) (out.countries[k] ??= { plans: [] }).plans.push(...v.plans);
    for (const [k, v] of Object.entries(c.regions)) (out.regions[k] ??= { plans: [] }).plans.push(...v.plans);
    out.global.plans.push(...c.global.plans);
    if (c.multi) out.multi = { ...(out.multi ?? {}), ...c.multi };
  }
  const mark = (plans: CatalogPlan[]) => {
    plans.sort((a, b) => Number(!!a.unlimited) - Number(!!b.unlimited) || a.gb - b.gb || a.days - b.days);
    const data = plans.filter((p) => !p.unlimited);
    const pick = data.find((p) => p.gb === 5 && p.days === 30) ?? data[Math.floor(data.length / 2)];
    if (pick) pick.popular = true;
  };
  Object.values(out.countries).forEach((c) => mark(c.plans));
  Object.values(out.regions).forEach((c) => mark(c.plans));
  return out;
}

/* ---------- Bestellung ---------- */
const parseLpa = (ac: string) => { const [, smdp, code] = String(ac || "").split("$"); return { smdp: smdp ?? null, code: code ?? null }; };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function testEsim(plan: { gb: number; days: number; unlimited?: boolean }): Provisioned {
  // Test-eSIM: nur zum Ausprobieren des Kundenbereichs. Funktioniert NICHT auf einem echten Telefon.
  const code = crypto.randomUUID().replace(/-/g, "").slice(0, 20).toUpperCase();
  return {
    iccid: "TEST" + Date.now(), smdp_address: "test.smdp.invalid", activation_code: code, lpa: `LPA:1$test.smdp.invalid$${code}`,
    data_total_mb: plan.unlimited ? null : Math.round(plan.gb * 1024), validity_days: plan.days, provider_ref: "test-" + code,
    provider: "test", test: true, unlimited: !!plan.unlimited, status: "ready",
  };
}

/** eSIM Access: Profil aus der Abfrage in unser Format */
function eaProfile(e: any): Partial<Provisioned> & Refresh {
  const { smdp, code } = parseLpa(e.ac);
  return {
    iccid: e.iccid || null, lpa: e.ac || null, smdp_address: smdp, activation_code: code,
    data_total_mb: e.totalVolume ? Math.round(Number(e.totalVolume) / MB) : null, provider_ref: `ea:${e.esimTranNo}`,
  };
}

/**
 * Bestellt eine eSIM. ref = unsere Bestell-ID (eSIM Access erkennt doppelte Anfragen daran).
 * test = true → nie eine echte eSIM (Testmodus ohne Zahlung).
 */
export async function provision(plan: { id: string; gb: number; days: number; unlimited?: boolean }, opts: { ref: string; test?: boolean }): Promise<Provisioned> {
  const [prov, ...rest] = String(plan.id).split(":");
  const code = rest.join(":");
  if (opts.test || !providerConfigured() || !code) {
    if (env("ALLOW_TEST_ORDERS") !== "true") throw new Error("Kein eSIM-Anbieter angebunden.");
    return testEsim(plan);
  }
  if (prov === "ea" || prov === "ead") {
    if (!accessOn()) throw new Error("ESIMACCESS_ACCESS_CODE fehlt");
    // Tagespass: ead:<Paket>:<Tage> → Paket mit periodNum = Tage bestellen
    const [pkg, period] = prov === "ead" ? [code.split(":")[0], Number(code.split(":")[1]) || plan.days] : [code, 0];
    const info: Record<string, unknown> = { packageCode: pkg, count: 1 };
    if (prov === "ead") info.periodNum = period;
    const o = await ea("/esim/order", { transactionId: opts.ref, packageInfoList: [info] });
    const isUnl = prov === "ead";
    // Profile werden asynchron erzeugt (bis ca. 30 s) – kurz warten, sonst später nachladen
    for (let i = 0; i < 12; i++) {
      await sleep(i === 0 ? 2000 : 3500);
      try {
        const q = await ea("/esim/query", { orderNo: o.orderNo, iccid: "", pager: { pageNum: 1, pageSize: 5 } });
        const e = q?.esimList?.[0];
        if (e?.ac) return { ...eaProfile(e), validity_days: plan.days, provider: "esimaccess", test: false, unlimited: isUnl, status: "ready" } as Provisioned;
      } catch (err: any) { if (err.code !== "200010") throw err; }
    }
    return { iccid: null, lpa: null, smdp_address: null, activation_code: null, data_total_mb: isUnl ? null : Math.round(plan.gb * 1024), validity_days: plan.days,
      provider_ref: `ea-order:${o.orderNo}`, provider: "esimaccess", test: false, unlimited: isUnl, status: "processing" };
  }
  if (prov === "eg") {
    if (!goOn()) throw new Error("ESIMGO_API_KEY fehlt");
    const o = await eg("/orders", { method: "POST", body: JSON.stringify({ type: "transaction", assign: true, order: [{ type: "bundle", quantity: 1, item: code, allowReassign: false }] }) });
    let e = o?.order?.[0]?.esims?.[0];
    if (!e?.matchingId && o?.orderReference) {
      const a = await eg(`/esims/assignments?reference=${encodeURIComponent(o.orderReference)}`);
      e = Array.isArray(a) ? a[0] : a;
    }
    if (!e?.iccid) throw new Error(`eSIM Go: keine eSIM in der Antwort (Bestellung ${o?.orderReference ?? "?"})`);
    return {
      iccid: e.iccid, smdp_address: e.smdpAddress ?? null, activation_code: e.matchingId ?? null,
      lpa: e.smdpAddress && e.matchingId ? `LPA:1$${e.smdpAddress}$${e.matchingId}` : null,
      data_total_mb: null, validity_days: plan.days, provider_ref: `eg:${e.iccid}:${code}`, provider: "esimgo", test: false, unlimited: true, status: "ready",
    };
  }
  throw new Error(`Unbekannter Anbieter in Tarif-ID: ${plan.id}`);
}

/* ---------- Verbrauch & Status ---------- */
const eaStatus = (e: any) => {
  if (["CANCEL", "REVOKED"].includes(e.esimStatus) || e.smdpStatus === "DELETED") return "cancelled";
  if (e.esimStatus === "USED_UP") return "depleted";
  if (e.esimStatus === "USED_EXPIRED" || e.esimStatus === "UNUSED_EXPIRED") return "expired";
  if (Number(e.orderUsage) > 0 || e.esimStatus === "IN_USE") return "active";
  if (["ENABLED", "DISABLED"].includes(e.smdpStatus)) return "installed";
  return "ready";
};
const egStatus: Record<string, string> = { processing: "ready", queued: "ready", active: "active", depleted: "depleted", expired: "expired", lapsed: "expired", revoked: "cancelled" };

/** Neuer Stand einer eSIM beim Anbieter (Felder für die Tabelle esims) – null = nichts Neues */
export async function refresh(providerRef: string): Promise<Refresh | null> {
  if (!providerRef || providerRef.startsWith("test-")) return null;
  const [prov, a, ...b] = providerRef.split(":");
  if ((prov === "ea" || prov === "ea-order") && accessOn()) {
    const q = await ea("/esim/query", prov === "ea" ? { esimTranNo: a, iccid: "", pager: { pageNum: 1, pageSize: 5 } } : { orderNo: a, iccid: "", pager: { pageNum: 1, pageSize: 5 } })
      .catch((err: any) => { if (err.code === "200010") return null; throw err; });
    const e = q?.esimList?.[0];
    if (!e) return null;
    return {
      ...(prov === "ea-order" || e.ac ? eaProfile(e) : {}),
      data_used_mb: Math.round(Number(e.orderUsage || 0) / MB), status: eaStatus(e),
      // Gesamtvolumen (wächst mit jedem Nachladen)
      ...(Number(e.totalVolume) > 0 && Number(e.totalVolume) < 900 * GB ? { data_total_mb: Math.round(Number(e.totalVolume) / MB) } : {}),
      activated_at: e.activateTime ?? null, expires_at: e.expiredTime ?? null,
    };
  }
  if (prov === "eg" && goOn()) {
    const r = await eg(`/esims/${encodeURIComponent(a)}/bundles/${encodeURIComponent(b.join(":"))}`);
    const x = r?.assignments?.[0];
    if (!x) return null;
    const used = x.unlimited ? 0 : Math.max(0, Math.round((Number(x.initialQuantity || 0) - Number(x.remainingQuantity || 0)) / MB));
    return { data_used_mb: used, status: egStatus[String(x.bundleState).toLowerCase()] ?? "ready", activated_at: x.startTime ?? null, expires_at: x.endTime ?? null };
  }
  return null;
}
/** Abwärtskompatibel */
export const usage = refresh;

/* ---------- Nachladen (Top-up) bei eSIM Access ----------
   Paketliste mit type "TOPUP" + ICCID (Codes mit Präfix TOPUP_), dann /esim/topup mit ICCID + Paketcode.
   Nur Datenpakete (Volumen in GB, Laufzeit in Tagen). */
export type TopupPack = { code: string; gb: number; days: number; costEur: number; name: string };
export async function topupPackages(iccid: string, toEur: (n: number, cur: string) => number | null): Promise<TopupPack[]> {
  if (!accessOn() || !iccid) return [];
  const obj = await ea("/package/list", { locationCode: "", type: "TOPUP", packageCode: "", iccid });
  const out: TopupPack[] = [];
  for (const p of (obj?.packageList ?? []) as any[]) {
    if (!p?.packageCode || (p.dataType != null && Number(p.dataType) !== 1) || (p.durationUnit ?? "DAY") !== "DAY") continue;
    const gb = Math.round((Number(p.volume) / GB) * 100) / 100, days = Number(p.duration);
    const cost = toEur(Number(p.price) / 10000, p.currencyCode || "USD");
    if (!(gb >= 1) || gb > 200 || !(days > 0) || !cost) continue;
    out.push({ code: String(p.packageCode), gb, days, costEur: Math.round(cost * 100) / 100, name: String(p.name ?? "") });
  }
  return out;
}
export async function topupEsim(iccid: string, packageCode: string, ref: string) {
  return await ea("/esim/topup", { iccid, packageCode, transactionId: ref });
}

/** Storniert eine unbenutzte eSIM beim Anbieter (Rückerstattung des Einkaufs). false = nur manuell möglich. */
export async function cancel(providerRef: string): Promise<boolean> {
  const [prov, a] = String(providerRef || "").split(":");
  if (prov === "ea" && accessOn()) { await ea("/esim/cancel", { esimTranNo: a }); return true; }
  return false; // eSIM Go: Erstattung über das eSIM-Go-Portal / den Account-Manager
}

/**
 * Stellt die eSIM für eine bezahlte Bestellung aus und speichert sie (Zahlungs-Webhook oder Panel).
 * Doppelte Ausstellung ist ausgeschlossen: gibt es zur Bestellung schon eine eSIM, wird nichts bestellt.
 */
export async function fulfillOrder(db: any, orderId: string, opts: { test?: boolean } = {}) {
  const { data: order } = await db.from("orders").select("*").eq("id", orderId).maybeSingle();
  if (!order) throw new Error("order_not_found");
  // Nachladen auf eine vorhandene eSIM (Tarif-ID eat:<TOPUP_…>)
  if (String(order.plan_id).startsWith("eat:")) {
    if (order.status === "fulfilled") return { order, esim: null, already: true };
    const meta = order.plan_meta ?? {};
    const { data: es } = await db.from("esims").select("*").eq("id", meta.esim_id).eq("user_id", order.user_id).maybeSingle();
    if (!es?.iccid) throw new Error("topup_esim_missing");
    const test = !!(opts.test || order.test || es.test);
    let patch: Record<string, unknown> = {};
    if (!test) {
      await topupEsim(es.iccid, String(order.plan_id).slice(4), order.id);
      patch = (await refresh(es.provider_ref).catch(() => null)) ?? {};
    }
    if (patch.data_total_mb == null) patch.data_total_mb = Number(es.data_total_mb || 0) + Math.round(Number(meta.gb || 0) * 1024);
    if (es.status === "depleted") patch.status = "active";
    await db.from("esims").update({ ...patch, usage_checked_at: new Date().toISOString() }).eq("id", es.id);
    await db.from("orders").update({ status: "fulfilled", test: test || order.test, updated_at: new Date().toISOString() }).eq("id", order.id);
    return { order: { ...order, status: "fulfilled" }, esim: { ...es, ...patch }, already: false, topup: true };
  }
  const { data: existing } = await db.from("esims").select("id").eq("order_id", orderId).limit(1);
  if (existing?.length) return { order, esim: null, already: true };
  const planMeta = order.plan_meta ?? {};
  const plan = { id: order.plan_id, gb: Number(planMeta.gb ?? 0), days: Number(planMeta.days ?? 0), unlimited: !!planMeta.unlimited };
  const p = await provision(plan, { ref: order.id, test: opts.test });
  const { data: esim, error } = await db.from("esims").insert({
    user_id: order.user_id, order_id: order.id, country: String(order.item_key).split(":")[1] ?? order.item_key, plan_name: order.title,
    iccid: p.iccid, lpa: p.lpa, smdp_address: p.smdp_address, activation_code: p.activation_code, data_total_mb: p.data_total_mb,
    validity_days: p.validity_days, provider_ref: p.provider_ref, provider: p.provider, unlimited: p.unlimited, status: p.status, test: p.test,
  }).select().single();
  if (error) throw error;
  await db.from("orders").update({ status: "fulfilled", test: p.test || order.test, updated_at: new Date().toISOString() }).eq("id", order.id);
  return { order: { ...order, status: "fulfilled" }, esim, already: false };
}
