// Conversation history endpoint (/api/history and /api/history/:id)
const { APP_KEY } = require("../config.cjs");
const { sendJson, sendError, requireAppKey, readJsonBody } = require("../utils/http.cjs");

let histDb = null;
let histAuth = null;
try { histDb = require("../../lib/db.cjs"); } catch {}
try { histAuth = require("../../lib/auth.cjs"); } catch {}

async function resolveHistoryUser(req) {
  if (!histDb || !histDb.ok()) return { err: "history db disabled" };
  // Verified identity only (session token / Firebase ID token) — see lib/auth.cjs.
  const auth = histAuth ? await histAuth.getAuth(req).catch(() => null) : null;
  const user = auth && auth.uid ? histDb.getUserById(auth.uid) : null;
  if (!user) return { err: "login required" };
  return { user };
}

async function handleHistory(req, res, rawUrl) {
  if (!requireAppKey(req, res, APP_KEY)) return;

  const { user, err } = await resolveHistoryUser(req);
  if (err) {
    return sendError(req, res, err === "login required" ? 401 : 503, err);
  }

  // Collection: GET /api/history?q=...&limit=...&offset=... or POST /api/history
  if (rawUrl === "/api/history") {
    if (req.method === "GET") {
      const qs = new URL(req.url || "/api/history", "http://x").searchParams;
      const q = (qs.get("q") || "").trim().slice(0, 120);
      const limit = Number(qs.get("limit") || 30);
      const offset = Number(qs.get("offset") || 0);
      if (histDb.searchConversations) {
        const page = histDb.searchConversations(user.id, { q, limit, offset });
        return sendJson(req, res, 200, {
          conversations: page.conversations,
          hasMore: page.hasMore,
          ...(q ? { q } : {}),
        });
      }
      return sendJson(req, res, 200, { conversations: histDb.listConversations(user.id), hasMore: false });
    }
    if (req.method === "POST") {
      const p = await readJsonBody(req);
      if (p.__tooLarge || p.__invalid) {
        return sendError(req, res, p.__tooLarge ? 413 : 400, p.__tooLarge ? "payload too large" : "invalid body");
      }
      const conv = histDb.createConversation({
        userId: user.id,
        title: String(p.title || "Neue Beratung").slice(0, 120),
        country: String(p.country || user.country_code || "").slice(0, 4),
        uiLang: String(p.uiLang || user.ui_lang || "").slice(0, 8),
        machine: p.machine,
      });
      return sendJson(req, res, 200, { conversation: conv });
    }
  }

  // Individual item: /api/history/:id
  if (rawUrl.startsWith("/api/history/")) {
    let id;
    try {
      id = decodeURIComponent(rawUrl.slice("/api/history/".length)).split("/")[0].slice(0, 64);
    } catch {
      return sendError(req, res, 400, "invalid id");
    }
    if (req.method === "GET") {
      const conv = histDb.getConversation(id, user.id);
      if (!conv) return sendError(req, res, 404, "not found");
      return sendJson(req, res, 200, { conversation: conv });
    }
    if (req.method === "DELETE") {
      const okDel = histDb.deleteConversation(id, user.id);
      return okDel ? sendJson(req, res, 200, { ok: true }) : sendError(req, res, 404, "not found");
    }
    if (req.method === "PUT") {
      const p = await readJsonBody(req);
      if (p.__tooLarge || p.__invalid) {
        return sendError(req, res, p.__tooLarge ? 413 : 400, p.__tooLarge ? "payload too large" : "invalid body");
      }
      const okRen = histDb.renameConversation(id, user.id, p.title);
      return okRen ? sendJson(req, res, 200, { ok: true }) : sendError(req, res, 404, "not found");
    }
  }

  return sendError(req, res, 405, "method not allowed");
}

module.exports = {
  handleHistory,
  resolveHistoryUser,
};
