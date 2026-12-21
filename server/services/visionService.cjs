// Stage-1 Structured Vision JSON OCR for technical drawings & PDFs.
// Uses MODEL_ID (hydrogen) at temperature 0.0 to extract exact OD/ID, rectangular LxWxH,
// wall thickness, ISO fits, threads, GD&T with datums, roughness, material, and drawing errors.
const { MODEL_ID } = require("../config.cjs");
const { llmFetch } = require("./llmService.cjs");

const STRUCTURED_OCR_PROMPT = `Du bist ein präziser Zeichnungs-Transkribierer (ISO 128 / ISO 1101 / ISO 286).
Lies das/die angehängte(n) Bild(er) oder PDF-Dokument(e) ZEICHENGETREU ab und antworte AUSSCHLIESSLICH mit einem validen JSON-Objekt nach genau diesem Schema (keine Erklärung, kein Markdown außerhalb des JSON):
{
  "workpieceType": "z. B. Flanschwelle, Lagerhülse, Verteilerblock oder ''",
  "drawingNo": "Zeichnungsnummer inkl. Revision oder ''",
  "material": "z. B. 42CrMo4, 1.4301, 3.7165, AlMgSi1 oder ''",
  "hardness": "z. B. 58-62 HRC oder ''",
  "quantity": null,
  "outerDiameters": [65],
  "innerDiameters": [40],
  "rectangularDims": null,
  "wallThicknessMm": null,
  "fits": ["Ø 65 h6", "Ø 40 H7"],
  "threads": ["M12x1,5 6g"],
  "gdt": ["Rundlauf 0,01 |A"],
  "roughness": ["Ra 0,8"],
  "drawingErrors": ["Nur echte Fehler wie ISO-1101-Formtoleranz mit Bezug |A oder Ansichtswiderspruch — sonst []"],
  "notes": "Weitere wichtige Zeichnungsangaben (z. B. Passfedernut, Freistich, Längenmaße, Wärmebehandlung)"
}
Regeln:
- Erfinde NICHTS! Nicht sichtbare Felder bleiben "" / [] / null.
- rectangularDims nur bei eckigen/prismatischen Teilen als {"l": 135, "w": 60, "h": 60} (in mm), sonst null.
- outerDiameters und innerDiameters als Zahlen (in mm), strikt getrennt nach Außen-Ø vs. Bohrung/Innen-Ø.
- WICHTIG bei Gewinden: Nenndurchmesser eines AUSSENGEWINDES (z. B. "Außengewinde M72x1,5" -> 72) gehört IMMER AUCH in outerDiameters! Ein INNENGEWINDE (z. B. "Innengewinde M58x1,5" -> 58) gehört in innerDiameters. Kennzeichne in threads immer klar "Außengewinde" oder "Innengewinde".
- Form-/Lagetoleranzen IMMER exakt MIT ihren Bezügen (z. B. "|A") ablesen.
- Unleserliche Stellen in notes als "[unleserlich]" markieren.`;

function parseStructuredOcrJson(rawText) {
  const s = String(rawText || "").trim();
  if (!s) return null;
  const cleaned = s.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
  const firstBrace = cleaned.indexOf("{");
  const lastBrace = cleaned.lastIndexOf("}");
  if (firstBrace === -1 || lastBrace <= firstBrace) return null;
  try {
    const obj = JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
    if (!obj || typeof obj !== "object" || Array.isArray(obj)) return null;
    const toNums = (arr) =>
      Array.isArray(arr)
        ? arr.map((n) => Number(String(n).replace(",", "."))).filter((n) => Number.isFinite(n) && n >= 1 && n <= 2000)
        : [];
    const toStrs = (arr) =>
      Array.isArray(arr)
        ? arr.map((x) => String(x || "").trim()).filter(Boolean).slice(0, 12)
        : [];
    const rectRaw = obj.rectangularDims;
    let rectangularDims = null;
    if (rectRaw && typeof rectRaw === "object") {
      const l = Number(String(rectRaw.l ?? "").replace(",", "."));
      const w = Number(String(rectRaw.w ?? "").replace(",", "."));
      const h = rectRaw.h !== undefined && rectRaw.h !== null ? Number(String(rectRaw.h).replace(",", ".")) : null;
      if (Number.isFinite(l) && l > 0 && Number.isFinite(w) && w > 0) {
        rectangularDims = { l, w, ...(Number.isFinite(h) && h > 0 ? { h } : {}) };
      }
    }
    const qty = Number(String(obj.quantity ?? "").replace(/[.,]/g, ""));
    const wall = Number(String(obj.wallThicknessMm ?? "").replace(",", "."));
    const outerDiameters = toNums(obj.outerDiameters);
    const innerDiameters = toNums(obj.innerDiameters);
    const threads = toStrs(obj.threads);
    // Deterministic promotion of labeled external/internal threads (e.g. "Außengewinde M72x1,5" -> OD 72 mm)
    for (const th of threads) {
      const m = th.match(/\b(?:M|Tr)\s*(\d{2,3}(?:[.,]\d+)?)/i);
      if (!m) continue;
      const d = Number(m[1].replace(",", "."));
      if (!Number.isFinite(d) || d < 10 || d > 600) continue;
      if (/außen|external|ext\./i.test(th) && !outerDiameters.includes(d)) outerDiameters.push(d);
      else if (/innen|internal|int\./i.test(th) && !innerDiameters.includes(d)) innerDiameters.push(d);
    }
    return {
      workpieceType: String(obj.workpieceType || "").trim().slice(0, 80),
      drawingNo: String(obj.drawingNo || "").trim().slice(0, 48),
      material: String(obj.material || "").trim().slice(0, 60),
      hardness: String(obj.hardness || "").trim().slice(0, 40),
      quantity: Number.isFinite(qty) && qty > 0 ? qty : null,
      outerDiameters,
      innerDiameters,
      rectangularDims,
      wallThicknessMm: Number.isFinite(wall) && wall > 0 && wall < 200 ? wall : null,
      fits: toStrs(obj.fits),
      threads,
      gdt: toStrs(obj.gdt),
      roughness: toStrs(obj.roughness),
      drawingErrors: toStrs(obj.drawingErrors),
      notes: String(obj.notes || "").trim().slice(0, 1500),
    };
  } catch {
    return null;
  }
}

