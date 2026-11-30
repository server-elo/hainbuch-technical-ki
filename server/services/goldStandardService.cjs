// Gold Standards (cached in memory with mtime invalidation) and catalog retrieval
const fs = require("fs");
const path = require("path");
const { ROOT_DIR, BASE_URL } = require("../config.cjs");
const { CATALOG, expandQueryTerms, extractDiameters, parseDiaRange } = require("./catalogService.cjs");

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

function retrieveGoldStandards(query) {
  try {
    const list = loadGoldStandards();
    if (!list.length) return "";
    const terms = query.toLowerCase().split(/\s+/).filter((t) => t.length > 3);
    if (!terms.length) return "";
    // Score by number of matching terms instead of naive first-match
    let best = null;
    let bestScore = 0;
    for (const item of list) {
      if (!item || !item.question || !item.answer) continue;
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
      .replace(/http:\/\/localhost:\d+/g, BASE_URL)
      .replace(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/g, BASE_URL);
    const opCut = snippet.search(/(?:^|\n)#{1,4}[^\n]*(?:Arbeitsplan|OP\s*10)/i);
    if (opCut > 120) snippet = snippet.slice(0, opCut);
    snippet = snippet.slice(0, 1200).trim();
    return `\n\nOFFIZIELL VERIFIZIERTE REFERENZ-AUSLEGUNG (als Vorbild für HAINBUCH-Produktzuordnung und Bild-URLs nutzen — OHNE OP 10 / OP 20 Arbeitsplan!):\nFrage: ${best.question}\nAntwort-Muster:\n${snippet}...\n`;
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

function retrieveCatalog(query, top = 20) {
  const terms = expandQueryTerms(query).filter((t) => t.length > 2);
  const dias = extractDiameters(query);
  if (!terms.length && !dias.length) return [];
  const scored = CATALOG.map((p) => {
    const hay = `${p.name} ${catalogText(p)}`.toLowerCase();
    let score = 0;
    for (const t of terms) if (hay.includes(t)) score += t.length > 4 ? 2 : 1;
    if (dias.length) {
      const ranges = catalogClampRanges(p);
      for (const d of dias) {
        if (ranges.some(([lo, hi]) => d >= lo && d <= hi)) {
          score += 4;
        }
      }
    }
    return { p, score };
  })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, top);
  return scored.map((s) => s.p);
}

module.exports = {
  retrieveGoldStandards,
  retrieveCatalog,
};
