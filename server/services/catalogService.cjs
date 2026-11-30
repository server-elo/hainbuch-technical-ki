// Catalog and knowledge base indexing and retrieval service
// Includes domain synonym expansion and numeric clamping-diameter range matching.
const fs = require("fs");
const {
  KB_PATH,
  IMG_PATH,
  SHOP_JSON,
  CATALOG_JSON,
  MAP_JSON,
} = require("../config.cjs");

let IMAGES = {};
try {
  IMAGES = JSON.parse(fs.readFileSync(IMG_PATH, "utf8"));
  console.log(`Bildindex geladen: ${Object.keys(IMAGES).length} Produktseiten`);
} catch (e) {
  console.warn("Bildindex nicht geladen:", e.message);
}

let KB = [];
try {
  const raw = JSON.parse(fs.readFileSync(KB_PATH, "utf8"));
  KB = raw
    .filter((p) => p && (p.name || p.meta_description))
    .map((p) => ({
      name: p.name || p.meta_title || "",
      url: p.url || "",
      desc: p.meta_description || "",
      text: [p.name, p.meta_title, p.meta_description, ...(p.features || [])]
        .filter(Boolean)
        .join(" ")
        .toLowerCase(),
    }));
  console.log(`Wissensbasis geladen: ${KB.length} HAINBUCH-Einträge`);
} catch (e) {
  console.warn("Wissensbasis nicht geladen:", e.message);
}

const STOP = new Set(
  "ist im in der den dem das und oder für mit auf von zu ein eine einer eines wie was wer wo wann warum welche welcher welches kann man mich mir meine der die es gibt auch nicht nur bei zum zur aus beim sind sein habe ich möchte brauche brauchen gerne bitte wäre wären hat haben wird werden kann könnte sollte muss denn dann sehr mehr als auch the a an of to for with on in is are how what why which do does i my me we you your".split(
    " "
  )
);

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
  const baseTerms = String(query || "")
    .toLowerCase()
    .replace(/[^\wäöüß\s-]/g, " ")
    .split(/\s+/)
    .filter((t) => t.length > 1 && !STOP.has(t));
  const extra = [];
  for (const [rx, syns] of DOMAIN_SYNONYMS) {
    if (rx.test(query)) extra.push(...syns);
  }
  return [...new Set([...baseTerms, ...extra])];
}

/** Extract candidate workpiece clamping diameters (in mm) from free text. */
function extractDiameters(query) {
  const out = new Set();
  const q = String(query || "");
  const rx = /(?:[Øø]|durchmesser|bohrung|außen[\s-]*ø|innen[\s-]*ø|\bod\b|\bid\b)\s*[:=]?\s*(\d{1,3}(?:[.,]\d+)?)/gi;
  let m;
  while ((m = rx.exec(q)) !== null) {
    const d = parseFloat(m[1].replace(",", "."));
    if (d >= 2 && d <= 600) out.add(d);
  }
  const rxMm = /\b(\d{1,3}(?:[.,]\d+)?)\s*(?:mm\b)?\s*(?:H[5-9]|h[5-9]|g[5-7]|f[6-8]|k[4-7]|js[5-8])\b/g;
  while ((m = rxMm.exec(q)) !== null) {
    const d = parseFloat(m[1].replace(",", "."));
    if (d >= 2 && d <= 600) out.add(d);
  }
  return [...out];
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
  const scored = KB.map((entry) => {
    let score = 0;
    for (const t of terms) if (entry.text.includes(t)) score += 1;
    return { entry, score };
  })
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, top);
  return scored.map((s) => s.entry);
}

function buildKbContext(question) {
  const hits = retrieveKb(question);
  if (!hits.length) return "";
  const lines = hits.map(
    (h) => `- ${h.name}${h.desc ? ": " + h.desc : ""} (Quelle: ${h.url})`
  );
  return `\n\nAKTUELLE HAINBUCH-INFORMATIONEN (aus der HAINBUCH-Datenbank, für diese Anfrage ausgewählt – Foto-URLs dürfen direkt eingebunden werden):\n${lines.join(
    "\n"
  )}`;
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
      text: `${p.materialNo || ""} ${p.title} ${p.category || ""} ${p.size || ""} ${p.clampDiaMm ? "ø" + p.clampDiaMm + " " + p.clampDiaMm + "mm" : ""} ${p.fits || ""} ${p.group || ""}`.toLowerCase(),
    }));
  console.log(`Shop-Produkte geladen: ${SHOP.length} (mit Foto & Details)`);
} catch (e) {
  console.warn("Shop-Daten nicht geladen:", e.message);
}

const shopCache = new Map();
function retrieveShop(query, top = 20) {
  const terms = expandQueryTerms(query).slice(0, 16);
  const dias = extractDiameters(query);
  if (!terms.length && !dias.length) return [];
  const cacheKey = terms.slice().sort().join("|") + "@" + dias.join(",") + "#" + top;
  const cached = shopCache.get(cacheKey);
  if (cached) return cached;
  const scored = SHOP.map((p) => {
    let score = 0;
    for (const t of terms) {
      if (p.text.includes(t)) {
        score += (t === p.materialNo?.toLowerCase() || t === String(p.clampDiaMm) || t === `ø${p.clampDiaMm}`) ? 5 : 1;
      }
    }
    // Numeric clamping diameter match: exact bore/collet size gets strong boost, containing range gets boost
    if (dias.length && p.clampRange) {
      const [lo, hi] = p.clampRange;
      for (const d of dias) {
        if (Math.abs(lo - d) <= 0.5 && Math.abs(hi - d) <= 0.5) {
          score += 7; // exact clamping element diameter
        } else if (d >= lo && d <= hi) {
          score += 3; // diameter fits inside chuck/mandrel clamping range
        }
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
  "spannkopf": "prod_spannkopf.png",
  "segmentspannbüchse": "prod_segmentbuechse.png",
  "vario": "prod_vario.png",
  "mehrspindler": "prod_mehrspindler.png",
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
  expandQueryTerms,
  extractDiameters,
  parseDiaRange,
  retrieveKb,
  buildKbContext,
  retrieveShop,
  getHeroForProduct,
  getCounts,
};
