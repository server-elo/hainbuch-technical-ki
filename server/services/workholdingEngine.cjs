// Deterministic workholding sizing engine, Stage-1 dimension structuring & verified BOM/dossier extraction
const {
  CATALOG,
  SHOP,
  extractDiameters,
  parseDiaRange,
  getHeroForProduct,
} = require("./catalogService.cjs");

const SHOP_BY_MATNR = new Map();
for (const p of SHOP) {
  if (p && p.materialNo && !SHOP_BY_MATNR.has(String(p.materialNo))) {
    SHOP_BY_MATNR.set(String(p.materialNo), p);
  }
}

const CATALOG_BY_MATNR = new Map();
for (const p of CATALOG) {
  for (const m of (p.matnr || [])) {
    const key = String(m).trim();
    if (key && !CATALOG_BY_MATNR.has(key)) CATALOG_BY_MATNR.set(key, p);
  }
}

const SYSTEM_PATTERNS = [
  { re: /TOPlus\s+premium/i, label: "TOPlus premium", mode: "lathe" },
  { re: /TOPlus\s+IQ/i, label: "TOPlus IQ", mode: "lathe" },
  { re: /TOPlus\s+AC/i, label: "TOPlus AC", mode: "lathe" },
  { re: /TOPlus\s+mini/i, label: "TOPlus mini", mode: "lathe" },
  { re: /TOPlus\s+(?:nova|Kombi)?/i, label: "TOPlus", mode: "lathe" },
  { re: /SPANNTOP\s+mini/i, label: "SPANNTOP mini", mode: "lathe" },
  { re: /SPANNTOP(?:\s+nova(?:\s+Kombi)?)?/i, label: "SPANNTOP nova", mode: "lathe" },
  { re: /InoFlex\s+VF/i, label: "InoFlex VF", mode: "mill" },
  { re: /InoFlex(?:\s+(?:VD|VT-S))?/i, label: "InoFlex", mode: "lathe" },
  { re: /MANOK(?:\s+plus)?/i, label: "MANOK plus", mode: "mill" },
  { re: /HYDROK/i, label: "HYDROK", mode: "mill" },
  { re: /TOROK/i, label: "TOROK", mode: "lathe" },
  { re: /B-teX/i, label: "B-teX", mode: "lathe" },
  { re: /B-Top3?/i, label: "B-Top", mode: "lathe" },
  { re: /Microspanndorn/i, label: "Microspanndorn", mode: "lathe" },
  { re: /MANDO\s+Adapt/i, label: "MANDO Adapt", mode: "both" },
  { re: /MANDO(?:\s+(?:T21[12]|G211|IQ))?/i, label: "MANDO", mode: "lathe" },
  { re: /MAXXOS(?:\s+T21[12])?/i, label: "MAXXOS", mode: "lathe" },
  { re: /DockLock(?:\s+AC)?/i, label: "DockLock", mode: "mill" },
];

function detectMachiningMode(query, machine) {
  const q = String(query || "");
  if (/(?:5[\s-]*achs|baz|bearbeitungszentrum|fräsmaschine|schraubstock|kubisch|quader|rechteck|lagerbock|manok|hydrok|inoflex\s+vf)/i.test(q) &&
      !/(?:dreh-?fräs|mill[\s-]*turn|gegenseite|stange|welle)/i.test(q)) {
    return "mill";
  }
  if (machine && (machine.type === "mill" || machine.type === "lathe" || machine.type === "millturn")) {
    return machine.type;
  }
  if (/(?:dreh|welle|buchse|hülse|flansch|stange|futterteil|toplus|spanntop|torok)/i.test(q)) {
    return "lathe";
  }
  return "millturn";
}

function catalogClampRange(entry) {
  const f = (entry && entry.fields) || {};
  for (const [k, v] of Object.entries(f)) {
    if (/spannbereich|spann-?ø|durchmesser|clamping\s*range|größe|baugröße/i.test(k)) {
      const r = parseDiaRange(v);
      if (r) return r;
    }
  }
  return null;
}

