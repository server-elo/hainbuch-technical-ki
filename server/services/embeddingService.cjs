// In-process multilingual vector embedding service (@huggingface/transformers ONNX)
// Uses precomputed L2-normalized vectors from data/embeddings.json (~550 KB) for instant
// hybrid RAG via Reciprocal Rank Fusion (RRF), with automatic graceful fallback to BM25.
const fs = require("fs");
const path = require("path");
const { ROOT_DIR } = require("../config.cjs");

const EMBEDDINGS_FILE = path.join(ROOT_DIR, "data", "embeddings.json");
const DEFAULT_MODEL = process.env.EMBEDDING_MODEL || "Xenova/paraphrase-multilingual-MiniLM-L12-v2";
const DISABLED = process.env.DISABLE_EMBEDDINGS === "1";

let indexData = { model: DEFAULT_MODEL, dim: 384, kb: [], catalog: [], pdfs: [], metall: [] };
let loaded = false;
let extractorPromise = null;
let extractorReady = null;
let loadFailed = false;
const queryCache = new Map();

function decodeFloat32(b64) {
  const buf = Buffer.from(b64, "base64");
  const ab = buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  return new Float32Array(ab);
}

function decodeCollection(list) {
  return Array.isArray(list) ? list.map((x) => ({ idx: x.idx, vec: decodeFloat32(x.b64) })) : [];
}

function hasAnyVectors(idx) {
  return Boolean(idx.kb.length || idx.catalog.length || idx.pdfs.length || idx.metall.length);
}

function loadIndex() {
  if (loaded) return indexData;
  loaded = true;
  try {
    if (!fs.existsSync(EMBEDDINGS_FILE)) return indexData;
    const raw = JSON.parse(fs.readFileSync(EMBEDDINGS_FILE, "utf8"));
    const kb = decodeCollection(raw.kb);
    const catalog = decodeCollection(raw.catalog);
    const pdfs = decodeCollection(raw.pdfs);
    const metall = decodeCollection(raw.metall);
    indexData = {
      model: raw.model || DEFAULT_MODEL,
      dim: Number(raw.dim || 384),
      kb,
      catalog,
      pdfs,
      metall,
    };
    if (hasAnyVectors(indexData)) {
      console.log(
        `Vektor-Index geladen: ${kb.length} KB + ${catalog.length} Katalog + ${pdfs.length} PDFs + ${metall.length} Metall-Tabellen (${indexData.dim}d, ${indexData.model})`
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
  if (hasAnyVectors(idx)) {
    getExtractor().catch(() => {});
  }
}

/**
 * Embed a user query into a normalized Float32Array.
 * Bounded by `timeoutMs` so a cold model load never stalls live chat responses.
 */
async function embedQuery(text, timeoutMs = 1500) {
  if (DISABLED) return null;
  const idx = loadIndex();
  if (!hasAnyVectors(idx)) return null;

  const clean = String(text || "").replace(/\s+/g, " ").trim().slice(0, 512);
  if (!clean) return null;
  const key = clean.toLowerCase();
  if (queryCache.has(key)) return queryCache.get(key);

  let timer;
  try {
    const run = async () => {
      const pipe = await getExtractor();
      if (!pipe) return null;
      const out = await pipe(clean, { pooling: "mean", normalize: true });
      const data = out && out.data ? new Float32Array(out.data) : null;
      return data;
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
      if (queryCache.size > 200) {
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

/** Return top-K document indices for 'kb', 'catalog', 'pdfs', or 'metall' by cosine similarity (L2-normalized). */
function searchSemantic(collection, queryVec, topK = 12, minScore = 0.22) {
  if (!queryVec) return [];
  const idx = loadIndex();
  const rows =
    collection === "catalog"
      ? idx.catalog
      : collection === "pdfs"
        ? idx.pdfs
        : collection === "metall"
          ? idx.metall
          : idx.kb;
  if (!rows || !rows.length) return [];
  const scored = [];
  for (const r of rows) {
    const score = dotProduct(queryVec, r.vec);
    if (score >= minScore) scored.push({ idx: r.idx, score });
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
  return {
    enabled: !DISABLED && hasAnyVectors(idx),
    ready: Boolean(extractorReady),
    model: idx.model,
    dim: idx.dim,
    kbVectors: idx.kb.length,
    catalogVectors: idx.catalog.length,
    pdfVectors: idx.pdfs.length,
    metallVectors: idx.metall.length,
    totalVectors: idx.kb.length + idx.catalog.length + idx.pdfs.length + idx.metall.length,
  };
}

module.exports = {
  warmupEmbeddings,
  embedQuery,
  searchSemantic,
  reciprocalRankFusion,
  getEmbeddingStatus,
  EMBEDDINGS_FILE,
};
