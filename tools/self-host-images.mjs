// Bilder von Unsplash auf die eigene Seite holen (läuft in GitHub Actions, dort gibt es Internet).
// - findet alle images.unsplash.com-Links in content/*.json und content/posts/*.json
// - lädt jedes Bild in 3 Breiten als WebP nach img/photos/<id>-<breite>.webp
// - ersetzt den Link im Inhalt durch "img/photos/<id>.webp" (die Seite wählt die passende Breite, js/app.js img())
// Neue Unsplash-Links aus dem Panel werden beim nächsten Lauf genauso umgestellt.
import fs from "node:fs";
import path from "node:path";

export const WIDTHS = [600, 1200, 2000];
const DIR = "img/photos";
const RX = /https:\/\/images\.unsplash\.com\/(photo-[A-Za-z0-9-]+)(?:\?[^"\s]*)?/g;

const files = [
  ...fs.readdirSync("content").filter((f) => f.endsWith(".json")).map((f) => path.join("content", f)),
  ...(fs.existsSync("content/posts") ? fs.readdirSync("content/posts").filter((f) => f.endsWith(".json")).map((f) => path.join("content/posts", f)) : []),
];
fs.mkdirSync(DIR, { recursive: true });

const ids = new Set();
for (const f of files) for (const m of fs.readFileSync(f, "utf8").matchAll(RX)) ids.add(m[1]);
console.log(`${ids.size} Unsplash-Bilder gefunden`);

let failed = 0;
for (const id of ids) {
  for (const w of WIDTHS) {
    const out = path.join(DIR, `${id}-${w}.webp`);
    if (fs.existsSync(out) && fs.statSync(out).size > 1000) continue;
    const url = `https://images.unsplash.com/${id}?auto=format&fm=webp&fit=max&q=74&w=${w}`;
    try {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length < 1000) throw new Error("zu klein");
      fs.writeFileSync(out, buf);
      console.log(`✓ ${out} (${Math.round(buf.length / 1024)} KB)`);
    } catch (e) { failed++; console.log(`✗ ${id} ${w}: ${e.message}`); }
  }
}
// Nur Links ersetzen, deren Bilder vollständig vorhanden sind
const done = (id) => WIDTHS.every((w) => fs.existsSync(path.join(DIR, `${id}-${w}.webp`)));
let changed = 0;
for (const f of files) {
  const src = fs.readFileSync(f, "utf8");
  const next = src.replace(RX, (all, id) => (done(id) ? `img/photos/${id}.webp` : all));
  if (next !== src) { fs.writeFileSync(f, next); changed++; }
}
console.log(`${changed} Inhaltsdateien umgestellt, ${failed} Downloads fehlgeschlagen`);
if (failed) process.exitCode = 0; // Teilerfolg ist ok – der nächste Lauf holt den Rest
