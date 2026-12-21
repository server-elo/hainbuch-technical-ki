// Rate limiter and IP resolution middleware
const crypto = require("crypto");
const {
  TRUST_LOOPBACK,
  RATE_PER_HOUR,
  RATE_PER_HOUR_IP,
  RATE_PER_DAY,
  RATE_PER_DAY_IP,
  RATE_PER_DAY_AUTH,
  FEEDBACK_MAX_PER_HOUR,
} = require("../config.cjs");

const { sendError } = require("../utils/http.cjs");

let histDb = null;
try { histDb = require("../../lib/db.cjs"); } catch {}

const rateBuckets = new Map();
const dayIpBuckets = new Map();
let dayBudget = { day: "", used: 0 };
const fbBuckets = new Map();

// Periodic cleanup of stale rate-limit buckets (every 10 min)
setInterval(() => {
  const now = Date.now();
  const today = new Date().toISOString().slice(0, 10);
  for (const [ip, hits] of rateBuckets) {
    const fresh = hits.filter((t) => now - t < 3_600_000);
    if (fresh.length === 0) rateBuckets.delete(ip);
    else rateBuckets.set(ip, fresh);
  }
  for (const [k] of dayIpBuckets) {
    if (!k.startsWith(today + ":")) dayIpBuckets.delete(k);
  }
  for (const [ip, hits] of fbBuckets) {
    const fresh = hits.filter((t) => now - t < 3_600_000);
    if (fresh.length === 0) fbBuckets.delete(ip);
    else fbBuckets.set(ip, fresh);
  }
}, 10 * 60 * 1000).unref?.();

function hasProxyHeaders(req) {
  const h = (req && req.headers) || {};
  return Boolean(
    h["x-forwarded-for"] ||
    h["x-forwarded-host"] ||
    h["x-real-ip"] ||
    h["cf-ray"] ||
    h["cf-connecting-ip"] ||
    h["forwarded"]
  );
}

function isLoopback(req) {
  if (hasProxyHeaders(req)) return false;
  const raw = (req.socket && req.socket.remoteAddress) || "";
  return (
    raw === "127.0.0.1" ||
    raw === "::1" ||
    raw === "::ffff:127.0.0.1" ||
    raw.endsWith("/127.0.0.1")
  );
}

function clientIp(req) {
  const h = (req && req.headers) || {};
  // Only trust CF-Connecting-IP when Cloudflare proxying is explicitly enabled (or cf-ray is present with TRUST_CF_HEADERS=1)
  const trustCf = process.env.TRUST_CF_HEADERS === "1";
  const cf = h["cf-connecting-ip"];
  if (trustCf && typeof cf === "string" && cf.trim()) {
    return cf.trim().slice(0, 64);
  }
  // Behind local Caddy, Caddy appends the true TCP peer IP to the rightmost slot of X-Forwarded-For.
  // Reading the rightmost hop prevents client-side XFF spoofing.
  const xff = h["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    const parts = xff.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length > 0) return parts[parts.length - 1].slice(0, 64);
  }
  const xr = h["x-real-ip"];
  if (typeof xr === "string" && xr.trim()) return xr.trim().slice(0, 64);
  // Allow cf-connecting-ip only when no proxy XFF/real-ip is present (e.g. direct tunnel or unit tests)
  if (typeof cf === "string" && cf.trim() && process.env.TRUST_CF_HEADERS !== "0") {
    return cf.trim().slice(0, 64);
  }
  return (req.socket && req.socket.remoteAddress) || "unknown";
}

function hashIp(ip) {
  if (!ip || ip === "unknown") return "unknown";
  return crypto.createHash("sha256").update(String(ip)).digest("hex").slice(0, 12);
}

function hasValidSession(req) {
  const auth = req && req.headers && req.headers.authorization;
  if (typeof auth !== "string" || !auth.startsWith("Bearer ")) return false;
  const tok = auth.slice(7).trim();
  if (!tok || !histDb || !histDb.ok || !histDb.ok()) return false;
  try { return Boolean(histDb.getUserByToken(tok)); } catch { return false; }
}

