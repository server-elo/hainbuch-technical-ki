// Authentication endpoints (/api/auth/sync, /api/auth/password, /api/auth/microsoft, /api/auth/logout, /api/auth/account)
const crypto = require("crypto");
const {
  APP_KEY,
  ALLOWED_ORIGINS,
  REGISTER_INVITE_CODE,
  MICROSOFT_CLIENT_ID,
  MICROSOFT_CLIENT_SECRET,
  MICROSOFT_TENANT,
} = require("../config.cjs");
const { sendJson, sendError, requireAppKey, readJsonBody } = require("../utils/http.cjs");
const { checkAuthLimit } = require("../middleware/rateLimiter.cjs");
const pushService = require("../services/pushService.cjs");

let histDb = null;
let histAuth = null;
try { histDb = require("../../lib/db.cjs"); } catch {}
try { histAuth = require("../../lib/auth.cjs"); } catch {}

const firebaseMode = () => histAuth && histAuth.mode() === "firebase";

let msJwksCache = { keys: [], at: 0 };
const msTestHooks = { exchangeCode: null, fetchJwks: null };

function b64urlJson(s) {
  try {
    const b = Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64");
    return JSON.parse(b.toString("utf8"));
  } catch {
    return null;
  }
}

function getRequiredInviteCode() {
  return (
    process.env.REGISTER_INVITE_CODE !== undefined
      ? process.env.REGISTER_INVITE_CODE
      : REGISTER_INVITE_CODE
  ).trim();
}

function getMicrosoftConfig() {
  const clientId = (
    process.env.MICROSOFT_CLIENT_ID !== undefined
      ? process.env.MICROSOFT_CLIENT_ID
      : MICROSOFT_CLIENT_ID
  ).trim();
  const clientSecret = (
    process.env.MICROSOFT_CLIENT_SECRET !== undefined
      ? process.env.MICROSOFT_CLIENT_SECRET
      : MICROSOFT_CLIENT_SECRET
  ).trim();
  const tenant = (
    process.env.MICROSOFT_TENANT !== undefined
      ? process.env.MICROSOFT_TENANT
      : MICROSOFT_TENANT
  ).trim() || "common";
  return { clientId, clientSecret, tenant };
}