/** Convert parsed Stage-1 OCR JSON into crisp human-readable transcript text for Stage 3 & RAG. */
function structuredOcrToTranscript(ocr) {
  if (!ocr) return "";
  const lines = [];
  if (ocr.workpieceType) lines.push(`Bauteil: ${ocr.workpieceType}`);
  if (ocr.drawingNo) lines.push(`Zeichnungs-Nr.: ${ocr.drawingNo}`);
  if (ocr.material) lines.push(`Werkstoff: ${ocr.material}${ocr.hardness ? ` (${ocr.hardness})` : ""}`);
  if (ocr.quantity) lines.push(`Losgröße: ${ocr.quantity} Stück`);
  if (ocr.outerDiameters.length) lines.push(`Außen-Ø: ${ocr.outerDiameters.map((d) => `Ø ${d} mm`).join(", ")}`);
  if (ocr.innerDiameters.length) lines.push(`Innen-Ø / Bohrung: ${ocr.innerDiameters.map((d) => `Ø ${d} mm`).join(", ")}`);
  if (ocr.rectangularDims) {
    const r = ocr.rectangularDims;
    lines.push(`Quader-/Rechteckmaße: ${r.l} × ${r.w}${r.h ? ` × ${r.h}` : ""} mm`);
  }
  if (ocr.wallThicknessMm) lines.push(`Wandstärke: ${ocr.wallThicknessMm} mm`);
  if (ocr.fits.length) lines.push(`Passungen: ${ocr.fits.join(", ")}`);
  if (ocr.threads.length) lines.push(`Gewinde: ${ocr.threads.join(", ")}`);
  if (ocr.gdt.length) lines.push(`Form-/Lagetoleranzen: ${ocr.gdt.join("; ")}`);
  if (ocr.roughness.length) lines.push(`Oberflächen: ${ocr.roughness.join(", ")}`);
  if (ocr.drawingErrors.length) lines.push(`Erkannte Zeichnungsauffälligkeiten: ${ocr.drawingErrors.join("; ")}`);
  if (ocr.notes) lines.push(`Weitere Angaben: ${ocr.notes}`);
  return lines.join("\n");
}

/** Convert structured OCR JSON into UI DrawingDimension pills (source: "OCR"). */
function structuredOcrToDimensions(ocr) {
  if (!ocr) return [];
  const out = [];
  const push = (label, value) => {
    const v = String(value || "").trim().slice(0, 80);
    if (v) out.push({ label, value: v, source: "OCR" });
  };
  if (ocr.material) push("Werkstoff", ocr.material);
  if (ocr.drawingNo) push("Zeichnungs-Nr.", ocr.drawingNo);
  if (ocr.rectangularDims) {
    const r = ocr.rectangularDims;
    push("Hüllmaß", `${r.l} × ${r.w}${r.h ? ` × ${r.h}` : ""} mm`);
  }
  for (const d of ocr.outerDiameters.slice(0, 3)) push("Außen-Ø", `Ø ${d} mm`);
  for (const d of ocr.innerDiameters.slice(0, 3)) push("Bohrung", `Ø ${d} mm`);
  if (ocr.wallThicknessMm) push("Wandstärke", `${ocr.wallThicknessMm} mm`);
  for (const f of ocr.fits.slice(0, 3)) push("Passung", f);
  for (const th of ocr.threads.slice(0, 2)) push("Gewinde", th);
  for (const g of ocr.gdt.slice(0, 2)) push("Form/Lage", g);
  for (const ra of ocr.roughness.slice(0, 2)) push("Oberfläche", ra);
  if (ocr.quantity) push("Losgröße", `${ocr.quantity} Stk.`);
  return out.slice(0, 12);
}

async function transcribeDrawingStructured(messages, signal) {
  try {
    const tr = await llmFetch({
      model: MODEL_ID,
      temperature: 0,
      messages: [
        { role: "system", content: STRUCTURED_OCR_PROMPT },
        ...messages,
      ],
    }, signal, "transcribe");
    const raw = String(tr.res?.choices?.[0]?.message?.content || "").slice(0, 5000);
    const structured = parseStructuredOcrJson(raw);
    if (structured) {
      return {
        structured,
        transcript: structuredOcrToTranscript(structured),
        dimensions: structuredOcrToDimensions(structured),
      };
    }
    return { structured: null, transcript: raw, dimensions: [] };
  } catch (err) {
    if (signal?.aborted) throw err;
    return { structured: null, transcript: "", dimensions: [] };
  }
}

module.exports = {
  STRUCTURED_OCR_PROMPT,
  parseStructuredOcrJson,
  structuredOcrToTranscript,
  structuredOcrToDimensions,
  transcribeDrawingStructured,
};
