// Feedback endpoint (/api/feedback)
const fs = require("fs");
const path = require("path");
const { APP_KEY, ROOT_DIR } = require("../config.cjs");
const { sendJson, sendError, requireAppKey, readJsonBody } = require("../utils/http.cjs");
const { checkFeedbackLimit } = require("../middleware/rateLimiter.cjs");

let histDb = null;
let histAuth = null;
try { histDb = require("../../lib/db.cjs"); } catch {}
try { histAuth = require("../../lib/auth.cjs"); } catch {}

const FEEDBACK_FILE = path.join(ROOT_DIR, "feedback.jsonl");

async function handleFeedback(req, res) {
  if (!requireAppKey(req, res, APP_KEY)) return;
  if (checkFeedbackLimit(req, res)) return;

  const p = await readJsonBody(req, 256 * 1024);
  if (p.__tooLarge) return sendError(req, res, 413, "payload too large");
  if (p.__invalid) return sendError(req, res, 400, "invalid body");

  const rating = p.rating;
  const message = p.message;
  const conversationId = p.conversationId || "";

  if (rating !== "up" && rating !== "down") {
    return sendError(req, res, 400, "rating must be up|down");
  }

  const country = typeof req.headers["cf-ipcountry"] === "string" ? req.headers["cf-ipcountry"] : "";
  const cleanMsg = typeof message === "string" ? message.slice(0, 2000) : "";

  let persistedToDb = false;
  try {
    if (histDb && histDb.ok()) {
      const auth = histAuth ? await histAuth.getAuth(req).catch(() => null) : null;
      const savedId = histDb.saveFeedback({
        userId: (auth && auth.uid) || "",
        conversationId: String(conversationId).slice(0, 64),
        rating,
        message: cleanMsg,
        country,
        requestId: req.requestId || "",
      });
      persistedToDb = Boolean(savedId);
    }
  } catch (e) {
    console.warn("[Feedback] db write failed, falling back to jsonl:", e.message);
  }

  // Only fall back to flat feedback.jsonl if SQLite DB is disabled/unavailable
  if (!persistedToDb) {
    const entry = {
      ts: new Date().toISOString(),
      requestId: req.requestId || null,
      rating,
      message: cleanMsg,
      country: country || null,
    };
    fs.appendFile(FEEDBACK_FILE, JSON.stringify(entry) + "\n", (err) => {
      if (err) console.error("[Feedback]", err);
    });
  }

  return sendJson(req, res, 200, { ok: true });
}

module.exports = {
  handleFeedback,
};
