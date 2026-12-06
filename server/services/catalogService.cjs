// Catalog and knowledge base indexing and hybrid retrieval service
// Combines BM25 + field-weighted scoring, domain synonym expansion, OD/ID & rectangular (LxBxH)
// geometry parsing, and Reciprocal Rank Fusion (RRF) with multilingual ONNX vector embeddings.
const fs = require("fs");
const {
  KB_PATH,
  IMG_PATH,
  SHOP_JSON,
  CATALOG_JSON,
  MAP_JSON,
} = require("../config.cjs");
const {
  searchSemantic,
  reciprocalRankFusion,
} = require("./embeddingService.cjs");

let IMAGES = {};
try {
  IMAGES = JSON.parse(fs.readFileSync(IMG_PATH, "utf8"));
  console.log(`Bildindex geladen: ${Object.keys(IMAGES).length} Produktseiten`);
} catch (e) {
  console.warn("Bildindex nicht geladen:", e.message);
}

const STOP = new Set(
  "ist im in der den dem das und oder für mit auf von zu ein eine einer eines wie was wer wo wann warum welche welcher welches kann man mich mir meine der die es gibt auch nicht nur bei zum zur aus beim sind sein habe ich möchte brauche brauchen gerne bitte wäre wären hat haben wird werden kann könnte sollte muss denn dann sehr mehr als auch the a an of to for with on in is are how what why which do does i my me we you your".split(
    " "
  )
);

