// Deterministic workholding sizing engine, Stage-1 dimension structuring & verified BOM/dossier extraction
const {
  CATALOG,
  SHOP,
  extractDiameters,
  extractGeometry,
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
  let range = null;
  for (const [k, v] of Object.entries(f)) {
    if (/spannbereich|spann-?ø|durchmesser|clamping\s*range|größe|baugröße/i.test(k)) {
      const r = parseDiaRange(v);
      if (r) {
        range = [r[0], r[1]];
        break;
      }
    }
  }
  const nameFamily = String(entry?.name || "").match(/Gr(?:öße|\.)?\s*(\d{2,3})\s*[-–]\s*(\d{2,3})/i);
  if (nameFamily) {
    const hi = Number(nameFamily[2]);
    if (Number.isFinite(hi) && hi > 0) {
      if (range) range[1] = Math.max(range[1], hi);
      else range = [3, hi];
    }
  }
  return range;
}

function extractSizeFromName(name) {
  const fam = String(name || "").match(/\b(?:Gr(?:öße|\.)?\s*|Size\s*)(\d{2,3}\s*[-–]\s*\d{2,3})/i);
  if (fam) return fam[1].replace(/\s*[-–]\s*/, "–");
  const m = String(name || "").match(/\b(?:Gr(?:öße|\.)?\s*|Size\s*)(\d{2,3}(?:\/\d{2,3})?)/i)
    || String(name || "").match(/\b(26|32|40|42|52|65|80|100|120|140|160|165|215|260|315)\b/);
  return m ? m[1] : undefined;
}

