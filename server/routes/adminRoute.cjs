// Admin endpoints:
//  - Legacy key/loopback: GET /api/admin, GET /api/admin/export
//  - Strict JWT + ADMIN_EMAILS Dashboard API:
//      GET  /api/admin/me
//      GET  /api/admin/overview
//      GET  /api/admin/conversation/<id>
//      GET  /api/admin/reports
//      POST /api/admin/reports/generate
const fs = require("fs");
const path = require("path");
const {
  APP_KEY,
  ADMIN_KEY,
  ADMIN_EMAILS,
  MODEL_ID,
  ROOT_DIR,
  RATE_PER_HOUR,
  RATE_PER_DAY,
} = require("../config.cjs");
const { isLoopback } = require("../middleware/rateLimiter.cjs");
const { sendJson, sendError, requireAppKey, readJsonBody } = require("../utils/http.cjs");
const { getStorageHealth } = require("../services/storageHealthService.cjs");
const {
  formatBerlinDate,
  isAdminEmail,
  buildDailySummary,
  listDailySummaries,
  runDailySummaryAndNotify,
  readTailJsonl,
  VOICE_LOG,
} = require("../services/dailySummaryService.cjs");

let histDb = null;
let histAuth = null;
try { histDb = require("../../lib/db.cjs"); } catch {}
try { histAuth = require("../../lib/auth.cjs"); } catch {}

const FEEDBACK_FILE = path.join(ROOT_DIR, "feedback.jsonl");
const PUSH_SUBS_FILE = path.join(ROOT_DIR, "data", "push_subscriptions.json");

function authorizeAdminKey(req, res) {
  if (ADMIN_KEY) {
    if (req.headers["x-admin-key"] !== ADMIN_KEY) {
      sendError(req, res, req.headers["x-admin-key"] ? 401 : 403, "localhost only");
      return false;
    }
  } else if (!isLoopback(req)) {
    sendError(req, res, 403, "localhost only");
    return false;
  }
  return true;
}

async function resolveAdminSession(req) {
  if (!histAuth) return null;
  try {
    const auth = await histAuth.getAuth(req);
    if (!auth || !auth.uid || !auth.email) return null;
    if (!isAdminEmail(auth.email)) return { ...auth, isAdmin: false };
    return { ...auth, isAdmin: true };
  } catch {
    return null;
  }
}

async function requireAdminSession(req, res) {
  if (!requireAppKey(req, res, APP_KEY)) return null;
  const session = await resolveAdminSession(req);
  if (!session) {
    sendError(req, res, 401, "login required");
    return null;
  }
  if (!session.isAdmin) {
    sendError(req, res, 403, "admin access required");
    return null;
  }
  return session;
}

function countPushSubscriptions() {
  try {
    if (!fs.existsSync(PUSH_SUBS_FILE)) return { users: 0, devices: 0 };
    const parsed = JSON.parse(fs.readFileSync(PUSH_SUBS_FILE, "utf8"));
    if (!parsed || typeof parsed !== "object") return { users: 0, devices: 0 };
    const entries = Object.values(parsed);
    const devices = entries.reduce((acc, arr) => acc + (Array.isArray(arr) ? arr.length : 0), 0);
    return { users: entries.length, devices };
  } catch {
    return { users: 0, devices: 0 };
  }
}

