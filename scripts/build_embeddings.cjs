#!/usr/bin/env node
// Precompute L2-normalized multilingual embeddings (Xenova/paraphrase-multilingual-MiniLM-L12-v2)
// for HAINBUCH KB (data/hainbuch_products.json) and Catalog (catalog/products_de.json).
// Output: data/embeddings.json (~550 KB, Base64-packed Float32Arrays for instant RAM startup).
const fs = require("fs");
const path = require("path");

const ROOT_DIR = path.resolve(__dirname, "..");
const KB_PATH = path.join(ROOT_DIR, "data", "hainbuch_products.json");
const CATALOG_PATH = path.join(ROOT_DIR, "catalog", "products_de.json");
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

  const dim = kbVectors[0] ? Buffer.from(kbVectors[0].b64, "base64").byteLength / 4 : 384;
  const payload = {
    model: MODEL_ID,
    dim,
    builtAt: new Date().toISOString(),
    kb: kbVectors,
    catalog: catVectors,
  };
  fs.writeFileSync(OUT_PATH, JSON.stringify(payload), "utf8");
  const sizeKb = (fs.statSync(OUT_PATH).size / 1024).toFixed(1);
  console.log(`[embeddings] Wrote ${OUT_PATH} (${sizeKb} KB): ${kbVectors.length} KB + ${catVectors.length} Catalog (${dim}d) in ${((Date.now() - started) / 1000).toFixed(1)}s`);
}

main().catch((err) => {
  console.error("[embeddings] Build failed:", err);
  process.exit(1);
});