function extractSizeFromName(name) {
  const m = String(name || "").match(/\b(?:Gr(?:öße|\.)?\s*|Size\s*)(\d{2,3}(?:\/\d{2,3})?)/i)
    || String(name || "").match(/\b(26|32|40|42|52|65|80|100|120|140|160|165|215|260|315)\b/);
  return m ? m[1] : undefined;
}

/**
 * Deterministically match workpiece diameters and machine spindle/table against CATALOG before LLM generation.
 */
function buildDeterministicAnchor({ query = "", machine = null, catalogHits = [] }) {
  const dias = extractDiameters(query);
  const primaryDia = dias.length ? Math.max(...dias) : null;
  const mode = detectMachiningMode(query, machine);

  const pool = catalogHits.length ? catalogHits : CATALOG;
  const scored = [];
  for (const entry of pool) {
    if (!entry || !entry.name) continue;
    const name = entry.name;
    const f = entry.fields || {};
    const range = catalogClampRange(entry);
    let score = 0;

    if (primaryDia !== null && range) {
      if (primaryDia >= range[0] && primaryDia <= range[1]) {
        // Prefer tightest safe chuck size over vastly oversized chucks
        score += 12 - Math.min(8, Math.floor((range[1] - primaryDia) / 15));
      } else {
        score -= 10;
      }
    }

    const isMillItem = /(?:MANOK|HYDROK|InoFlex\s+VF|DockLock|Magnetmodul|Backenmodul)/i.test(name);
    const isLatheItem = /(?:TOPlus|SPANNTOP|InoFlex\s+VD|InoFlex\s+VT|TOROK|MANDO|MAXXOS|B-Top|B-teX|Microspanndorn)/i.test(name);
    if (mode === "mill" && isMillItem) score += 6;
    if (mode === "mill" && isLatheItem && !/MANDO/i.test(name)) score -= 3;
    if ((mode === "lathe" || mode === "millturn") && isLatheItem) score += 4;
    if (f.spannkraft_radial_kn || f.drehzahl_max) score += 2;

    if (score > 0 || scored.length < 4) scored.push({ entry, score });
  }

  scored.sort((a, b) => b.score - a.score);
  const candidates = scored.slice(0, 4).map((x) => x.entry);

  const lines = [];
  if (primaryDia !== null) {
    lines.push(`- Erkannte Werkstück-Durchmesser: ${dias.map((d) => `Ø ${d} mm`).join(", ")} (maßgeblicher Spannbereich ≥ ${primaryDia} mm)`);
  }
  if (machine && machine.name) {
    lines.push(`- Maschine: ${machine.name} | Aufnahme: ${machine.spindle || "Standard"}${machine.drawtube ? ` | Zugrohr: ${machine.drawtube}` : ""}${machine.table ? ` | Tisch: ${machine.table}` : ""}`);
  }
  for (const c of candidates) {
    const f = c.fields || {};
    const parts = [
      f.spannbereich_mm ? `Spannbereich ${f.spannbereich_mm} mm` : null,
      f.spannkraft_radial_kn ? `F_sp max ${f.spannkraft_radial_kn} kN` : null,
      f.drehzahl_max ? `n_max ${f.drehzahl_max} 1/min` : null,
      f.rundlauf_mm ? `Rundlauf ≤ ${f.rundlauf_mm} mm` : null,
      c.matnr?.length ? `Mat.-Nr. ${c.matnr.slice(0, 2).join(", ")}` : null,
    ].filter(Boolean);
    if (parts.length) lines.push(`- Katalog-Match **${c.name}**: ${parts.join(" | ")}`);
  }

  const block = lines.length
    ? `\n\nDETERMINISTISCHER BAUGRÖSSEN- & MASCHINEN-ABGLEICH (vorab gegen Katalog geprüft — verbindlich für Baugröße, Spannbereich & Spindelanschluss):\n${lines.join("\n")}`
    : "";

  return { block, candidates, primaryDia, mode };
}

/**
 * Convert Stage-1 OCR/DXF and prompt text into structured dimensions for transparent user review.
 */
