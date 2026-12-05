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
});
