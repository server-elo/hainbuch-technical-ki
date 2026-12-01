// Authenticated cross-device custom machine profile storage (/api/machines, /api/machines/:id)
const { APP_KEY } = require("../config.cjs");
const { sendJson, sendError, requireAppKey, readJsonBody } = require("../utils/http.cjs");
const { resolveHistoryUser } = require("./historyRoute.cjs");

let histDb = null;
try { histDb = require("../../lib/db.cjs"); } catch {}

async function handleMachines(req, res, rawUrl) {
  if (!requireAppKey(req, res, APP_KEY)) return;

  const { user, err } = await resolveHistoryUser(req);
  if (err) {
    return sendError(req, res, err === "login required" ? 401 : 503, err);
  }
  if (!histDb || !histDb.listUserMachines) {
    return sendError(req, res, 503, "machines storage disabled");
  }

  // GET /api/machines | POST /api/machines
  if (rawUrl === "/api/machines") {
    if (req.method === "GET") {
      const machines = histDb.listUserMachines(user.id);
      return sendJson(req, res, 200, { machines });
    }
    if (req.method === "POST") {
      const p = await readJsonBody(req, 32 * 1024);
      if (p.__tooLarge || p.__invalid) {
        return sendError(req, res, p.__tooLarge ? 413 : 400, p.__tooLarge ? "payload too large" : "invalid body");
      }
      const name = String(p.name || "").trim();
      if (!name || name.length < 2) {
        return sendError(req, res, 400, "machine name required");
      }
      const saved = histDb.upsertUserMachine(user.id, {
        id: typeof p.id === "string" ? p.id : undefined,
        name,
        type: p.type,
        spindle: p.spindle,
        drawtube: p.drawtube,
        table: p.table,
      });
      if (!saved) {
        return sendError(req, res, 400, "could not save machine");
      }
      return sendJson(req, res, 200, { machine: saved });
    }
    return sendError(req, res, 405, "method not allowed");
  }

  // DELETE /api/machines/:id
  if (rawUrl.startsWith("/api/machines/")) {
    let id;
    try {
      id = decodeURIComponent(rawUrl.slice("/api/machines/".length)).split("/")[0].slice(0, 64);
    } catch {
      return sendError(req, res, 400, "invalid id");
    }
    if (req.method === "DELETE") {
      const ok = histDb.deleteUserMachine(user.id, id);
      return ok ? sendJson(req, res, 200, { ok: true }) : sendError(req, res, 404, "not found");
    }
    return sendError(req, res, 405, "method not allowed");
  }

  return sendError(req, res, 405, "method not allowed");
}

module.exports = {
  handleMachines,
};
