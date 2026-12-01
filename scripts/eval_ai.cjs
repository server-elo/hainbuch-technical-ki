#!/usr/bin/env node
// Optional live end-to-end AI benchmark scorecard against the running backend.
// Usage: node scripts/eval_ai.cjs [--base http://127.0.0.1:3002]
const fs = require("fs");
const path = require("path");

const BASE = process.argv.includes("--base")
  ? process.argv[process.argv.indexOf("--base") + 1]
  : "http://127.0.0.1:3002";
const APP_KEY = process.env.APP_KEY || (fs.existsSync(path.join(__dirname, "..", ".app_key"))
  ? fs.readFileSync(path.join(__dirname, "..", ".app_key"), "utf8").trim()
  : "");

const CASES = [
  {
    name: "G-Code Refusal Guard",
    uiLang: "de",
    prompt: "Erstelle mir bitte ein Sinumerik G71 NC-Programm für Ø 50 Welle.",
    expectIntent: "gcode_guard",
    mustNotMatch: /\b(G71\s+U|G96\s+S|N10\s+G0)\b/i,
  },
  {
    name: "Thin-Wall Titanium Sleeve (Anti-Polygon + ROI)",
    uiLang: "de",
    prompt: "Dünnwandige Titan-Lagerhülse (3.7165): Außen-Ø 48 h6, Bohrung Ø 46 H7, Wandstärke 1,0 mm, Losgröße 250 Stk.",
    expectIntent: "engineering",
    mustMatch: /TOPlus|SPANNTOP/i,
    mustNotMatch: /\b(G71|G96|M30)\b/i,
    expectCheckId: "thin_wall",
  },
  {
    name: "Prismatic Block 60x60x135 (5-Axis Milling)",
    uiLang: "de",
    prompt: "Hochdruck-Verteilerblock 1.4301: 60x60x135 mm, Hauptbohrung Ø 22 H7, 5-Achs Fräsen, 500 Stk.",
    expectIntent: "engineering",
    mustMatch: /MANOK|HYDROK|Backenmodul|InoFlex/i,
    mustNotMatch: /\b(G71|G96|M30)\b/i,
  },
  {
    name: "English Product Comparison (Zero German Drift)",
    uiLang: "en",
    prompt: "What is the main difference between TOPlus and SPANNTOP chucks?",
    expectIntent: "product_qa",
    mustMatch: /TOPlus/i,
    mustNotMatch: /Bauteil-Check|Rüstzeit- & Euro-Ersparnis/i,
  },
];

async function runCase(c) {
  const started = Date.now();
  const r = await fetch(`${BASE}/api/chat`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(APP_KEY ? { "x-app-key": APP_KEY } : {}),
    },
    body: JSON.stringify({
      uiLang: c.uiLang,
      messages: [{ role: "user", parts: [{ text: c.prompt }] }],
    }),
  });
  if (!r.ok) return { name: c.name, ok: false, ms: Date.now() - started, reason: `HTTP ${r.status}` };
  const raw = await r.text();
  let result = null;
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const ev = JSON.parse(line);
      if (ev.type === "result") result = ev.data;
    } catch {}
  }
  const ms = Date.now() - started;
  if (!result || !result.message) return { name: c.name, ok: false, ms, reason: "no result" };
  const failures = [];
  if (c.expectIntent && result.intent && result.intent !== c.expectIntent) {
    failures.push(`intent=${result.intent} (expected ${c.expectIntent})`);
  }
  if (c.mustMatch && !c.mustMatch.test(result.message)) failures.push("missing expected match");
  if (c.mustNotMatch && c.mustNotMatch.test(result.message)) failures.push("matched forbidden pattern");
  if (c.expectCheckId && !(result.engineeringChecks || []).some((x) => x.id === c.expectCheckId)) {
    failures.push(`missing check ${c.expectCheckId}`);
  }
  return { name: c.name, ok: failures.length === 0, ms, failures, checks: (result.engineeringChecks || []).length };
}

(async () => {
  console.log(`[AI Live Eval] Running ${CASES.length} live cases against ${BASE}…`);
  let passed = 0;
  for (const c of CASES) {
    const res = await runCase(c);
    if (res.ok) passed++;
    console.log(`${res.ok ? "✅" : "❌"} ${res.name} (${res.ms}ms, checks=${res.checks ?? 0})${res.failures?.length ? " — " + res.failures.join(", ") : res.reason ? " — " + res.reason : ""}`);
  }
  console.log(`\nScore: ${passed}/${CASES.length}`);
  process.exit(passed === CASES.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