async function handleAdmin(req, res, rawUrl) {
  // 1. Admin status check for logged-in user (never exposes sensitive data to non-admins)
  if (req.method === "GET" && rawUrl === "/api/admin/me") {
    if (!requireAppKey(req, res, APP_KEY)) return;
    const session = await resolveAdminSession(req);
    return sendJson(req, res, 200, {
      isAdmin: Boolean(session && session.isAdmin),
      email: session && session.isAdmin ? session.email : undefined,
    });
  }

  // 2. Live Admin Dashboard Overview
  if (req.method === "GET" && rawUrl === "/api/admin/overview") {
    const session = await requireAdminSession(req, res);
    if (!session) return;

    const todayStr = formatBerlinDate(new Date());
    const today = buildDailySummary(todayStr);
    const users = histDb && histDb.ok() ? histDb.adminListUsers(100) : [];
    const conversations = histDb && histDb.ok() ? histDb.adminListConversations({ limit: 80 }) : [];
    const voiceRecent = readTailJsonl(VOICE_LOG, 512 * 1024)
      .slice(-30)
      .reverse()
      .map((v) => ({
        startedAt: v.startedAt || v.recordedAt || "",
        durationMs: Number(v.durationMs || 0),
        turns: Array.isArray(v.turns) ? v.turns.length : 0,
      }));

    const dbStats = histDb && histDb.ok() ? histDb.stats() : null;
    const storage = getStorageHealth({ rootDir: ROOT_DIR, dbPath: histDb && histDb.dbPath });
    const mem = process.memoryUsage();

    res.setHeader("Cache-Control", "no-store");
    return sendJson(req, res, 200, {
      generatedAt: new Date().toISOString(),
      adminEmail: session.email,
      today,
      users: users.map((u) => ({
        ...u,
        isAdmin: isAdminEmail(u.email),
      })),
      conversations: conversations.map((c) => ({
        ...c,
        isAdmin: isAdminEmail(c.email),
      })),
      voiceRecent,
      system: {
        modelId: MODEL_ID,
        reasoningEffort: process.env.LLM_REASONING_EFFORT || "low",
        uptimeSec: Math.round(process.uptime()),
        rssMb: Math.round(mem.rss / (1024 * 1024)),
        push: countPushSubscriptions(),
        db: dbStats,
        storage,
        adminEmailsCount: ADMIN_EMAILS.length,
      },
    });
  }

  // 3. Single Conversation Full Transcript (Questions + Fred's full answers)
  if (req.method === "GET" && rawUrl.startsWith("/api/admin/conversation/")) {
    const session = await requireAdminSession(req, res);
    if (!session) return;
    const convId = decodeURIComponent(rawUrl.slice("/api/admin/conversation/".length)).trim();
    if (!convId || !histDb || !histDb.ok()) {
      return sendError(req, res, 404, "conversation not found");
    }
    const detail = histDb.adminGetConversation(convId);
    if (!detail) return sendError(req, res, 404, "conversation not found");
    res.setHeader("Cache-Control", "no-store");
    return sendJson(req, res, 200, detail);
  }

  // 4. Daily Reports List + Live Today Report
  if (req.method === "GET" && rawUrl === "/api/admin/reports") {
    const session = await requireAdminSession(req, res);
    if (!session) return;
    const todayStr = formatBerlinDate(new Date());
    const liveToday = buildDailySummary(todayStr);
    const saved = listDailySummaries(30);
    res.setHeader("Cache-Control", "no-store");
    return sendJson(req, res, 200, {
      todayDate: todayStr,
      liveToday,
      saved,
    });
  }

  // 5. Generate & Save Daily Report Now (optional Push test)
  if (req.method === "POST" && rawUrl === "/api/admin/reports/generate") {
    const session = await requireAdminSession(req, res);
    if (!session) return;
    const body = await readJsonBody(req, 16 * 1024).catch(() => ({}));
    const dateArg = body && /^\d{4}-\d{2}-\d{2}$/.test(String(body.date || "")) ? String(body.date) : undefined;
    const sendPush = Boolean(body && body.sendPush);
    const { summary, pushSent } = await runDailySummaryAndNotify(dateArg, { sendPush });
    return sendJson(req, res, 200, { ok: true, summary, pushSent });
  }

  // 6. Legacy key/loopback admin endpoints (/api/admin, /api/admin/export)
  if (!authorizeAdminKey(req, res)) return;

  if (rawUrl === "/api/admin/export") {
    if (!histDb || !histDb.ok()) {
      return sendError(req, res, 503, "history db disabled");
    }
    const q = new URL(req.url || "/", "http://x").searchParams;
    const data = histDb.exportTrainingData(q.get("since") || "1970-01-01");
    if (q.get("format") === "jsonl") {
      const lines = [];
      for (const m of data.messages) lines.push(JSON.stringify({ type: "message", ...m }));
      for (const f of data.feedback) lines.push(JSON.stringify({ type: "feedback", ...f }));
      res.writeHead(200, { "Content-Type": "application/x-ndjson; charset=utf-8" });
      return res.end(lines.join("\n") + (lines.length ? "\n" : ""));
    }
    return sendJson(req, res, 200, data);
  }

  let feedback = [];
  if (histDb && histDb.ok() && histDb.listFeedback) {
    try {
      feedback = histDb.listFeedback(50);
    } catch {}
  } else {
    try {
      feedback = fs.readFileSync(FEEDBACK_FILE, "utf8").trim().split("\n").slice(-50).map((l) => JSON.parse(l));
    } catch {}
  }

  const dbStats = histDb ? histDb.stats() : { disabled: "no module" };
  const storage = getStorageHealth({ rootDir: ROOT_DIR, dbPath: histDb && histDb.dbPath });
  return sendJson(req, res, 200, {
    feedback,
    ratePerHour: RATE_PER_HOUR,
    ratePerDay: RATE_PER_DAY,
    db: dbStats,
    storage,
    authMode: histAuth ? histAuth.mode() : "none",
    llm: histDb ? histDb.getLlmStats(7) : [],
  });
}

module.exports = {
  handleAdmin,
};
