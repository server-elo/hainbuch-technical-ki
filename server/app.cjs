// Main HTTP Application Request Dispatcher
const http = require("http");
const fs = require("fs");
const path = require("path");

const {
  PORT,
  APP_KEY,
  ADMIN_KEY,
  BASE_URL,
  ALLOWED_ORIGINS,
  HERO_DIR,
  SHOP_DIR,
  DIST_DIR,
} = require("./config.cjs");

const { checkRateLimit } = require("./middleware/rateLimiter.cjs");
const { attachRequestId, sendError, requireAppKey, readJsonBody } = require("./utils/http.cjs");
const { handleStatus } = require("./routes/statusRoute.cjs");
const { handleChat } = require("./routes/chatRoute.cjs");
const { handleFeedback } = require("./routes/feedbackRoute.cjs");
const { handleAdmin } = require("./routes/adminRoute.cjs");
const { handleAuthSync, handlePasswordChange, handleMicrosoftAuth, handleAuthLogout, handleAccountDelete } = require("./routes/authRoute.cjs");
const { handleHistory } = require("./routes/historyRoute.cjs");
const { handleMachines } = require("./routes/machinesRoute.cjs");
const { handleVoiceHttp, attachVoiceWebSocket } = require("./services/voiceLiveService.cjs");
const chatJobs = require("./services/chatJobService.cjs");
const pushService = require("./services/pushService.cjs");

let histAuth = null;
try { histAuth = require("../lib/auth.cjs"); } catch {}

function isOriginAllowed(origin) {
  if (!origin) return false;
  if (ALLOWED_ORIGINS.includes("*")) return true;
  if (ALLOWED_ORIGINS.includes(origin)) return true;
  if (/^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) return true;
  if (origin === "capacitor://localhost" || origin === "ionic://localhost") return true;
  if (origin === "tauri://localhost" || origin === "http://tauri.localhost" || origin === "https://tauri.localhost") return true;
  if (/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/i.test(origin)) return true;
  if (/^https:\/\/[a-z0-9.-]+\.ts\.net$/i.test(origin)) return true;
  if (/^https:\/\/34-141-114-133\.sslip\.io$/i.test(origin)) return true;
  return false;
}

function isMutationOriginAllowed(req) {
  const origin = req.headers.origin;
  if (origin) return isOriginAllowed(origin);
  // Public traffic routed through Cloudflare must carry a valid browser Origin or Referer
  if (req.headers["cf-ray"]) {
    const ref = req.headers.referer;
    if (typeof ref === "string" && ref) {
      try {
        return isOriginAllowed(new URL(ref).origin);
      } catch {
        return false;
      }
    }
    return false;
  }
  return true;
}

