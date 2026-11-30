// ISO 286 Fit service: precalculation, structured FitSolution extraction & deterministic verification
const path = require("path");
const { ROOT_DIR } = require("../config.cjs");

let fitsLib = null;
try {
  fitsLib = require(path.join(ROOT_DIR, "lib", "fits.cjs"));
} catch (e) {
  console.warn("[fits] lib unavailable:", e.message);
}

const fitData = (fitsLib && fitsLib.fitData) || (() => null);
const fitResult = (fitsLib && fitsLib.fitResult) || (() => null);
const verifyFitNumbers = (fitsLib && fitsLib.verifyFitNumbers) || ((t) => ({ fixed: t, corrections: [] }));

const GRADE_RE_STR = "(?:H[5-9]|P[6-9]|[hH][5-9]|[kK][4-7]|[gG][5-7]|[fF][6-8]|[eE][6-8]|[mM][5-7]|[nN][5-7]|[pP][5-7]|[sS][5-7]|[jJ][sS]?[5-8])";

function parseFitMentions(text) {
  if (!text) return [];
  const found = [];
  const re = new RegExp(`(?:^|[Øø\\s(,])([0-9]{1,3}(?:[.,][0-9]+)?)\\s*(?:mm)?\\s*(${GRADE_RE_STR})\\b(?:\\s*\\/\\s*(${GRADE_RE_STR}))?`, "g");
  let m;
  while ((m = re.exec(text)) !== null) {
    const d = parseFloat(m[1].replace(",", "."));
    if (!(d > 0 && d <= 500)) continue;
    found.push([d, m[2], m[3] || null]);
  }
  return found;
}

function precomputeFits(question) {
  const found = parseFitMentions(question);
  if (!found.length) return "";
  const lines = [];
  const seen = new Set();
  for (const [d, g1, g2] of found) {
    const pairs = [];
    const isBore = /^[HP]/.test(g1);
    const bg = isBore ? g1.toUpperCase() : null;
    const sg = !isBore ? g1 : g2 || null;
    if (isBore) {
      for (const s of [sg || "h6", "k6", "g6", "f7"]) pairs.push([d, bg, s]);
    } else {
      for (const b of ["H7"]) pairs.push([d, b, sg]);
    }
    for (const [dd, b, s] of pairs) {
      if (!s) continue;
      const key = `${dd}-${b}-${s}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const r = fitResult(dd, b, s);
      if (r) lines.push("- " + r);
      else lines.push(`- Ø${dd} ${b}/${s}: NICHT tabelliert vorberechnet — Grenzmaße aus ISO-286-Tabelle übernehmen, NICHT schätzen.`);
    }
  }
  return lines.length
    ? `\n\nVORBEBERECHNETE PASSUNGEN (exakt per Code nach ISO 286 gerechnet – ÜBERNIMM diese Werte 1:1, rechne Passungen NICHT selbst):\n${lines.join("\n")}`
    : "";
}

/**
 * Extract structured FitSolution objects for interactive SVG FitDiagram rendering.
 * Prefers explicit pairs (e.g. Ø50 H7/f7); for single grades (e.g. Ø48 h6 or Ø22 H7)
 * pairs against the ISO standard partner (H7 for shaft, h6 for bore).
 */
function extractFitSolutions(text, limit = 4) {
  const found = parseFitMentions(text);
  if (!found.length) return [];
  const out = [];
  const seen = new Set();

  // Pass 1: explicit pairs (e.g. 50 H7/f7) first
  const ordered = [
    ...found.filter(([, , g2]) => !!g2),
    ...found.filter(([, , g2]) => !g2),
  ];

  for (const [d, g1, g2] of ordered) {
    const isBore = /^[HP]/.test(g1);
    const boreGrade = isBore ? g1.toUpperCase() : "H7";
    const shaftGrade = isBore ? (g2 || "h6") : g1;
    // Skip P-keyway without explicit shaft match unless paired (FitDiagram assumes bore/shaft)
    if (boreGrade.startsWith("P") && !g2) continue;
    const key = `${d}-${boreGrade}-${shaftGrade}`;
    if (seen.has(key)) continue;
    const data = fitData(d, boreGrade, shaftGrade);
    if (!data) continue;
    seen.add(key);
    out.push({
      designation: data.designation,
      fitType: data.fitType,
      holeGo: data.holeGo,
      holeGu: data.holeGu,
      shaftGo: data.shaftGo,
      shaftGu: data.shaftGu,
      psh: data.psh,
      puh: data.puh,
    });
    if (out.length >= limit) break;
  }
  return out;
}

module.exports = {
  fitData,
  fitResult,
  verifyFitNumbers,
  precomputeFits,
  extractFitSolutions,
};
