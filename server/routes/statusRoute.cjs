// Status and health endpoints (/api/status, /health)
const { MODEL_ID } = require("../config.cjs");
const { checkLlm } = require("../services/llmService.cjs");
const { getCounts } = require("../services/catalogService.cjs");
const { getEmbeddingStatus } = require("../services/embeddingService.cjs");
const { sendJson } = require("../utils/http.cjs");

let histDb = null;
let histAuth = null;
try { histDb = require("../../lib/db.cjs"); } catch {}
try { histAuth = require("../../lib/auth.cjs"); } catch {}

async function handleStatus(req, res) {
  const url = (req.url || "").split("?")[0];
  const llmOnline = url === "/health" ? true : await checkLlm();
  const counts = getCounts();

  return sendJson(req, res, 200, {
    model: MODEL_ID,
    llmOnline,
    mode: "hainbuch-gemini-only",
    kb: counts.kb,
    catalog: counts.catalog,
    hybridRag: getEmbeddingStatus().enabled,
    history: !!(histDb && histDb.ok()),
    authMode: histAuth ? histAuth.mode() : "none",
    requireLogin: process.env.REQUIRE_LOGIN_FOR_CHAT !== "0",
    country: typeof req.headers["cf-ipcountry"] === "string"
      ? req.headers["cf-ipcountry"].toUpperCase()
      : null,
  });
}

module.exports = {
  handleStatus,
};