function checkRateLimit(req, res) {
  if (TRUST_LOOPBACK && isLoopback(req)) return false;
  const ip = clientIp(req);
  const now = Date.now();
  const isAuth = hasValidSession(req);
  const hourLimit = isAuth ? RATE_PER_HOUR : RATE_PER_HOUR_IP;
  const dailyIpLimit = isAuth ? RATE_PER_DAY_AUTH : RATE_PER_DAY_IP;
  const hits = (rateBuckets.get(ip) || []).filter((t) => now - t < 3_600_000);

  const deny = (msg, retryAfterSec) => {
    sendError(req, res, 429, msg, { "Retry-After": String(retryAfterSec) });
    return true;
  };

  if (hits.length >= hourLimit) {
    const retryAfter = Math.max(1, Math.ceil((hits[0] + 3_600_000 - now) / 1000));
    return deny("Zu viele Anfragen — bitte in einer Stunde erneut versuchen.", retryAfter);
  }

  const today = new Date().toISOString().slice(0, 10);
  const midnight = new Date(`${today}T24:00:00Z`).getTime();
  const secUntilMidnight = Math.max(1, Math.ceil((midnight - now) / 1000));
  const ipBucket = `ip:${hashIp(ip)}`;

  if (histDb && histDb.consumeRateQuota && histDb.ok && histDb.ok()) {
    const quota = histDb.consumeRateQuota({
      ipBucket,
      ipLimit: dailyIpLimit,
      globalLimit: RATE_PER_DAY,
    });
    if (!quota.allowed) {
      const msg = quota.scope === "ip"
        ? "Persönliches Tageslimit erreicht — bitte später oder nach Login erneut versuchen."
        : "Tagesbudget erreicht — bitte morgen erneut versuchen.";
      return deny(msg, secUntilMidnight);
    }
  } else {
    const dayKey = `${today}:${ipBucket}`;
    const ipDayUsed = dayIpBuckets.get(dayKey) || 0;
    if (ipDayUsed >= dailyIpLimit) {
      return deny("Persönliches Tageslimit erreicht — bitte später oder nach Login erneut versuchen.", secUntilMidnight);
    }
    if (dayBudget.day !== today) dayBudget = { day: today, used: 0 };
    if (dayBudget.used >= RATE_PER_DAY) {
      return deny("Tagesbudget erreicht — bitte morgen erneut versuchen.", secUntilMidnight);
    }
    dayIpBuckets.set(dayKey, ipDayUsed + 1);
    dayBudget.used++;
  }

  hits.push(now);
  rateBuckets.set(ip, hits);
  return false;
}

function checkFeedbackLimit(req, res) {
  if (TRUST_LOOPBACK && isLoopback(req)) return false;
  const ip = clientIp(req);
  const now = Date.now();
  const hits = (fbBuckets.get(ip) || []).filter((t) => now - t < 3_600_000);

  if (hits.length >= FEEDBACK_MAX_PER_HOUR) {
    const retryAfter = Math.max(1, Math.ceil((hits[0] + 3_600_000 - now) / 1000));
    sendError(req, res, 429, "rate limited", { "Retry-After": String(retryAfter) });
    return true;
  }

  hits.push(now);
  fbBuckets.set(ip, hits);
  return false;
}

// Login/register brute-force guard: per-IP attempts per 15 min.
const authBuckets = new Map();
const AUTH_MAX_PER_15MIN = Number(process.env.AUTH_MAX_PER_15MIN || 20);
setInterval(() => {
  const now = Date.now();
  for (const [ip, hits] of authBuckets) {
    const fresh = hits.filter((t) => now - t < 900_000);
    if (fresh.length === 0) authBuckets.delete(ip);
    else authBuckets.set(ip, fresh);
  }
}, 10 * 60 * 1000).unref?.();

function checkAuthLimit(req, res) {
  if (TRUST_LOOPBACK && isLoopback(req)) return false;
  const ip = clientIp(req);
  const now = Date.now();
  const hits = (authBuckets.get(ip) || []).filter((t) => now - t < 900_000);
  if (hits.length >= AUTH_MAX_PER_15MIN) {
    const retryAfter = Math.max(1, Math.ceil((hits[0] + 900_000 - now) / 1000));
    sendError(req, res, 429, "too-many-attempts", { "Retry-After": String(retryAfter) });
    return true;
  }
  hits.push(now);
  authBuckets.set(ip, hits);
  return false;
}

// Push test & SSE stream rate limit (per user / IP)
const pushBuckets = new Map();
const PUSH_TEST_MAX_PER_10MIN = Number(process.env.PUSH_TEST_MAX_PER_10MIN || 12);
setInterval(() => {
  const now = Date.now();
  for (const [k, hits] of pushBuckets) {
    const fresh = hits.filter((t) => now - t < 600_000);
    if (fresh.length === 0) pushBuckets.delete(k);
    else pushBuckets.set(k, fresh);
  }
}, 10 * 60 * 1000).unref?.();

function checkPushLimit(req, res, scopeKey = "") {
  if (TRUST_LOOPBACK && isLoopback(req)) return false;
  const key = scopeKey || clientIp(req);
  const now = Date.now();
  const hits = (pushBuckets.get(key) || []).filter((t) => now - t < 600_000);
  if (hits.length >= PUSH_TEST_MAX_PER_10MIN) {
    const retryAfter = Math.max(1, Math.ceil((hits[0] + 600_000 - now) / 1000));
    sendError(req, res, 429, "rate limited", { "Retry-After": String(retryAfter) });
    return true;
  }
  hits.push(now);
  pushBuckets.set(key, hits);
  return false;
}

module.exports = {
  hasProxyHeaders,
  isLoopback,
  clientIp,
  hashIp,
  checkRateLimit,
  checkFeedbackLimit,
  checkAuthLimit,
  checkPushLimit,
};
