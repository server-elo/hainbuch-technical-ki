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
  PDFS_FULL_JSON,
  METALL_TABELLEN_JSON,
  CNC_MASCHINEN_JSON,
  WARTUNG_DIAGNOSE_JSON,
  WETTBEWERB_JSON,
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
  [/testit|mess|spannkraftmess|prüf|pruef/i, ["testit", "test module", "test modul", "toplus iq"]],
  [/pflegeset|wartung|fettpresse|spezialfett|schmier/i, ["pflege", "wartungsset", "fett"]],
  [/ausdrehring|selbstausdreh|weich.*spannkopf/i, ["ausdrehring", "spannkopf", "toplus", "spanntop"]],
  [/spindelflansch|zugrohr|din\s*55026|a2-?5|a2-?6|a2-?8|kurzkegel/i, ["spindelflansch", "zugrohradapter", "centrotex"]],
  [/vario\s*part|werkstückanschlag|anschlagpaket|endmaß/i, ["vario part", "vario", "anschlag"]],
  [/maxxos\s*t212|sechskant.*dorn|se.*büchse/i, ["maxxos t212", "maxxos", "segmentspannbüchse"]],
  [/mando\s*t812|radialspann.*ohne\s*axialzug|abgreif.*dorn/i, ["mando t812", "mando adapt", "segmentspannbüchse"]],
  [/b[\s-]*tex|schnellwechsel.*backen/i, ["b-tex", "b-top", "backenfutter"]],
  [/wechselvorrichtung|rs[\s-]*schlüssel|montagehilfe/i, ["wechselvorrichtung", "monteq", "spannkopf"]],
  [/mehrfachspann|spannturm|spannpyramide|mehrfach[\s-]*spannung/i, ["mehrfachspannplatten", "spannturm", "hydrok", "manok", "docklock"]],
  [/abstreifer|dichtring|dichtsatz|ersatzteil|verschleißteil|zugbolzen/i, ["abstreifer", "pflege", "wartungsset"]],
  [/vorschubzange|spannzange/i, ["vorschubzange", "mehrspindler", "spanntop"]],
  [/emag|vsc\s*\d|vl\s*\d/i, ["emag", "spanntop nova", "maschinenspezifisch"]],
  [/index\s*(?:g|c|abc|r|ms)\d|traub\s*tn/i, ["index", "traub", "toplus mini", "spanntop"]],
  [/lehmann|rundtisch|teilachse\s*(?:507|510|520|530|91)/i, ["lehmann", "toplus mini", "spanntop mini"]],
  [/cfk|carbon|leichtbau/i, ["manok plus cfk", "torok cfk", "sonderlösung"]],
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
function retrieveShop(query, top = 20, queryVec = null) {
  const terms = expandQueryTerms(query).slice(0, 16);
  const geom = extractGeometry(query);
  const dias = geom.all;
  const rects = geom.rects;
  if (!terms.length && !dias.length && !rects.length && !queryVec) return [];
  const cacheKey = !queryVec
    ? terms.slice().sort().join("|") +
      "@" + dias.join(",") +
      "/" + geom.od.join(",") +
      "/" + geom.id.join(",") +
      "#" + (geom.maxRectDiagonalMm || "") +
      ":" + top
    : null;
  if (cacheKey) {
    const cached = shopCache.get(cacheKey);
    if (cached) return cached;
  }
  const odSet = new Set(geom.od);
  const idSet = new Set(geom.id);
  const maxOd = geom.od.length ? Math.max(...geom.od) : 0;

  // Semantic 384d ONNX vector hits across all 4,703 Shop SKUs when queryVec is available
  const shopSemScores = new Map();
  if (queryVec) {
    for (const h of searchSemantic("shop", queryVec, 45, 0.34)) {
      shopSemScores.set(h.idx, h.score);
    }
  }

  const scored = SHOP.map((p, idx) => {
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

    // Fuse 384d Shop-SKU semantic cosine similarity
    const sem = shopSemScores.get(idx) || 0;
    if (sem > 0) score += sem * 6.5;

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
  if (cacheKey) {
    shopCache.set(cacheKey, out);
    if (shopCache.size > 200) {
      const first = shopCache.keys().next().value;
      shopCache.delete(first);
    }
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
  "manok plus cfk": "prod_manok_cfk.jpg",
  "manok plus": "hero_246.jpg",
  "manok": "hero_242.jpg",
  "hydrok cfk": "hero_254.jpg",
  "hydrok": "hero_254.jpg",
  "torok cfk": "prod_torok_cfk.jpg",
  "torok": "hero_124.jpg",
  "exzenterfutter": "prod_exzenter.png",
  "microspanndorn": "prod_microspanndorn.png",
  "mando t812": "prod_mando_t812.jpg",
  "mando t211": "hero_178.jpg",
  "mando t212": "hero_178.jpg",
  "mando g211": "hero_212.jpg",
  "mando adapt": "hero_272.jpg",
  "mando iq": "prod_toplus_iq.png",
  "maxxos t212": "prod_maxxos_t212.png",
  "maxxos t211": "hero_216.jpg",
  "maxxos": "prod_maxxos_t212.png",
  "pl lehmann": "prod_lehmann_mini.jpg",
  "für pl lehmann": "prod_lehmann_mini.jpg",
  "lehmann rund": "prod_lehmann_mini.jpg",
  "lehmann": "prod_lehmann_mini.jpg",
  "emag spanntop": "prod_emag_spanntop.jpg",
  "für emag": "prod_emag_spanntop.jpg",
  "für index": "prod_emag_spanntop.jpg",
  "für traub": "prod_emag_spanntop.jpg",
  "maschinenspezifische spannfutter": "prod_emag_spanntop.jpg",
  "emag": "prod_emag_spanntop.jpg",
  "index": "prod_emag_spanntop.jpg",
  "traub": "prod_emag_spanntop.jpg",
  "spanntop nova": "hero_94.jpg",
  "spanntop nova kombi axzug": "hero_94.jpg",
  "spanntop nova kombi axfix": "hero_94.jpg",
  "spanntop mini": "hero_74.jpg",
  "spanntop mini axzug": "hero_74.jpg",
  "spanntop mini axfix": "hero_74.jpg",
  "toplus iq": "prod_toplus_iq.png",
  "toplus ac": "prod_ac_line.png",
  "toplus mini": "hero_28.jpg",
  "toplus premium": "prod_toplus_premium.jpg",
  "toplus kombi": "hero_60.jpg",
  "toplus nova": "hero_60.jpg",
  "toplus": "hero_60.jpg",
  "docklock zubehör": "prod_docklock_zubehoer.jpg",
  "nullpunktspannsystem zubehör": "prod_docklock_zubehoer.jpg",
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
  "spannbacken": "prod_spannbacken.jpg",
  "aufsatzbacken": "prod_spannbacken.jpg",
  "stirnmitnehmer": "prod_stirnmitnehmer.png",
  "morsekegel": "prod_morsekegel.png",
  "spannkopf-adapter": "prod_spannkopf_adapter.png",
  "spannkopf-wechselvorrichtung": "80179.jpg",
  "wechselvorrichtung": "80179.jpg",
  "ausdrehring": "prod_ausdrehringe.jpg",
  "spannkopf": "prod_spannkopf.png",
  "spannköpfe": "prod_spannkopf.png",
  "kopfbohrung": "prod_spannkopf.png",
  "segmentspannbüchsen se": "prod_segmentbuechse_se.jpg",
  "segmentspannbüchse se": "prod_segmentbuechse_se.jpg",
  "segmentspannbüchse": "prod_segmentbuechse.png",
  "vario part": "prod_vario.png",
  "vario": "prod_vario.png",
  "mehrspindler": "prod_mehrspindler.png",
  "vorschubzange": "prod_vorschubzangen.jpg",
  "spanntürme": "80034.jpg",
  "spannturm": "80034.jpg",
  "spannpyramide": "80034.jpg",
  "mehrfachspannplatte": "80034.jpg",
  "spindelflansch": "prod_centrotex_s.png",
  "zugrohradapter": "prod_centrotex_s.png",
  "vischer": "prod_vischer_bolli.jpg",
  "bolli": "prod_vischer_bolli.jpg",
  "pflege": "prod_pflegeset.png",
  "wartungsset": "prod_pflegeset.png",
  "abstreifer": "prod_ersatzteile.jpg",
  "dichtring": "prod_ersatzteile.jpg",
  "ersatzteil": "prod_ersatzteile.jpg",
  "testit": "hero_338.jpg",
  "test module": "hero_338.jpg",
};

function getCanonicalHeroForProduct(name) {
  const lower = (name || "").toLowerCase().trim();
  if (!lower) return null;
  const keys = Object.keys(CANONICAL_HERO).sort((a, b) => b.length - a.length);
  for (const k of keys) {
    if (lower.includes(k)) return CANONICAL_HERO[k];
  }
  return null;
}

function getHeroForProduct(name) {
  const canonical = getCanonicalHeroForProduct(name);
  if (canonical) return canonical;
  if (HERO[name] && HERO[name] !== "hero_458.jpg") return HERO[name];
  return HERO[name] || null;
}

// ── Official HAINBUCH PDF & Hauptkatalog Full-Text Index (RAM + BM25 + 384d ONNX) ──
let PDF_DOCS = [];
let PDF_BM25 = { indexed: [], idf: new Map(), avgLen: 1 };
let PDF_META = { totalPdfs: 0, totalPages: 0, totalMaterialNumbers: 0 };
try {
  if (fs.existsSync(PDFS_FULL_JSON)) {
    const rawPdfs = JSON.parse(fs.readFileSync(PDFS_FULL_JSON, "utf8"));
    const list = Array.isArray(rawPdfs) ? rawPdfs : (rawPdfs && Array.isArray(rawPdfs.pdfs) ? rawPdfs.pdfs : []);
    PDF_DOCS = list.map((d) => {
      const pagesText = (d.pages || []).map((p) => p.text || "").join("\n\n");
      return {
        ...d,
        _pagesText: pagesText,
        _searchText: `${d.title || ""} ${d.extractedHeading || ""} ${d.filename || ""} ${d.category || ""} ${(d.matnr || []).join(" ")} ${pagesText}`.toLowerCase(),
        _titleLow: `${d.title || ""} ${d.extractedHeading || ""} ${d.filename || ""}`.toLowerCase(),
      };
    });
    PDF_BM25 = buildBm25Index(PDF_DOCS, (d) => [
      { text: `${d.title || ""} ${d.extractedHeading || ""}`, weight: 3.5 },
      { text: `${d.category || ""} ${d.summary || ""}`, weight: 2.0 },
      { text: (d.matnr || []).join(" "), weight: 4.0 },
      { text: d._pagesText.slice(0, 12000), weight: 1.0 },
    ]);
    PDF_META = {
      totalPdfs: PDF_DOCS.length,
      totalPages: rawPdfs.totalPages || PDF_DOCS.reduce((s, d) => s + (d.pageCount || 0), 0),
      totalMaterialNumbers: rawPdfs.totalMaterialNumbers || PDF_DOCS.reduce((s, d) => s + (d.matnr ? d.matnr.length : 0), 0),
    };
    console.log(`PDF-JSON-Index geladen: ${PDF_DOCS.length} PDFs (${PDF_META.totalPages} Seiten, ${PDF_META.totalMaterialNumbers} Mat.-Nr., BM25 aktiv)`);
  }
} catch (e) {
  console.warn("PDF-JSON-Index nicht geladen:", e.message);
}

function searchPdfDocs({ query = "", category = "all", limit = 100 } = {}) {
  const q = String(query || "").trim().toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  const catFilter = String(category || "all").trim();
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 100));

  const categoryCounts = { all: 0 };
  const matched = [];

  for (const doc of PDF_DOCS) {
    let score = 1;
    let matchSnippet = doc.summary || "";
    if (terms.length > 0) {
      let allHit = true;
      score = 0;
      for (const term of terms) {
        if (!doc._searchText.includes(term)) {
          allHit = false;
          break;
        }
        if (doc._titleLow.includes(term)) score += 10;
        else if ((doc.matnr || []).some((m) => String(m).includes(term))) score += 15;
        else score += 3;
      }
      if (!allHit) continue;
      for (const p of doc.pages || []) {
        const idx = (p.text || "").toLowerCase().indexOf(terms[0]);
        if (idx !== -1) {
          const start = Math.max(0, idx - 60);
          const end = Math.min((p.text || "").length, idx + 220);
          matchSnippet = `S. ${p.page}: ${(start > 0 ? "…" : "")}${(p.text || "").slice(start, end).replace(/\n+/g, " ").trim()}${end < (p.text || "").length ? "…" : ""}`;
          break;
        }
      }
    }

    categoryCounts.all++;
    categoryCounts[doc.category] = (categoryCounts[doc.category] || 0) + 1;
    if (catFilter !== "all" && doc.category !== catFilter) continue;

    matched.push({
      score,
      item: {
        id: doc.id,
        filename: doc.filename,
        title: doc.title,
        extractedHeading: doc.extractedHeading,
        category: doc.category,
        sourceUrl: doc.sourceUrl,
        pdfUrl: doc.sourceUrl || doc.pdfUrl,
        image: doc.image,
        sizeBytes: doc.sizeBytes,
        pageCount: doc.pageCount,
        matnrCount: (doc.matnr || []).length,
        matnr: (doc.matnr || []).slice(0, 12),
        specs: doc.specs || {},
        summary: matchSnippet,
      },
    });
  }

  matched.sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title, "de", { numeric: true }));

  return {
    items: matched.slice(0, safeLimit).map((m) => m.item),
    total: matched.length,
    totalPdfs: PDF_META.totalPdfs,
    totalPages: PDF_META.totalPages,
    totalMaterialNumbers: PDF_META.totalMaterialNumbers,
    categoryCounts,
  };
}