function createServer() {
  const server = http.createServer(async (req, res) => {
    attachRequestId(req, res);

    const origin = req.headers.origin;
    if (origin && isOriginAllowed(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin);
      res.setHeader("Vary", "Origin");
    } else if (!origin) {
      res.setHeader("Access-Control-Allow-Origin", ALLOWED_ORIGINS[0] || "https://hainbuchki.web.app");
    }
    res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, x-app-key, x-admin-key, x-request-id, x-voice-token, Authorization, x-ui-lang");
    res.setHeader("Access-Control-Expose-Headers", "x-request-id, Retry-After, ETag");
    res.setHeader("Access-Control-Max-Age", "86400");
    res.setHeader("X-Content-Type-Options", "nosniff");

    if (req.method === "OPTIONS") {
      if (origin && !isOriginAllowed(origin)) {
        res.writeHead(403);
        return res.end();
      }
      res.writeHead(204);
      return res.end();
    }

    const rawUrl = (req.url || "").split("?")[0];

    // 1. Status & Health
    if ((req.method === "GET" || req.method === "HEAD") && (rawUrl === "/api/status" || rawUrl === "/health")) {
      if (req.method === "HEAD") {
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end();
      }
      return handleStatus(req, res);
    }

    // 2. Static catalog and shop product images with ETag, Last-Modified, 304 Not Modified & 30-day cache
    if ((req.method === "GET" || req.method === "HEAD") && (rawUrl.startsWith("/hero-img/") || rawUrl.startsWith("/shop-img/"))) {
      let file;
      try {
        file = path.basename(decodeURIComponent(rawUrl.replace(/^\/(hero-img|shop-img)\//, "")));
      } catch {
        res.writeHead(400);
        return res.end();
      }
      if (file.includes("..") || file.includes("/") || file.includes("\\")) {
        res.writeHead(400);
        return res.end();
      }
      const heroFull = path.join(HERO_DIR, file);
      const shopFull = path.join(SHOP_DIR, file);
      const resolved = fs.existsSync(heroFull) ? heroFull : (fs.existsSync(shopFull) ? shopFull : null);
      if (!resolved) {
        res.writeHead(404);
        return res.end();
      }
      let stat;
      try {
        stat = fs.statSync(resolved);
      } catch {
        res.writeHead(404);
        return res.end();
      }
      const ext = path.extname(resolved).toLowerCase();
      const imgType = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : ext === ".svg" ? "image/svg+xml" : "image/jpeg";
      const etag = `W/"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
      const lastModified = stat.mtime.toUTCString();
      const cacheHeaders = {
        "Content-Type": imgType,
        "Cache-Control": "public, max-age=2592000, stale-while-revalidate=86400",
        ETag: etag,
        "Last-Modified": lastModified,
      };

      const inm = req.headers["if-none-match"];
      const ims = req.headers["if-modified-since"];
      const notModifiedByEtag = typeof inm === "string" && inm.split(",").map((s) => s.trim()).includes(etag);
      const notModifiedByDate = !inm && typeof ims === "string" && !Number.isNaN(Date.parse(ims)) && Math.floor(stat.mtimeMs / 1000) <= Math.floor(Date.parse(ims) / 1000);
      if (notModifiedByEtag || notModifiedByDate) {
        res.writeHead(304, cacheHeaders);
        return res.end();
      }

      res.writeHead(200, { ...cacheHeaders, "Content-Length": stat.size });
      if (req.method === "HEAD") return res.end();
      const imgStream = fs.createReadStream(resolved);
      imgStream.on("error", () => {
        try { res.writeHead(500); } catch {}
        try { res.end(); } catch {}
      });
      return imgStream.pipe(res);
    }

    if (["POST", "PUT", "DELETE"].includes(req.method) && !isMutationOriginAllowed(req)) {
      return sendError(req, res, 403, "origin forbidden");
    }

    // 3. Chat Pipeline (SSE/NDJSON streaming) — strictly authenticated users only when login lock is active
    if (req.method === "POST" && rawUrl === "/api/chat") {
      if (!requireAppKey(req, res, APP_KEY)) return;
      if (process.env.REQUIRE_LOGIN_FOR_CHAT !== "0") {
        const auth = histAuth ? await histAuth.getAuth(req).catch(() => null) : null;
        if (!auth || !auth.uid) {
          return sendError(req, res, 401, "login required");
        }
      }
      if (checkRateLimit(req, res)) return;
      return handleChat(req, res);
    }

    // 3b. Background Chat Job Polling & Explicit Cancel (survives app close / background)
    if (req.method === "GET" && rawUrl.startsWith("/api/chat/job/")) {
      if (!requireAppKey(req, res, APP_KEY)) return;
      const auth = histAuth ? await histAuth.getAuth(req).catch(() => null) : null;
      if (process.env.REQUIRE_LOGIN_FOR_CHAT !== "0" && (!auth || !auth.uid)) {
        return sendError(req, res, 401, "login required");
      }
      const jobId = decodeURIComponent(rawUrl.slice("/api/chat/job/".length)).trim();
      const snap = chatJobs.getJobSnapshot(jobId, auth?.uid || "");
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(JSON.stringify(snap || { requestId: jobId, status: "not_found" }));
    }

    if (req.method === "POST" && rawUrl === "/api/chat/cancel") {
      if (!requireAppKey(req, res, APP_KEY)) return;
      const auth = histAuth ? await histAuth.getAuth(req).catch(() => null) : null;
      if (process.env.REQUIRE_LOGIN_FOR_CHAT !== "0" && (!auth || !auth.uid)) {
        return sendError(req, res, 401, "login required");
      }
      const body = await readJsonBody(req, 16 * 1024);
      const cancelled = chatJobs.cancelJob(String(body?.requestId || ""), auth?.uid || "");
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ ok: true, cancelled }));
    }

    // 3c. Unified Push Notifications (VAPID Web Push + Native Android/iOS FCM + Desktop Tray SSE)
    if (req.method === "GET" && rawUrl === "/api/push/vapid-public-key") {
      const publicKey = pushService.getPublicKey();
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
      return res.end(JSON.stringify({ publicKey: publicKey || null, fcmEnabled: pushService.isFcmEnabled() }));
    }

    if (req.method === "POST" && (rawUrl === "/api/push/subscribe" || rawUrl === "/api/push/unsubscribe")) {
      if (!requireAppKey(req, res, APP_KEY)) return;
      const auth = histAuth ? await histAuth.getAuth(req).catch(() => null) : null;
      if (!auth || !auth.uid) {
        return sendError(req, res, 401, "login required");
      }
      const body = await readJsonBody(req, 32 * 1024);
      const ok = rawUrl.endsWith("/subscribe")
        ? pushService.saveSubscription(auth.uid, body?.subscription || body)
        : pushService.removeSubscription(auth.uid, body?.endpoint || body?.subscription?.endpoint);
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ ok }));
    }

    if (req.method === "POST" && (rawUrl === "/api/push/register-device" || rawUrl === "/api/push/unregister-device")) {
      if (!requireAppKey(req, res, APP_KEY)) return;
      const auth = histAuth ? await histAuth.getAuth(req).catch(() => null) : null;
      if (!auth || !auth.uid) {
        return sendError(req, res, 401, "login required");
      }
      const body = await readJsonBody(req, 16 * 1024);
      const ok = rawUrl.endsWith("/register-device")
        ? pushService.saveDeviceToken(auth.uid, body?.token, body?.platform || "android")
        : pushService.removeDeviceToken(auth.uid, body?.token);
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ ok, stats: pushService.getUserChannelStats(auth.uid) }));
    }

    if (req.method === "POST" && rawUrl === "/api/push/test") {
      if (!requireAppKey(req, res, APP_KEY)) return;
      const auth = histAuth ? await histAuth.getAuth(req).catch(() => null) : null;
      if (!auth || !auth.uid) {
        return sendError(req, res, 401, "login required");
      }
      const body = await readJsonBody(req, 8 * 1024).catch(() => ({}));
      const isDe = !body?.lang || String(body.lang).toLowerCase().startsWith("de");
      const sent = await pushService.notifyUser(auth.uid, {
        title: isDe ? "HAINBUCH Fred — Push aktiv" : "HAINBUCH Fred — Push active",
        body: isDe
          ? "Echte Server-Benachrichtigungen funktionieren! Du wirst auch im Hintergrund benachrichtigt."
          : "Real server push notifications are active! You will be notified even in the background.",
        requestId: `test-${Date.now()}`,
        url: "/",
      });
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ ok: true, sent, stats: pushService.getUserChannelStats(auth.uid) }));
    }

    if (req.method === "GET" && rawUrl === "/api/push/stream") {
      if (!requireAppKey(req, res, APP_KEY)) return;
      const auth = histAuth ? await histAuth.getAuth(req).catch(() => null) : null;
      if (!auth || !auth.uid) {
        return sendError(req, res, 401, "login required");
      }
      res.writeHead(200, {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        Connection: "keep-alive",
        "X-Accel-Buffering": "no",
      });
      res.write(`event: connected\ndata: ${JSON.stringify({ ok: true, ts: Date.now() })}\n\n`);
      const unregister = pushService.registerSseClient(auth.uid, res);
      const keepalive = setInterval(() => {
        try {
          if (!res.writableEnded && !res.destroyed) res.write(": ping\n\n");
        } catch {}
      }, 25_000);
      keepalive.unref?.();
      const cleanup = () => {
        clearInterval(keepalive);
        unregister();
      };
      req.on("close", cleanup);
      req.on("aborted", cleanup);
      res.on("close", cleanup);
      return;
    }

    if (req.method === "POST" && rawUrl === "/api/push/internal-sse") {
      const ra = String(req.socket?.remoteAddress || "");
      const isLoopback = ra === "127.0.0.1" || ra === "::1" || ra === "::ffff:127.0.0.1";
      const key = String(req.headers["x-internal-key"] || "");
      const expected = String(process.env.ADMIN_KEY || APP_KEY || "");
      if (!isLoopback || !expected || key !== expected) {
        return sendError(req, res, 403, "forbidden");
      }
      const body = await readJsonBody(req, 16 * 1024);
      const sent = pushService.emitSseToUser(body?.userId, {
        title: body?.title || "HAINBUCH Fred",
        body: body?.body || "",
        conversationId: body?.conversationId || null,
        requestId: body?.requestId || null,
        url: body?.url || "/",
        ts: Date.now(),
      });
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      return res.end(JSON.stringify({ ok: true, sent }));
    }

    // 4. Feedback
    if (req.method === "POST" && rawUrl === "/api/feedback") {
      return handleFeedback(req, res);
    }

    // 5. Admin & Training Data Export + Live Admin Dashboard API
    if (
      (req.method === "GET" && (rawUrl === "/api/admin" || rawUrl.startsWith("/api/admin/"))) ||
      (req.method === "POST" && rawUrl === "/api/admin/reports/generate")
    ) {
      return handleAdmin(req, res, rawUrl);
    }

    // 6. User Auth Sync, Password Change, Microsoft OAuth, Logout & DSGVO Account Deletion
    if (req.method === "POST" && rawUrl === "/api/auth/sync") {
      return handleAuthSync(req, res);
    }
    if (req.method === "POST" && rawUrl === "/api/auth/password") {
      return handlePasswordChange(req, res);
    }
    if (req.method === "POST" && rawUrl === "/api/auth/microsoft") {
      return handleMicrosoftAuth(req, res);
    }
    if (req.method === "POST" && rawUrl === "/api/auth/logout") {
      return handleAuthLogout(req, res);
    }
    if (req.method === "DELETE" && rawUrl === "/api/auth/account") {
      return handleAccountDelete(req, res);
    }

    // 7. Conversation History, Custom Machine Sync & Private Voice Unlock
    if (rawUrl === "/api/history" || rawUrl.startsWith("/api/history/")) {
      return handleHistory(req, res, rawUrl);
    }
    if (rawUrl === "/api/machines" || rawUrl.startsWith("/api/machines/")) {
      return handleMachines(req, res, rawUrl);
    }
    if (rawUrl === "/api/voice/session") {
      return handleVoiceHttp(req, res, rawUrl);
    }

    // 8. Static Web UI (dist/) + SPA Fallback
    if (req.method === "GET") {
      let urlPath;
      try {
        urlPath = decodeURIComponent(rawUrl);
      } catch {
        res.writeHead(400);
        return res.end();
      }
      if (urlPath.startsWith("/api/")) {
        return sendError(req, res, 404, "not found");
      }

      const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
      const full = path.normalize(path.join(DIST_DIR, rel));
      if (full !== DIST_DIR && !full.startsWith(DIST_DIR + path.sep)) {
        res.writeHead(403);
        return res.end();
      }
      const candidates = fs.existsSync(full) && fs.statSync(full).isFile()
        ? [full]
        : [path.join(DIST_DIR, "index.html")];
      const file = candidates[0];
      if (fs.existsSync(file)) {
        const types = {
          ".html": "text/html; charset=utf-8",
          ".js": "text/javascript; charset=utf-8",
          ".css": "text/css; charset=utf-8",
          ".svg": "image/svg+xml",
          ".png": "image/png",
          ".jpg": "image/jpeg",
          ".jpeg": "image/jpeg",
          ".ico": "image/x-icon",
          ".json": "application/json",
          ".webmanifest": "application/manifest+json",
          ".woff": "font/woff",
          ".woff2": "font/woff2",
        };
        const type = types[path.extname(file).toLowerCase()] || "application/octet-stream";
        res.writeHead(200, { "Content-Type": type, "Cache-Control": file.endsWith("index.html") ? "no-cache" : "public, max-age=3600" });
        const stream = fs.createReadStream(file);
        stream.on("error", () => {
          try { res.writeHead(500); } catch {}
          try { res.end(); } catch {}
        });
        return stream.pipe(res);
      }
    }

    res.writeHead(404);
    res.end();
  });

  attachVoiceWebSocket(server, isOriginAllowed);
  return server;
}

module.exports = {
  createServer,
  isOriginAllowed,
  isMutationOriginAllowed,
};
