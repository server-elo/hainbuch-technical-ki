// Shared backend HTTP helpers: Request-ID tracing, Gzip JSON, standardized error envelope,
// byte-accurate JSON body parsing, and centralized APP_KEY verification.
const crypto = require("crypto");
const zlib = require("zlib");

const REQUEST_ID_RE = /^[A-Za-z0-9._-]{4,64}$/;
const GZIP_MIN_BYTES = 1024;

function attachRequestId(req, res) {
  const incoming = typeof req.headers?.["x-request-id"] === "string"
    ? req.headers["x-request-id"].trim()
    : "";
  const id = REQUEST_ID_RE.test(incoming)
    ? incoming
    : `hb-${crypto.randomBytes(6).toString("hex")}`;
  req.requestId = id;
  if (res && typeof res.setHeader === "function" && !res.headersSent) {
    res.setHeader("x-request-id", id);
  }
  return id;
}

function acceptsGzip(req) {
  const ae = String(req?.headers?.["accept-encoding"] || "").toLowerCase();
  return /\bgzip\b/.test(ae);
}

function sendJson(req, res, statusCode, payload, extraHeaders = {}) {
  if (!res || res.writableEnded || res.destroyed) return;
  const bodyBuf = Buffer.from(JSON.stringify(payload), "utf8");
  const headers = {
    "Content-Type": "application/json; charset=utf-8",
    ...extraHeaders,
  };
  if (req?.requestId && !headers["x-request-id"]) {
    headers["x-request-id"] = req.requestId;
  }

  let outBuf = bodyBuf;
  if (bodyBuf.length >= GZIP_MIN_BYTES && acceptsGzip(req)) {
    try {
      outBuf = zlib.gzipSync(bodyBuf, { level: 6 });
      headers["Content-Encoding"] = "gzip";
      const existingVary = String(res.getHeader?.("Vary") || headers["Vary"] || "");
      headers["Vary"] = existingVary
        ? (existingVary.toLowerCase().includes("accept-encoding") ? existingVary : `${existingVary}, Accept-Encoding`)
        : "Accept-Encoding";
    } catch {
      outBuf = bodyBuf;
    }
  }

  headers["Content-Length"] = String(outBuf.length);
  res.writeHead(statusCode, headers);
  res.end(outBuf);
}

function sendError(req, res, statusCode, code, extraHeaders = {}, message) {
  const payload = {
    error: code,
    ...(message ? { message } : {}),
    ...(req?.requestId ? { requestId: req.requestId } : {}),
  };
  return sendJson(req, res, statusCode, payload, extraHeaders);
}

function requireAppKey(req, res, appKey) {
  if (!appKey) return true;
  const provided = String(req.headers?.["x-app-key"] || "");
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(String(appKey), "utf8");
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    sendError(req, res, 401, "unauthorized");
    return false;
  }
  return true;
}

function timingSafeMatch(provided, expected) {
  const a = Buffer.from(String(provided || ""), "utf8");
  const b = Buffer.from(String(expected || ""), "utf8");
  if (!b.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Byte-accurate JSON body reader.
 * Returns parsed object, or `{ __tooLarge: true }` / `{ __invalid: true }` on error.
 */
function readJsonBody(req, limitBytes = 256 * 1024) {
  return new Promise((resolve) => {
    const chunks = [];
    let totalBytes = 0;
    let done = false;
    let ended = false;
    const finish = (v) => {
      if (!done) {
        done = true;
        resolve(v);
      }
    };

    req.on("data", (chunk) => {
      if (done) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
      totalBytes += buf.length;
      if (totalBytes > limitBytes) {
        try { req.pause(); } catch {}
        finish({ __tooLarge: true });
        return;
      }
      chunks.push(buf);
    });

    req.on("end", () => {
      ended = true;
      if (done) return;
      try {
        const raw = chunks.length ? Buffer.concat(chunks, totalBytes).toString("utf8") : "";
        finish(JSON.parse(raw || "{}"));
      } catch {
        finish({ __invalid: true });
      }
    });

    req.on("aborted", () => finish({ __invalid: true }));
    req.on("close", () => {
      if (!ended) finish({ __invalid: true });
    });
    req.on("error", () => finish({ __invalid: true }));
  });
}

module.exports = {
  attachRequestId,
  sendJson,
  sendError,
  requireAppKey,
  timingSafeMatch,
  readJsonBody,
};