function getPdfDocById(idOrFilename) {
  const needle = String(idOrFilename || "").trim().toLowerCase();
  if (!needle) return null;
  const doc = PDF_DOCS.find(
    (d) =>
      d.id.toLowerCase() === needle ||
      d.filename.toLowerCase() === needle ||
      d.filename.replace(/\.pdf$/i, "").toLowerCase() === needle
  );
  if (!doc) return null;
  const { _searchText, _titleLow, _pagesText, ...clean } = doc;
  return clean;
}

// ── DIN / ISO Metall- & Werkstatt-Normtabellen (RAM + BM25 + 384d ONNX) ──
let METALL_TABELLEN = { title: "", version: "1.0.0", sections: [] };
let METALL_BM25 = { indexed: [], idf: new Map(), avgLen: 1 };
let METALL_META = { totalTables: 0, totalRows: 0 };
try {
  if (fs.existsSync(METALL_TABELLEN_JSON)) {
    const rawMetall = JSON.parse(fs.readFileSync(METALL_TABELLEN_JSON, "utf8"));
    if (rawMetall && Array.isArray(rawMetall.sections)) {
      METALL_TABELLEN = rawMetall;
      METALL_BM25 = buildBm25Index(rawMetall.sections, (sec) => [
        { text: `${sec.title || ""} ${sec.norm || ""}`, weight: 3.0 },
        { text: `${sec.category || ""} ${sec.summary || ""}`, weight: 1.6 },
        { text: (sec.rows || []).map((r) => Object.values(r).join(" ")).join(" "), weight: 1.0 },
      ]);
      const totalRows = rawMetall.sections.reduce((s, sec) => s + (Array.isArray(sec.rows) ? sec.rows.length : 0), 0);
      METALL_META = { totalTables: rawMetall.sections.length, totalRows };
      console.log(`Metall-Normtabellen geladen: ${rawMetall.sections.length} Tabellen (${totalRows} Einträge, BM25 aktiv)`);
    }
  }
} catch (e) {
  console.warn("Metall-Normtabellen nicht geladen:", e.message);
}

