// Fast (< 5 ms) deterministic post-generation verifier & anti-hallucination guardrail:
// 1. Verifies every 100xxxxx material number against real SHOP + CATALOG + PDF_DOCS (neutralizes invented SKUs)
// 2. Validates every Markdown product image path against real files on disk (auto-repairs broken & cross-dir refs)
// 3. Guarantees verified product photos on product-bearing answers (ensureProductPhotos)
// 4. Verifies ISO 286 fit arithmetic via fitsService
// 5. Strips fenced AND stray inline G-Code / NC program lines
const fs = require("fs");
const path = require("path");
const { HERO_DIR, SHOP_DIR } = require("../config.cjs");
const { SHOP, CATALOG, PDF_DOCS, CNC_MASCHINEN, WARTUNG_DIAGNOSE, getHeroForProduct, getCanonicalHeroForProduct } = require("./catalogService.cjs");
const { verifyFitNumbers } = require("./fitsService.cjs");

const VERIFIED_MATNRS = new Set();
const addMatNr = (val) => {
  if (!val) return;
  for (const m of String(val).matchAll(/\b(100\d{5})\b/g)) {
    VERIFIED_MATNRS.add(m[1]);
  }
};
for (const p of SHOP) {
  if (p && p.materialNo) VERIFIED_MATNRS.add(String(p.materialNo).trim());
}
for (const p of CATALOG) {
  for (const m of (p.matnr || [])) {
    if (m) VERIFIED_MATNRS.add(String(m).trim());
  }
}
for (const d of (PDF_DOCS || [])) {
  for (const m of (d.matnr || [])) {
    if (m) VERIFIED_MATNRS.add(String(m).trim());
  }
}
for (const m of (CNC_MASCHINEN?.machines || [])) {
  for (const nr of (m.verifiedMatnr || [])) addMatNr(nr);
}
for (const x of (WARTUNG_DIAGNOSE?.lubricantsAndTools || [])) {
  for (const nr of (x.matnr || [])) addMatNr(nr);
}
for (const x of (WARTUNG_DIAGNOSE?.troubleshooting || [])) {
  for (const nr of (x.recommendedMatnr || [])) addMatNr(nr);
}
for (const x of (WARTUNG_DIAGNOSE?.maintenanceSchedule || [])) {
  for (const nr of (x.lubricantsAndMatnr || [])) addMatNr(nr);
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

function isExistingImageFile(fileName) {
  return VALID_HERO_FILES.has(fileName) || VALID_SHOP_FILES.has(fileName);
}

function verifyImagePaths(text) {
  let brokenFixed = 0;
  const fixed = String(text || "").replace(/!\[([^\]]*)\]\((\/(?:hero-img|shop-img)\/([^)\s?#]+))\)/gi, (full, alt, relUrl, fileName) => {
    const isHero = relUrl.startsWith("/hero-img/");
    // If the LLM put a mismatched existing hero image (e.g. hero_242.jpg MANOK for centroteX S4), snap to the canonical product photo
    if (isHero && alt) {
      const canonical = getCanonicalHeroForProduct(alt);
      if (canonical && canonical !== fileName && isExistingImageFile(canonical)) {
        brokenFixed++;
        const prefix = VALID_HERO_FILES.has(canonical) ? "/hero-img/" : "/shop-img/";
        return `![${alt}](${prefix}${canonical})`;
      }
    }
    if (isHero && VALID_HERO_FILES.has(fileName)) return full;
    if (!isHero && VALID_SHOP_FILES.has(fileName)) return full;
    // Allow valid cross-directory assets (e.g. 80034.jpg / 80179.jpg stored in catalog/shop)
    if (VALID_SHOP_FILES.has(fileName)) {
      return `![${alt}](/shop-img/${fileName})`;
    }
    if (VALID_HERO_FILES.has(fileName)) {
      return `![${alt}](/hero-img/${fileName})`;
    }
    brokenFixed++;
    const repaired = getHeroForProduct(alt || "");
    if (repaired && isExistingImageFile(repaired)) {
      const prefix = VALID_HERO_FILES.has(repaired) ? "/hero-img/" : "/shop-img/";
      return `![${alt}](${prefix}${repaired})`;
    }
    return "";
  });
  return { text: fixed, brokenImagesFixed: brokenFixed };
}

const PRODUCT_PHOTO_DETECTORS = [
  { re: /\bTOPlus\s+premium\b/i, label: "TOPlus premium" },
  { re: /\bTOPlus\s+IQ\b/i, label: "TOPlus IQ" },
  { re: /\bTOPlus\s+AC\b/i, label: "TOPlus AC" },
  { re: /\bTOPlus\s+mini\b/i, label: "TOPlus mini" },
  { re: /\bTOPlus(?:\s+(?:Kombi|nova|Modular))?\b/i, label: "TOPlus Kombi" },
  { re: /\bSPANNTOP\s+mini\b/i, label: "SPANNTOP mini" },
  { re: /\bSPANNTOP(?:\s+nova(?:\s+Kombi)?)?\b/i, label: "SPANNTOP nova" },
  { re: /\bMAXXOS\s+T212\b/i, label: "MAXXOS T212" },
  { re: /\bMAXXOS\s+T211\b/i, label: "MAXXOS T211" },
  { re: /\bMAXXOS\b/i, label: "MAXXOS T212" },
  { re: /\bMANDO\s+T812\b/i, label: "MANDO T812" },
  { re: /\bMANDO\s+Adapt\b/i, label: "MANDO Adapt" },
  { re: /\bMANDO\s+G211\b/i, label: "MANDO G211" },
  { re: /\bMANDO\s+IQ\b/i, label: "MANDO IQ" },
  { re: /\bMANDO(?:\s+T21[12])?\b/i, label: "MANDO T211" },
  { re: /\bMicrospanndorn\b/i, label: "Microspanndorn" },
  { re: /\bInoFlex\s+VF\b/i, label: "InoFlex VF" },
  { re: /\bInoFlex(?:\s+(?:VD|VT-S))?\b/i, label: "InoFlex VD" },
  { re: /\bB-teX\b/i, label: "B-teX" },
  { re: /\bB-Top3?\b/i, label: "B-Top" },
  { re: /\bMANOK(?:\s+plus)?\s+CFK\b/i, label: "MANOK plus CFK" },
  { re: /\bMANOK(?:\s+plus)?\b/i, label: "MANOK plus" },
  { re: /\bHYDROK\b/i, label: "HYDROK" },
  { re: /\bTOROK\s+CFK\b/i, label: "TOROK CFK" },
  { re: /\bTOROK\b/i, label: "TOROK" },
  { re: /\bcentroteX\s+S4\b/i, label: "centroteX S4" },
  { re: /\bcentroteX\s+AC\b/i, label: "centroteX AC" },
  { re: /\bcentroteX(?:\s+[SM])?\b/i, label: "centroteX S4" },
  { re: /\bDockLock\s+Zubehör\b/i, label: "DockLock Zubehör" },
  { re: /\bDockLock(?:\s+AC)?\b/i, label: "DockLock AC" },
  { re: /\bMANDOteX\b/i, label: "MANDOteX" },
  { re: /\bcentreX\s+duo\b/i, label: "centreX duo" },
  { re: /\bpL\s+Lehmann\b/i, label: "pL Lehmann" },
  { re: /\bmonteq\b/i, label: "monteq" },
  { re: /\bTESTit\b/i, label: "TESTit" },
  { re: /\bMagnetmodul\b/i, label: "Magnetmodul" },
  { re: /\b(?:2-|3-)?Backenmodul\b/i, label: "Backenmodul" },
  { re: /\bSpannkopf-Adapter\b/i, label: "Spannkopf-Adapter" },
  { re: /\bSegmentspannbüchse[n]?\s+SE\b/i, label: "Segmentspannbüchse SE" },
  { re: /\bSegmentspannbüchse\b/i, label: "Segmentspannbüchse" },
  { re: /\bSpannkopf\b/i, label: "Spannkopf" },
  { re: /\bAusdrehring(?:e)?\b/i, label: "Ausdrehring" },
  { re: /\bVorschubzange(?:n)?\b/i, label: "Vorschubzange" },
  { re: /\bvario\s*(?:part|quick|flex)?\b/i, label: "vario Werkstückanschlag" },
  { re: /\b(?:Mehrfachspannplatte|Spannturm)\b/i, label: "Mehrfachspannplatte" },
  { re: /\bWechselvorrichtung\b/i, label: "Wechselvorrichtung" },
];

/**
 * Guarantee that every product-bearing HAINBUCH answer displays verified product photos.
 * If the LLM already included verified Markdown images, normalize stray inline prefixes onto their own lines.
 * If the LLM omitted photos altogether, deterministically attach 1-3 verified HAINBUCH photos
 * matching the mentioned products / retrieved catalog & shop hits right above "## Quellen".
 */
function ensureProductPhotos(text, { catalogHits = [], shopHits = [] } = {}) {
  let out = String(text || "");
  let photosInjected = 0;

  // Lift bullet- or "Foto:"-prefixed images onto their own standalone line for clean ProductSpotlightCard rendering
  out = out.replace(/(?:^|\n)[ \t]*(?:[-*•]\s*)?(?:(?:\*\*)?Foto:?(?:\*\*)?[ \t]*)?(!\[[^\]]*\]\(\/(?:hero-img|shop-img)\/[^)]+\))[ \t]*(?=\n|$)/gi, "\n\n$1\n");

  const existingImgs = out.match(/!\[[^\]]*\]\(\/(?:hero-img|shop-img)\/[^)]+\)/gi) || [];
  if (existingImgs.length > 0) {
    return { text: out, photosInjected };
  }

  const picked = [];
  const seenFiles = new Set();
  const addPhoto = (label, fileName, preferShop = false) => {
    if (!fileName || picked.length >= 3) return;
    if (seenFiles.has(fileName)) return;
    if (!isExistingImageFile(fileName)) return;
    const url = preferShop && VALID_SHOP_FILES.has(fileName)
      ? `/shop-img/${fileName}`
      : VALID_HERO_FILES.has(fileName)
        ? `/hero-img/${fileName}`
        : `/shop-img/${fileName}`;
    seenFiles.add(fileName);
    picked.push({ label, url });
  };

  // 1. Exact verified Shop SKUs explicitly cited by material number in the text
  const citedMats = [...new Set([...out.matchAll(/\b(100\d{5})\b/g)].map((m) => m[1]))];
  if (citedMats.length) {
    const shopByMat = new Map();
    for (const s of [...(shopHits || []), ...SHOP]) {
      if (s && s.materialNo && !shopByMat.has(String(s.materialNo))) {
        shopByMat.set(String(s.materialNo), s);
      }
    }
    for (const mat of citedMats) {
      const sh = shopByMat.get(mat);
      if (sh && sh.image) addPhoto(sh.title, sh.image, true);
    }
  }

  // 2. Named HAINBUCH product families explicitly mentioned in the answer text
  const matchesWithPos = [];
  const occupiedRanges = [];
  const overlapsOccupied = (start, end) => occupiedRanges.some(([s, e]) => start < e && end > s);
  for (const det of PRODUCT_PHOTO_DETECTORS) {
    const flags = det.re.flags.includes("g") ? det.re.flags : `${det.re.flags}g`;
    const gRe = new RegExp(det.re.source, flags);
    let m;
    while ((m = gRe.exec(out)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      if (!overlapsOccupied(start, end)) {
        occupiedRanges.push([start, end]);
        matchesWithPos.push({ idx: start, label: det.label });
        break;
      }
    }
  }
  matchesWithPos.sort((a, b) => a.idx - b.idx);
  for (const mp of matchesWithPos) {
    const hero = getHeroForProduct(mp.label);
    if (hero) addPhoto(mp.label, hero, false);
  }

  // 3. Fallback to top retrieved catalogHits if answer still mentions HAINBUCH workholding
  if (picked.length === 0 && /\b(HAINBUCH|Spannmittel|Spannfutter|Spanndorn|Spannstock|Spannkopf)\b/i.test(out)) {
    for (const hit of (catalogHits || []).slice(0, 2)) {
      if (!hit || !hit.name) continue;
      const hero = getHeroForProduct(hit.name);
      if (hero) addPhoto(hit.name, hero, false);
    }
  }

  if (picked.length === 0) {
    return { text: out, photosInjected };
  }

  photosInjected = picked.length;
  const galleryBlock = picked.map((p) => `![${p.label}](${p.url})`).join("\n");

  const sourcesIdx = out.search(/\n#{2,4}\s*(?:Quellen|Sources)\b/i);
  if (sourcesIdx !== -1) {
    out = `${out.slice(0, sourcesIdx).trimEnd()}\n\n${galleryBlock}\n${out.slice(sourcesIdx)}`;
  } else {
    out = `${out.trimEnd()}\n\n${galleryBlock}`;
  }

  return { text: out, photosInjected };
}

/**
 * Run all fast deterministic post-generation guardrails (< 5 ms total).
 */
function postVerifyResponse(rawText, { uiLang = "de", catalogHits = [], shopHits = [] } = {}) {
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

  const ensured = ensureProductPhotos(text, { catalogHits, shopHits });
  text = ensured.text;

  return {
    text: text.replace(/\n{3,}/g, "\n\n").trim(),
    stats: {
      verifiedMatNrs: mat.verifiedMatNrs,
      hallucinatedMatNrsFixed: mat.hallucinatedMatNrsFixed,
      brokenImagesFixed: img.brokenImagesFixed,
      photosInjected: ensured.photosInjected,
      fitCorrections,
      gcodeStripped: gc.stripped,
    },
  };
}

module.exports = {
  postVerifyResponse,
  verifyMaterialNumbers,
  verifyImagePaths,
  ensureProductPhotos,
  stripGcode,
  VERIFIED_MATNRS,
};
