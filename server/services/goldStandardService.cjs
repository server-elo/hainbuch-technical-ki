// Gold Standards (German-only few-shots, cached with mtime invalidation, canonical /hero-img/ paths)
// and Hybrid BM25 + Vector RRF Catalog retrieval
const fs = require("fs");
const path = require("path");
const { ROOT_DIR } = require("../config.cjs");
const {
  CATALOG,
  normalizeHainbuchProductTypos,
  buildBm25Index,
  scoreBm25,
  expandQueryTerms,
  extractGeometry,
  parseDiaRange,
} = require("./catalogService.cjs");
const {
  searchSemantic,
  reciprocalRankFusion,
} = require("./embeddingService.cjs");

const DATA_DIR = path.join(ROOT_DIR, "data");
const GOLD_FILE = path.join(DATA_DIR, "gold_standards.json");

let goldCache = { mtimeMs: 0, list: [] };

function loadGoldStandards() {
  try {
    if (!fs.existsSync(GOLD_FILE)) return [];
    const st = fs.statSync(GOLD_FILE);
    if (st.mtimeMs === goldCache.mtimeMs && goldCache.list.length) {
      return goldCache.list;
    }
    const list = JSON.parse(fs.readFileSync(GOLD_FILE, "utf8"));
    goldCache = { mtimeMs: st.mtimeMs, list: Array.isArray(list) ? list : [] };
    return goldCache.list;
  } catch {
    return goldCache.list || [];
  }
}

