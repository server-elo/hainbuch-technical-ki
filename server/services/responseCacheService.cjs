// Bounded in-memory LRU cache for deterministic repeated single-turn answers.
// Strict RAM ceiling (~4 MB / 120 entries) prevents memory growth on leo-vm
// while saving 100% GPU & KV-cache memory on gx10-c86c for repeated questions.
const crypto = require("crypto");

const MAX_ENTRIES = Number(process.env.RESPONSE_CACHE_MAX_ENTRIES || 120);
const MAX_TOTAL_BYTES = Number(process.env.RESPONSE_CACHE_MAX_BYTES || 4 * 1024 * 1024);
const TTL_MS = Number(process.env.RESPONSE_CACHE_TTL_MS || 6 * 60 * 60 * 1000); // 6h

const cache = new Map(); // key -> { data, bytes, createdAt, hits }
let totalBytes = 0;
let stats = { hits: 0, misses: 0, evictions: 0 };

function normalizeQuestion(q) {
  return String(q || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .replace(/[?!.,;:]+$/g, "")
    .trim();
}

function buildKey({ questionText, uiLang, machineId, machineFingerprint, modelId, intent }) {
  const norm = normalizeQuestion(questionText);
  if (!norm || norm.length < 4 || norm.length > 1200) return null;
  const machKey = machineFingerprint || machineId || "none";
  const raw = `${modelId || ""}|${intent || ""}|${(uiLang || "de").toLowerCase().slice(0, 2)}|${machKey}|${norm}`;
  return crypto.createHash("sha256").update(raw).digest("hex");
}

function evictOne(key) {
  const entry = cache.get(key);
  if (!entry) return;
  totalBytes = Math.max(0, totalBytes - entry.bytes);
  cache.delete(key);
}

function getCachedResponse(params) {
  const key = buildKey(params);
  if (!key) return null;
  const entry = cache.get(key);
  if (!entry) {
    stats.misses++;
    return null;
  }
  if (Date.now() - entry.createdAt > TTL_MS) {
    evictOne(key);
    stats.misses++;
    return null;
  }
  // Refresh LRU order (move to end)
  cache.delete(key);
  entry.hits++;
  cache.set(key, entry);
  stats.hits++;
  return entry.data;
}

function setCachedResponse(params, data) {
  if (!data || typeof data.message !== "string" || data.message.length < 10) return;
  const key = buildKey(params);
  if (!key) return;
  const serializedLen = Buffer.byteLength(JSON.stringify(data), "utf8");
  if (serializedLen > 256 * 1024) return; // Never cache huge individual blobs

  if (cache.has(key)) evictOne(key);

  while ((cache.size >= MAX_ENTRIES || totalBytes + serializedLen > MAX_TOTAL_BYTES) && cache.size > 0) {
    const oldestKey = cache.keys().next().value;
    evictOne(oldestKey);
    stats.evictions++;
  }

  cache.set(key, {
    data,
    bytes: serializedLen,
    createdAt: Date.now(),
    hits: 0,
  });
  totalBytes += serializedLen;
}

function getCacheStats() {
  return {
    entries: cache.size,
    maxEntries: MAX_ENTRIES,
    bytes: totalBytes,
    maxBytes: MAX_TOTAL_BYTES,
    hits: stats.hits,
    misses: stats.misses,
    evictions: stats.evictions,
  };
}

function clearCache() {
  cache.clear();
  totalBytes = 0;
}

module.exports = {
  getCachedResponse,
  setCachedResponse,
  getCacheStats,
  clearCache,
};
