// Fast (< 5 ms) deterministic post-generation verifier & anti-hallucination guardrail:
// 1. Verifies every 100xxxxx material number against real SHOP + CATALOG (neutralizes invented SKUs)
// 2. Validates every Markdown product image path against real files on disk (auto-repairs broken refs)
// 3. Verifies ISO 286 fit arithmetic via fitsService
// 4. Strips fenced AND stray inline G-Code / NC program lines
const fs = require("fs");
const path = require("path");
const { HERO_DIR, SHOP_DIR } = require("../config.cjs");
const { SHOP, CATALOG, getHeroForProduct } = require("./catalogService.cjs");
const { verifyFitNumbers } = require("./fitsService.cjs");

const VERIFIED_MATNRS = new Set();
for (const p of SHOP) {
  if (p && p.materialNo) VERIFIED_MATNRS.add(String(p.materialNo).trim());
}
for (const p of CATALOG) {
  for (const m of (p.matnr || [])) {
    if (m) VERIFIED_MATNRS.add(String(m).trim());
  }
}

const VALID_HERO_FILES = new Set();
const VALID_SHOP_FILES = new Set();
try {
  if (fs.existsSync(HERO_DIR)) {
    for (const f of fs.readdirSync(HERO_DIR)) VALID_HERO_FILES.add(f);
  }
} catch {}
try {
  if (fs.existsSync(SHOP_DIR)) {
    for (const f of fs.readdirSync(SHOP_DIR)) VALID_SHOP_FILES.add(f);
  }
} catch {}
// Also include public/hero-img/ static assets bundled with Vite
try {
  const pubHero = path.join(HERO_DIR, "..", "public", "hero-img");
  if (fs.existsSync(pubHero)) {
    for (const f of fs.readdirSync(pubHero)) VALID_HERO_FILES.add(f);
  }
} catch {}

function stripGcode(text) {
  let stripped = false;
  let out = String(text || "");
  const beforeFenced = out;
  out = out.replace(/```(?:gcode|g-code|nc|cnc|sinumerik|heidenhain|fanuc|iso|mpf)[\s\S]*?```/gi, "");
  if (out !== beforeFenced) stripped = true;

  // Strip stray inline NC program blocks (consecutive lines like "N10 G00 X50 Z2", "G96 S200 M03", "G71 U2 R1", "M30")
  const lines = out.split("\n");
  const kept = [];
  const ncLineRe = /^\s*(?:N\d{1,5}\s+)?(?:G0?[0123]\s+[XYZUW]|G7[0126]\s+|G9[67]\s+S\d|G5[4-9]\b|M0?[34589]\b|M30\b|CYCLE\s*9[57]\b|T\d{2,4}\s+D\d)/i;
  let ncStreak = 0;
  for (let i = 0; i < lines.length; i++) {
    if (ncLineRe.test(lines[i])) {
      ncStreak++;
      stripped = true;
      continue;
    }
    if (ncStreak > 0 && /^\s*$/.test(lines[i])) continue;
    ncStreak = 0;
    kept.push(lines[i]);
  }
  out = kept.join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return { text: out, stripped };
}

function verifyMaterialNumbers(text, uiLang = "de") {
  const verifiedSet = new Set();
  let hallucinatedFixed = 0;
  const fallbackLabel = uiLang === "de" ? "*(Art.-Nr. im HAINBUCH-Shop prüfen)*" : "*(verify part no. in HAINBUCH Shop)*";

  // Match 8-digit HAINBUCH material numbers (100xxxxx) outside URLs
  const fixed = String(text || "").replace(/(https?:\/\/[^\s)]+)|`?\b(100\d{5})\b`?/g, (full, urlMatch, matNr) => {
    if (urlMatch) return urlMatch;
    if (VERIFIED_MATNRS.has(matNr)) {
      verifiedSet.add(matNr);
      return full;
    }
    hallucinatedFixed++;
    return fallbackLabel;
  });

  return {
    text: fixed,
    verifiedMatNrs: [...verifiedSet],
    hallucinatedMatNrsFixed: hallucinatedFixed,
  };
}

function verifyImagePaths(text) {
  let brokenFixed = 0;
  const fixed = String(text || "").replace(/!\[([^\]]*)\]\((\/(?:hero-img|shop-img)\/([^)\s?#]+))\)/gi, (full, alt, relUrl, fileName) => {
    const isHero = relUrl.startsWith("/hero-img/");
    const exists = isHero ? VALID_HERO_FILES.has(fileName) : VALID_SHOP_FILES.has(fileName);
    if (exists) return full;
    brokenFixed++;
    const repaired = getHeroForProduct(alt || "");
    if (repaired && VALID_HERO_FILES.has(repaired)) {
      return `![${alt}](/hero-img/${repaired})`;
    }
    return "";
  });
  return { text: fixed, brokenImagesFixed: brokenFixed };
}

/**
 * Run all fast deterministic post-generation guardrails (< 5 ms total).
 */
function postVerifyResponse(rawText, { uiLang = "de" } = {}) {
  let text = String(rawText || "");
  let fitCorrections = 0;

  try {
    const v = verifyFitNumbers(text);
    if (v.corrections.length && v.corrections.length <= 4) {
      text = v.fixed;
      fitCorrections = v.corrections.length;
    }
  } catch { /* non-fatal */ }

  const gc = stripGcode(text);
  text = gc.text;

  const mat = verifyMaterialNumbers(text, uiLang);
  text = mat.text;

  const img = verifyImagePaths(text);
  text = img.text;

  return {
    text: text.replace(/\n{3,}/g, "\n\n").trim(),
    stats: {
      verifiedMatNrs: mat.verifiedMatNrs,
      hallucinatedMatNrsFixed: mat.hallucinatedMatNrsFixed,
      brokenImagesFixed: img.brokenImagesFixed,
      fitCorrections,
      gcodeStripped: gc.stripped,
    },
  };
}

module.exports = {
  postVerifyResponse,
  verifyMaterialNumbers,
  verifyImagePaths,
  stripGcode,
  VERIFIED_MATNRS,
};