function searchMetallTabellen({ query = "", category = "all" } = {}) {
  const q = String(query || "").trim().toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  const catFilter = String(category || "all").trim();

  const categoryCounts = { all: 0 };
  const matchedSections = [];

  for (const sec of METALL_TABELLEN.sections || []) {
    const headerBlob = `${sec.title || ""} ${sec.category || ""} ${sec.norm || ""} ${sec.summary || ""}`.toLowerCase();
    const allRows = Array.isArray(sec.rows) ? sec.rows : [];
    let filteredRows = allRows;

    if (terms.length > 0) {
      const headerMatchesAll = terms.every((t) => headerBlob.includes(t));
      const rowMatches = allRows.filter((row) => {
        const rowBlob = `${headerBlob} ${Object.values(row).join(" ").toLowerCase()}`;
        return terms.every((t) => rowBlob.includes(t));
      });
      if (rowMatches.length > 0) {
        filteredRows = rowMatches;
      } else if (!headerMatchesAll) {
        continue;
      }
    }

    categoryCounts.all++;
    categoryCounts[sec.category] = (categoryCounts[sec.category] || 0) + 1;
    if (catFilter !== "all" && sec.category !== catFilter) continue;

    matchedSections.push({
      ...sec,
      totalRows: allRows.length,
      rows: filteredRows,
    });
  }

  return {
    title: METALL_TABELLEN.title,
    description: METALL_TABELLEN.description,
    version: METALL_TABELLEN.version,
    totalSections: (METALL_TABELLEN.sections || []).length,
    totalRows: METALL_META.totalRows,
    categoryCounts,
    sections: matchedSections,
  };
}

/**
 * Deep-RAG retrieval across all 244 HAINBUCH PDFs (12,061 individually vectorized pages):
 * Fuses BM25 + document-level ('pdfs') + page-level ('pdfPages') 384d ONNX vectors + exact Mat.-Nr. boost.
 */
