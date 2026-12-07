#!/usr/bin/env node
/**
 * Precomputes 384-dimensional multilingual neural embeddings locally via
 * @huggingface/transformers (ONNX Runtime, Xenova/paraphrase-multilingual-MiniLM-L12-v2, q8)
 * across all 9 HAINBUCH collections (17,495+ vectors: KB, Catalog, PDFs, PDF pages, Shop SKUs,
 * DIN/ISO Metall tables, CNC Machines, Maintenance/Diagnostics, and Competitor Retrofits).
 *
 * Usage:
 *   node scripts/build_embeddings.cjs                   # Full 9-collection Deep-RAG
 *   node scripts/build_embeddings.cjs --reuse-existing  # Incremental update
 *   node scripts/build_embeddings.cjs --core            # Core 7 Float32 collections only
 */
const fs = require("fs");
const path = require("path");
const {
  ROOT_DIR,
  KB_PATH,
  CATALOG_JSON,
  SHOP_JSON,
  PDFS_FULL_JSON,
  METALL_TABELLEN_JSON,
  CNC_MASCHINEN_JSON,
  WARTUNG_DIAGNOSE_JSON,
  WETTBEWERB_JSON,
} = require("../server/config.cjs");
const {
  EMBEDDINGS_FILE,
  DEFAULT_MODEL,
  VECTOR_DIM,
  encodeFloat32,
  encodeInt8,
} = require("../server/services/embeddingService.cjs");

const CORE_ONLY = process.argv.includes("--core");
const REUSE_EXISTING = process.argv.includes("--reuse-existing");
const BATCH_SIZE = Number(process.env.EMBED_BATCH_SIZE || 64);

async function embedBatch(pipe, texts, maxChars = 420) {
  const cleaned = texts.map((t) => String(t || "").replace(/\s+/g, " ").trim().slice(0, maxChars) || "HAINBUCH");
  const out = await pipe(cleaned, { pooling: "mean", normalize: true });
  const data = out.data;
  const dim = VECTOR_DIM;
  const result = [];
  for (let i = 0; i < cleaned.length; i++) {
    const slice = new Float32Array(dim);
    slice.set(data.subarray(i * dim, (i + 1) * dim));
    result.push(slice);
  }
  return result;
}

