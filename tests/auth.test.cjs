// Regression tests: identity must come from a verified session token only.
// A claimed email (x-user-email header) must never grant access to history.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert");
const os = require("os");
const path = require("path");
const fs = require("fs");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hb-auth-"));
process.env.APP_DB_PATH = path.join(tmp, "test.db");
process.env.APP_KEY = "test-key";
process.env.TRUST_LOOPBACK = "0";
process.env.REGISTER_INVITE_CODE = "TEST-PIN-75V";

const { createServer } = require("../server/app.cjs");

let server;
let base;
const H = { "Content-Type": "application/json", "x-app-key": "test-key" };

async function call(method, url, { headers = {}, body } = {}) {
  const r = await fetch(base + url, { method, headers: { ...H, ...headers }, body: body ? JSON.stringify(body) : undefined });
  let json = null;
  try { json = await r.json(); } catch { /* empty */ }
  return { status: r.status, json };
}

describe("Auth & history ownership", () => {
  before(async () => {
    server = createServer();
    await new Promise((res) => server.listen(0, "127.0.0.1", res));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => {
    server.close();
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  let victimToken;
  let victimConvId;

  test("register rejects missing or wrong invite code (403) and succeeds with valid code", async () => {
    const noCode = await call("POST", "/api/auth/sync", {
      body: { email: "blocked@example.com", password: "secret123", consentTerms: true },
    });
    assert.strictEqual(noCode.status, 403);
    assert.strictEqual(noCode.json.error, "invalid-invite-code");

    const badCode = await call("POST", "/api/auth/sync", {
      body: { email: "blocked@example.com", password: "secret123", consentTerms: true, inviteCode: "WRONG123" },
    });
    assert.strictEqual(badCode.status, 403);
    assert.strictEqual(badCode.json.error, "invalid-invite-code");

    const r = await call("POST", "/api/auth/sync", {
      body: { email: "victim@example.com", password: "secret123", consentTerms: true, inviteCode: "test-pin-75v" },
    });
    assert.strictEqual(r.status, 200);
    assert.ok(r.json.token);
    victimToken = r.json.token;
  });

  test("token holder can create and list conversations", async () => {
    const c = await call("POST", "/api/history", { headers: { Authorization: `Bearer ${victimToken}` }, body: { title: "Geheim" } });
    assert.strictEqual(c.status, 200);
    victimConvId = c.json.conversation.id;
    const l = await call("GET", "/api/history", { headers: { Authorization: `Bearer ${victimToken}` } });
    assert.strictEqual(l.status, 200);
    assert.strictEqual(l.json.conversations.length, 1);
  });

  test("x-user-email header alone grants NO access", async () => {
    const h = { "x-user-email": "victim@example.com" };
    assert.strictEqual((await call("GET", "/api/history", { headers: h })).status, 401);
    assert.strictEqual((await call("GET", `/api/history/${victimConvId}`, { headers: h })).status, 401);
    assert.strictEqual((await call("DELETE", `/api/history/${victimConvId}`, { headers: h })).status, 401);
  });

  test("forged / unknown bearer token is rejected", async () => {
    const r = await call("GET", "/api/history", { headers: { Authorization: "Bearer deadbeef" } });
    assert.strictEqual(r.status, 401);
  });

  test("another user cannot read the victim's conversation", async () => {
    const reg = await call("POST", "/api/auth/sync", {
      body: { email: "attacker@example.com", password: "secret123", consentTerms: true, inviteCode: "TEST-PIN-75V" },
    });
    const r = await call("GET", `/api/history/${victimConvId}`, { headers: { Authorization: `Bearer ${reg.json.token}` } });
    assert.strictEqual(r.status, 404);
  });

  test("login requires the correct password", async () => {
    const bad = await call("POST", "/api/auth/sync", { body: { email: "victim@example.com", loginOnly: true } });
    assert.strictEqual(bad.status, 401);
    const good = await call("POST", "/api/auth/sync", { body: { email: "victim@example.com", password: "secret123", loginOnly: true } });
    assert.strictEqual(good.status, 200);
  });

  test("login attempts are rate limited per IP", async () => {
    let last = 0;
    for (let i = 0; i < 25; i++) {
      last = (await call("POST", "/api/auth/sync", {
        headers: { "cf-connecting-ip": "203.0.113.9" },
        body: { email: "victim@example.com", password: "wrong-" + i, loginOnly: true },
      })).status;
    }
    assert.strictEqual(last, 429);
  });

  test("logout revokes the session token server-side", async () => {
    const reg = await call("POST", "/api/auth/sync", {
      headers: { "cf-connecting-ip": "203.0.113.10" },
      body: { email: "logout-user@example.com", password: "secret123", consentTerms: true, inviteCode: "TEST-PIN-75V" },
    });
    assert.strictEqual(reg.status, 200);
    const tok = reg.json.token;
    assert.strictEqual((await call("GET", "/api/history", { headers: { Authorization: `Bearer ${tok}` } })).status, 200);
    const out = await call("POST", "/api/auth/logout", { headers: { Authorization: `Bearer ${tok}` } });
    assert.strictEqual(out.status, 200);
    assert.strictEqual((await call("GET", "/api/history", { headers: { Authorization: `Bearer ${tok}` } })).status, 401);
  });

  test("DELETE /api/auth/account permanently removes user, session, and conversations (DSGVO)", async () => {
    const reg = await call("POST", "/api/auth/sync", {
      headers: { "cf-connecting-ip": "203.0.113.11" },
      body: { email: "gdpr-delete@example.com", password: "secret123", consentTerms: true, inviteCode: "TEST-PIN-75V" },
    });
    assert.strictEqual(reg.status, 200);
    const tok = reg.json.token;
    await call("POST", "/api/history", { headers: { Authorization: `Bearer ${tok}` }, body: { title: "Privat" } });
    const del = await call("DELETE", "/api/auth/account", { headers: { Authorization: `Bearer ${tok}` } });
    assert.strictEqual(del.status, 200);
    assert.strictEqual((await call("GET", "/api/history", { headers: { Authorization: `Bearer ${tok}` } })).status, 401);
    const loginAgain = await call("POST", "/api/auth/sync", {
      headers: { "cf-connecting-ip": "203.0.113.11" },
      body: { email: "gdpr-delete@example.com", password: "secret123", loginOnly: true },
    });
    assert.strictEqual(loginAgain.status, 404);
  });

  test("per-IP daily rate quota isolates abusive IP without blocking other visitors", () => {
    const db = require("../lib/db.cjs");
    assert.ok(db.ok());
    for (let i = 0; i < 3; i++) {
      const q = db.consumeRateQuota({ ipBucket: "ip:bad-actor", ipLimit: 3, globalLimit: 100 });
      assert.strictEqual(q.allowed, true);
    }
    const blocked = db.consumeRateQuota({ ipBucket: "ip:bad-actor", ipLimit: 3, globalLimit: 100 });
    assert.strictEqual(blocked.allowed, false);
    assert.strictEqual(blocked.scope, "ip");
    const otherUser = db.consumeRateQuota({ ipBucket: "ip:good-visitor", ipLimit: 3, globalLimit: 100 });
    assert.strictEqual(otherUser.allowed, true);
  });

  test("POST /api/auth/password verifies current password, updates hash, and rotates sessions", async () => {
    const ip = { "cf-connecting-ip": "203.0.113.12" };
    const reg = await call("POST", "/api/auth/sync", {
      headers: ip,
      body: { email: "pwd-change@example.com", password: "oldPassword1", consentTerms: true, inviteCode: "TEST-PIN-75V" },
    });
    assert.strictEqual(reg.status, 200);
    const oldToken = reg.json.token;

    // Unauthenticated rejected
    const noAuth = await call("POST", "/api/auth/password", {
      headers: ip,
      body: { currentPassword: "oldPassword1", newPassword: "newPassword2" },
    });
    assert.strictEqual(noAuth.status, 401);

    // Wrong current password rejected
    const wrongCur = await call("POST", "/api/auth/password", {
      headers: { ...ip, Authorization: `Bearer ${oldToken}` },
      body: { currentPassword: "wrongPassword", newPassword: "newPassword2" },
    });
    assert.strictEqual(wrongCur.status, 401);
    assert.strictEqual(wrongCur.json.error, "wrong-password");

    // Same password rejected
    const samePwd = await call("POST", "/api/auth/password", {
      headers: { ...ip, Authorization: `Bearer ${oldToken}` },
      body: { currentPassword: "oldPassword1", newPassword: "oldPassword1" },
    });
    assert.strictEqual(samePwd.status, 400);
    assert.strictEqual(samePwd.json.error, "same-password");

    // Valid change succeeds and rotates session token
    const ok = await call("POST", "/api/auth/password", {
      headers: { ...ip, Authorization: `Bearer ${oldToken}` },
      body: { currentPassword: "oldPassword1", newPassword: "newPassword2" },
    });
    assert.strictEqual(ok.status, 200);
    assert.ok(ok.json.token && ok.json.token !== oldToken);

    // Old token is revoked; new token works
    assert.strictEqual((await call("GET", "/api/history", { headers: { Authorization: `Bearer ${oldToken}` } })).status, 401);
    assert.strictEqual((await call("GET", "/api/history", { headers: { Authorization: `Bearer ${ok.json.token}` } })).status, 200);

    // Login with old password fails, new password succeeds
    const loginOld = await call("POST", "/api/auth/sync", {
      headers: ip,
      body: { email: "pwd-change@example.com", password: "oldPassword1", loginOnly: true },
    });
    assert.strictEqual(loginOld.status, 401);
    const loginNew = await call("POST", "/api/auth/sync", {
      headers: ip,
      body: { email: "pwd-change@example.com", password: "newPassword2", loginOnly: true },
    });
    assert.strictEqual(loginNew.status, 200);
  });

  test("POST /api/auth/microsoft verifies RS256 id_token via JWKS and enforces invite code on registration", async () => {
    const crypto = require("crypto");
    const authRoute = require("../server/routes/authRoute.cjs");
    const ip = { "cf-connecting-ip": "203.0.113.13" };

    // Unconfigured returns 503
    delete process.env.MICROSOFT_CLIENT_ID;
    const uncfg = await call("POST", "/api/auth/microsoft", {
      headers: ip,
      body: { code: "c", codeVerifier: "v", redirectUri: "http://127.0.0.1/auth/microsoft/callback" },
    });
    assert.strictEqual(uncfg.status, 503);
    assert.strictEqual(uncfg.json.error, "microsoft-not-configured");

    // Generate ephemeral RS256 keypair to simulate Microsoft JWKS signing
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "ms-test-kid", use: "sig", alg: "RS256" };
    const signJwt = (payload, aud = "ms-client-123") => {
      const h = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "ms-test-kid" })).toString("base64url");
      const p = Buffer.from(JSON.stringify({
        aud,
        iss: "https://login.microsoftonline.com/9188040d-6c67-4c5b-b112-36a304b66dad/v2.0",
        exp: Math.floor(Date.now() / 1000) + 300,
        sub: "ms-sub-1",
        ...payload,
      })).toString("base64url");
      const sig = crypto.createSign("RSA-SHA256").update(`${h}.${p}`).sign(privateKey, "base64url");
      return `${h}.${p}.${sig}`;
    };

    process.env.MICROSOFT_CLIENT_ID = "ms-client-123";
    authRoute._msTestHooks.fetchJwks = async () => [jwk];
    let nextTokenPayload = null;
    authRoute._msTestHooks.exchangeCode = async () => nextTokenPayload;

    try {
      // Wrong audience rejected (401)
      nextTokenPayload = { id_token: signJwt({ email: "outlook@hainbuch.de", name: "Max Sales" }, "wrong-aud") };
      const badAud = await call("POST", "/api/auth/microsoft", {
        headers: ip,
        body: { code: "abc", codeVerifier: "ver123", redirectUri: "http://127.0.0.1/auth/microsoft/callback", loginOnly: true },
      });
      assert.strictEqual(badAud.status, 401);

      // Valid token for unregistered user in loginOnly mode returns 404
      nextTokenPayload = { id_token: signJwt({ email: "outlook@hainbuch.de", name: "Max Sales" }) };
      const notReg = await call("POST", "/api/auth/microsoft", {
        headers: ip,
        body: { code: "abc", codeVerifier: "ver123", redirectUri: "http://127.0.0.1/auth/microsoft/callback", loginOnly: true },
      });
      assert.strictEqual(notReg.status, 404);
      assert.strictEqual(notReg.json.error, "not-registered");

      // Register without invite code rejected (403)
      const noPin = await call("POST", "/api/auth/microsoft", {
        headers: ip,
        body: { code: "abc", codeVerifier: "ver123", redirectUri: "http://127.0.0.1/auth/microsoft/callback", consentTerms: true },
      });
      assert.strictEqual(noPin.status, 403);
      assert.strictEqual(noPin.json.error, "invalid-invite-code");

      // Register with valid invite code succeeds (200)
      const regOk = await call("POST", "/api/auth/microsoft", {
        headers: ip,
        body: {
          code: "abc",
          codeVerifier: "ver123",
          redirectUri: "http://127.0.0.1/auth/microsoft/callback",
          consentTerms: true,
          inviteCode: "test-pin-75v",
        },
      });
      assert.strictEqual(regOk.status, 200);
      assert.ok(regOk.json.token);
      assert.strictEqual(regOk.json.user.email, "outlook@hainbuch.de");
      assert.strictEqual(regOk.json.user.displayName, "Max Sales");

      // Subsequent loginOnly works WITHOUT invite code
      const loginOk = await call("POST", "/api/auth/microsoft", {
        headers: ip,
        body: { code: "abc", codeVerifier: "ver123", redirectUri: "http://127.0.0.1/auth/microsoft/callback", loginOnly: true },
      });
      assert.strictEqual(loginOk.status, 200);
      assert.ok(loginOk.json.token);

      // Existing email/password user can also sign in seamlessly via Microsoft without invite code
      nextTokenPayload = { id_token: signJwt({ email: "victim@example.com", name: "Victim Linked" }) };
      const linked = await call("POST", "/api/auth/microsoft", {
        headers: ip,
        body: { code: "abc", codeVerifier: "ver123", redirectUri: "http://127.0.0.1/auth/microsoft/callback", loginOnly: true },
      });
      assert.strictEqual(linked.status, 200);
      assert.strictEqual(linked.json.user.email, "victim@example.com");
    } finally {
      authRoute._msTestHooks.fetchJwks = null;
      authRoute._msTestHooks.exchangeCode = null;
      delete process.env.MICROSOFT_CLIENT_ID;
    }
  });
});
