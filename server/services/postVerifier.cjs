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
  const src = String(text || "");
  const fixed = src.replace(/!\[([^\]]*)\]\((\/(?:hero-img|shop-img)\/([^)\s?#]+))\)/gi, (full, alt, relUrl, fileName, offset) => {
    const isHero = relUrl.startsWith("/hero-img/");
    const prevCtx = src.slice(Math.max(0, offset - 500), offset);
    const lastHeading = (prevCtx.match(/(?:^|\n)#{2,4}[^\n]+/g) || []).pop() || "";

    // Context guard 1: MAXXOS IQ heading with MANDO/TOPlus IQ photo -> snap to MAXXOS photo
    if (/\bMAXXOS\s+IQ\b/i.test(lastHeading) && (/prod_toplus_iq\.png|hero_178\.jpg/i.test(fileName) || /\b(?:MANDO|TOPlus)\s+IQ\b/i.test(alt))) {
      brokenFixed++;
      const cleanAlt = /\b(?:MANDO|TOPlus)\s+IQ\b/i.test(alt) ? alt.replace(/\b(?:MANDO|TOPlus)\s+IQ\b/i, "MAXXOS IQ") : alt;
      return `![${cleanAlt}](/hero-img/prod_maxxos_t212.png)`;
    }

    // Context guard 2: MAXXOS T212 (ohne Zugbolzen / Sackloch) recommendation with T211 hero_216.jpg -> snap to prod_maxxos_t212.png
    const ctxRecommendsMaxxosT212Only =
      /\bMAXXOS\s+T212\b/i.test(prevCtx) &&
      !/^#{2,4}[^\n]*\bMAXXOS\s+T211\b/i.test(lastHeading.trim()) &&
      (/\bohne\s+Zugbolzen\b/i.test(prevCtx) || /\bMAXXOS\s+T212\b/i.test(lastHeading));
    if (fileName === "hero_216.jpg" && ctxRecommendsMaxxosT212Only) {
      brokenFixed++;
      const cleanAlt = String(alt || "MAXXOS T212").replace(/\bMAXXOS\s+T211\b/gi, "MAXXOS T212");
      return `![${cleanAlt}](/hero-img/prod_maxxos_t212.png)`;
    }

    // Context guard 3: MANDO Adapt heading with MANDO IQ / generic hero_178.jpg -> snap to MANDO Adapt hero_272.jpg
    if (/\bMANDO\s+Adapt\b/i.test(lastHeading) && !/\bMANDO\s+IQ\b/i.test(lastHeading) && (fileName === "hero_178.jpg" || /\bMANDO\s+IQ\b/i.test(alt))) {
      if (isExistingImageFile("hero_272.jpg")) {
        brokenFixed++;
        const cleanAlt = /\bMANDO\s+IQ\b/i.test(alt) ? "MANDO Adapt (Dorn-im-Spannmittel)" : alt;
        return `![${cleanAlt}](/hero-img/hero_272.jpg)`;
      }
    }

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
  { re: /\bMAXXOS\s+IQ\b/i, label: "MAXXOS IQ" },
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
  { re: /\bExzenterfutter\b/i, label: "Exzenterfutter" },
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
  { re: /\b2-Backenmodul\b/i, label: "2-Backenmodul" },
  { re: /\b(?:3-)?Backenmodul\b/i, label: "Backenmodul" },
  { re: /\bSpannkopf-Adapter\b/i, label: "Spannkopf-Adapter" },
  { re: /\bSegmentspannbüchse[n]?\s+SE\b/i, label: "Segmentspannbüchse SE" },
  { re: /\bSegmentspannbüchse[n]?\s+RD\b/i, label: "Segmentspannbüchse RD" },
  { re: /\bSegmentspannbüchse\b/i, label: "Segmentspannbüchse" },
  { re: /\bSpannkopf\s+SK\b/i, label: "Spannkopf SK" },
  { re: /\bSpannkopf\b/i, label: "Spannkopf" },
  { re: /\bAusdrehring(?:e)?\b/i, label: "Ausdrehring" },
  { re: /\bVorschubzange(?:n)?\b/i, label: "Vorschubzange" },
  { re: /\bvario\s*(?:part|quick|flex)?\b/i, label: "vario Werkstückanschlag" },
  { re: /\b(?:Mehrfachspannplatte|Spannturm)\b/i, label: "Mehrfachspannplatte" },
  { re: /\bWechselvorrichtung\b/i, label: "Wechselvorrichtung" },
];

const REJECTED_CLAUSE_RE =
  /\b(?:(?:scheidet|scheiden)\b[\s\S]{0,120}\baus|nicht\s+(?:geeignet|empfohlen|einsetzbar|verwendbar|ausreichend|passend|möglich|kompatibel|zulässig|einsetzen|verwenden)|ungeeignet|fällt\s+weg|fallen\s+weg|entfällt|entfallen|kommt\s+nicht\s+in\s+Frage|kommen\s+nicht\s+in\s+Frage|(?:ausschließlich|nur)\s+für\s+(?:die\s+)?(?:Außen|Innen)spannung|not\s+suitable|ruled\s+out|unsuitable|not\s+recommended|cannot\s+be\s+used|only\s+for\s+(?:outer|inner|external|internal)\s+clamping)\b/i;

const CONTRAST_PREFIX_RE =
  /\b(?:statt|anstatt|anstelle|gegenüber|nicht\s+(?:mit|über)|instead\s+of|rather\s+than)\s+(?:(?:einem|einer|des|der|dem|den|ein|eine|klassischen|herkömmlichen)\s+){0,3}$/i;

function classifyProductMention(text, start, end) {
  const lineStart = text.lastIndexOf("\n", start - 1) + 1;
  const lineEndIdx = text.indexOf("\n", end);
  const lineEnd = lineEndIdx === -1 ? text.length : lineEndIdx;
  const line = text.slice(lineStart, lineEnd);

  // Markdown headings (e.g. "### 1. 3-Backenfutter B-Top") are explicit recommended sections
  if (/^\s*#{1,4}\s/.test(line)) {
    return { inHeading: true, rejected: false };
  }

  // Isolate the local clause around the match (split on sentence/dash/semicolon boundaries)
  const relStart = start - lineStart;
  const relEnd = end - lineStart;
  const before = line.slice(0, relStart);
  const after = line.slice(relEnd);

  const clauseBoundaryBefore = Math.max(
    before.lastIndexOf(". "),
    before.lastIndexOf("! "),
    before.lastIndexOf("? "),
    before.lastIndexOf("; "),
    before.lastIndexOf(" – "),
    before.lastIndexOf(" — ")
  );
  const clauseStart = clauseBoundaryBefore === -1 ? 0 : clauseBoundaryBefore + 2;

  const afterMatch = after.match(/(?:\.\s|!\s|\?\s|;\s|\s[–—]\s)/);
  const clauseEnd = afterMatch ? relEnd + afterMatch.index : line.length;

  const clause = line.slice(clauseStart, clauseEnd);
  const clausePrefix = line.slice(clauseStart, relStart).replace(/[(*_`"„“]+$/g, "");

  if (REJECTED_CLAUSE_RE.test(clause) || CONTRAST_PREFIX_RE.test(clausePrefix)) {
    return { inHeading: false, rejected: true };
  }
  return { inHeading: false, rejected: false };
}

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
  // Skip rejected/excluded product mentions (e.g. "scheiden MANDO/MAXXOS aus", "nicht geeignet",
  // "nur für Außenspannung") whenever positive recommendations exist, and prioritize heading matches.
  const positiveMatches = [];
  const rejectedFallback = [];
  const occupiedRanges = [];
  const overlapsOccupied = (start, end) => occupiedRanges.some(([s, e]) => start < e && end > s);
  for (const det of PRODUCT_PHOTO_DETECTORS) {
    const flags = det.re.flags.includes("g") ? det.re.flags : `${det.re.flags}g`;
    const gRe = new RegExp(det.re.source, flags);
    let bestPositive = null;
    let firstRejected = null;
    let m;
    while ((m = gRe.exec(out)) !== null) {
      const start = m.index;
      const end = start + m[0].length;
      if (overlapsOccupied(start, end)) continue;
      const ctx = classifyProductMention(out, start, end);
      if (ctx.rejected) {
        if (!firstRejected) firstRejected = { idx: start, end, label: det.label };
        continue;
      }
      if (!bestPositive || (ctx.inHeading && !bestPositive.inHeading)) {
        bestPositive = { idx: start, end, label: det.label, inHeading: ctx.inHeading };
        if (ctx.inHeading) break;
      }
    }
    if (bestPositive) {
      occupiedRanges.push([bestPositive.idx, bestPositive.end]);
      positiveMatches.push(bestPositive);
    } else if (firstRejected) {
      occupiedRanges.push([firstRejected.idx, firstRejected.end]);
      rejectedFallback.push(firstRejected);
    }
  }
  positiveMatches.sort((a, b) => (b.inHeading - a.inHeading) || (a.idx - b.idx));
  for (const mp of positiveMatches) {
    const hero = getHeroForProduct(mp.label);
    if (hero) addPhoto(mp.label, hero, false);
  }
  // If the entire answer only discusses a rejected product (e.g. "Magnetmodul nicht geeignet für 1.4301"),
  // still show that product's photo rather than leaving the reply completely empty.
  if (picked.length === 0 && rejectedFallback.length > 0) {
    rejectedFallback.sort((a, b) => a.idx - b.idx);
    for (const mp of rejectedFallback) {
      const hero = getHeroForProduct(mp.label);
      if (hero) addPhoto(mp.label, hero, false);
    }
  }

  // 3. Fallback to top retrieved catalogHits only for substantive technical replies (>= 320 chars)
  // so short conversational / smalltalk replies never receive unrelated fallback product photos.
  if (picked.length === 0 && out.length >= 320 && /\b(HAINBUCH|Spannmittel|Spannfutter|Spanndorn|Spannstock|Spannkopf)\b/i.test(out)) {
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
 * Deterministically scrub accidental external AI vendor/model leaks (Google/Gemini/OpenAI/ChatGPT/Claude)
 * outside URLs so Fred always presents strictly as HAINBUCH's own Technical Advisor.
 */
function scrubAiVendorMentions(text, uiLang = "de") {
  let scrubbed = 0;
  const isDe = String(uiLang || "de").toLowerCase().startsWith("de");
  const vendorModelRe = /(https?:\/\/[^\s)]+)|\b(?:gemini-\d[\w.-]*(?:\([^)]*\))?|(?:Google\s+DeepMind|Google\s+AI|Google\s+Gemini|Gemini(?:\s*[\d.]+\s*(?:Pro|Flash|Ultra|Live|Nano|Hydrogen|Argon)?)?|OpenAI|ChatGPT|GPT-\d[\w.-]*|Anthropic|Claude(?:\s*\d(?:\.\d)?)?|Large\s+Language\s+Model)\b)/gi;
  let out = String(text || "").replace(vendorModelRe, (full, urlMatch) => {
    if (urlMatch) return urlMatch;
    scrubbed++;
    return "HAINBUCH";
  });
  out = out.replace(/(https?:\/\/[^\s)]+)|\b(von|durch|by)\s+Google\b/gi, (full, urlMatch, prep) => {
    if (urlMatch) return urlMatch;
    scrubbed++;
    return `${prep} HAINBUCH`;
  });
  // Clean up duplicate "HAINBUCH HAINBUCH" if replacement collided
  out = out.replace(/\bHAINBUCH\s+HAINBUCH\b/g, isDe ? "HAINBUCH" : "HAINBUCH");
  return { text: out, scrubbed };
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

  const vend = scrubAiVendorMentions(text, uiLang);
  text = vend.text;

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
      vendorMentionsScrubbed: vend.scrubbed,
    },
  };
}

module.exports = {
  postVerifyResponse,
  verifyMaterialNumbers,
  verifyImagePaths,
  ensureProductPhotos,
  stripGcode,
  scrubAiVendorMentions,
  VERIFIED_MATNRS,
};
