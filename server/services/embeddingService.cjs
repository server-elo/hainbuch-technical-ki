// In-process multilingual neural vector embedding service (@huggingface/transformers ONNX Runtime).
// Runs 100% locally in Node.js RAM (no Qdrant, Chroma, Pinecone, Docker, or Cloud Embedding API).
// Model: Xenova/paraphrase-multilingual-MiniLM-L12-v2 (q8 quantized, 384d, cached in .cache/transformers).
// Loads precomputed L2-normalized vectors from data/embeddings.json into RAM as Float32Array across
// all 9 collections: kb, catalog, pdfs, pdfPages, shop, metall, machines, maintenance, competitor.
const fs = require("fs");
const path = require("path");
const { ROOT_DIR } = require("../config.cjs");

const EMBEDDINGS_FILE = path.join(ROOT_DIR, "data", "embeddings.json");
const DEFAULT_MODEL = process.env.EMBEDDING_MODEL || "Xenova/paraphrase-multilingual-MiniLM-L12-v2";
const DISABLED = process.env.DISABLE_EMBEDDINGS === "1";
const VECTOR_DIM = 384;

let indexData = {
  model: DEFAULT_MODEL,
  dim: VECTOR_DIM,
  kb: [],
  catalog: [],
  pdfs: [],
  pdfPages: [],
  shop: [],
  metall: [],
  machines: [],
  maintenance: [],
  competitor: [],
};
let loaded = false;
let extractorPromise = null;
let extractorReady = null;
let loadFailed = false;
const queryCache = new Map();

function encodeFloat32(vec) {
  const f32 = vec instanceof Float32Array ? vec : new Float32Array(vec);
  return Buffer.from(f32.buffer, f32.byteOffset, f32.byteLength).toString("base64");
}

function decodeFloat32(b64) {
  const buf = Buffer.from(b64, "base64");
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Float32Array(ab);
}

/** Quantize an L2-normalized Float32Array to compact SQ8 Int8 (+scale), ~4x smaller on disk, decoded to Float32Array in RAM. */
function encodeInt8(vec) {
  let maxAbs = 0;
  for (let i = 0; i < vec.length; i++) {
    const a = Math.abs(vec[i]);
    if (a > maxAbs) maxAbs = a;
  }
  const scale = maxAbs > 1e-8 ? maxAbs / 127 : 1;
  const inv = 1 / scale;
  const q = new Int8Array(vec.length);
  for (let i = 0; i < vec.length; i++) {
    let v = Math.round(vec[i] * inv);
    if (v > 127) v = 127;
    else if (v < -127) v = -127;
    q[i] = v;
  }
  return {
    s: Number(scale.toPrecision(6)),
    q: Buffer.from(q.buffer, q.byteOffset, q.byteLength).toString("base64"),
  };
}

function decodeInt8(b64, scale) {
  const buf = Buffer.from(b64, "base64");
  const out = new Float32Array(buf.length);
  const s = Number(scale) || 1;
  for (let i = 0; i < buf.length; i++) {
    const signed = buf[i] > 127 ? buf[i] - 256 : buf[i];
    out[i] = signed * s;
  }
  return out;
}

function decodeEntry(x) {
  const vec = x.q ? decodeInt8(x.q, x.s) : decodeFloat32(x.b64);
  const out = { idx: x.idx, vec };
  if (typeof x.docIdx === "number") out.docIdx = x.docIdx;
  if (typeof x.page === "number") out.page = x.page;
  return out;
}

function totalVectorCount(idx) {
  return (
    idx.kb.length +
    idx.catalog.length +
    idx.pdfs.length +
    idx.pdfPages.length +
    idx.shop.length +
    idx.metall.length +
    idx.machines.length +
    idx.maintenance.length +
    idx.competitor.length
  );
}

function loadIndex() {
  if (loaded) return indexData;
  loaded = true;
  try {
    if (!fs.existsSync(EMBEDDINGS_FILE)) return indexData;
    const raw = JSON.parse(fs.readFileSync(EMBEDDINGS_FILE, "utf8"));
    const mapArr = (arr) => (Array.isArray(arr) ? arr.map(decodeEntry) : []);
    const kb = mapArr(raw.kb);
    const catalog = mapArr(raw.catalog);
    const pdfs = mapArr(raw.pdfs);
    const pdfPages = mapArr(raw.pdfPages);
    const shop = mapArr(raw.shop);
    const metall = mapArr(raw.metall);
    const machines = mapArr(raw.machines);
    const maintenance = mapArr(raw.maintenance);
    const competitor = mapArr(raw.competitor);
    indexData = {
      model: raw.model || DEFAULT_MODEL,
      dim: Number(raw.dim || VECTOR_DIM),
      kb,
      catalog,
      pdfs,
      pdfPages,
      shop,
      metall,
      machines,
      maintenance,
      competitor,
    };
    const total = totalVectorCount(indexData);
    if (total > 0) {
      console.log(
        `Vektor-Index im RAM geladen (${indexData.model}): ${kb.length} KB + ${catalog.length} Katalog + ${pdfs.length} PDFs + ${pdfPages.length} PDF-Seiten + ${shop.length} Shop-SKUs + ${metall.length} Metall + ${machines.length} CNC-Maschinen + ${maintenance.length} Wartung/Diagnose + ${competitor.length} Wettbewerb = ${total} Vektoren (${indexData.dim}d Float32Array)`
      );
    }
  } catch (e) {
    console.warn("[embeddings] Index nicht geladen:", e.message);
  }
  return indexData;
}