function verifyInviteCode(provided, expected) {
  const a = Buffer.from(String(provided || "").trim().toUpperCase(), "utf8");
  const b = Buffer.from(String(expected || "").trim().toUpperCase(), "utf8");
  if (!b.length || a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function isMicrosoftRedirectAllowed(redirectUri) {
  if (typeof redirectUri !== "string" || !redirectUri) return false;
  try {
    const u = new URL(redirectUri);
    const origin = u.origin;
    const originOk =
      ALLOWED_ORIGINS.includes("*") ||
      ALLOWED_ORIGINS.includes(origin) ||
      /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin) ||
      (process.env.ALLOW_TUNNEL_ORIGINS === "1" && /^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/i.test(origin));
    if (!originOk) return false;
    return u.pathname === "/auth/microsoft/callback" || u.pathname === "/";
  } catch {
    return false;
  }
}

async function loadMicrosoftJwks(forceRefresh = false) {
  if (msTestHooks.fetchJwks) {
    return await msTestHooks.fetchJwks();
  }
  if (!forceRefresh && msJwksCache.keys.length && Date.now() - msJwksCache.at < 3600_000) {
    return msJwksCache.keys;
  }
  const r = await fetch("https://login.microsoftonline.com/common/discovery/v2.0/keys", {
    signal: AbortSignal.timeout(6000),
  });
  if (!r.ok) return msJwksCache.keys;
  const j = await r.json();
  msJwksCache = { keys: Array.isArray(j.keys) ? j.keys : [], at: Date.now() };
  return msJwksCache.keys;
}

/** Cryptographically verify Microsoft OIDC RS256 id_token against Microsoft JWKS. */
async function verifyMicrosoftIdToken(idToken, expectedAud, expectedTenant = "common") {
  if (!idToken || !expectedAud) return null;
  const parts = String(idToken).split(".");
  if (parts.length !== 3) return null;
  const header = b64urlJson(parts[0]);
  const payload = b64urlJson(parts[1]);
  if (!header || !payload) return null;
  if (header.alg !== "RS256" || !header.kid) return null;
  if (payload.aud !== expectedAud) return null;
  if (!payload.exp || payload.exp * 1000 < Date.now() - 30_000) return null;
  if (typeof payload.iss !== "string" || !/^https:\/\/login\.microsoftonline\.com\/[^/]+\/v2\.0$/i.test(payload.iss)) {
    return null;
  }
  const cleanTenant = String(expectedTenant || "common").trim().toLowerCase();
  if (cleanTenant && !["common", "organizations", "consumers"].includes(cleanTenant)) {
    const tokenTid = String(payload.tid || "").trim().toLowerCase();
    const issMatch = payload.iss.match(/^https:\/\/login\.microsoftonline\.com\/([^/]+)\/v2\.0$/i);
    const issTid = issMatch ? issMatch[1].toLowerCase() : "";
    if (issTid !== cleanTenant || (tokenTid && tokenTid !== cleanTenant)) {
      return null;
    }
  }
  try {
    let keys = await loadMicrosoftJwks(false);
    let key = keys.find((k) => k.kid === header.kid);
    if (!key) {
      keys = await loadMicrosoftJwks(true);
      key = keys.find((k) => k.kid === header.kid);
    }
    if (!key) return null;
    const pub = crypto.createPublicKey({ key, format: "jwk" });
    const v = crypto.createVerify("RSA-SHA256");
    v.update(`${parts[0]}.${parts[1]}`);
    const sig = Buffer.from(parts[2].replace(/-/g, "+").replace(/_/g, "/"), "base64");
    if (!v.verify(pub, sig)) return null;
    const email = String(payload.email || payload.preferred_username || payload.upn || "").trim();
    const displayName = String(payload.name || "").trim();
    return { email, displayName, sub: String(payload.oid || payload.sub || "") };
  } catch {
    return null;
  }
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
    if (!prev || (!prev.password_hash && !prev.consent_terms_at)) {
      // Legacy passwordless row: never issue a session without a password.
      return sendError(req, res, 404, "not-registered");
    }
    if (!prev.password_hash) {
      return sendError(req, res, 401, "oauth-only");
    }
    if (!password || !histDb.verifyPassword(password, prev.password_hash)) {
      return sendError(req, res, 401, "wrong-password");
    }
  } else {
    // Register mode
    const requiredInvite = getRequiredInviteCode();
    if (requiredInvite && !verifyInviteCode(p.inviteCode, requiredInvite)) {
      return sendError(req, res, 403, "invalid-invite-code");
    }
    if (!password || password.length < 6) {
      return sendError(req, res, 400, "password-too-short");
    }
    if (prev) {
      // Never allow unauthenticated registration to overwrite an existing (including OAuth/passwordless) account
      return sendError(req, res, 409, "already-registered");
    }
    if (!p.consentTerms) {
      return sendError(req, res, 400, "terms-required");
    }
  }

  const userId = prev ? prev.id : (histDb.upsertUser({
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
    user: {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      country: user.country_code,
      uiLang: user.ui_lang,
      hasPassword: Boolean(user.password_hash),
    },
  });
}

/** POST /api/auth/password — authenticated password change with session rotation. */
async function handlePasswordChange(req, res) {
  if (!requireAppKey(req, res, APP_KEY)) return;
  if (checkAuthLimit(req, res)) return;
  if (!histDb || !histDb.ok()) {
    return sendError(req, res, 503, "history db disabled");
  }
  const auth = histAuth ? await histAuth.getAuth(req).catch(() => null) : null;
  if (!auth || !auth.uid) {
    return sendError(req, res, 401, "login required");
  }

  const p = await readJsonBody(req);
  if (p.__tooLarge || p.__invalid) {
    return sendError(req, res, p.__tooLarge ? 413 : 400, p.__tooLarge ? "payload too large" : "invalid body");
  }

  const currentPassword = String(p.currentPassword || "").trim();
  const newPassword = String(p.newPassword || "").trim();
  if (!newPassword || newPassword.length < 6) {
    return sendError(req, res, 400, "password-too-short");
  }
  if (newPassword.length > 100) {
    return sendError(req, res, 400, "password-too-long");
  }

  const user = histDb.getUserById ? histDb.getUserById(auth.uid) : null;
  if (!user) {
    return sendError(req, res, 404, "not-registered");
  }

  if (user.password_hash) {
    if (!currentPassword || !histDb.verifyPassword(currentPassword, user.password_hash)) {
      return sendError(req, res, 401, "wrong-password");
    }
    if (currentPassword === newPassword) {
      return sendError(req, res, 400, "same-password");
    }
  }

  const token = histDb.updateUserPassword ? histDb.updateUserPassword(user.id, newPassword) : null;
  if (!token) {
    return sendError(req, res, 500, "password update failed");
  }
  // Force existing SSE streams to re-authenticate with the rotated session token
  pushService.disconnectUserSse(user.id);

  return sendJson(req, res, 200, { ok: true, token });
}

/** POST /api/auth/microsoft — Microsoft / Outlook OAuth 2.0 (PKCE) login & invite-gated registration. */
async function handleMicrosoftAuth(req, res) {
  if (!requireAppKey(req, res, APP_KEY)) return;
  if (checkAuthLimit(req, res)) return;
  if (!histDb || !histDb.ok()) {
    return sendError(req, res, 503, "history db disabled");
  }

  const { clientId, clientSecret, tenant } = getMicrosoftConfig();
  if (!clientId) {
    return sendError(req, res, 503, "microsoft-not-configured");
  }

  const p = await readJsonBody(req);
  if (p.__tooLarge || p.__invalid) {
    return sendError(req, res, p.__tooLarge ? 413 : 400, p.__tooLarge ? "payload too large" : "invalid body");
  }

  const code = String(p.code || "").trim();
  const codeVerifier = String(p.codeVerifier || "").trim();
  const redirectUri = String(p.redirectUri || "").trim();
  if (!code || !codeVerifier || !isMicrosoftRedirectAllowed(redirectUri)) {
    return sendError(req, res, 400, "invalid-oauth-request");
  }

  let tokenPayload = null;
  try {
    if (msTestHooks.exchangeCode) {
      tokenPayload = await msTestHooks.exchangeCode({ code, codeVerifier, redirectUri, clientId, clientSecret, tenant });
    } else {
      const form = new URLSearchParams({
        client_id: clientId,
        grant_type: "authorization_code",
        code,
        redirect_uri: redirectUri,
        code_verifier: codeVerifier,
        scope: "openid profile email",
      });
      const headers = { "Content-Type": "application/x-www-form-urlencoded" };
      if (clientSecret) {
        form.set("client_secret", clientSecret);
      } else {
        headers.Origin = new URL(redirectUri).origin;
      }
      const tokenRes = await fetch(
        `https://login.microsoftonline.com/${encodeURIComponent(tenant)}/oauth2/v2.0/token`,
        {
          method: "POST",
          headers,
          body: form.toString(),
          signal: AbortSignal.timeout(10_000),
        }
      );
      if (!tokenRes.ok) {
        return sendError(req, res, 401, "microsoft-exchange-failed");
      }
      tokenPayload = await tokenRes.json();
    }
  } catch {
    return sendError(req, res, 502, "microsoft-unreachable");
  }

  const verified = await verifyMicrosoftIdToken(tokenPayload && tokenPayload.id_token, clientId, tenant);
  const email = verified ? histDb.normalizeEmail(verified.email) : "";
  if (!verified || !email) {
    return sendError(req, res, 401, "microsoft-token-invalid");
  }

  const prev = histDb.getUserByEmail(email);
  if (!prev) {
    if (p.loginOnly) {
      return sendError(req, res, 404, "not-registered");
    }
    const requiredInvite = getRequiredInviteCode();
    if (requiredInvite && !verifyInviteCode(p.inviteCode, requiredInvite)) {
      return sendError(req, res, 403, "invalid-invite-code");
    }
    if (!p.consentTerms) {
      return sendError(req, res, 400, "terms-required");
    }
  }

  const resolvedName = String(p.displayName || verified.displayName || "").trim().slice(0, 80);
  const userId = prev
    ? (resolvedName && !prev.display_name
        ? (histDb.upsertUser({ id: prev.id, email, displayName: resolvedName }) || prev).id
        : prev.id)
    : (histDb.upsertUser({
        email,
        displayName: resolvedName,
        country: String(p.country || req.headers["cf-ipcountry"] || "").slice(0, 4),
        uiLang: String(p.uiLang || req.headers["x-ui-lang"] || "").slice(0, 8),
        consentTerms: true,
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
    user: {
      id: user.id,
      email: user.email,
      displayName: user.display_name,
      country: user.country_code,
      uiLang: user.ui_lang,
      hasPassword: Boolean(user.password_hash),
    },
  });
}

async function handleAuthLogout(req, res) {
  if (!requireAppKey(req, res, APP_KEY)) return;
  const h = req.headers || {};
  const bearer = typeof h.authorization === "string" && h.authorization.startsWith("Bearer ")
    ? h.authorization.slice(7).trim() : "";
  if (bearer && histDb && histDb.ok()) {
    const user = histDb.getUserByToken ? histDb.getUserByToken(bearer) : null;
    if (histDb.revokeSession) histDb.revokeSession(bearer);
    if (user && user.id) pushService.disconnectUserSse(user.id);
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
  pushService.removeAllUserPushChannels(auth.uid);
  const ok = histDb.deleteUserAccount ? histDb.deleteUserAccount(auth.uid) : false;
  return ok ? sendJson(req, res, 200, { ok: true }) : sendError(req, res, 404, "not found");
}

module.exports = {
  handleAuthSync,
  handlePasswordChange,
  handleMicrosoftAuth,
  handleAuthLogout,
  handleAccountDelete,
  verifyMicrosoftIdToken,
  firebaseMode,
  _msTestHooks: msTestHooks,
};