function retrieveGoldStandards(query, { uiLang = "de" } = {}) {
  // Never inject German few-shot snippets when the user selected a non-German UI language
  if (!String(uiLang || "de").toLowerCase().startsWith("de")) return "";
  try {
    const list = loadGoldStandards();
    if (!list.length) return "";
    const terms = query.toLowerCase().split(/\s+/).filter((t) => t.length > 3);
    if (!terms.length) return "";
    let best = null;
    let bestScore = 0;
    for (const item of list) {
      if (!item || !item.question || !item.answer) continue;
      // Skip any legacy record that still contains G-Code or OP 20 workplans
      if (/\b(G71|G96|G00|M30|OP\s*20)\b/i.test(item.answer)) continue;
      const qLow = item.question.toLowerCase();
      let score = 0;
      for (const t of terms) if (qLow.includes(t)) score++;
      if (score > bestScore) {
        bestScore = score;
        best = item;
      }
    }
    if (!best || bestScore === 0) return "";
    let snippet = best.answer
      .replace(/https?:\/\/(?:[a-z0-9-]+\.trycloudflare\.com|localhost(?::\d+)?|127\.0\.0\.1(?::\d+)?)\/(hero-img|shop-img)\//gi, "/$1/");
    const opCut = snippet.search(/(?:^|\n)#{1,4}[^\n]*(?:Arbeitsplan|Schnittdaten|Werkzeugliste|OP\s*20)/i);
    if (opCut > 120) snippet = snippet.slice(0, opCut);
    snippet = snippet.slice(0, 1200).trim();
    return `\n\nOFFIZIELL VERIFIZIERTE REFERENZ-AUSLEGUNG (als Vorbild für HAINBUCH-Produktzuordnung und kanonische /hero-img/ Bildpfade nutzen — reiner Spanntechnik-Fokus, kein G-Code!):\nFrage: ${best.question}\nAntwort-Muster:\n${snippet}...\n`;
  } catch {
    return "";
  }
}

function catalogText(p) {
  const f = p.fields || {};
  return Object.entries(f)
    .map(([k, v]) => `${k}: ${v}`)
    .join(" | ");
}

function catalogClampRanges(p) {
  const f = p.fields || {};
  const ranges = [];
  for (const [k, v] of Object.entries(f)) {
    if (/spannbereich|spann-?ø|durchmesser|clamping\s*range|größe|baugröße/i.test(k)) {
      const r = parseDiaRange(v);
      if (r) ranges.push(r);
    }
  }
  return ranges;
}

const CATALOG_BM25 = buildBm25Index(CATALOG, (p) => [
  { text: p.name || "", weight: 3.5 },
  { text: (p.matnr || []).join(" "), weight: 4.0 },
  { text: catalogText(p), weight: 1.2 },
]);

const SHORT_TECH_TOKENS = new Set(["iq", "ac", "s4", "se", "rd", "vd", "vf", "ms", "hs"]);

function extractRawQueryTokens(query) {
  return String(query || "")
    .toLowerCase()
    .replace(/[^\wäöüß\s-]/g, " ")
    .split(/[\s-]+/)
    .filter((t) => t.length > 2 || SHORT_TECH_TOKENS.has(t));
}

const MEASURING_QUERY_RE = /\b(?:testit|test[\s-]*modul\w*|spannkraftmess\w*|messgerät\w*|messsystem\w*|prüf\w*|pruef\w*|uvv|dguv|messung|messen|kraftmess\w*)\b/i;
const MEASURING_ITEM_RE = /\b(?:TESTit|TEST[\s-]*Modul\w*|Spannkraftmessgerät)\b/i;

const MACHINE_BRAND_ITEM_RULES = [
  { itemRe: /\bTRAUB\b/i, queryRe: /\btraub\b/i },
  { itemRe: /\bEMAG\b/i, queryRe: /\bemag\b/i },
  { itemRe: /\bfür\s+INDEX\b/i, queryRe: /\bindex\b/i },
  { itemRe: /\b(?:pL\s+Lehmann|Lehmann)\b/i, queryRe: /\blehmann\b/i },
  { itemRe: /\bfür\s+(?:Gildemeister|Schütte|Tornos)\b/i, queryRe: /\b(?:gildemeister|schütte|schuette|tornos|mehrspindler)\b/i },
];

function isMeasuringLeak(query, item) {
  if (!item || !item.name) return false;
  return MEASURING_ITEM_RE.test(item.name) && !MEASURING_QUERY_RE.test(String(query || ""));
}

function isMachineSpecificLeak(query, item) {
  if (!item || !item.name) return false;
  const q = String(query || "");
  for (const r of MACHINE_BRAND_ITEM_RULES) {
    if (r.itemRe.test(item.name) && !r.queryRe.test(q)) return true;
  }
  return false;
}

function isCatalogLeak(query, item) {
  return isMeasuringLeak(query, item) || isMachineSpecificLeak(query, item);
}

function rankCatalogBm25(query) {
  const cleanQuery = normalizeHainbuchProductTypos(query);
  const rawTerms = [...new Set(extractRawQueryTokens(cleanQuery))];
  const expanded = expandQueryTerms(cleanQuery).filter((t) => t.length > 2 || SHORT_TECH_TOKENS.has(t));
  const terms = [...new Set([...rawTerms, ...expanded])];
  const geom = extractGeometry(cleanQuery);
  const dias = geom.all;
  const rects = geom.rects;
  if (!terms.length && !dias.length && !rects.length) return [];

  const bm25Map = new Map();
  for (const h of scoreBm25(CATALOG_BM25, terms)) {
    bm25Map.set(h.idx, h.score);
  }

  const qNorm = String(cleanQuery || "").toLowerCase().replace(/\s+/g, " ").trim();

  const scored = CATALOG.map((p, idx) => {
    if (isCatalogLeak(cleanQuery, p)) return { idx, p, score: 0 };
    let score = bm25Map.get(idx) || 0;
    const nameLow = String(p.name || "").toLowerCase();
    const hay = `${nameLow} ${catalogText(p)}`.toLowerCase();
    for (const t of terms) {
      if (t.length > 3 && hay.includes(t)) score += 0.6;
    }
    // Prioritize direct matches against the user's actual query tokens (including IQ, AC, S4, Pflege-Set, etc.)
    if (qNorm.length >= 4 && nameLow.includes(qNorm)) {
      score += 10;
      if (nameLow.startsWith(qNorm)) score += 4;
    }
    let rawNameHits = 0;
    for (const rt of rawTerms) {
      if (SHORT_TECH_TOKENS.has(rt)) {
        const rx = new RegExp(`(?:^|[^a-z0-9äöüß])${rt}(?:$|[^a-z0-9äöüß])`, "i");
        if (rx.test(nameLow)) { score += 6; rawNameHits++; }
      } else if (nameLow.includes(rt)) {
        score += rt.length >= 5 ? 5 : 2.5;
        rawNameHits++;
      }
    }
    if (rawTerms.length >= 2 && rawNameHits === rawTerms.length) score += 6;
    const ranges = catalogClampRanges(p);
    if (dias.length && ranges.length) {
      for (const d of dias) {
        if (ranges.some(([lo, hi]) => d >= lo && d <= hi)) score += 4;
      }
    }
    if (rects.length) {
      if (/manok|hydrok|inoflex\s+vf|backenmodul|docklock|magnetmodul/i.test(p.name)) score += 4.5;
      if (geom.maxRectDiagonalMm && ranges.length) {
        if (ranges.some(([lo, hi]) => geom.maxRectDiagonalMm >= lo && geom.maxRectDiagonalMm <= hi)) {
          score += 3;
        }
      }
    }
    return { idx, p, score };
  })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);

  return scored;
}

function retrieveCatalog(query, top = 20) {
  return rankCatalogBm25(query).slice(0, top).map((s) => s.p);
}

/** Hybrid BM25 + Multilingual Vector RRF search across official HAINBUCH Catalog items. */
function retrieveCatalogHybrid(query, queryVec, top = 6) {
  const bm25List = rankCatalogBm25(query).slice(0, 18).map((s) => s.idx);
  const vecList = queryVec
    ? searchSemantic("catalog", queryVec, 15, 0.24)
        .filter((h) => !isCatalogLeak(query, CATALOG[h.idx]))
        .map((h) => h.idx)
    : [];
  if (!bm25List.length && !vecList.length) return [];
  if (!vecList.length) return bm25List.slice(0, top).map((i) => CATALOG[i]).filter(Boolean);
  const fused = reciprocalRankFusion(bm25List, vecList, { bm25Weight: 1.15, vecWeight: 0.8 });
  return fused
    .map((f) => CATALOG[f.idx])
    .filter((p) => p && !isCatalogLeak(query, p))
    .slice(0, top);
}

module.exports = {
  retrieveGoldStandards,
  retrieveCatalog,
  retrieveCatalogHybrid,
};
