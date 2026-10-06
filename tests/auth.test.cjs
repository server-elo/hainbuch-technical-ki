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

  test("register issues a session token", async () => {
    const r = await call("POST", "/api/auth/sync", {
      body: { email: "victim@example.com", password: "secret123", consentTerms: true },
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
      body: { email: "attacker@example.com", password: "secret123", consentTerms: true },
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
});