async function encodeCollection(pipe, label, items, getText, { quantize = false, extraMeta = null, maxChars = 420 } = {}) {
  const t0 = Date.now();
  const out = [];
  for (let start = 0; start < items.length; start += BATCH_SIZE) {
    const slice = items.slice(start, start + BATCH_SIZE);
    const vecs = await embedBatch(pipe, slice.map(getText), maxChars);
    for (let j = 0; j < slice.length; j++) {
      const idx = start + j;
      const encoded = quantize ? encodeInt8(vecs[j]) : { b64: encodeFloat32(vecs[j]) };
      const meta = extraMeta ? extraMeta(slice[j], idx) : {};
      out.push({ idx, ...meta, ...encoded });
    }
    if (items.length >= 200 && (start + slice.length) % 512 < BATCH_SIZE) {
      const done = Math.min(items.length, start + slice.length);
      process.stdout.write(`\r  [${label}] ${done}/${items.length} (${Math.round((done / items.length) * 100)}%)`);
    }
  }
  if (items.length >= 200) process.stdout.write("\n");
  console.log(`  [${label}] ${out.length} Vektoren berechnet in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
  return out;
}

async function main() {
  const tAll = Date.now();
  console.log(`Starte lokales ONNX-Embedding (${DEFAULT_MODEL}, q8, ${VECTOR_DIM}d)...`);
  const { pipeline, env } = await import("@huggingface/transformers");
  env.cacheDir = path.join(ROOT_DIR, ".cache", "transformers");

  const pipe = await pipeline("feature-extraction", DEFAULT_MODEL, { dtype: "q8" });
  const prev =
    REUSE_EXISTING && fs.existsSync(EMBEDDINGS_FILE)
      ? JSON.parse(fs.readFileSync(EMBEDDINGS_FILE, "utf8"))
      : null;

  // 1. KB (123)
  const rawKb = JSON.parse(fs.readFileSync(KB_PATH, "utf8")).filter((p) => p && (p.name || p.meta_description));
  const kb =
    prev?.kb?.length === rawKb.length
      ? prev.kb
      : await encodeCollection(
          pipe,
          "kb",
          rawKb,
          (p) => [p.name, p.meta_title, p.meta_description, ...(p.features || [])].filter(Boolean).join(" "),
          { quantize: false }
        );

  // 2. Catalog datasheets (246) — embeds real p.name + p.fields + p.matnr + p.excerpt
  const rawCat = JSON.parse(fs.readFileSync(CATALOG_JSON, "utf8"));
  const catalog =
    prev?.catalog?.length === rawCat.length
      ? prev.catalog
      : await encodeCollection(
          pipe,
          "catalog",
          rawCat,
          (p) => {
            const fields = Object.entries(p.fields || {})
              .map(([k, v]) => `${k}: ${v}`)
              .join(" | ");
            return [p.name, fields, ...(p.matnr || []).slice(0, 10), p.excerpt].filter(Boolean).join(" ");
          },
          { quantize: false, maxChars: 600 }
        );

  // 3. PDFs document-level (244)
  const rawPdfs = JSON.parse(fs.readFileSync(PDFS_FULL_JSON, "utf8")).pdfs || [];
  const pdfs =
    prev?.pdfs?.length === rawPdfs.length
      ? prev.pdfs
      : await encodeCollection(
          pipe,
          "pdfs",
          rawPdfs,
          (d) => {
            const samplePages = (d.pages || [])
              .slice(0, 6)
              .map((p) => (p.text || "").slice(0, 180))
              .join(" ");
            return [d.title, d.extractedHeading, d.category, d.summary, (d.matnr || []).slice(0, 20).join(" "), samplePages]
              .filter(Boolean)
              .join(" ");
          },
          { quantize: false }
        );

  // 4. Metall-Normtabellen (28)
  const rawMetall = JSON.parse(fs.readFileSync(METALL_TABELLEN_JSON, "utf8")).sections || [];
  const metall =
    prev?.metall?.length === rawMetall.length
      ? prev.metall
      : await encodeCollection(
          pipe,
          "metall",
          rawMetall,
          (s) => {
            const rowsText = (s.rows || [])
              .slice(0, 12)
              .map((r) => Object.values(r).join(" "))
              .join(" ");
            return [s.title, s.category, s.norm, s.summary, rowsText].filter(Boolean).join(" ");
          },
          { quantize: false }
        );

  // 5. CNC-Maschinen & Spindelanschlüsse (47)
  const rawMachines = fs.existsSync(CNC_MASCHINEN_JSON)
    ? JSON.parse(fs.readFileSync(CNC_MASCHINEN_JSON, "utf8")).machines || []
    : [];
  const machines =
    prev?.machines?.length === rawMachines.length
      ? prev.machines
      : await encodeCollection(
          pipe,
          "machines",
          rawMachines,
          (m) =>
            [
              m.manufacturer,
              m.model,
              m.machineType,
              m.spindleNose,
              m.barCapacityMm ? `Stangendurchlass ${m.barCapacityMm} mm` : "",
              m.typicalDrawtube,
              m.recommendedSize,
              m.hainbuchPrimary,
              ...(m.hainbuchAlternatives || []),
              m.quickChange,
              ...(m.verifiedMatnr || []),
              m.engineeringNotes,
            ]
              .filter(Boolean)
              .join(" "),
          { quantize: false }
        );

  // 6. Wartung, DIN EN 1550 & Störungsdiagnose (28)
  const rawMaint = fs.existsSync(WARTUNG_DIAGNOSE_JSON)
    ? JSON.parse(fs.readFileSync(WARTUNG_DIAGNOSE_JSON, "utf8"))
    : {};
  const flatMaint = [
    ...(rawMaint.maintenanceSchedule || []).map((x) => ({
      text: [x.interval, x.scope, ...(x.tasks || []), ...(x.lubricantsAndMatnr || []), x.checkMetric].filter(Boolean).join(" "),
    })),
    ...(rawMaint.lubricantsAndTools || []).map((x) => ({
      text: [x.name, ...(x.matnr || []), x.applicableProducts, x.engineeringNotes].filter(Boolean).join(" "),
    })),
    ...(rawMaint.mountingAndDin1550
      ? [
          {
            text: [
              "Montage DIN EN 1550 TESTit Spannkraftmessung Ausricht-Set Axzug Axfix",
              rawMaint.mountingAndDin1550.dinEn1550Summary,
              ...(rawMaint.mountingAndDin1550.testitBestPractices || []),
              ...(rawMaint.mountingAndDin1550.mountingSteps || []),
              rawMaint.mountingAndDin1550.axzugVsAxfix?.axzug,
              rawMaint.mountingAndDin1550.axzugVsAxfix?.axfix,
            ]
              .filter(Boolean)
              .join(" "),
          },
        ]
      : []),
    ...(rawMaint.troubleshooting || []).map((x) => ({
      text: [
        x.title,
        x.category,
        x.symptom,
        ...(x.probableCauses || []),
        ...(x.diagnosticSteps || []),
        ...(x.correctiveActions || []),
        ...(x.recommendedMatnr || []),
      ]
        .filter(Boolean)
        .join(" "),
    })),
  ];
  const maintenance =
    prev?.maintenance?.length === flatMaint.length
      ? prev.maintenance
      : await encodeCollection(pipe, "maintenance", flatMaint, (x) => x.text, { quantize: false });

  // 7. Wettbewerbs-, Systemvergleichs- & Umrüst-Matrix (15)
  const rawComp = fs.existsSync(WETTBEWERB_JSON) ? JSON.parse(fs.readFileSync(WETTBEWERB_JSON, "utf8")) : {};
  const flatComp = [
    ...(rawComp.systemComparisons || []).map((x) => ({
      text: [
        x.title,
        x.category,
        x.hainbuchSystem,
        x.referenceSystem,
        ...Object.values(x.keyMetrics || {}),
        ...(x.whenHainbuchWins || []),
        ...(x.whenAlternativeMakesSense || []),
      ]
        .filter(Boolean)
        .join(" "),
    })),
    ...(rawComp.competitorRetrofits || []).map((x) => ({
      text: [
        x.competitor,
        ...(x.competitorSystems || []),
        x.hainbuchEquivalent,
        x.technicalComparison,
        ...(x.retrofitPath || []),
        x.honestCaveat,
      ]
        .filter(Boolean)
        .join(" "),
    })),
  ];
  const competitor =
    prev?.competitor?.length === flatComp.length
      ? prev.competitor
      : await encodeCollection(pipe, "competitor", flatComp, (x) => x.text, { quantize: false });

  let pdfPages = [];
  let shop = [];
  if (!CORE_ONLY) {
    // 8. Individual PDF pages (12,061 pages) — SQ8 Int8 quantized
    const flatPages = [];
    rawPdfs.forEach((d, docIdx) => {
      for (const p of d.pages || []) {
        flatPages.push({
          docIdx,
          page: Number(p.page) || 1,
          title: d.title,
          text: p.text || d.summary || "",
        });
      }
    });
    const prevPageMap = new Map();
    if (prev && Array.isArray(prev.pdfPages)) {
      for (const entry of prev.pdfPages) {
        if (typeof entry.docIdx === "number" && typeof entry.page === "number") {
          prevPageMap.set(`${entry.docIdx}:${entry.page}`, entry);
        }
      }
    }
    const toCompute = [];
    const mergedPages = new Array(flatPages.length);
    flatPages.forEach((fp, idx) => {
      const hit = prevPageMap.get(`${fp.docIdx}:${fp.page}`);
      if (hit) mergedPages[idx] = { ...hit, idx };
      else toCompute.push({ idx, fp });
    });
    if (toCompute.length > 0) {
      const computed = await encodeCollection(
        pipe,
        "pdfPages",
        toCompute,
        (x) => `${x.fp.title} | S. ${x.fp.page} | ${x.fp.text}`,
        { quantize: true, maxChars: 340, extraMeta: (x) => ({ docIdx: x.fp.docIdx, page: x.fp.page }) }
      );
      computed.forEach((vec, k) => {
        const origIdx = toCompute[k].idx;
        mergedPages[origIdx] = { ...vec, idx: origIdx };
      });
    }
    pdfPages = mergedPages;

    // 9. All 4,703 Shop SKUs — SQ8 Int8 quantized
    const rawShop = JSON.parse(fs.readFileSync(SHOP_JSON, "utf8")).filter((p) => p && p.title);
    shop =
      prev?.shop?.length === rawShop.length
        ? prev.shop
        : await encodeCollection(
            pipe,
            "shop",
            rawShop,
            (p) =>
              [p.materialNo, p.title, p.category, p.group, p.size, p.clampDiaMm ? `Ø${p.clampDiaMm} mm` : "", p.fits]
                .filter(Boolean)
                .join(" "),
            { quantize: true, maxChars: 240 }
          );
  }

  const out = {
    model: DEFAULT_MODEL,
    engine: "@huggingface/transformers",
    dtype: "q8",
    dim: VECTOR_DIM,
    builtAt: new Date().toISOString(),
    kb,
    catalog,
    pdfs,
    metall,
    machines,
    maintenance,
    competitor,
    ...(pdfPages.length ? { pdfPages } : {}),
    ...(shop.length ? { shop } : {}),
  };

  fs.writeFileSync(EMBEDDINGS_FILE, JSON.stringify(out));
  const total =
    kb.length +
    catalog.length +
    pdfs.length +
    metall.length +
    machines.length +
    maintenance.length +
    competitor.length +
    pdfPages.length +
    shop.length;
  const sizeKb = (fs.statSync(EMBEDDINGS_FILE).size / 1024).toFixed(1);
  console.log(`Fertig in ${((Date.now() - tAll) / 1000).toFixed(1)}s: ${EMBEDDINGS_FILE} (${total} Vektoren, ${sizeKb} KB, ${DEFAULT_MODEL})`);
}

main().catch((err) => {
  console.error("build_embeddings fehlgeschlagen:", err);
  process.exit(1);
});
