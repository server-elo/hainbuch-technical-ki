// Status and health endpoints (/api/status, /health)
const { MODEL_ID, MICROSOFT_CLIENT_ID, MICROSOFT_TENANT } = require("../config.cjs");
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
  const embStatus = getEmbeddingStatus();
  const msClientId = (process.env.MICROSOFT_CLIENT_ID !== undefined
    ? process.env.MICROSOFT_CLIENT_ID
    : MICROSOFT_CLIENT_ID).trim();
  const msTenant = (process.env.MICROSOFT_TENANT !== undefined
    ? process.env.MICROSOFT_TENANT
    : MICROSOFT_TENANT).trim() || "common";

  return sendJson(req, res, 200, {
    model: MODEL_ID,
    llmOnline,
    mode: "hainbuch-gemini-only",
    kb: counts.kb,
    catalog: counts.catalog,
    shop: counts.shop,
    pdfs: counts.pdfs,
    pdfPages: counts.pdfPages,
    metallTables: counts.metallTables,
    cncMachines: counts.cncMachines,
    maintenanceDocs: counts.maintenanceDocs,
    competitorDocs: counts.competitorDocs,
    vectors: embStatus.totalVectors,
    vectorCollections: 9,
    hybridRag: embStatus.enabled,
    history: !!(histDb && histDb.ok()),
    authMode: histAuth ? histAuth.mode() : "none",
    requireLogin: process.env.REQUIRE_LOGIN_FOR_CHAT !== "0",
    allowFileUploads: process.env.ALLOW_FILE_UPLOADS === "1",
    microsoftAuth: Boolean(msClientId),
    microsoftClientId: msClientId || null,
    microsoftTenant: msTenant,
    country: typeof req.headers["cf-ipcountry"] === "string"
      ? req.headers["cf-ipcountry"].toUpperCase()
      : null,
  });
}

module.exports = {
  handleStatus,
};