async function getExtractor() {
  if (DISABLED || loadFailed) return null;
  if (extractorReady) return extractorReady;
  if (!extractorPromise) {
    extractorPromise = (async () => {
      try {
        const { pipeline, env } = await import("@huggingface/transformers");
        env.cacheDir = path.join(ROOT_DIR, ".cache", "transformers");
        const pipe = await pipeline("feature-extraction", indexData.model || DEFAULT_MODEL, {
          dtype: "q8",
        });
        extractorReady = pipe;
        return pipe;
      } catch (e) {
        loadFailed = true;
        console.warn("[embeddings] ONNX-Modell nicht verfügbar (BM25-Fallback aktiv):", e.message);
        return null;
      } finally {
        extractorPromise = null;
      }
    })();
  }
  return extractorPromise;
}

/** Kick off non-blocking background warmup at server startup if precomputed index exists. */
function warmupEmbeddings() {
  if (DISABLED) return;
  const idx = loadIndex();
  if (totalVectorCount(idx) > 0) {
    getExtractor().catch(() => {});
  }
}

/**
 * Embed a user query into a normalized 384d Float32Array.
 * Bounded by `timeoutMs` so a cold model load never stalls live chat responses.
 */
async function embedQuery(text, timeoutMs = 2000) {
  if (DISABLED) return null;
  const idx = loadIndex();
  if (totalVectorCount(idx) === 0) return null;

  const clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, 512);
  if (!clean) return null;
  const key = clean.toLowerCase();
  if (queryCache.has(key)) return queryCache.get(key);

  let timer;
  try {
    const run = async () => {
      try {
        const pipe = await getExtractor();
        if (!pipe) return null;
        const out = await pipe(clean, { pooling: "mean", normalize: true });
        return out && out.data ? new Float32Array(out.data) : null;
      } catch {
        return null;
      }
    };
    const vec = await Promise.race([
      run(),
      new Promise((resolve) => {
        timer = setTimeout(() => resolve(null), timeoutMs);
        timer.unref?.();
      }),
    ]);
    if (timer) clearTimeout(timer);
    if (vec) {
      queryCache.set(key, vec);
      if (queryCache.size > 400) {
        const oldest = queryCache.keys().next().value;
        queryCache.delete(oldest);
      }
    }
    return vec;
  } catch {
    if (timer) clearTimeout(timer);
    return null;
  }
}

function dotProduct(a, b) {
  const n = Math.min(a.length, b.length);
  let sum = 0;
  for (let i = 0; i < n; i++) sum += a[i] * b[i];
  return sum;
}

/** Return top-K document hits for any of the 9 in-RAM collections by cosine similarity. */
function searchSemantic(collection, queryVec, topK = 12, minScore = 0.22) {
  if (!queryVec) return [];
  const idx = loadIndex();
  const rows =
    collection === "catalog"
      ? idx.catalog
      : collection === "pdfs"
        ? idx.pdfs
        : collection === "pdfPages"
          ? idx.pdfPages
          : collection === "shop"
            ? idx.shop
            : collection === "metall"
              ? idx.metall
              : collection === "machines"
                ? idx.machines
                : collection === "maintenance"
                  ? idx.maintenance
                  : collection === "competitor"
                    ? idx.competitor
                    : idx.kb;
  if (!rows || !rows.length) return [];
  const scored = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const score = dotProduct(queryVec, r.vec);
    if (score >= minScore) {
      const hit = { idx: r.idx, score };
      if (typeof r.docIdx === "number") hit.docIdx = r.docIdx;
      if (typeof r.page === "number") hit.page = r.page;
      scored.push(hit);
    }
  }
  scored.sort((a, b) => b.score - a.score);
  return scored.slice(0, topK);
}

/** Fuse two ranked index lists via Reciprocal Rank Fusion (RRF, k = 60). */
function reciprocalRankFusion(bm25Indices, vecIndices, { k = 60, bm25Weight = 1.0, vecWeight = 0.85 } = {}) {
  const scores = new Map();
  bm25Indices.forEach((docIdx, rank) => {
    scores.set(docIdx, (scores.get(docIdx) || 0) + bm25Weight / (k + rank + 1));
  });
  vecIndices.forEach((docIdx, rank) => {
    scores.set(docIdx, (scores.get(docIdx) || 0) + vecWeight / (k + rank + 1));
  });
  return [...scores.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([docIdx, score]) => ({ idx: docIdx, score }));
}

function getEmbeddingStatus() {
  const idx = loadIndex();
  const totalVectors = totalVectorCount(idx);
  return {
    enabled: !DISABLED && totalVectors > 0,
    ready: Boolean(extractorReady),
    engine: "@huggingface/transformers",
    model: idx.model,
    dim: idx.dim,
    kbVectors: idx.kb.length,
    catalogVectors: idx.catalog.length,
    pdfVectors: idx.pdfs.length,
    pdfPageVectors: idx.pdfPages.length,
    shopVectors: idx.shop.length,
    metallVectors: idx.metall.length,
    machineVectors: idx.machines.length,
    maintenanceVectors: idx.maintenance.length,
    competitorVectors: idx.competitor.length,
    totalVectors,
  };
}

module.exports = {
  warmupEmbeddings,
  embedQuery,
  searchSemantic,
  reciprocalRankFusion,
  getEmbeddingStatus,
  encodeFloat32,
  encodeInt8,
  EMBEDDINGS_FILE,
  DEFAULT_MODEL,
  VECTOR_DIM,
};