function retrievePdfSources(question, queryVec = null, top = 4) {
  if (!PDF_DOCS.length) return [];
  const q = String(question || "").trim();
  if (!q) return [];
  const qLow = q.toLowerCase();
  const matHits = q.match(/\b[1-6]0\d{6}\b/g) || [];
  const rawTokens = tokenize(q).filter((t) => t.length >= 3);
  const specialCodes = (qLow.match(/\b(?:kk\d{1,2}|ap\d{3}|a2-\d{1,2}|d01|t211|t212|t812|g211|iq|ac|cfk|emag|index|traub|lehmann|gildemeister|schütte|schuette|tornos|wickman|docklock|monteq|testit|microdorn|hydrok|manok|torok|inoflex|centrotex|mandotex|centrex|b-top3?|b-tex|hainbox|vario|vischer|bolli|marbach|miete|patente|mehrspindler|pflegeset|hauptkatalog|exzenterfutter|hsw|spindelanschluss|spannkopf|segmentspannbüchse|aerospace|verzahnen|medical|automotive|defense|betriebsanleitung|ausdrehanleitung)\b/g) || []);
  const terms = Array.from(new Set([...matHits, ...specialCodes, ...rawTokens])).slice(0, 10);

  const bm25Map = new Map();
  if (terms.length) {
    const bm25Hits = scoreBm25(PDF_BM25, terms).slice(0, 18);
    const maxBm = bm25Hits[0]?.score || 1;
    for (const h of bm25Hits) {
      bm25Map.set(h.idx, (h.score / maxBm) * 14);
    }
  }

  const pageVecHits = queryVec ? searchSemantic("pdfPages", queryVec, 24, 0.32) : [];
  const pageSemByKey = new Map();
  const docSemFromPages = new Map();
  for (const h of pageVecHits) {
    if (typeof h.docIdx !== "number" || typeof h.page !== "number") continue;
    pageSemByKey.set(`${h.docIdx}:${h.page}`, h.score);
    const prev = docSemFromPages.get(h.docIdx) || 0;
    if (h.score > prev) docSemFromPages.set(h.docIdx, h.score);
  }
  const docSemScores = new Map();
  if (queryVec) {
    for (const h of searchSemantic("pdfs", queryVec, 12, 0.30)) {
      docSemScores.set(h.idx, h.score);
    }
  }
  if (!terms.length && !pageSemByKey.size && !docSemScores.size) return [];

  const scoredPages = [];
  const seenKeys = new Set();

  for (let docIdx = 0; docIdx < PDF_DOCS.length; docIdx++) {
    const doc = PDF_DOCS[docIdx];
    let docScore = bm25Map.get(docIdx) || 0;

    for (const m of matHits) {
      if ((doc.matnr || []).includes(m)) docScore += 35;
    }
    for (const t of terms) {
      if (doc._titleLow.includes(t)) docScore += 6;
      else if (doc._searchText.includes(t)) docScore += 2;
    }
    const semDoc = docSemScores.get(docIdx) || 0;
    const semBestPage = docSemFromPages.get(docIdx) || 0;
    docScore += semDoc * 12 + semBestPage * 18;
    if (docScore < 6) continue;

    let bestPage = null;
    let bestPageScore = -1;

    for (const p of doc.pages || []) {
      const pLow = (p.text || "").toLowerCase();
      let pScore = (pageSemByKey.get(`${docIdx}:${p.page}`) || 0) * 26;
      for (const t of terms) {
        if (pLow.includes(t)) pScore += matHits.includes(t) ? 14 : 2.5;
      }
      if (pScore > bestPageScore) {
        bestPageScore = pScore;
        bestPage = p;
      }
    }
    if (!bestPage && (semDoc >= 0.28 || semBestPage >= 0.26) && doc.pages && doc.pages.length > 0) {
      bestPage = doc.pages[0];
      bestPageScore = Math.max(semDoc, semBestPage) * 14;
    }

    if (bestPage && bestPageScore > 0) {
      const key = `${docIdx}:${bestPage.page}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      const pText = String(bestPage.text || "");
      const anchorTerm = matHits.find((m) => pText.includes(m)) || terms.find((t) => pText.toLowerCase().includes(t));
      const idx = anchorTerm ? pText.toLowerCase().indexOf(anchorTerm.toLowerCase()) : 0;
      const start = Math.max(0, idx - 80);
      const rawSnippet = pText.slice(start, start + 320).replace(/\s+/g, " ").trim();
      const snippet = `${start > 0 ? "…" : ""}${rawSnippet}${start + 320 < pText.length ? "…" : ""}`;
      scoredPages.push({
        score: Number((docScore + bestPageScore).toFixed(2)),
        docId: doc.id,
        title: doc.title,
        category: doc.category,
        page: bestPage.page,
        pageCount: doc.pageCount,
        snippet,
        sourceUrl: doc.sourceUrl || doc.pdfUrl || "https://www.hainbuch.com/service/downloads/",
        image: doc.image,
      });
    }
  }

  scoredPages.sort((a, b) => b.score - a.score);
  return scoredPages.slice(0, top);
}

/**
 * Format verified PDF & manual Deep-RAG excerpts with official https://www.hainbuch.com/... source URLs.
 */
function buildPdfRagContext(question, top = 3, queryVec = null) {
  const picked = retrievePdfSources(question, queryVec, top);
  if (!picked.length) return "";
  const lines = picked.map(
    (s) => `- [PDF: ${s.title}, S. ${s.page}](${s.sourceUrl}): ${s.snippet}`
  );
  return `\n\nVERIFIZIERTE HAINBUCH PDF-, BETRIEBSANLEITUNGS- & HAUPTKATALOG-AUSZÜGE (Deep-RAG über ${PDF_META.totalPdfs} offizielle Dokumente / ${PDF_META.totalPages} einzeln vektorisierte Seiten / ${PDF_META.totalMaterialNumbers} Mat.-Nr.):\n${lines.join("\n")}`;
}

/**
 * Hybrid BM25 + 384d Multilingual ONNX + DIN/ISO term retrieval across 28 structured Metal & CNC norm tables.
 */
function buildMetallRagContext(question, top = 2, queryVec = null) {
  const sections = METALL_TABELLEN.sections || [];
  if (!sections.length) return "";
  const qLow = String(question || "").toLowerCase().trim();
  if (!qLow) return "";

  const techTerms = Array.from(
    new Set([
      ...(qLow.match(/\b(?:m\d{1,3}(?:\s*x\s*\d(?:[.,]\d{1,2})?)?|g\s*\d\/\d"?|\d\/\d"-\d{2}\s*(?:npt|unc|unf)|din\s*\d{2,5}|iso\s*\d{3,5}|kk\d{1,2}|a2-\d{1,2}|ap\d{3}|hsk-[ae]\s*\d{2,3}|sk\s*\d{2}|vdi\s*\d{2}|bmt\s*\d{2}|capto\s*c\d|mk\s*[0-6]|42crmo4|16mncr5|100cr6|c45|s235jr|1\.4301|1\.4404|ti6al4v|inconel|almgsi|cuzn|gjl|gjs|\d{2}\s*hrc|ra\s*\d(?:[.,]\d)?|cbn|pkd|vhm|hss|8\.8|10\.9|12\.9)\b/gi) || []),
      ...tokenize(qLow).filter((t) =>
        /^(gewinde|kernloch|kernlochdurchmesser|senkung|freistich|sicherungsring|passfeder|spindelnase|kurzkegel|schnittdaten|schnittgeschwindigkeit|kienzle|härte|rockwell|vickers|brinell|rauheit|oberfläche|allgemeintoleranz|passung|formtoleranz|lagetoleranz|rundlauf|rattern|polygon|fliehkraft|drehzahl|vorschub|auskragung|werkstoff|titan|edelstahl|aluminium|messing|grauguss|hartdrehen|stahlsorten|wärmebehandlung|einsatzhärten|vergüten|nitrieren|wälzlager|kugellager|verzahnung|modul|reibzugabe|bohren|reiben|kühlschmierstoff|emulsion|messmittel|messschieber|bügelmessschraube|hydraulik|pneumatik|schneidstoff|beschichtung|morsekegel|kegelverhältnis|anzugsmoment|drehmoment|festigkeitsklasse|schrauben|schraube)$/.test(t)
      ),
    ])
  ).slice(0, 8);

  const vecScores = new Map();
  if (queryVec) {
    for (const h of searchSemantic("metall", queryVec, 5, 0.28)) {
      vecScores.set(h.idx, h.score);
    }
  }
  const hasStrongSem = [...vecScores.values()].some((s) => s >= 0.36);
  if (!techTerms.length && !hasStrongSem) return "";

  const bm25Map = new Map();
  if (techTerms.length) {
    const bm25Hits = scoreBm25(METALL_BM25, techTerms).slice(0, 10);
    const maxBm = bm25Hits[0]?.score || 1;
    for (const h of bm25Hits) {
      bm25Map.set(h.idx, (h.score / maxBm) * 8);
    }
  }

  const hits = [];
  for (let secIdx = 0; secIdx < sections.length; secIdx++) {
    const sec = sections[secIdx];
    const headerBlob = `${sec.title} ${sec.norm} ${sec.category} ${sec.summary}`.toLowerCase();
    const matchedRows = [];
    let secScore = bm25Map.get(secIdx) || 0;

    for (const t of techTerms) {
      if (headerBlob.includes(t)) secScore += 4;
    }
    const sem = vecScores.get(secIdx) || 0;
    if (sem > 0) secScore += sem * 14;

    for (const row of sec.rows || []) {
      const rowBlob = Object.values(row).join(" ").toLowerCase();
      let rowScore = 0;
      for (const t of techTerms) {
        if (rowBlob.includes(t)) rowScore += 5;
      }
      if (rowScore > 0) matchedRows.push({ row, rowScore });
    }

    if (matchedRows.length === 0 && secScore < 5) continue;
    matchedRows.sort((a, b) => b.rowScore - a.rowScore);
    const rowsToShow = (matchedRows.length ? matchedRows.slice(0, 4).map((x) => x.row) : sec.rows.slice(0, 3))
      .map((r) => Object.entries(r).map(([k, v]) => `${k}: ${v}`).join(" | "));
    hits.push({
      score: secScore + (matchedRows[0]?.rowScore || 0) + Math.min(matchedRows.length, 3),
      text: `- ${sec.title} (${sec.norm}):\n  ${rowsToShow.join("\n  ")}`,
    });
  }

  hits.sort((a, b) => b.score - a.score);
  const picked = hits.slice(0, top);
  if (!picked.length) return "";
  return `\n\nDIN / ISO METALL- & WERKSTATT-NORMDATEN (verifiziertes Referenz-JSON aus ${METALL_META.totalTables} Normtabellen):\n${picked.map((x) => x.text).join("\n")}`;
}

// ── CNC-Maschinen & Spindelanschlüsse (47 Maschinen, 15 Hersteller, 9 Spindelnormen) ──
let CNC_MASCHINEN = { title: "", version: "1.0.0", spindleStandards: [], machines: [] };
try {
  if (fs.existsSync(CNC_MASCHINEN_JSON)) {
    const rawMach = JSON.parse(fs.readFileSync(CNC_MASCHINEN_JSON, "utf8"));
    if (rawMach && Array.isArray(rawMach.machines)) {
      CNC_MASCHINEN = rawMach;
      console.log(
        `CNC-Maschinen-Datenbank geladen: ${rawMach.machines.length} Maschinen (${(rawMach.spindleStandards || []).length} Spindelnormen)`
      );
    }
  }
} catch (e) {
  console.warn("CNC-Maschinen-Datenbank nicht geladen:", e.message);
}

// ── Wartung, DIN EN 1550 & Störungsdiagnose (28 strukturierte Einträge) ──
let WARTUNG_DIAGNOSE = {
  title: "",
  version: "1.0.0",
  maintenanceSchedule: [],
  lubricantsAndTools: [],
  mountingAndDin1550: {},
  troubleshooting: [],
};
let MAINTENANCE_FLAT = [];
try {
  if (fs.existsSync(WARTUNG_DIAGNOSE_JSON)) {
    const rawMaint = JSON.parse(fs.readFileSync(WARTUNG_DIAGNOSE_JSON, "utf8"));
    if (rawMaint && Array.isArray(rawMaint.troubleshooting)) {
      WARTUNG_DIAGNOSE = rawMaint;
      MAINTENANCE_FLAT = [
        ...(rawMaint.maintenanceSchedule || []).map((x) => ({
          kind: "schedule",
          id: x.id,
          title: `Wartungsintervall: ${x.interval} — ${x.scope}`,
          summary: `${x.lubricantsAndMatnr?.length ? `Mat.-Nr.: ${x.lubricantsAndMatnr.join(", ")} | ` : ""}${(x.tasks || []).join(" ")} Prüfmerkmal: ${x.checkMetric || ""}`,
          searchBlob: `${x.interval} ${x.scope} ${(x.tasks || []).join(" ")} ${(x.lubricantsAndMatnr || []).join(" ")} ${x.checkMetric || ""}`.toLowerCase(),
        })),
        ...(rawMaint.lubricantsAndTools || []).map((x) => ({
          kind: "lubricant",
          id: x.id,
          title: `${x.name} (Mat.-Nr. ${(x.matnr || []).join(", ")})`,
          summary: `Einsatz: ${x.applicableProducts}. ${x.engineeringNotes}`,
          searchBlob: `${x.name} ${(x.matnr || []).join(" ")} ${x.applicableProducts} ${x.engineeringNotes}`.toLowerCase(),
        })),
        {
          kind: "din1550",
          id: "mounting-din-1550",
          title: "Montage, Ausrichten, Axzug vs. Axfix & Spannkraftprüfung nach DIN EN 1550 (TESTit)",
          summary: `${rawMaint.mountingAndDin1550?.dinEn1550Summary || ""} Montage: ${(rawMaint.mountingAndDin1550?.mountingSteps || []).join(" ")} Axzug: ${rawMaint.mountingAndDin1550?.axzugVsAxfix?.axzug || ""} Axfix: ${rawMaint.mountingAndDin1550?.axzugVsAxfix?.axfix || ""}`,
          searchBlob: `montage ausrichten ausricht-set din en 1550 testit spannkraftmessung axzug axfix zugrohr ${rawMaint.mountingAndDin1550?.dinEn1550Summary || ""} ${(rawMaint.mountingAndDin1550?.testitBestPractices || []).join(" ")} ${(rawMaint.mountingAndDin1550?.mountingSteps || []).join(" ")}`.toLowerCase(),
        },
        ...(rawMaint.troubleshooting || []).map((x) => ({
          kind: "troubleshooting",
          id: x.id,
          title: `Störungsdiagnose [${x.severity}]: ${x.title}`,
          summary: `${x.recommendedMatnr?.length ? `Verifizierte Mat.-Nr.: ${x.recommendedMatnr.join(", ")} | ` : ""}Symptom: ${x.symptom} | Ursachen: ${(x.probableCauses || []).slice(0, 3).join("; ")} | Abhilfe: ${(x.correctiveActions || []).join(" ")}`,
          searchBlob: `${x.title} ${x.category} ${x.symptom} ${(x.probableCauses || []).join(" ")} ${(x.diagnosticSteps || []).join(" ")} ${(x.correctiveActions || []).join(" ")} ${(x.recommendedMatnr || []).join(" ")}`.toLowerCase(),
        })),
      ];
      console.log(
        `Wartungs- & Diagnose-Datenbank geladen: ${MAINTENANCE_FLAT.length} Einträge (${rawMaint.troubleshooting.length} Störungsdiagnosen)`
      );
    }
  }
} catch (e) {
  console.warn("Wartungs- & Diagnose-Datenbank nicht geladen:", e.message);
}

// ── Wettbewerbs-, Systemvergleichs- & Umrüst-Matrix (15 strukturierte Einträge) ──
let WETTBEWERB = {
  title: "",
  version: "1.0.0",
  systemComparisons: [],
  competitorRetrofits: [],
  roiAndDecisionGuide: {},
};
let COMPETITOR_FLAT = [];
try {
  if (fs.existsSync(WETTBEWERB_JSON)) {
    const rawComp = JSON.parse(fs.readFileSync(WETTBEWERB_JSON, "utf8"));
    if (rawComp && Array.isArray(rawComp.systemComparisons)) {
      WETTBEWERB = rawComp;
      COMPETITOR_FLAT = [
        ...(rawComp.systemComparisons || []).map((x) => ({
          kind: "comparison",
          id: x.id,
          title: `Systemvergleich: ${x.title}`,
          summary: `${x.hainbuchSystem} vs. ${x.referenceSystem} | ${Object.entries(x.keyMetrics || {}).slice(0, 3).map(([k, v]) => `${k}: ${v}`).join(" | ")} | HAINBUCH-Vorteil: ${(x.whenHainbuchWins || []).slice(0, 2).join("; ")}`,
          searchBlob: `${x.title} ${x.category} ${x.hainbuchSystem} ${x.referenceSystem} ${Object.values(x.keyMetrics || {}).join(" ")} ${(x.whenHainbuchWins || []).join(" ")} ${(x.whenAlternativeMakesSense || []).join(" ")}`.toLowerCase(),
        })),
        ...(rawComp.competitorRetrofits || []).map((x) => ({
          kind: "retrofit",
          id: x.id,
          title: `Umrüstung ${x.competitor} → HAINBUCH`,
          summary: `Bestand: ${(x.competitorSystems || []).join(", ")} → HAINBUCH: ${x.hainbuchEquivalent} | ${x.technicalComparison} | Umrüst-Pfad: ${(x.retrofitPath || []).slice(0, 2).join(" ")} | Hinweis: ${x.honestCaveat || ""}`,
          searchBlob: `${x.competitor} ${(x.competitorSystems || []).join(" ")} ${x.hainbuchEquivalent} ${x.technicalComparison} ${(x.retrofitPath || []).join(" ")} ${x.honestCaveat || ""}`.toLowerCase(),
        })),
      ];
      console.log(
        `Wettbewerbs- & Umrüst-Matrix geladen: ${COMPETITOR_FLAT.length} Einträge (${rawComp.systemComparisons.length} Systemvergleiche, ${(rawComp.competitorRetrofits || []).length} Umrüst-Pfade)`
      );
    }
  }
} catch (e) {
  console.warn("Wettbewerbs- & Umrüst-Matrix nicht geladen:", e.message);
}

function searchCncMaschinen({ query = "", manufacturer = "all" } = {}) {
  const q = String(query || "").trim().toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  const mfgFilter = String(manufacturer || "all").trim().toLowerCase();
  const manufacturerCounts = { all: 0 };
  const matched = [];
  for (const m of CNC_MASCHINEN.machines || []) {
    const blob = `${m.manufacturer} ${m.model} ${m.machineType} ${m.spindleNose} ${m.typicalDrawtube} ${m.recommendedSize} ${m.hainbuchPrimary} ${(m.hainbuchAlternatives || []).join(" ")} ${(m.verifiedMatnr || []).join(" ")} ${m.engineeringNotes}`.toLowerCase();
    if (terms.length > 0 && !terms.every((t) => blob.includes(t))) continue;
    manufacturerCounts.all++;
    manufacturerCounts[m.manufacturer] = (manufacturerCounts[m.manufacturer] || 0) + 1;
    if (mfgFilter !== "all" && m.manufacturer.toLowerCase() !== mfgFilter) continue;
    matched.push(m);
  }
  return {
    title: CNC_MASCHINEN.title,
    version: CNC_MASCHINEN.version,
    totalMachines: (CNC_MASCHINEN.machines || []).length,
    spindleStandards: CNC_MASCHINEN.spindleStandards || [],
    manufacturerCounts,
    machines: matched,
  };
}

function searchWartungDiagnose({ query = "", category = "all" } = {}) {
  const q = String(query || "").trim().toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  const catFilter = String(category || "all").trim().toLowerCase();
  const matchesTerms = (obj) => {
    if (!terms.length) return true;
    const blob = JSON.stringify(obj).toLowerCase();
    return terms.every((t) => blob.includes(t));
  };
  return {
    title: WARTUNG_DIAGNOSE.title,
    version: WARTUNG_DIAGNOSE.version,
    totalTroubleshooting: (WARTUNG_DIAGNOSE.troubleshooting || []).length,
    maintenanceSchedule: (WARTUNG_DIAGNOSE.maintenanceSchedule || []).filter(matchesTerms),
    lubricantsAndTools: (WARTUNG_DIAGNOSE.lubricantsAndTools || []).filter(matchesTerms),
    mountingAndDin1550: WARTUNG_DIAGNOSE.mountingAndDin1550,
    troubleshooting: (WARTUNG_DIAGNOSE.troubleshooting || []).filter((t) => {
      if (catFilter !== "all" && String(t.category || "").toLowerCase() !== catFilter) return false;
      return matchesTerms(t);
    }),
  };
}

function searchWettbewerb({ query = "" } = {}) {
  const q = String(query || "").trim().toLowerCase();
  const terms = q.split(/\s+/).filter(Boolean);
  const matchesTerms = (obj) => {
    if (!terms.length) return true;
    const blob = JSON.stringify(obj).toLowerCase();
    return terms.every((t) => blob.includes(t));
  };
  return {
    title: WETTBEWERB.title,
    version: WETTBEWERB.version,
    systemComparisons: (WETTBEWERB.systemComparisons || []).filter(matchesTerms),
    competitorRetrofits: (WETTBEWERB.competitorRetrofits || []).filter(matchesTerms),
    roiAndDecisionGuide: WETTBEWERB.roiAndDecisionGuide,
  };
}

function buildMachinesRagContext(question, top = 2, queryVec = null) {
  const list = CNC_MASCHINEN.machines || [];
  if (!list.length) return "";
  const qLow = String(question || "").toLowerCase().trim();
  if (!qLow) return "";

  const mfgTerms = qLow.match(/\b(?:dmg|mori|nlx|ctx|ntx|dmu|mazak|quick\s*turn|qtn|integrex|variaxis|index|c100|c200|g160|g200|g220|abc\s*65|r200|ms22|ms32|ms40|traub|tnl|tnk|tnc|tnx|tna|tnd|tns|emag|vsc|vl\s*[235]|okuma|lb3000|genos|multus|nakamura|wt-?150|wt-?250|wy-?150|ntrx|spinner|tc\s*400|tc\s*600|u5-?620|gildemeister|gm\s*20|schütte|schuette|sc7|sc9|haas|st-?15|st-?20|st-?30|umc|citizen|cincom|star\s+sr|hermle|c\s*250|c\s*400|c\s*42|chiron|fz\s*1[258]|lehmann|507|510|520|530|kk[4568]|kk11|a2-[4568]|ap140|spindelnase|zugrohr|\d{3,4})\b/gi) || [];
  const vecScores = new Map();
  if (queryVec) {
    for (const h of searchSemantic("machines", queryVec, 5, 0.34)) {
      vecScores.set(h.idx, h.score);
    }
  }
  if (!mfgTerms.length && !vecScores.size) return "";

  const hits = [];
  for (let i = 0; i < list.length; i++) {
    const m = list[i];
    const blob = `${m.manufacturer} ${m.model} ${m.spindleNose} ${m.typicalDrawtube} ${m.hainbuchPrimary} ${(m.verifiedMatnr || []).join(" ")}`.toLowerCase();
    let score = (vecScores.get(i) || 0) * 14;
    for (const t of mfgTerms) {
      const tl = t.toLowerCase();
      if (blob.includes(tl)) score += /^\d{3,4}$/.test(tl) ? 10 : 7;
    }
    if (score < 6) continue;
    hits.push({
      score,
      text: `- ${m.manufacturer} ${m.model} (${m.machineType}): Spindel ${m.spindleNose} | Zugrohr typ. ${m.typicalDrawtube} | Empfehlung: ${m.hainbuchPrimary} | Schnellwechsel: ${m.quickChange}${m.verifiedMatnr?.length ? ` | Verifizierte Mat.-Nr.: ${m.verifiedMatnr.join(", ")}` : ""} | Hinweis: ${m.engineeringNotes}`,
    });
  }
  hits.sort((a, b) => b.score - a.score);
  const picked = hits.slice(0, top);
  if (!picked.length) return "";
  return `\n\nCNC-MASCHINEN- & SPINDELANSCHLUSS-DATENBANK (${list.length} Maschinen):\n${picked.map((h) => h.text).join("\n")}`;
}

function buildMaintenanceRagContext(question, top = 2, queryVec = null) {
  if (!MAINTENANCE_FLAT.length) return "";
  const qLow = String(question || "").toLowerCase().trim();
  if (!qLow) return "";

  const maintTerms = qLow.match(/\b(?:wartung|schmier|fett|fettpresse|pflegeset|pflege-set|anti-haft|din\s*en\s*1550|1550|testit|spannkraftverlust|rutscht|rundlauffehler|rundlauf|ausricht-set|ausrichten|klemmt|öffnet\s*nicht|passungsrost|rattern|rattermarken|polygon|dünnwand|verzug|späne|vulkanisierung|unwucht|endanschlag|endlage|axialversatz|axzug|axfix|10015179|10001489|10001488|10001491|10001230|10007052|10001468|10018819|10018820)\b/gi) || [];
  const vecScores = new Map();
  if (queryVec) {
    for (const h of searchSemantic("maintenance", queryVec, 5, 0.36)) {
      vecScores.set(h.idx, h.score);
    }
  }
  if (!maintTerms.length && !vecScores.size) return "";

  const hits = [];
  for (let i = 0; i < MAINTENANCE_FLAT.length; i++) {
    const doc = MAINTENANCE_FLAT[i];
    let score = (vecScores.get(i) || 0) * 14;
    for (const t of maintTerms) {
      if (doc.searchBlob.includes(t.toLowerCase())) score += 7;
    }
    if (score < 6) continue;
    hits.push({
      score,
      text: `- ${doc.title}: ${doc.summary.slice(0, 560)}`,
    });
  }
  hits.sort((a, b) => b.score - a.score);
  const picked = hits.slice(0, top);
  if (!picked.length) return "";
  return `\n\nHAINBUCH WARTUNGS-, DIN EN 1550 & STÖRUNGSDIAGNOSE-DATENBANK:\n${picked.map((h) => h.text).join("\n")}`;
}

function buildCompetitorRagContext(question, top = 2, queryVec = null) {
  if (!COMPETITOR_FLAT.length) return "";
  const qLow = String(question || "").toLowerCase().trim();
  if (!qLow) return "";

  const compTerms = qLow.match(/\b(?:schunk|rota|thw|vero-s|tendo|röhm|roehm|duro-t|kfd|kzf|smw|autoblok|kncs|proofline|kitagawa|b-20[68]|b-210|bb-20|forkardt|lang|makro-grip|quick-point|gressel|centric|hydrodehn|din\s*6343|3-backenfutter|dreibackenfutter|schraubstock|vergleich|umrüst|umruest|ablösen|amortisation|roi|wettbewerb|alternative)\b/gi) || [];
  const vecScores = new Map();
  if (queryVec) {
    for (const h of searchSemantic("competitor", queryVec, 4, 0.36)) {
      vecScores.set(h.idx, h.score);
    }
  }
  if (!compTerms.length && !vecScores.size) return "";

  const hits = [];
  for (let i = 0; i < COMPETITOR_FLAT.length; i++) {
    const doc = COMPETITOR_FLAT[i];
    let score = (vecScores.get(i) || 0) * 14;
    for (const t of compTerms) {
      if (doc.searchBlob.includes(t.toLowerCase())) score += 8;
    }
    if (score < 6.5) continue;
    hits.push({
      score,
      text: `- ${doc.title}: ${doc.summary.slice(0, 420)}`,
    });
  }
  hits.sort((a, b) => b.score - a.score);
  const picked = hits.slice(0, top);
  if (!picked.length) return "";
  return `\n\nWETTBEWERBS-, SYSTEMVERGLEICHS- & UMRÜST-MATRIX (objektiv):\n${picked.map((h) => h.text).join("\n")}`;
}

function getCounts() {
  return {
    kb: KB.length,
    catalog: CATALOG.length,
    shop: SHOP.length,
    pdfs: PDF_DOCS.length,
    pdfPages: PDF_META.totalPages,
    pdfMatnrs: PDF_META.totalMaterialNumbers,
    metallTables: METALL_META.totalTables,
    metallRows: METALL_META.totalRows,
    cncMachines: (CNC_MASCHINEN.machines || []).length,
    maintenanceDocs: MAINTENANCE_FLAT.length,
    competitorDocs: COMPETITOR_FLAT.length,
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
  PDF_DOCS,
  PDF_META,
  METALL_TABELLEN,
  METALL_META,
  CNC_MASCHINEN,
  WARTUNG_DIAGNOSE,
  WETTBEWERB,
  MAINTENANCE_FLAT,
  COMPETITOR_FLAT,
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
  retrievePdfSources,
  buildPdfRagContext,
  buildMetallRagContext,
  buildMachinesRagContext,
  buildMaintenanceRagContext,
  buildCompetitorRagContext,
  searchPdfDocs,
  getPdfDocById,
  searchMetallTabellen,
  searchCncMaschinen,
  searchWartungDiagnose,
  searchWettbewerb,
  retrieveShop,
  getHeroForProduct,
  getCanonicalHeroForProduct,
  getCounts,
};