function tokenize(text) {
  return String(text || "")
    .toLowerCase()
    .replace(/[^\wäöüß\s-]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
}

function buildBm25Index(docs, getFieldTexts) {
  const df = new Map();
  const indexed = docs.map((doc, idx) => {
    const fields = getFieldTexts(doc);
    const tf = new Map();
    let len = 0;
    const seenDoc = new Set();
    for (const { text, weight } of fields) {
      const toks = tokenize(text);
      len += toks.length;
      for (const tok of toks) {
        tf.set(tok, (tf.get(tok) || 0) + weight);
        seenDoc.add(tok);
      }
    }
    for (const tok of seenDoc) df.set(tok, (df.get(tok) || 0) + 1);
    return { idx, doc, tf, len: Math.max(1, len) };
  });
  const N = Math.max(1, indexed.length);
  const avgLen = indexed.reduce((s, d) => s + d.len, 0) / N;
  const idf = new Map();
  for (const [tok, freq] of df) {
    idf.set(tok, Math.log(1 + (N - freq + 0.5) / (freq + 0.5)));
  }
  return { indexed, idf, avgLen };
}

function scoreBm25(bm25, queryTerms, { k1 = 1.2, b = 0.75 } = {}) {
  if (!queryTerms.length || !bm25.indexed.length) return [];
  const out = [];
  for (const row of bm25.indexed) {
    let score = 0;
    for (const t of queryTerms) {
      const termIdf = bm25.idf.get(t);
      if (!termIdf) continue;
      const tfVal = row.tf.get(t) || 0;
      if (tfVal <= 0) continue;
      const norm = tfVal * (k1 + 1) / (tfVal + k1 * (1 - b + b * (row.len / bm25.avgLen)));
      score += termIdf * norm;
    }
    if (score > 0) out.push({ idx: row.idx, doc: row.doc, score });
  }
  out.sort((a, b) => b.score - a.score);
  return out;
}

let KB = [];
let KB_BM25 = { indexed: [], idf: new Map(), avgLen: 1 };
try {
  const raw = JSON.parse(fs.readFileSync(KB_PATH, "utf8"));
  KB = raw
    .filter((p) => p && (p.name || p.meta_description))
    .map((p) => ({
      name: p.name || p.meta_title || "",
      url: p.url || "",
      desc: p.meta_description || "",
      featuresText: (p.features || []).filter(Boolean).join(" "),
      text: [p.name, p.meta_title, p.meta_description, ...(p.features || [])]
        .filter(Boolean)
        .join(" ")
        .toLowerCase(),
    }));
  KB_BM25 = buildBm25Index(KB, (p) => [
    { text: p.name, weight: 3.0 },
    { text: p.desc, weight: 1.4 },
    { text: p.featuresText, weight: 1.0 },
  ]);
  console.log(`Wissensbasis geladen: ${KB.length} HAINBUCH-Einträge`);
} catch (e) {
  console.warn("Wissensbasis nicht geladen:", e.message);
}

// Engineering domain synonym expansion for workholding retrieval
const DOMAIN_SYNONYMS = [
  [/innenspann|bohrung|spanndorn|dorn|mandrel|id\s*clamp/i, ["mando", "maxxos", "microspanndorn", "spanndorn"]],
  [/microspanndorn|kleinstbohrung|mikrobohrung|kleine\s*bohrung/i, ["microspanndorn", "mando", "spanndorn"]],
  [/außenspann|aussenspann|welle|stange|bolzen|spannzange|collet|od\s*clamp/i, ["spanntop", "toplus", "spannkopf"]],
  [/sechskant|hex|schwerzerspan|hohe\s*haltekraft/i, ["toplus", "maxxos", "spanntop"]],
  [/dünnwand|duennwand|thin[\s-]*wall|verzug|hülse|huelse|buchse|ring/i, ["spanntop", "inoflex", "toplus", "inozet"]],
  [/3[\s-]*backen|dreibacken|b-tex|backenfutter/i, ["b-tex", "b-top", "inoflex"]],
  [/4[\s-]*backen|vierbacken|unrund|geometrie|asymmetr|guss|flansch|ausgleich/i, ["inoflex", "b-top", "inozet"]],
  [/fräs|fraes|stationär|stationaer|5[\s-]*achs|baz|schraubstock|kubisch|block|prismat|lagerbock|eckig|vierkant|rechteck|quader/i, ["manok", "hydrok", "spannkopf", "backenmodul", "mando adapt", "inoflex", "docklock"]],
  [/baukasten|adaption|umbau|ein\s*futter|backenmodul|weich|ausdreh|ausfräs/i, ["mando adapt", "backenmodul", "spannkopf", "manok", "hydrok", "toplus", "spanntop"]],
  [/nullpunkt|zero[\s-]*point|palette|roboter|automat|vischer|bolli|ac[\s-]*linie/i, ["docklock", "centrotex", "toplus ac", "handling line"]],
  [/schnellwechsel|rüstzeit|ruestzeit|wechsel|quick[\s-]*change|s4/i, ["centrotex", "monteq", "spanntop"]],
  [/handspann|konventionell|manuell/i, ["torok", "manok"]],
  [/sensor|iq|monitoring|überwachung|ueberwachung|telemetrie|industrie\s*4/i, ["toplus iq", "mando iq", "testit"]],
  [/handling|rüstmobil|ruestmobil|wechselwagen|ergonom/i, ["handling line", "centrotex"]],
  [/mehrspindler|vorschubzange|index\s*ms|schütte|schuette/i, ["mehrspindler", "spanntop"]],
  [/spannkopf[\s-]*adapter|reduzieradapter|reduzier/i, ["spannkopf-adapter", "spanntop", "toplus"]],
  [/exzenter|exzentrisch|nockenwelle|kurbelwelle/i, ["exzenterfutter", "inoflex"]],
  [/magnet|störkontur|stoerkontur|5[\s-]*seiten/i, ["magnetmodul", "manok"]],
  [/mess|spannkraftmess|prüf|pruef/i, ["testit", "toplus iq"]],
];

function expandQueryTerms(query) {
  const baseTerms = tokenize(query);
  const extra = [];
  for (const [rx, syns] of DOMAIN_SYNONYMS) {
    if (rx.test(query)) {
      for (const s of syns) {
        extra.push(s);
        for (const sub of s.split(/\s+/)) if (sub.length > 1) extra.push(sub);
      }
    }
  }
  return [...new Set([...baseTerms, ...extra])];
}

/** Extract candidate workpiece clamping diameters (in mm) split by OD vs ID role. */
function extractDiametersByRole(query) {
  const all = new Set();
  const od = new Set();
  const id = new Set();
  const q = String(query || "");

  const idRx = /(?:innen[\s-]*ø|innendurchmesser|bohrung(?:s-?ø)?|\bid\b)\s*[:=]?\s*[Øø]?\s*(\d{1,3}(?:[.,]\d+)?)/gi;
  let m;
  while ((m = idRx.exec(q)) !== null) {
    const d = parseFloat(m[1].replace(",", "."));
    if (d >= 2 && d <= 600) { id.add(d); all.add(d); }
  }
  const boreFitRx = /\b(\d{1,3}(?:[.,]\d+)?)\s*(?:mm\b)?\s*(?:H[5-9]|P[6-9]|JS[5-8])\b/g;
  while ((m = boreFitRx.exec(q)) !== null) {
    const d = parseFloat(m[1].replace(",", "."));
    if (d >= 2 && d <= 600) { id.add(d); all.add(d); }
  }
  const idThreadRx = /(?:innen[\s-]*gewinde|internal\s+thread)[^.;,\n]{0,24}?\b(?:M|Tr)\s*(\d{2,3}(?:[.,]\d+)?)/gi;
  while ((m = idThreadRx.exec(q)) !== null) {
    const d = parseFloat(m[1].replace(",", "."));
    if (d >= 10 && d <= 600) { id.add(d); all.add(d); }
  }

  const odRx = /(?:außen[\s-]*ø|außendurchmesser|rohdurchmesser|roh[\s-]*ø|welle|zapfen|\bod\b)\s*[:=]?\s*[Øø]?\s*(\d{1,3}(?:[.,]\d+)?)/gi;
  while ((m = odRx.exec(q)) !== null) {
    const d = parseFloat(m[1].replace(",", "."));
    if (d >= 2 && d <= 600) { od.add(d); all.add(d); }
  }
  const odThreadRx = /(?:außen[\s-]*gewinde|external\s+thread)[^.;,\n]{0,24}?\b(?:M|Tr)\s*(\d{2,3}(?:[.,]\d+)?)/gi;
  while ((m = odThreadRx.exec(q)) !== null) {
    const d = parseFloat(m[1].replace(",", "."));
    if (d >= 10 && d <= 600) { od.add(d); all.add(d); }
  }
  const shaftFitRx = /\b(\d{1,3}(?:[.,]\d+)?)\s*(?:mm\b)?\s*(?:h[5-9]|g[5-7]|f[6-8]|k[4-7]|js[5-8])\b/g;
  while ((m = shaftFitRx.exec(q)) !== null) {
    const d = parseFloat(m[1].replace(",", "."));
    if (d >= 2 && d <= 600) { od.add(d); all.add(d); }
  }
  // Natural German number-before-keyword phrasing: "75 durchmesser", "75 mm durchmesser", "75 innen-durchmesser"
  const revDiaRx = /\b(\d{1,3}(?:[.,]\d+)?)\s*(?:mm\s*)?(außen[\s-]*|innen[\s-]*)?(?:durchmesser|diameter)\b/gi;
  while ((m = revDiaRx.exec(q)) !== null) {
    const d = parseFloat(m[1].replace(",", "."));
    if (d >= 2 && d <= 600) {
      if (m[2] && /innen/i.test(m[2])) id.add(d);
      else od.add(d);
      all.add(d);
    }
  }
  // Raw stock / tube / bar phrasing: "rohr material wird 75 durchmesser haben", "rohmaterial 75", "75er rohr"
  const rawStockRx = /(?:roh(?:material|ling|teil)|rohr(?:[\s-]*material)?|rundmaterial|vollmaterial|stangenmaterial)\b[^.;,\n]{0,24}?\b(\d{1,3}(?:[.,]\d+)?)(?:\s*(?:mm\b|er\b|durchmesser\b|ø))?/gi;
  while ((m = rawStockRx.exec(q)) !== null) {
    const d = parseFloat(m[1].replace(",", "."));
    if (d >= 4 && d <= 600) { od.add(d); all.add(d); }
  }
  const erStockRx = /\b(\d{1,3})er\s+(?:rohr|welle|stange|rundmaterial|rohling)\b/gi;
  while ((m = erStockRx.exec(q)) !== null) {
    const d = parseFloat(m[1]);
    if (d >= 4 && d <= 600) { od.add(d); all.add(d); }
  }

  const rx = /(?:[Øø]|durchmesser|bohrung|außen[\s-]*ø|innen[\s-]*ø|\bod\b|\bid\b)\s*[:=]?\s*(\d{1,3}(?:[.,]\d+)?)/gi;
  while ((m = rx.exec(q)) !== null) {
    const d = parseFloat(m[1].replace(",", "."));
    if (d >= 2 && d <= 600) all.add(d);
  }
  const rxMm = /\b(\d{1,3}(?:[.,]\d+)?)\s*(?:mm\b)?\s*(?:H[5-9]|h[5-9]|g[5-7]|f[6-8]|k[4-7]|js[5-8])\b/g;
  while ((m = rxMm.exec(q)) !== null) {
    const d = parseFloat(m[1].replace(",", "."));
    if (d >= 2 && d <= 600) all.add(d);
  }
  return { all: [...all], od: [...od], id: [...id] };
}

function extractDiameters(query) {
  return extractDiametersByRole(query).all;
}

/**
 * Extract full workpiece geometry from free text:
 * - Round OD/ID diameters
 * - Rectangular / cubic / prismatic blocks (e.g. "60x60x135 mm", "85 × 70 mm", "SW 32", "Vierkant 50")
 * - Wall thickness, requested spindle RPM, batch size (Losgröße)
 */
function extractGeometry(query) {
  const q = String(query || "");
  const dias = extractDiametersByRole(q);
  const rects = [];
  let m;

  // Rectangular / cubic dimensions: 60x60x135 mm, 85 × 70 × 45, 50 x 40 mm (avoid thread pitches like M12x1.5)
  const rectRx = /(?<![Mm\d])(\d{1,4}(?:[.,]\d+)?)\s*[x×]\s*(\d{1,4}(?:[.,]\d+)?)(?:\s*[x×]\s*(\d{1,4}(?:[.,]\d+)?))?(?:\s*mm\b)?/g;
  while ((m = rectRx.exec(q)) !== null) {
    const a = parseFloat(m[1].replace(",", "."));
    const b = parseFloat(m[2].replace(",", "."));
    const c = m[3] ? parseFloat(m[3].replace(",", ".")) : null;
    // Skip thread-pitch-like numbers (e.g. 12x1.5 or tiny decimals < 5 mm)
    if (!(a >= 5 && a <= 1200 && b >= 5 && b <= 1200)) continue;
    const dims = [a, b, ...(c && c >= 5 && c <= 2000 ? [c] : [])].sort((x, y) => x - y);
    // Clamping cross-section uses the two smallest sides for bar/block clamping in a chuck/vise
    const crossA = dims[0];
    const crossB = dims[1];
    const diagonalMm = Math.round(Math.hypot(crossA, crossB) * 10) / 10;
    rects.push({
      l: dims[dims.length - 1],
      w: crossB,
      h: crossA,
      minSide: crossA,
      maxSide: crossB,
      diagonalMm,
      kind: "rect",
    });
  }

  // Square / Hex profile across-flats (SW 32, Vierkant 50, Sechskant 46)
  const swRx = /\b(SW|Schlüsselweite|Vierkant|Sechskant|Hex|Square)\s*[:=]?\s*(\d{1,3}(?:[.,]\d+)?)(?:\s*mm)?/gi;
  while ((m = swRx.exec(q)) !== null) {
    const sw = parseFloat(m[2].replace(",", "."));
    if (sw >= 4 && sw <= 300) {
      const isHex = /sechskant|hex|sw|schlüsselweite/i.test(m[1]);
      const diagonalMm = Math.round(sw * (isHex ? 1.1547 : Math.SQRT2) * 10) / 10;
      rects.push({
        l: sw,
        w: sw,
        h: sw,
        minSide: sw,
        maxSide: sw,
        diagonalMm,
        kind: isHex ? "hex" : "square",
      });
    }
  }

  // Wall thickness (explicit "Wandstärke 1,0 mm" / "wall thickness 1.5 mm")
  const wallM = q.match(/(?:wandstärke|wanddicke|wall\s*thickness)\s*[:=]?\s*(\d{1,2}(?:[.,]\d+)?)\s*mm/i);
  const explicitWallMm = wallM ? parseFloat(wallM[1].replace(",", ".")) : null;

  // Spindle speed RPM (e.g. "4500 1/min", "3000 U/min", "n = 4000 rpm")
  const rpmM = q.match(/(?:n\s*[:=]?\s*|drehzahl\s*[:=]?\s*|\b)(\d{3,5})\s*(?:1\/min|min⁻¹|u\/min|rpm)\b/i);
  const rpm = rpmM ? parseInt(rpmM[1], 10) : null;

  // Batch size (Losgröße / Stückzahl)
  const qtyM = q.match(/(?:losgröße|menge|stückzahl|batch\s*size)\s*[:=]?\s*(\d[\d.,]*)/i)
    || q.match(/\b(\d{1,6})\s*(?:stück|stk\.?|pcs|teile)\b/i);
  const batchSize = qtyM ? parseInt(qtyM[1].replace(/[.,]/g, ""), 10) : null;

  const maxRectDiagonalMm = rects.length ? Math.max(...rects.map((r) => r.diagonalMm)) : null;

  return {
    ...dias,
    rects,
    maxRectDiagonalMm,
    wallThicknessMm: explicitWallMm,
    rpm,
    batchSize: Number.isFinite(batchSize) && batchSize > 0 ? batchSize : null,
  };
}

/** Parse numeric clamping diameter or range (e.g. "4 - 65" or "48") into [min, max]. */
function parseDiaRange(val) {
  if (!val) return null;
  const s = String(val).replace(/,/g, ".");
  const range = s.match(/(\d+(?:\.\d+)?)\s*[-–—bis]+\s*(\d+(?:\.\d+)?)/i);
  if (range) {
    const a = parseFloat(range[1]), b = parseFloat(range[2]);
    if (Number.isFinite(a) && Number.isFinite(b) && b >= a) return [a, b];
  }
  const single = s.match(/(\d+(?:\.\d+)?)/);
  if (single) {
    const a = parseFloat(single[1]);
    if (Number.isFinite(a) && a > 0) return [a, a];
  }
  return null;
}

function retrieveKb(query, top = 8) {
  const terms = expandQueryTerms(query).filter((t) => t.length > 2);
  if (!terms.length) return [];
  const bm25Hits = scoreBm25(KB_BM25, terms);
  if (bm25Hits.length >= top) {
    return bm25Hits.slice(0, top).map((h) => h.doc);
  }
  // Substring fallback for German compound nouns not tokenized identically
  const seen = new Set(bm25Hits.map((h) => h.idx));
  const extra = KB.map((entry, idx) => {
    if (seen.has(idx)) return null;
    let score = 0;
    for (const t of terms) if (entry.text.includes(t)) score += 1;
    return score > 0 ? { idx, doc: entry, score } : null;
  })
    .filter(Boolean)
    .sort((a, b) => b.score - a.score);
  return [...bm25Hits, ...extra].slice(0, top).map((h) => h.doc);
}

/** Hybrid BM25 + Multilingual Vector RRF search across HAINBUCH KB. */
function retrieveKbHybrid(query, queryVec, top = 6) {
  const terms = expandQueryTerms(query).filter((t) => t.length > 2);
  const bm25Hits = scoreBm25(KB_BM25, terms).slice(0, 15).map((h) => h.idx);
  const vecHits = queryVec ? searchSemantic("kb", queryVec, 15, 0.24).map((h) => h.idx) : [];
  if (!bm25Hits.length && !vecHits.length) return retrieveKb(query, top);
  if (!vecHits.length) return retrieveKb(query, top);
  const fused = reciprocalRankFusion(bm25Hits, vecHits, { bm25Weight: 1.0, vecWeight: 0.9 });
  return fused.slice(0, top).map((f) => KB[f.idx]).filter(Boolean);
}

function formatKbContext(hits) {
  if (!hits.length) return "";
  const lines = hits.map(
    (h) => `- ${h.name}${h.desc ? ": " + h.desc : ""} (Quelle: ${h.url})`
  );
  return `\n\nAKTUELLE HAINBUCH-INFORMATIONEN (aus der HAINBUCH-Datenbank, für diese Anfrage ausgewählt – Foto-URLs dürfen direkt eingebunden werden):\n${lines.join("\n")}`;
}

function buildKbContext(question, top = 6) {
  return formatKbContext(retrieveKb(question, top));
}

function buildKbContextHybrid(question, queryVec, top = 6) {
  return formatKbContext(retrieveKbHybrid(question, queryVec, top));
}

let SHOP = [];
try {
  const all = JSON.parse(fs.readFileSync(SHOP_JSON, "utf8"));
  SHOP = all
    .filter((p) => p.title)
    .map((p) => ({
      materialNo: p.materialNo || "",
      title: p.title,
      category: p.category || "",
      size: p.size || "",
      clampDiaMm: p.clampDiaMm || "",
      clampRange: parseDiaRange(p.clampDiaMm || p.size),
      fits: p.fits || "",
      group: p.group || "",
      image: p.image || "",
      titleLow: String(p.title || "").toLowerCase(),
      matLow: String(p.materialNo || "").toLowerCase(),
      catLow: `${p.category || ""} ${p.fits || ""} ${p.group || ""}`.toLowerCase(),
      text: `${p.materialNo || ""} ${p.title} ${p.category || ""} ${p.size || ""} ${p.clampDiaMm ? "ø" + p.clampDiaMm + " " + p.clampDiaMm + "mm" : ""} ${p.fits || ""} ${p.group || ""}`.toLowerCase(),
    }));
  console.log(`Shop-Produkte geladen: ${SHOP.length} (mit Foto & Details)`);
} catch (e) {
  console.warn("Shop-Daten nicht geladen:", e.message);
}

const shopCache = new Map();
function retrieveShop(query, top = 20) {
  const terms = expandQueryTerms(query).slice(0, 16);
  const geom = extractGeometry(query);
  const dias = geom.all;
  const rects = geom.rects;
  if (!terms.length && !dias.length && !rects.length) return [];
  const cacheKey =
    terms.slice().sort().join("|") +
    "@" + dias.join(",") +
    "/" + geom.od.join(",") +
    "/" + geom.id.join(",") +
    "#" + (geom.maxRectDiagonalMm || "") +
    ":" + top;
  const cached = shopCache.get(cacheKey);
  if (cached) return cached;
  const odSet = new Set(geom.od);
  const idSet = new Set(geom.id);
  const maxOd = geom.od.length ? Math.max(...geom.od) : 0;

  const scored = SHOP.map((p) => {
    let score = 0;
    const isIdElem = /segmentspannbüchse|spanndorn|mando|maxxos|microspanndorn/i.test(`${p.title} ${p.category}`);
    const isOdElem = /spannkopf/i.test(`${p.title} ${p.category}`) && !/adapter/i.test(p.title);
    const isRectElem = /vierkant|sechskant|backenmodul|manok|hydrok|weich/i.test(`${p.title} ${p.category}`);

    for (const t of terms) {
      if (t === p.matLow && p.matLow) {
        score += 12;
      } else if (t === String(p.clampDiaMm) || t === `ø${p.clampDiaMm}`) {
        score += 5;
      } else if (p.titleLow.includes(t)) {
        score += 2.4;
      } else if (p.catLow.includes(t)) {
        score += 1.4;
      } else if (p.text.includes(t)) {
        score += 0.8;
      }
    }

    // Penalize undersized chuck accessories (e.g. vario quick Gr. 52) when workpiece OD clearly exceeds their chuck size
    if (maxOd >= 20 && !isIdElem) {
      const szM = String(p.size || p.title || "").match(/\b(?:gr(?:öße|\.)?\s*|size\s*)?(\d{2,3})\b/i);
      const itemSize = szM ? Number(szM[1]) : 0;
      const isSizedChuckAcc = /vario\s*quick|anschlag|grundscheibe|spannkopf|futter/i.test(`${p.title} ${p.category}`);
      if (isSizedChuckAcc && itemSize >= 26 && itemSize <= 200 && itemSize < maxOd) {
        score -= 8;
      }
    }

    // Numeric clamping diameter match with OD vs ID awareness
    if (dias.length && p.clampRange) {
      const [lo, hi] = p.clampRange;
      for (const d of dias) {
        const isIdOnly = idSet.has(d) && !odSet.has(d);
        const isOdOnly = odSet.has(d) && !idSet.has(d);
        if (Math.abs(lo - d) <= 0.5 && Math.abs(hi - d) <= 0.5) {
          if (isIdOnly && isOdElem) score -= 4;
          else if (isOdOnly && isIdElem) score -= 4;
          else score += 8;
        } else if (d >= lo && d <= hi) {
          if (isIdOnly && isOdElem) score -= 1;
          else if (isOdOnly && isIdElem) score -= 1;
          else score += 3;
        }
      }
    }

    // Rectangular / prismatic workpiece boost (square/hex collets, 2-jaw modules, MANOK/HYDROK)
    if (rects.length) {
      if (isRectElem) score += 5;
      if (geom.maxRectDiagonalMm && p.clampRange) {
        const [lo, hi] = p.clampRange;
        if (geom.maxRectDiagonalMm >= lo && geom.maxRectDiagonalMm <= hi) score += 3;
      }
    }
    return { p, score };
  })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score);

  const out = [];
  const perGroup = new Map();
  for (const s of scored) {
    const g = s.p.group || "sonstige";
    const n = perGroup.get(g) || 0;
    if (n >= 5) continue;
    perGroup.set(g, n + 1);
    out.push(s.p);
    if (out.length >= top) break;
  }
  shopCache.set(cacheKey, out);
  if (shopCache.size > 200) {
    const first = shopCache.keys().next().value;
    shopCache.delete(first);
  }
  return out;
}