function truncateClean(str, maxLen = 210) {
  const s = String(str || "").trim();
  if (s.length <= maxLen) return s;
  const cut = s.slice(0, maxLen);
  // Only end on a real sentence boundary (never German abbreviations like ca., z. B., Stk., Gr., Nr.)
  const sentMatches = [...cut.matchAll(/[.!?](?=\s+[A-ZÄÖÜ]|$)/g)];
  for (let i = sentMatches.length - 1; i >= 0; i--) {
    const idx = sentMatches[i].index;
    if (idx < Math.floor(maxLen * 0.6)) break;
    const before = cut.slice(Math.max(0, idx - 8), idx);
    if (/(?:^|\s)(?:ca|z\.?\s*B|Stk|Gr|Nr|Pos|min|max|bzw|inkl|usw|ggf|etc|Abb|Tab)$/i.test(before)) continue;
    return cut.slice(0, idx + 1).trim();
  }
  const lastSpace = cut.lastIndexOf(" ");
  return (lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trim().replace(/[,;:\-–]+$/, "") + "…";
}

function defaultRunoutForSystem(systemName) {
  const s = String(systemName || "").toLowerCase();
  if (s.includes("toplus premium")) return "≤ 0,005 mm";
  if (s.includes("toplus")) return "≤ 0,010 mm";
  if (s.includes("spanntop")) return "≤ 0,015 mm";
  if (s.includes("mando") || s.includes("maxxos") || s.includes("microspanndorn")) return "≤ 0,010 mm";
  if (s.includes("manok") || s.includes("hydrok")) return "≤ 0,010 mm";
  return undefined;
}

function fmtDeNum(n, decimals = 2) {
  return Number(n).toFixed(decimals).replace(".", ",");
}

/**
 * Deterministic thin-wall & anti-polygon deformation risk calculator.
 */
function computeThinWallRisk({ od = null, id = null, wallThicknessMm = null, query = "" }) {
  let s = Number.isFinite(wallThicknessMm) && wallThicknessMm > 0 ? wallThicknessMm : null;
  if (s === null && Number.isFinite(od) && Number.isFinite(id) && od > id) {
    s = Math.round(((od - id) / 2) * 100) / 100;
  }
  const ratio = s !== null && Number.isFinite(od) && od > 0 ? Math.round((s / od) * 1000) / 1000 : null;
  const lowStiffnessMat = /\b(titan|3\.7165|ti6?al4?v|almg|en\s*aw|alu|messing|cuzn|1\.4301|1\.4404|316l|edelstahl)\b/i.test(query);
  const thinHint = /dünnwand|thin[\s-]*wall|hülse|sleeve|ring|buchse/i.test(query);

  let level = "normal";
  if ((s !== null && s <= 1.5) || (ratio !== null && ratio < 0.055)) {
    level = "critical";
  } else if ((s !== null && s <= 3.0) || (ratio !== null && ratio < 0.09) || thinHint) {
    level = "elevated";
  }

  if (s === null && level === "normal") return null;

  const sLabel = s !== null ? `s = ${fmtDeNum(s, s < 10 ? 2 : 1)} mm` : "dünnwandig";
  const ratioLabel = ratio !== null ? ` (s/D = ${(ratio * 100).toFixed(1).replace(".", ",")} %)` : "";
  const matNote = lowStiffnessMat ? " + verzugsempfindlicher Werkstoff (niedriger E-Modul / Wärmeausdehnung)" : "";

  const recommendation =
    level === "critical"
      ? "KRITISCHES VERZUGS-/POLYGON-RISIKO → zwingend vollflächige Rundumspannung (TOPlus / SPANNTOP glatt oder InoFlex/InoZet 8-Punkt), Spannkraft deutlich reduzieren (ca. 30–50 % F_sp max, mit TESTit prüfen), KEIN 3-Backenfutter!"
      : level === "elevated"
        ? "Erhöhtes Verzugsrisiko → Rundumspannung über Spannkopf (TOPlus / SPANNTOP) mit dosierter Spannkraft (ca. 50–70 % F_sp max) vermeidet 3-Backen-Dreieckverzug."
        : "Stabile Wandstärke — volle Nenn-Spannkraft zulässig.";

  return {
    wallThicknessMm: s,
    ratio,
    level,
    lowStiffnessMat,
    promptLine: `- Dünnwand- & Anti-Polygon-Check: ${sLabel}${ratioLabel}${matNote} → ${recommendation}`,
    check: {
      id: "thin_wall",
      label: level === "normal" ? "Wandstärke" : "Anti-Polygon-Check",
      value: s !== null ? `${sLabel}${level === "critical" ? " (kritisch)" : level === "elevated" ? " (Verzugsrisiko)" : " (stabil)"}` : "Dünnwand-Schutz aktiv",
      status: level === "normal" ? "ok" : "warn",
    },
  };
}

/**
 * Deterministic spindle speed & centrifugal clamping check (DIN EN 1550 S >= 2.0) against catalog n_max & F_sp.
 */
function computeCentrifugalClampingCheck({ rpm = null, candidates = [], mode = "lathe" }) {
  if (mode === "mill") return null;
  const top = (candidates || []).find((c) => c && c.fields && (c.fields.drehzahl_max || c.fields.spannkraft_radial_kn));
  if (!top && !rpm) return null;

  const parseNum = (v) => {
    const m = String(v || "").replace(/\./g, "").match(/(\d+(?:,\d+)?)/);
    return m ? parseFloat(m[1].replace(",", ".")) : null;
  };
  const nMax = top ? parseNum(top.fields?.drehzahl_max) : null;
  const fSpMax = top ? parseNum(top.fields?.spannkraft_radial_kn) : null;

  if (rpm && nMax) {
    const exceeds = rpm > nMax;
    const utilPct = Math.round((rpm / nMax) * 100);
    const status = exceeds ? "warn" : utilPct > 85 ? "warn" : "ok";
    const promptLine = exceeds
      ? `- Drehzahl-/Fliehkraft-Check (DIN EN 1550): WARNUNG! Angefragte Drehzahl n = ${rpm} 1/min ÜBERSCHREITET Katalog-n_max (${nMax} 1/min) von ${top.name} (${utilPct} %)! Drehzahl begrenzen oder kleinere/drehzahlfeste Baugröße wählen.`
      : `- Drehzahl-/Fliehkraft-Check (DIN EN 1550): n = ${rpm} 1/min liegt sicher innerhalb Katalog-n_max = ${nMax} 1/min (${utilPct} % Auslastung${fSpMax ? `, F_sp max = ${fSpMax} kN` : ""}). Geringe Spannkopf-Masse minimiert Fliehkraftverlust gegenüber 3-Backenfutter (Sicherheitsfaktor S ≥ 2,0 einhalten).`;
    return {
      rpm,
      nMax,
      fSpMax,
      exceeds,
      utilizationPct: utilPct,
      promptLine,
      check: {
        id: "centrifugal",
        label: "Drehzahl-Check",
        value: exceeds ? `${rpm} > n_max ${nMax} 1/min!` : `${rpm} / ${nMax} 1/min (${utilPct} %)`,
        status,
      },
    };
  }

  if (nMax || fSpMax) {
    const parts = [
      fSpMax ? `F_sp max ${fSpMax} kN` : null,
      nMax ? `n_max ${nMax} 1/min` : null,
    ].filter(Boolean);
    return {
      rpm: null,
      nMax,
      fSpMax,
      exceeds: false,
      utilizationPct: null,
      promptLine: `- Spannkraft-/Drehzahl-Rahmen (DIN EN 1550, ${top.name}): ${parts.join(" | ")} — Sicherheitsfaktor S ≥ 2,0; geringe Spannkopfmasse = deutlich geringerer Fliehkraftverlust als schwere 3-Backen.`,
      check: {
        id: "centrifugal",
        label: "Katalog-Grenzen",
        value: parts.join(" · "),
        status: "ok",
      },
    };
  }
  return null;
}

/**
 * Deterministic setup-time & Euro ROI calculation (eliminates LLM multiplication errors).
 */
function computeDeterministicRoi({ quantity = null, mode = "lathe", hourlyRateEur = 95, thinWallLevel = "normal" }) {
  const batch = Number.isFinite(quantity) && quantity > 0 ? quantity : 100;
  const isRefBatch = !(Number.isFinite(quantity) && quantity > 0);
  const convSetupMin = mode === "mill" ? 30 : 35;
  const hbSetupMin = 2; // < 10 s collet swap / < 1 min modular adaption + verification
  const savedMin = convSetupMin - hbSetupMin;
  const savedEurPerBatch = Math.round(((savedMin / 60) * hourlyRateEur) * 100) / 100;
  const annualBatches = 12;
  const annualEur = Math.round(savedEurPerBatch * annualBatches * 100) / 100;
  const scrapNote = thinWallLevel !== "normal"
    ? "Zusatzhebel Dünnwand: Ausschussquote sinkt typisch von ~3–5 % (3-Backen-Verzug) auf < 0,5 %."
    : "Zusatzhebel: Wiederholgenauigkeit ≤ 0,01 mm senkt Einstell- & Ausschussquote auf < 0,5 %.";

  return {
    batch,
    isRefBatch,
    hourlyRateEur,
    convSetupMin,
    hbSetupMin,
    savedMin,
    savedEurPerBatch,
    annualEur,
    promptLine: `- Vorberechneter Rüstzeit-ROI (exakt @ ${hourlyRateEur} €/h, ${isRefBatch ? `Referenzlos ${batch} Stk.` : `Losgröße ${batch} Stk.`}): Konventionell ${convSetupMin} min vs. HAINBUCH ${hbSetupMin} min = **${savedMin} min Ersparnis pro Los = ${fmtDeNum(savedEurPerBatch)} € pro Los** (bei ${annualBatches} Losen/Jahr: **${fmtDeNum(annualEur)} €/Jahr** reine Rüstzeit-Ersparnis). ${scrapNote}`,
    check: {
      id: "roi",
      label: "ROI vorberechnet",
      value: `${savedMin} min = ${fmtDeNum(savedEurPerBatch)} € / Los`,
      status: "info",
    },
  };
}

/**
 * Deterministically match workpiece geometry (round OD/ID + rectangular LxBxH), machine spindle/table,
 * thin-wall physics, centrifugal limits, and Euro ROI against FULL CATALOG before LLM generation.
 */
function buildDeterministicAnchor({ query = "", machine = null, catalogHits = [], structuredOcr = null }) {
  const geom = extractGeometry(query);
  // Merge structured Stage-1 OCR geometry if available
  const odSet = new Set([...geom.od, ...(structuredOcr?.outerDiameters || [])]);
  const idSet = new Set([...geom.id, ...(structuredOcr?.innerDiameters || [])]);
  const allDias = [...new Set([...geom.all, ...odSet, ...idSet])];
  const rects = [...geom.rects];
  if (structuredOcr?.rectangularDims) {
    const r = structuredOcr.rectangularDims;
    const dims = [r.l, r.w, ...(r.h ? [r.h] : [])].sort((a, b) => a - b);
    const diag = Math.round(Math.hypot(dims[0], dims[1]) * 10) / 10;
    rects.push({ l: dims[dims.length - 1], w: dims[1], h: dims[0], minSide: dims[0], maxSide: dims[1], diagonalMm: diag, kind: "rect" });
  }
  const maxRectDiagonalMm = rects.length ? Math.max(...rects.map((r) => r.diagonalMm)) : null;

  const primaryOd = odSet.size ? Math.max(...odSet) : (allDias.length ? Math.max(...allDias) : null);
  const primaryId = idSet.size ? Math.max(...idSet) : null;
  const primaryDia = primaryOd !== null ? primaryOd : (maxRectDiagonalMm !== null ? maxRectDiagonalMm : null);
  const effectiveDia = Math.max(primaryOd || 0, maxRectDiagonalMm || 0) || primaryDia;

  const mode = rects.length && !odSet.size
    ? "mill"
    : detectMachiningMode(query, machine);

  const hitNames = new Set((catalogHits || []).map((c) => c && c.name).filter(Boolean));
  const pool = CATALOG.length ? CATALOG : catalogHits;
  const scored = [];
  const hasRect = rects.length > 0;
  const maxRectMinSide = hasRect ? Math.max(...rects.map((r) => r.minSide)) : null;

  for (const entry of pool) {
    if (!entry || !entry.name) continue;
    const name = entry.name;
    const f = entry.fields || {};
    const range = catalogClampRange(entry);
    let score = hitNames.has(name) ? 3 : 0;

    const isIdMandrel = /(?:MANDO|MAXXOS|Microspanndorn)/i.test(name);
    const isMillItem = /(?:MANOK|HYDROK|InoFlex\s+VF|DockLock|Magnetmodul|Backenmodul)/i.test(name);
    const isLatheItem = /(?:TOPlus|SPANNTOP|InoFlex\s+VD|InoFlex\s+VT|TOROK|MANDO|MAXXOS|B-Top|B-teX|Microspanndorn)/i.test(name);
    const isPrismaticSpecialist = /(?:InoFlex\s+VF|2-Backenmodul|HYDROK|MANOK)/i.test(name);

    if (isIdMandrel) {
      // ID mandrels must only be matched against inner bore diameter, never OD or prismatic outer diagonal
      if (primaryId !== null && range) {
        if (primaryId >= range[0] && primaryId <= range[1]) {
          const overshoot = range[1] - primaryId;
          score += 14 - Math.min(8, Math.floor(overshoot / 8));
        } else {
          score -= 16;
        }
      } else {
        score -= 12;
      }
      if (hasRect && !/(?:innenspann|spanndorn|mando|maxxos)/i.test(query)) {
        score -= 12;
      }
    } else if (effectiveDia !== null && range) {
      if (effectiveDia >= range[0] && effectiveDia <= range[1]) {
        const overshoot = range[1] - effectiveDia;
        score += 18 - Math.min(10, Math.floor(overshoot / 8));
      } else if (hasRect && isMillItem && maxRectMinSide !== null && maxRectMinSide >= range[0] && maxRectMinSide <= range[1]) {
        // Stationary milling vise/MANOK can clamp rectangular flat width via 2-Backenmodul / parallel jaws
        score += 13;
      } else {
        score -= 14;
      }
    } else if (hasRect && !range && isPrismaticSpecialist) {
      // InoFlex VF & 2-Backenmodul have no single round Ø range in catalog.json
      score += 15;
    }

    if (mode === "mill" && isMillItem) score += 10;
    if (mode === "mill" && isLatheItem && !isIdMandrel) score -= 6;
    if ((mode === "lathe" || mode === "millturn") && isLatheItem && !isIdMandrel) score += 5;
    if (f.spannkraft_radial_kn || f.drehzahl_max) score += 2;

    if (score > 0) scored.push({ entry, score });
  }

  scored.sort((a, b) => b.score - a.score);
  const candidates = [];
  const seenCand = new Set();
  for (const s of scored) {
    const key = s.entry.name.toLowerCase().replace(/\s+/g, " ");
    if (seenCand.has(key)) continue;
    seenCand.add(key);
    candidates.push(s.entry);
    if (candidates.length >= 4) break;
  }

  const wallMm = structuredOcr?.wallThicknessMm ?? geom.wallThicknessMm;
  const thinWall = computeThinWallRisk({ od: primaryOd, id: primaryId, wallThicknessMm: wallMm, query });
  const centrifugal = computeCentrifugalClampingCheck({ rpm: geom.rpm, candidates, mode });
  const quantity = structuredOcr?.quantity ?? geom.batchSize;
  const hasConcreteWorkpiece = Boolean(allDias.length || rects.length || structuredOcr);
  const roi = hasConcreteWorkpiece
    ? computeDeterministicRoi({ quantity, mode, hourlyRateEur: 95, thinWallLevel: thinWall?.level || "normal" })
    : null;

  const lines = [];
  if (allDias.length) {
    const odTxt = odSet.size ? `Außen-Ø ${[...odSet].map((d) => `${d} mm`).join(", ")}` : "";
    const idTxt = idSet.size ? `Innen-Ø/Bohrung ${[...idSet].map((d) => `${d} mm`).join(", ")}` : "";
    const detail = [odTxt, idTxt].filter(Boolean).join(" | ") || allDias.map((d) => `Ø ${d} mm`).join(", ");
    lines.push(`- Erkannte Durchmesser: ${detail}${primaryOd ? ` (maßgeblicher Spannbereich ≥ ${primaryOd} mm)` : ""}`);
  }
  if (rects.length) {
    const r0 = rects[0];
    lines.push(`- Erkannte Rechteck-/Profil-Geometrie: ${r0.l} × ${r0.w}${r0.h ? ` × ${r0.h}` : ""} mm (Querschnitts-Umkreisdiagonale ≈ ${r0.diagonalMm} mm → Basis-Baugröße ≥ ${Math.ceil(r0.diagonalMm)} mm oder 2-Backenmodul / InoFlex VF)`);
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
  if (thinWall) lines.push(thinWall.promptLine);
  if (centrifugal) lines.push(centrifugal.promptLine);
  if (roi) lines.push(roi.promptLine);

  const engineeringChecks = [];
  if (effectiveDia !== null && candidates.length) {
    const topSz = extractSizeFromName(candidates[0].name);
    engineeringChecks.push({
      id: "sizing",
      label: "Baugröße geprüft",
      value: rects.length && !odSet.size
        ? `Diag. ${maxRectDiagonalMm} mm → ${candidates[0].name.split(" ").slice(0, 2).join(" ")}${topSz ? ` Gr. ${topSz}` : ""}`
        : `Ø ${effectiveDia} mm → ${topSz ? `Gr. ${topSz}` : candidates[0].name.slice(0, 24)}`,
      status: "ok",
    });
  }
  if (thinWall?.check) engineeringChecks.push(thinWall.check);
  if (centrifugal?.check) engineeringChecks.push(centrifugal.check);
  if (roi?.check) engineeringChecks.push(roi.check);

  const block = lines.length
    ? `\n\nDETERMINISTISCHER BAUGRÖSSEN-, PHYSIK- & ROI-ABGLEICH (vorab per Code & Katalog geprüft — verbindlich für Baugröße, Physik, Drehzahl & Euro-ROI):\n${lines.join("\n")}`
    : "";

  return {
    block,
    candidates,
    primaryDia,
    mode,
    geometry: { ...geom, od: [...odSet], id: [...idSet], all: allDias, rects, maxRectDiagonalMm },
    thinWall,
    centrifugal,
    roi,
    engineeringChecks,
  };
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

  // Scope Solution 1 block cleanly so comparisons / 3-jaw chucks don't pollute primary specs
  const sol1Match = text.match(/###[^\n]*(?:Lösung\s*1|Solution\s*1|1\.)[^\n]*\n[\s\S]*?(?=\n###|\n##|\n---|$)/i);
  const sol1Block = sol1Match ? sol1Match[0] : text.slice(0, 1400);

  // Pick primary system from Solution 1 / earliest mention
  let primarySystem = "—";
  let earliestIdx = Infinity;
  for (const sp of SYSTEM_PATTERNS) {
    const m = sp.re.exec(sol1Block) || sp.re.exec(text);
    const idx = m ? (sp.re.exec(sol1Block) ? m.index : 10000 + m.index) : Infinity;
    if (m && idx < earliestIdx) {
      earliestIdx = idx;
      primarySystem = m[0].replace(/\s+/g, " ").trim();
    }
  }

  const sol1SizeM = sol1Block.match(/\bGr(?:öße|\.)\s*(\d{2,3}(?:\/\d{2,3})?)\b/i)
    || text.match(/\bGr(?:öße|\.)\s*(\d{2,3}(?:\/\d{2,3})?)\b/i);
  const desiredSize = sol1SizeM ? sol1SizeM[1] : undefined;

  // Ground specs in matching verified CATALOG item (exact family + size preferred)
  const catPool = [...(anchorCandidates || []), ...(catalogHits || []), ...CATALOG];
  const famHead = primarySystem !== "—" ? primarySystem.split(" ")[0].toLowerCase() : "";
  const matchedCat =
    (famHead && desiredSize && catPool.find((c) => c && c.name.toLowerCase().includes(famHead) && extractSizeFromName(c.name) === desiredSize)) ||
    (famHead && catPool.find((c) => c && c.name.toLowerCase().includes(famHead))) ||
    anchorCandidates?.[0] ||
    catalogHits?.[0] ||
    null;

  const catFields = (matchedCat && matchedCat.fields) || {};
  const catSize = matchedCat ? extractSizeFromName(matchedCat.name) : undefined;
  const size = (desiredSize && `Gr. ${desiredSize}`) || (catSize && `Gr. ${catSize}`) || undefined;

  const pressMatch = sol1Block.match(/(\d{1,2}(?:[.,]\d)?\s*(?:–|-)?\s*\d{0,2}\s*bar)/i)
    || text.match(/(\d{1,2}(?:[.,]\d)?\s*(?:–|-)?\s*\d{0,2}\s*bar)/i);
  const forceMatch = sol1Block.match(/(?:Spannkraft|F_?sp)[^0-9\n]{0,18}(\d+(?:[.,]\d+)?(?:\s*[–-]\s*\d+(?:[.,]\d+)?)?\s*kN)/i)
    || text.match(/(?:Spannkraft|F_?sp)[^0-9\n]{0,18}(\d+(?:[.,]\d+)?(?:\s*[–-]\s*\d+(?:[.,]\d+)?)?\s*kN)/i);
  const rpmMatch = sol1Block.match(/(?:n_?max|max\.?\s*Drehzahl)[^0-9\n]{0,18}(\d[\d.,]*\s*(?:1\/min|min⁻¹|U\/min|rpm))/i);
  const sol1RunoutMatch = sol1Block.match(/(?:Rundlauf(?:genauigkeit)?|Wiederholgenauigkeit)[^0-9<\n]{0,18}([≤<≈]?\s*(?:0[.,]\d+\s*mm|\d{1,2}\s*µm))/i);

  const forceKn = forceMatch ? forceMatch[1].trim() : (catFields.spannkraft_radial_kn ? `${catFields.spannkraft_radial_kn} kN` : "—");
  const maxRpm = (catFields.drehzahl_max ? `${catFields.drehzahl_max} 1/min` : (rpmMatch ? rpmMatch[1].trim() : "—"));
  const runout = (sol1RunoutMatch && sol1RunoutMatch[1].trim())
    || (catFields.rundlauf_mm ? `≤ ${catFields.rundlauf_mm} mm` : undefined)
    || defaultRunoutForSystem(primarySystem);
  const heroFile = primarySystem !== "—" ? getHeroForProduct(primarySystem) : (matchedCat ? getHeroForProduct(matchedCat.name) : null);

  // ROI summary: pick the actual Euro/Dollar savings sentence (skip headings ending in ':' or pure hourly-rate headers like '95 €/h')
  const roiCandidates = [...text.matchAll(/[^\n]*(?:sparen\s+Sie|Ersparnis|Einsparung|Rüstzeitreduzierung|Gesamtersparnis|you\s+save|savings|cost\s+reduction)[^\n]*[€$][^\n]*/gi)]
    .map((m) => m[0].replace(/^[-*•#\s]+/, "").replace(/[*`]/g, "").trim())
    .filter(Boolean);
  const roiPicked = roiCandidates.find((line) => !line.endsWith(":") && /[€$](?!\s*\/\s*h\b)/.test(line))
    || roiCandidates.find((line) => !line.endsWith(":"))
    || roiCandidates[0];
  let roiSummary;
  if (roiPicked) {
    const sentences = roiPicked.split(/(?<!\b(?:ca|z\.B|z\. B|Stk|Gr|Nr|Pos|min|max|bzw|inkl|usw|ggf|etc|Abb|Tab)[.!?])(?<=[.!?])\s+(?=[A-ZÄÖÜ])/);
    const hitSent = sentences.find((s) => /[€$](?!\s*\/\s*h\b)/.test(s) && /(?:spar|Ersparnis|Einsparung|Rüstzeit|save|saving|cost)/i.test(s))
      || sentences.find((s) => /[€$]/.test(s))
      || roiPicked;
    roiSummary = truncateClean(hitSent, 240);
  }

  // Build verified, deduplicated BOM (max 5 distinct components; Solution 1 & concrete Shop SKUs first)
  const MAX_BOM_ITEMS = 5;
  const bom = [];
  const seenMat = new Set();
  const seenNameExact = new Set();
  const seenNamesLower = [];
  const addBom = ({ matNr = "", name, category, image }) => {
    if (bom.length >= MAX_BOM_ITEMS) return;
    const cleanName = String(name || "")
      .replace(/^\d+\.\s*/, "")
      .replace(/^\d+\s*[x×]\s*/i, "")
      .replace(/[:–-]\s*$/, "")
      .replace(/[*`]/g, "")
      .trim()
      .slice(0, 90);
    if (!cleanName || cleanName.length < 5) return;
    const low = cleanName.toLowerCase().replace(/\s+/g, " ");
    if (matNr && seenMat.has(matNr)) return;
    // Never emit duplicate rows for the same product family (e.g. 3 sizes of 'MANDO Adapt T212 RD')
    if (seenNameExact.has(low)) return;
    if (!matNr && seenNamesLower.some((ex) => ex.includes(low) || low.includes(ex))) return;
    if (matNr) seenMat.add(matNr);
    seenNameExact.add(low);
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

  // Pass 1: Real material numbers explicitly mentioned in Solution 1 first, then full text
  // Concrete Shop SKUs (exact diameter/size titles) take precedence over generic catalog families
  const orderedMatNrs = [
    ...[...sol1Block.matchAll(/\b(100\d{5})\b/g)].map((m) => m[1]),
    ...[...text.matchAll(/\b(100\d{5})\b/g)].map((m) => m[1]),
  ];
  const uniqueMatNrs = [...new Set(orderedMatNrs)];

  for (const matNr of uniqueMatNrs) {
    if (bom.length >= MAX_BOM_ITEMS) break;
    const shopItem = SHOP_BY_MATNR.get(matNr);
    if (shopItem) {
      addBom({
        matNr,
        name: shopItem.title,
        category: classifyBomCategory(shopItem.title, shopItem.category),
        image: shopItem.image ? `/shop-img/${shopItem.image}` : undefined,
      });
    }
  }
  for (const matNr of uniqueMatNrs) {
    if (bom.length >= MAX_BOM_ITEMS) break;
    if (SHOP_BY_MATNR.has(matNr)) continue;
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

  // Pass 2: Structured component mentions in bullet lines (Solution 1 first)
  if (bom.length < 4) {
    const bomSource = `${sol1Block}\n${text}`;
    const bomLines = bomSource.match(/(?:[-*•]\s*(?:\d+\s*[x×]\s*)?(?:HAINBUCH\s+)?([^\n|]+))/gi) || [];
    for (const bl of bomLines) {
      if (bom.length >= MAX_BOM_ITEMS) break;
      const clean = bl.replace(/^[-*•\s]+(?:\d+\s*[x×]\s*)?/i, "").replace(/[*`]/g, "").trim();
      if (clean.length < 8 || /http|Quellen|Option\s+[AB]/i.test(clean)) continue;
      const matM = clean.match(/\b(100\d{5}|[6789]\d{4,7})\b/);
      const namePart = clean.split(/[(:]/)[0].replace(/\[([^\]]+)\]\([^)]+\)/g, "$1").trim();
      if (
        namePart.length < 5 ||
        namePart.length > 58 ||
        /^(OP\s*\d+|Vorteil|Nachteil|Hinweis|Fazit|Strategie|Geometrie|Rüstzeit|Zykluszeit|Wechselzeit|Einsparung|Ersparnis|Vergleich|Kosten|Rechnung|Berechnung|Durch|Bei|Für|Der|Die|Das)\b/i.test(namePart) ||
        /\b(bietet|sorgt|ermöglicht|garantiert|verhindert|reduziert|spart|eignet)\b/i.test(namePart)
      ) {
        continue;
      }
      if (!/\b(?:SPANNTOP|TOPlus|MANOK|HYDROK|TOROK|InoFlex|MANDO|MAXXOS|B-teX|B-Top|Microspanndorn|centroteX|monteq|DockLock|TestIt|Magnetmodul|Spannkopf(?!wechsel)|Segmentspannbüchse|Backenmodul|Längsanschlag|Werkstückanschlag|Aufsatzbacken|vario)/i.test(namePart)) {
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

  // Pick clean colletOrJaw from Solution 1 or verified BOM element (never stray prose or mid-word parens)
  const sol1ColletMatch = sol1Block.match(/(?:(?:Sechseck-|Rund-|Vierkant-)?Spannkopf\s+[^\n,|;.(&+:–-]{2,36}|Segmentspannbüchse\s+[^\n,|;.(&+:–-]{2,36}|Aufsatzbacken\s+[^\n,|;.(&+:–-]{2,36}|2-Backenmodul|3-Backenmodul)/i);
  const bomSpannelement = bom.find((b) => b.category === "Spannelement");
  const rawSol1Collet = sol1ColletMatch
    ? sol1ColletMatch[0].replace(/[*`.,;\s]+$/, "").trim()
    : "";
  // Prefer verified BOM Spannelement if Solution-1 text only had a generic prose phrase without size/code
  const colletOrJaw = (rawSol1Collet && /\d|Backenmodul/i.test(rawSol1Collet) ? rawSol1Collet : "")
    || (bomSpannelement && bomSpannelement.name)
    || rawSol1Collet
    || (catFields.spannbereich_mm ? `Spannkopf (${catFields.spannbereich_mm} mm)` : "—");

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
  computeThinWallRisk,
  computeCentrifugalClampingCheck,
  computeDeterministicRoi,
  buildDeterministicAnchor,
  parseDrawingDimensions,
  extractClampingDossier,
};
