// Prüft, dass Seite und Server dieselbe dailyQuote-Funktion nutzen
import fs from "node:fs";
const cut = (f) => { const s = fs.readFileSync(f, "utf8"); return s.slice(s.indexOf("// ==== dailyQuote – Beginn"), s.indexOf("// ==== dailyQuote – Ende")); };
const a = cut("js/daily-quote.js"), b = cut("supabase/functions/_shared/daily-quote.js");
if (!a || a !== b) { console.error("dailyQuote: js/daily-quote.js und _shared/daily-quote.js unterscheiden sich"); process.exit(1); }
console.log("dailyQuote: Seite und Server gleich");
