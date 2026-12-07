#!/usr/bin/env node
// Precompute L2-normalized multilingual neural embeddings (Xenova/paraphrase-multilingual-MiniLM-L12-v2)
// for ALL 4 HAINBUCH collections:
//   1. KB (data/hainbuch_products.json)
//   2. Catalog (catalog/products_de.json)
//   3. Official HAINBUCH PDFs & Hauptkatalog (catalog/pdfs_full.json)
//   4. DIN / ISO Metall-Normtabellen (catalog/metall_tabellen.json)
// Output: data/embeddings.json (~1.0 MB, Base64-packed Float32Arrays for instant RAM startup).
const fs = require("fs");
const path = require("path");

const ROOT_DIR = path.resolve(__dirname, "..");
const KB_PATH = path.join(ROOT_DIR, "data", "hainbuch_products.json");
const CATALOG_PATH = path.join(ROOT_DIR, "catalog", "products_de.json");
const PDFS_PATH = path.join(ROOT_DIR, "catalog", "pdfs_full.json");
const METALL_PATH = path.join(ROOT_DIR, "catalog", "metall_tabellen.json");
const OUT_PATH = path.join(ROOT_DIR, "data", "embeddings.json");
const MODEL_ID = process.env.EMBEDDING_MODEL || "Xenova/paraphrase-multilingual-MiniLM-L12-v2";

function encodeFloat32(arr) {
  const f32 = arr instanceof Float32Array ? arr : new Float32Array(arr);
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength).toString("base64");
}

async function main() {
  const started = Date.now();
  const { pipeline, env } = await import("@huggingface/transformers");
  env.cacheDir = path.join(ROOT_DIR, ".cache", "transformers");

  console.log(`[embeddings] Loading ${MODEL_ID} (q8)…`);
  const extractor = await pipeline("feature-extraction", MODEL_ID, { dtype: "q8" });

  const kbRaw = JSON.parse(fs.readFileSync(KB_PATH, "utf8")).filter((p) => p && (p.name || p.meta_description));
  const catRaw = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf8"));
  const pdfsJson = fs.existsSync(PDFS_PATH) ? JSON.parse(fs.readFileSync(PDFS_PATH, "utf8")) : { pdfs: [] };
  const pdfsRaw = Array.isArray(pdfsJson) ? pdfsJson : (pdfsJson.pdfs || []);
  const metallJson = fs.existsSync(METALL_PATH) ? JSON.parse(fs.readFileSync(METALL_PATH, "utf8")) : { sections: [] };
  const metallRaw = Array.isArray(metallJson.sections) ? metallJson.sections : [];

  const kbVectors = [];
  for (let i = 0; i < kbRaw.length; i++) {
    const p = kbRaw[i];
    const txt = [p.name, p.meta_title, p.meta_description, ...(p.features || [])]
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .slice(0, 800);
    const out = await extractor(txt, { pooling: "mean", normalize: true });
    kbVectors.push({ idx: i, b64: encodeFloat32(out.data) });
  }

  const catVectors = [];
  for (let i = 0; i < catRaw.length; i++) {
    const p = catRaw[i];
    const fields = Object.entries(p.fields || {})
      .map(([k, v]) => `${k}: ${v}`)
      .join(" | ");
    const txt = `${p.name || ""} | ${fields}`.replace(/\s+/g, " ").slice(0, 800);
    const out = await extractor(txt, { pooling: "mean", normalize: true });
    catVectors.push({ idx: i, b64: encodeFloat32(out.data) });
  }

  const pdfVectors = [];
  for (let i = 0; i < pdfsRaw.length; i++) {
    const d = pdfsRaw[i];
    const specs = Object.entries(d.specs || {})
      .map(([k, v]) => `${k}: ${v}`)
      .join(" | ");
    const firstPages = (d.pages || [])
      .slice(0, 2)
      .map((pg) => pg.text || "")
      .join(" ");
    const txt = [d.title, d.extractedHeading, d.category, d.summary, specs, firstPages]
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .slice(0, 900);
    const out = await extractor(txt || d.title || d.id || "HAINBUCH", { pooling: "mean", normalize: true });
    pdfVectors.push({ idx: i, b64: encodeFloat32(out.data) });
  }

  const metallVectors = [];
  for (let i = 0; i < metallRaw.length; i++) {
    const sec = metallRaw[i];
    const sampleRows = (sec.rows || [])
      .slice(0, 6)
      .map((r) => Object.values(r).join(" "))
      .join(" | ");
    const txt = [sec.title, sec.norm, sec.category, sec.summary, sampleRows]
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/g, " ")
      .slice(0, 900);
    const out = await extractor(txt || sec.title || "DIN ISO", { pooling: "mean", normalize: true });
    metallVectors.push({ idx: i, b64: encodeFloat32(out.data) });
  }

  const dim = kbVectors[0] ? Buffer.from(kbVectors[0].b64, "base64").byteLength / 4 : 384;
  const payload = {
    model: MODEL_ID,
    dim,
    builtAt: new Date().toISOString(),
    kb: kbVectors,
    catalog: catVectors,
    pdfs: pdfVectors,
    metall: metallVectors,
  };
  fs.writeFileSync(OUT_PATH, JSON.stringify(payload), "utf8");
  const sizeKb = (fs.statSync(OUT_PATH).size / 1024).toFixed(1);
  const total = kbVectors.length + catVectors.length + pdfVectors.length + metallVectors.length;
  console.log(
    `[embeddings] Wrote ${OUT_PATH} (${sizeKb} KB): ${kbVectors.length} KB + ${catVectors.length} Catalog + ${pdfVectors.length} PDFs + ${metallVectors.length} Metall = ${total} vectors (${dim}d) in ${((Date.now() - started) / 1000).toFixed(1)}s`
  );
}

main().catch((err) => {
  console.error("[embeddings] Build failed:", err);
  process.exit(1);
});