let CATALOG = [];
let HERO = {};
try {
  const catRaw = JSON.parse(fs.readFileSync(CATALOG_JSON, "utf8"));
  CATALOG = Array.isArray(catRaw) ? catRaw : [];
  console.log(`Katalog geladen: ${CATALOG.length} Produkte`);
} catch (e) {
  console.warn("Katalog nicht geladen:", e.message);
}
try {
  const mapRaw = JSON.parse(fs.readFileSync(MAP_JSON, "utf8"));
  if (Array.isArray(mapRaw)) {
    for (const m of mapRaw) {
      if (m && m.name && m.image) HERO[m.name] = m.image;
    }
  }
  console.log(`Hero-Map geladen: ${Object.keys(HERO).length} Einträge`);
} catch (e) {
  console.warn("Hero-Map nicht geladen:", e.message);
}

const CANONICAL_HERO = {
  "inoflex vf": "hero_262.jpg",
  "inoflex vd": "hero_136.jpg",
  "inoflex vt-s": "hero_136.jpg",
  "inoflex": "hero_136.jpg",
  "inozet": "prod_backenmodul.png",
  "b-tex": "prod_btex.png",
  "b-top3": "hero_150.jpg",
  "b-top": "hero_146.jpg",
  "manok plus": "hero_246.jpg",
  "manok": "hero_242.jpg",
  "hydrok": "hero_254.jpg",
  "torok": "hero_124.jpg",
  "exzenterfutter": "prod_exzenter.png",
  "microspanndorn": "prod_microspanndorn.png",
  "mando t211": "hero_178.jpg",
  "mando t212": "hero_178.jpg",
  "mando g211": "hero_212.jpg",
  "mando adapt": "hero_272.jpg",
  "mando iq": "prod_toplus_iq.png",
  "maxxos t212": "prod_maxxos_t212.png",
  "maxxos t211": "hero_216.jpg",
  "maxxos": "prod_maxxos_t212.png",
  "spanntop nova": "hero_94.jpg",
  "spanntop nova kombi axzug": "hero_94.jpg",
  "spanntop nova kombi axfix": "hero_94.jpg",
  "spanntop mini": "hero_74.jpg",
  "spanntop mini axzug": "hero_74.jpg",
  "spanntop mini axfix": "hero_74.jpg",
  "toplus iq": "prod_toplus_iq.png",
  "toplus ac": "prod_ac_line.png",
  "toplus mini": "hero_28.jpg",
  "toplus premium": "hero_48.jpg",
  "toplus kombi": "hero_60.jpg",
  "toplus nova": "hero_60.jpg",
  "toplus": "hero_60.jpg",
  "docklock": "prod_docklock_ac.png",
  "centrotex s4": "prod_centrotex_s4.png",
  "centrotex ac": "prod_ac_line.png",
  "centrotex s": "prod_centrotex_s.png",
  "centrotex m": "prod_btex.png",
  "centrotex": "prod_centrotex_s4.png",
  "mandotex": "prod_mandotex.png",
  "centrex duo": "prod_centrex_duo.png",
  "handling line": "prod_handling_line.jpg",
  "monteq": "hero_372.jpg",
  "ms dock": "prod_ms_hs_dock.jpg",
  "hs dock": "prod_ms_hs_dock.jpg",
  "magnetmodul": "prod_magnetmodul.png",
  "backenmodul": "prod_backenmodul.png",
  "stirnmitnehmer": "prod_stirnmitnehmer.png",
  "morsekegel": "prod_morsekegel.png",
  "spannkopf-adapter": "prod_spannkopf_adapter.png",
  "spannkopf-wechselvorrichtung": "80179.jpg",
  "wechselvorrichtung": "80179.jpg",
  "ausdrehring": "prod_spannkopf.png",
  "spannkopf": "prod_spannkopf.png",
  "segmentspannbüchse": "prod_segmentbuechse.png",
  "vario": "prod_vario.png",
  "mehrspindler": "prod_mehrspindler.png",
  "vorschubzange": "prod_mehrspindler.png",
  "spanntürme": "80034.jpg",
  "spannturm": "80034.jpg",
  "mehrfachspannplatte": "80034.jpg",
  "spindelflansch": "prod_centrotex_s.png",
  "zugrohradapter": "prod_centrotex_s.png",
  "pflege": "prod_pflegeset.png",
  "abstreifer": "prod_pflegeset.png",
  "testit": "hero_338.jpg",
  "test module": "hero_338.jpg",
};

function getHeroForProduct(name) {
  const lower = (name || "").toLowerCase().trim();
  const keys = Object.keys(CANONICAL_HERO).sort((a, b) => b.length - a.length);
  for (const k of keys) {
    if (lower.includes(k)) return CANONICAL_HERO[k];
  }
  if (HERO[name] && HERO[name] !== "hero_458.jpg") return HERO[name];
  return HERO[name] || null;
}

function getCounts() {
  return {
    kb: KB.length,
    catalog: CATALOG.length,
    shop: SHOP.length,
    images: Object.keys(IMAGES).length,
    heroMap: Object.keys(HERO).length,
  };
}

module.exports = {
  IMAGES,
  KB,
  CATALOG,
  SHOP,
  HERO,
  tokenize,
  buildBm25Index,
  scoreBm25,
  expandQueryTerms,
  extractDiameters,
  extractDiametersByRole,
  extractGeometry,
  parseDiaRange,
  retrieveKb,
  retrieveKbHybrid,
  buildKbContext,
  buildKbContextHybrid,
  retrieveShop,
  getHeroForProduct,
  getCounts,
};