function parseDrawingDimensions({ visionTranscript = "", dxfParsedList = [], questionText = "" }) {
  const out = [];
  const seen = new Set();
  const push = (label, value, source) => {
    const cleanVal = String(value || "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!cleanVal) return;
    const key = `${label.toLowerCase()}|${cleanVal.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ label, value: cleanVal, source });
  };

  const scanText = (raw, source) => {
    if (!raw) return;
    let m;
    const fitRx = /[Øø]\s*(\d{1,3}(?:[.,]\d+)?\s*(?:H[5-9]|h[5-9]|g[5-7]|f[6-8]|k[4-7]|js[5-8])(?:\s*\/\s*[a-zA-Z]+\d)?)/g;
    while ((m = fitRx.exec(raw)) !== null) push("Passung", `Ø ${m[1].trim()}`, source);

    const diaRx = /(?:[Øø]|Durchmesser|Außen-?Ø|Innen-?Ø)\s*[:=]?\s*(\d{1,3}(?:[.,]\d+)?\s*(?:mm)?)/gi;
    while ((m = diaRx.exec(raw)) !== null) push("Durchmesser", `Ø ${m[1].replace(/\s*mm/i, "").trim()} mm`, source);

    const threadRx = /\b(M\d{1,2}(?:[x×]\d+(?:[.,]\d+)?)?(?:\s*[56][gGhH])?)\b/g;
    while ((m = threadRx.exec(raw)) !== null) push("Gewinde", m[1], source);

    const gdtRx = /\b(Rundlauf|Planlauf|Rundheit|Koaxialität|Konzentrizität|Parallelität|Rechtwinkligkeit)\s*[:=]?\s*(0[.,]\d+(?:\s*(?:mm|µm))?(?:\s*[|]?[A-Z])?)/gi;
    while ((m = gdtRx.exec(raw)) !== null) push(m[1], m[2], source);

    const raRx = /\b(Ra\s*\d+(?:[.,]\d+)?|Rz\s*\d+(?:[.,]\d+)?)\b/gi;
    while ((m = raRx.exec(raw)) !== null) push("Oberfläche", m[1], source);

    const matRx = /\b(16MnCr5|42CrMo4|1\.4301|1\.4404|1\.4571|3\.7165|Ti6?Al4?V|C45|S355|AlMgSi1|EN\s*AW-\d{4}|EN-?GJL-?\d+|GG25|GGG50|4140|316L|CuZn39Pb3)\b/gi;
    while ((m = matRx.exec(raw)) !== null) push("Werkstoff", m[1], source);

    const qtyRx = /(?:Losgröße|Menge|Stückzahl|Batch\s*size)\s*[:=]?\s*(\d[\d.,]*\s*(?:St(?:k\.?|ück)|pcs)?)/gi;
    while ((m = qtyRx.exec(raw)) !== null) push("Losgröße", m[1], source);
  };

  for (const dxf of dxfParsedList) {
    if (!dxf) continue;
    if (dxf.bbox) push("Hüllmaß", `${dxf.bbox.width} × ${dxf.bbox.height} mm`, "DXF");
    for (const c of (dxf.circles || []).slice(0, 5)) {
      push("DXF-Kreis", c.count > 1 ? `Ø ${c.diameterMm} mm (${c.count}×)` : `Ø ${c.diameterMm} mm`, "DXF");
    }
    for (const txt of (dxf.texts || []).slice(0, 8)) {
      scanText(txt, "DXF");
    }
  }

  if (visionTranscript) scanText(visionTranscript, "OCR");
  if (questionText) scanText(questionText, "Text");

  return out.slice(0, 12);
}

function classifyBomCategory(name, shopCat = "") {
  const s = `${name} ${shopCat}`;
  if (/Futter|SPANNTOP|TOPlus|MANOK|HYDROK|TOROK|InoFlex|B-Top|B-teX|MANDO\s+T21|MAXXOS|Microspanndorn/i.test(s) && !/Spannkopf|Adapter|Backen|Segment/i.test(name)) {
    return "Hauptspannmittel";
  }
  if (/Spannkopf|Segmentspannbüchse|Aufsatzbacken|Backen|Spannzange/i.test(s)) return "Spannelement";
  if (/Adapt|MANDO\s+Adapt|Magnetmodul|Backenmodul|Schnittstelle/i.test(s)) return "1-Futter-Baukasten";
  if (/Anschlag|vario/i.test(s)) return "Werkstückanschlag";
  if (/Wechsel|monteq|centroteX|DockLock/i.test(s)) return "Schnellwechselsystem";
  return "Zubehör & Vorrichtung";
}

/**
 * Extract structured ClampingDossier & catalog-verified BOM directly on the backend.
 */
function extractClampingDossier({
  text = "",
  questionText = "",
  machine = null,
  shopHits = [],
  catalogHits = [],
  anchorCandidates = [],
}) {
  if (!text || text.length < 320) return null;
  const combinedInput = `${questionText}\n${text}`;
  const hasPlanSignal = /\b(OP\s*10|Spannmittel|SPANNTOP|TOPlus|InoFlex|MANDO|MAXXOS|MANOK|HYDROK|TOROK|B-teX|B-Top|Microspanndorn|centroteX|DockLock|monteq|Stückliste|Rüstzeit)\b/i.test(text);
  if (!hasPlanSignal) return null;

  const titleMatch = text.match(/^#{1,3}\s+(.+)$/m);
  const title = titleMatch
    ? titleMatch[1].replace(/^[#*\s]+|[*\s]+$/g, "").replace(/^\d+\.\s*/, "").trim().slice(0, 90)
    : "HAINBUCH Spann-Datenblatt";

  const dwgMatch = combinedInput.match(/(?:Zeichnungs-?Nr\.?|Drawing\s*No\.?)[:\s]+([A-Za-z0-9._/-]{3,32})/i);
  const drawingNo = dwgMatch ? dwgMatch[1].replace(/[.,;)]+$/, "") : undefined;

  const matMatch = combinedInput.match(/\b(16MnCr5|42CrMo4|1\.4301|1\.4404|1\.4571|3\.7165|Ti6?Al4?V|C45|S355|AlMgSi1|EN\s*AW-\d{4}|GG25|GGG50|4140|316L|304)\b/i)
    || text.match(/(?:Werkstoff|Material)[:\s*]+([^\n|;,]{2,42})/i);
  const material = matMatch ? matMatch[1].replace(/[*`]/g, "").trim() : undefined;

  const qtyMatch = combinedInput.match(/(?:Losgröße|Menge|Stückzahl|Batch\s*size)[:\s*]+([0-9][0-9.,]*)/i)
    || combinedInput.match(/\b(\d{1,5})\s*(?:Stück|Stk\.?|pcs)\b/i);
  const quantity = qtyMatch ? parseInt(qtyMatch[1].replace(/[.,]/g, ""), 10) : undefined;

  const fitMatch = combinedInput.match(/[Øø]\s*(\d{1,3}(?:[.,]\d+)?\s*(?:H[5-9]|h[5-9]|g[5-7]|f[6-8]|k[4-7]|js[5-8])(?:\s*\/\s*[a-zA-Z]+\d)?)/);
  const isoFit = fitMatch ? `Ø ${fitMatch[1].trim()}` : undefined;

  const setupMode = /\bOP\s*10\b/i.test(text)
    ? "OP 10 (Hauptspannung / 1-Aufspannungs-Ziel)"
    : "1-Futter-Baukastenprinzip";

  // Pick primary system from Solution 1 / earliest mention in answer text
  let primarySystem = "—";
  let earliestIdx = Infinity;
  for (const sp of SYSTEM_PATTERNS) {
    const m = sp.re.exec(text);
    if (m && m.index < earliestIdx) {
      earliestIdx = m.index;
      primarySystem = m[0].replace(/\s+/g, " ").trim();
    }
  }

  // Ground specs in matching verified CATALOG item
  const catPool = [...(anchorCandidates || []), ...(catalogHits || [])];
  const matchedCat = catPool.find((c) => c && primarySystem !== "—" && c.name.toLowerCase().includes(primarySystem.split(" ")[0].toLowerCase()))
    || anchorCandidates?.[0]
    || catalogHits?.[0]
    || null;

  const catFields = (matchedCat && matchedCat.fields) || {};
  const textSizeM = text.match(/\bGr(?:öße|\.)\s*(\d{2,3}(?:\/\d{2,3})?)\b/i);
  const catSize = matchedCat ? extractSizeFromName(matchedCat.name) : undefined;
  const size = (catSize && `Gr. ${catSize}`) || (textSizeM && `Gr. ${textSizeM[1]}`) || undefined;

  const colletMatch = text.match(/(?:Spannkopf\s+(?:TOP|SK|SE|RD)\s*[^\n,|;]{1,36}|Segmentspannbüchse\s+[^\n,|;]{1,36}|Aufsatzbacken\s+[^\n,|;]{1,36}|Backenmodul\s*[^\n,|;]{0,36}|Spannzange\s*[^\n,|;]{0,36})/i);
  const colletOrJaw = colletMatch
    ? colletMatch[0].replace(/[*`]/g, "").trim()
    : (catFields.spannbereich_mm ? `Spannkopf / Spannelement (${catFields.spannbereich_mm} mm)` : "—");

  const pressMatch = text.match(/(\d{1,2}(?:[.,]\d)?\s*(?:–|-)?\s*\d{0,2}\s*bar)/i);
  const forceMatch = text.match(/(?:Spannkraft|F_?sp)[^0-9\n]{0,18}(\d+(?:[.,]\d+)?(?:\s*[–-]\s*\d+(?:[.,]\d+)?)?\s*kN)/i);
  const rpmMatch = text.match(/(?:n_?max|max\.?\s*Drehzahl)[^0-9\n]{0,18}(\d[\d.,]*\s*(?:1\/min|min⁻¹|U\/min|rpm))/i);
  const runoutMatch = text.match(/(?:Rundlauf(?:genauigkeit)?|Wiederholgenauigkeit)[^0-9<\n]{0,18}([≤<≈]?\s*0[.,]\d+\s*(?:mm|µm))/i);

  const forceKn = forceMatch ? forceMatch[1].trim() : (catFields.spannkraft_radial_kn ? `${catFields.spannkraft_radial_kn} kN` : "—");
  const maxRpm = rpmMatch ? rpmMatch[1].trim() : (catFields.drehzahl_max ? `${catFields.drehzahl_max} 1/min` : "—");
  const runout = runoutMatch ? runoutMatch[1].trim() : (catFields.rundlauf_mm ? `≤ ${catFields.rundlauf_mm} mm` : undefined);
  const heroFile = primarySystem !== "—" ? getHeroForProduct(primarySystem) : (matchedCat ? getHeroForProduct(matchedCat.name) : null);

  // ROI summary line
  const roiLineMatch = text.match(/[^\n]*(?:sparen\s+Sie|Ersparnis|Rüstzeitreduzierung|Gesamtersparnis)[^\n]*€[^\n]*/i);
  const roiSummary = roiLineMatch ? roiLineMatch[0].replace(/^[-*•\s]+/, "").replace(/[*`]/g, "").trim().slice(0, 220) : undefined;

  // Build verified BOM
  const bom = [];
  const seenBom = new Set();
  const seenNamesLower = [];
  const addBom = ({ matNr = "", name, category, image }) => {
    const cleanName = String(name || "")
      .replace(/^\d+\.\s*/, "")
      .replace(/[:–-]\s*$/, "")
      .replace(/[*`]/g, "")
      .trim()
      .slice(0, 90);
    if (!cleanName || cleanName.length < 5) return;
    const low = cleanName.toLowerCase();
    const key = matNr ? `m:${matNr}` : `n:${low}`;
    if (seenBom.has(key)) return;
    if (!matNr && seenNamesLower.some((ex) => ex.includes(low) || low.includes(ex))) return;
    seenBom.add(key);
    seenNamesLower.push(low);
    const q = matNr || cleanName.replace(/HAINBUCH\s*/i, "");
    bom.push({
      pos: bom.length + 1,
      matNr,
      name: cleanName,
      category: category || classifyBomCategory(cleanName),
      qty: 1,
      shopUrl: `https://shop.hainbuch.com/search?q=${encodeURIComponent(q)}`,
      ...(image ? { image } : {}),
    });
  };

  // Pass 1: Real material numbers explicitly mentioned in response text -> resolve from SHOP / CATALOG
  const matMatches = [...text.matchAll(/\b(100\d{5})\b/g)].map((m) => m[1]);
  for (const matNr of matMatches) {
    if (bom.length >= 10) break;
    const shopItem = SHOP_BY_MATNR.get(matNr);
    if (shopItem) {
      addBom({
        matNr,
        name: shopItem.title,
        category: classifyBomCategory(shopItem.title, shopItem.category),
        image: shopItem.image ? `/shop-img/${shopItem.image}` : undefined,
      });
      continue;
    }
    const catItem = CATALOG_BY_MATNR.get(matNr);
    if (catItem) {
      const h = getHeroForProduct(catItem.name);
      addBom({
        matNr,
        name: catItem.name,
        category: classifyBomCategory(catItem.name),
        image: h ? `/hero-img/${h}` : undefined,
      });
    }
  }

  // Pass 2: Structured component mentions in bullet lines
  if (bom.length < 6) {
    const bomLines = text.match(/(?:[-*•]\s*(?:1x\s*)?(?:HAINBUCH\s+)?([^\n|]+))/gi) || [];
    for (const bl of bomLines) {
      if (bom.length >= 8) break;
      const clean = bl.replace(/^[-*•\s]+(?:1x\s*)?/, "").replace(/[*`]/g, "").trim();
      if (clean.length < 8 || /http|Quellen|Option\s+[AB]/i.test(clean)) continue;
      const matM = clean.match(/\b(100\d{5}|[6789]\d{4,7})\b/);
      const namePart = clean.split(/[(:]/)[0].replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").trim();
      if (
        namePart.length < 5 ||
        namePart.length > 58 ||
        /^(OP\s*\d+|Vorteil|Nachteil|Hinweis|Fazit|Strategie|Geometrie|Durch|Bei|Für|Der|Die|Das)\b/i.test(namePart) ||
        /\b(bietet|sorgt|ermöglicht|garantiert|verhindert|reduziert|spart|eignet)\b/i.test(namePart)
      ) {
        continue;
      }
      if (!/\b(?:SPANNTOP|TOPlus|MANOK|HYDROK|TOROK|InoFlex|MANDO|MAXXOS|B-teX|B-Top|Microspanndorn|centroteX|monteq|DockLock|TestIt|Magnetmodul|Spannkopf|Segmentspannbüchse|Backenmodul|Längsanschlag|Werkstückanschlag|Aufsatzbacken|vario)/i.test(namePart)) {
        continue;
      }
      const h = getHeroForProduct(namePart);
      addBom({
        matNr: matM ? matM[1] : "",
        name: namePart,
        category: classifyBomCategory(namePart),
        image: h ? `/hero-img/${h}` : undefined,
      });
    }
  }

  // Pass 3: Fallback to top shopHits if text gave none
  if (bom.length === 0 && Array.isArray(shopHits)) {
    for (const sh of shopHits.slice(0, 4)) {
      addBom({
        matNr: sh.materialNo || "",
        name: sh.title,
        category: classifyBomCategory(sh.title, sh.category),
        image: sh.image ? `/shop-img/${sh.image}` : undefined,
      });
    }
  }

  return {
    title,
    drawingNo,
    material,
    quantity,
    isoFit,
    setupMode,
    roiSummary,
    clamping: {
      system: primarySystem,
      ...(size ? { size } : {}),
      ...(machine?.spindle && !/Universal-Flansch/i.test(machine.spindle) ? { spindle: machine.spindle } : {}),
      colletOrJaw,
      pressureBar: pressMatch ? pressMatch[1].trim() : "—",
      forceKn,
      maxRpm,
      ...(runout ? { runout } : {}),
      ...(heroFile ? { image: `/hero-img/${heroFile}` } : {}),
    },
    bom,
  };
}

module.exports = {
  detectMachiningMode,
  buildDeterministicAnchor,
  parseDrawingDimensions,
  extractClampingDossier,
};
