// Authentication endpoint (/api/auth/sync)
const crypto = require("crypto");
const { APP_KEY, REGISTER_INVITE_CODE } = require("../config.cjs");
const { sendJson, sendError, requireAppKey, readJsonBody } = require("../utils/http.cjs");
const { checkAuthLimit } = require("../middleware/rateLimiter.cjs");

let histDb = null;
let histAuth = null;
try { histDb = require("../../lib/db.cjs"); } catch {}
try { histAuth = require("../../lib/auth.cjs"); } catch {}

const firebaseMode = () => histAuth && histAuth.mode() === "firebase";

function verifyInviteCode(provided, expected) {
  const a = Buffer.from(String(provided || "").trim().toUpperCase(), "utf8");
  const b = Buffer.from(String(expected || "").trim().toUpperCase(), "utf8");
  if (!b.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

async function handleAuthSync(req, res) {
  if (!requireAppKey(req, res, APP_KEY)) return;
  if (checkAuthLimit(req, res)) return;

  const p = await readJsonBody(req);
  if (p.__tooLarge || p.__invalid || !histDb || !histDb.ok()) {
    return sendError(
      req,
      res,
      p.__tooLarge ? 413 : p.__invalid ? 400 : 503,
      p.__tooLarge ? "payload too large" : p.__invalid ? "invalid body" : "history db disabled"
    );
  }

  let email = histDb.normalizeEmail(p.email);
  if (firebaseMode()) {
    const verified = histAuth ? await histAuth.getAuth(req).catch(() => null) : null;
    if (!verified || !verified.email) {
      return sendError(req, res, 401, "login required");
    }
    email = histDb.normalizeEmail(verified.email);
  }

  if (!email) {
    return sendError(req, res, 400, "valid email required");
  }

  const prev = histDb.getUserByEmail(email);
  const password = String(p.password || "").trim();

  // Login mode
  if (p.loginOnly) {
    if (!prev || !prev.password_hash) {
      // Legacy passwordless row: never issue a session without a password.
      return sendError(req, res, 404, "not-registered");
    }
    if (!password || !histDb.verifyPassword(password, prev.password_hash)) {
      return sendError(req, res, 401, "wrong-password");
    }
  } else {
    // Register mode
    const requiredInvite = (
      process.env.REGISTER_INVITE_CODE !== undefined
        ? process.env.REGISTER_INVITE_CODE
        : REGISTER_INVITE_CODE
    ).trim();
    if (requiredInvite && !verifyInviteCode(p.inviteCode, requiredInvite)) {
      return sendError(req, res, 403, "invalid-invite-code");
    }
    if (!password || password.length < 6) {
      return sendError(req, res, 400, "password-too-short");
    }
    if (prev && prev.password_hash) {
      return sendError(req, res, 409, "already-registered");
    }
    if ((!prev || !prev.consent_terms_at) && !p.consentTerms) {
      return sendError(req, res, 400, "terms-required");
    }
  }

  const userId = prev ? (password && !prev.password_hash ? (histDb.upsertUser({ email, password }) || {}).id : prev.id) : (histDb.upsertUser({
    email,
    password,
    displayName: String(p.displayName || "").slice(0, 80),
    country: String(p.country || req.headers["cf-ipcountry"] || "").slice(0, 4),
    uiLang: String(p.uiLang || req.headers["x-ui-lang"] || "").slice(0, 8),
    consentTerms: !!p.consentTerms,
    consentMarketing: !!p.consentMarketing,
  }) || {}).id;

  const token = userId ? histDb.createSession(userId) : null;
  const user = histDb.getUserByEmail(email);
  if (!token || !user) {
    return sendError(req, res, 500, "sync failed");
  }

  return sendJson(req, res, 200, {
    ok: true,
    token,
    user: { id: user.id, email: user.email, displayName: user.display_name, country: user.country_code, uiLang: user.ui_lang },
  });
}

async function handleAuthLogout(req, res) {
  if (!requireAppKey(req, res, APP_KEY)) return;
  const h = req.headers || {};
  const bearer = typeof h.authorization === "string" && h.authorization.startsWith("Bearer ")
    ? h.authorization.slice(7).trim() : "";
  if (bearer && histDb && histDb.ok() && histDb.revokeSession) {
    histDb.revokeSession(bearer);
  }
  return sendJson(req, res, 200, { ok: true });
}

async function handleAccountDelete(req, res) {
  if (!requireAppKey(req, res, APP_KEY)) return;
  if (!histDb || !histDb.ok()) {
    return sendError(req, res, 503, "history db disabled");
  }
  const auth = histAuth ? await histAuth.getAuth(req).catch(() => null) : null;
  if (!auth || !auth.uid) {
    return sendError(req, res, 401, "login required");
  }
  const ok = histDb.deleteUserAccount ? histDb.deleteUserAccount(auth.uid) : false;
  return ok ? sendJson(req, res, 200, { ok: true }) : sendError(req, res, 404, "not found");
}

module.exports = {
  handleAuthSync,
  handleAuthLogout,
  handleAccountDelete,
  firebaseMode,
};
