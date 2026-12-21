// Regression tests for v2.1.1 deep security, DB, push/SSE, voice, and frontend hardening fixes.
const { test, describe, before, after } = require("node:test");
const assert = require("node:assert");
const os = require("os");
const path = require("path");
const fs = require("fs");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hb-harden-"));
process.env.APP_DB_PATH = path.join(tmp, "harden.db");
process.env.APP_KEY = "harden-app-key";
process.env.ADMIN_KEY = "harden-admin-secret";
process.env.TRUST_LOOPBACK = "1";
process.env.REGISTER_INVITE_CODE = "";
process.env.GEMINI_API_KEY = "test-voice-key-123";

const { createServer, isOriginAllowed, isMutationOriginAllowed } = require("../server/app.cjs");
const db = require("../lib/db.cjs");
const chatJobs = require("../server/services/chatJobService.cjs");
const pushService = require("../server/services/pushService.cjs");
const responseCache = require("../server/services/responseCacheService.cjs");
const { clientIp, isLoopback } = require("../server/middleware/rateLimiter.cjs");

let server;
let base;
const H = { "Content-Type": "application/json", "x-app-key": "harden-app-key" };

async function call(method, url, { headers = {}, body } = {}) {
  const r = await fetch(base + url, {
    method,
    headers: { ...H, ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await r.json(); } catch {}
  return { status: r.status, json, headers: r.headers };
}

describe("v2.1.1 Security, Reliability & Push Hardening", () => {
  before(async () => {
    server = createServer();
    await new Promise((res) => server.listen(0, "127.0.0.1", res));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  after(() => {
    pushService.closeAllSseClients();
    server.close();
    try { db.close(); } catch {}
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  test("1. /hero-img/ blocks JSON/TXT/directory downloads and serves valid images", async () => {
    for (const p of [
      "/hero-img/pdfs_full.json",
      "/hero-img/shop_accessories.json",
      "/hero-img/products_de.json",
      "/hero-img/MISSING-FROM-PDF.txt",
      "/hero-img/shop",
    ]) {
      const r = await fetch(base + p);
      assert.strictEqual(r.status, 404, `Expected 404 for ${p}, got ${r.status}`);
    }
    const okImg = await fetch(base + "/hero-img/hero_48.jpg");
    assert.strictEqual(okImg.status, 200);
    assert.strictEqual(okImg.headers.get("content-type"), "image/jpeg");
  });

  test("2. /api/auth/sync prevents account takeover of existing passwordless/OAuth accounts (409)", async () => {
    // Create a passwordless OAuth-like user row directly
    const existing = db.upsertUser({
      email: "oauth-vip@hainbuch.de",
      displayName: "VIP OAuth",
      consentTerms: true,
      consentMarketing: true,
    });
    assert.ok(existing && existing.id && !existing.password_hash);

    const takeover = await call("POST", "/api/auth/sync", {
      body: {
        email: "oauth-vip@hainbuch.de",
        password: "attackerPassword123",
        consentTerms: true,
      },
    });
    assert.strictEqual(takeover.status, 409);
    assert.strictEqual(takeover.json.error, "already-registered");

    const afterRow = db.getUserByEmail("oauth-vip@hainbuch.de");
    assert.strictEqual(afterRow.password_hash, "", "Password hash must remain untouched");
  });

  test("3. Loopback & proxy header hardening blocks forged internal-sse & admin access", async () => {
    // Public APP_KEY must NOT work on /api/push/internal-sse
    const withAppKey = await call("POST", "/api/push/internal-sse", {
      headers: { "x-internal-key": "harden-app-key" },
      body: { userId: "u1", title: "Forged", body: "Nope" },
    });
    assert.strictEqual(withAppKey.status, 403);

    // Proxied request (with x-forwarded-for) must be rejected even with ADMIN_KEY
    const proxied = await call("POST", "/api/push/internal-sse", {
      headers: {
        "x-internal-key": "harden-admin-secret",
        "x-forwarded-for": "198.51.100.42",
        origin: "https://hainbuchki.web.app",
      },
      body: { userId: "u1", title: "Proxied", body: "Nope" },
    });
    assert.strictEqual(proxied.status, 403);

    // Genuine loopback with dedicated ADMIN_KEY succeeds
    const valid = await call("POST", "/api/push/internal-sse", {
      headers: { "x-internal-key": "harden-admin-secret" },
      body: { userId: "u1", title: "Legit", body: "Hello" },
    });
    assert.strictEqual(valid.status, 200);
    assert.strictEqual(valid.json.ok, true);
  });

  test("4. Rate limiter reads rightmost XFF hop and disables loopback bypass behind proxies", () => {
    const proxiedReq = {
      socket: { remoteAddress: "127.0.0.1" },
      headers: {
        "cf-connecting-ip": "1.1.1.1",
        "x-forwarded-for": "2.2.2.2, 198.51.100.77",
      },
    };
    assert.strictEqual(isLoopback(proxiedReq), false, "Proxied request must not count as loopback");
    assert.strictEqual(clientIp(proxiedReq), "198.51.100.77", "Must pick rightmost trusted hop");

    const localReq = { socket: { remoteAddress: "127.0.0.1" }, headers: {} };
    assert.strictEqual(isLoopback(localReq), true);
  });

  test("5. SQLite hardening: consent_marketing preserved, empty user_id IDOR blocked, parameterized backup", () => {
    const u = db.upsertUser({
      email: "marketing-keep@example.com",
      password: "secret123",
      consentTerms: true,
      consentMarketing: true,
    });
    assert.strictEqual(u.consent_marketing, 1);

    // Updating displayName without consentMarketing must preserve opt-in
    const updated = db.upsertUser({ id: u.id, email: u.email, displayName: "Updated Name" });
    assert.strictEqual(updated.consent_marketing, 1);

    // Conversation with empty user_id cannot be accessed/deleted by any user
    const orphanConv = db.createConversation({ userId: "", title: "Orphan" });
    assert.strictEqual(db.getConversation(orphanConv.id, u.id), null);
    assert.strictEqual(db.renameConversation(orphanConv.id, u.id, "Hijacked"), false);
    assert.strictEqual(db.deleteConversation(orphanConv.id, u.id), false);

    // Parameterized VACUUM INTO backup works even with quotes/spaces in path
    const bkpPath = path.join(tmp, "backup's copy.db");
    const res = db.backupTo(bkpPath);
    assert.strictEqual(res.ok, true);
    assert.strictEqual(res.check, "ok");
  });

  test("6. Cross-user chat jobs are strictly isolated and cancelled jobs stay cancelled", () => {
    const aborterA = new AbortController();
    const jobA = chatJobs.createJob({ requestId: "shared-id-1234", userId: "user-A", questionText: "A", aborter: aborterA });
    const aborterB = new AbortController();
    const jobB = chatJobs.createJob({ requestId: "shared-id-1234", userId: "user-B", questionText: "B", aborter: aborterB });

    chatJobs.appendJobDelta(jobA.key, "Secret A");
    chatJobs.appendJobDelta(jobB.key, "Secret B");

    assert.strictEqual(chatJobs.getJobSnapshot("shared-id-1234", "user-A").partialText, "Secret A");
    assert.strictEqual(chatJobs.getJobSnapshot("shared-id-1234", "user-B").partialText, "Secret B");
    assert.strictEqual(chatJobs.getJobSnapshot("shared-id-1234", "user-C"), null);

    // Cancel A -> completeJob/failJob must remain no-ops
    assert.strictEqual(chatJobs.cancelJob("shared-id-1234", "user-A"), true);
    assert.strictEqual(aborterA.signal.aborted, true);
    chatJobs.completeJob(jobA.key, { message: "Should not overwrite" });
    assert.strictEqual(chatJobs.getJobSnapshot("shared-id-1234", "user-A").status, "cancelled");
    assert.strictEqual(chatJobs.getJobSnapshot("shared-id-1234", "user-A").result, null);
  });

  test("7. Malformed percent-encoding in /api/chat/job returns clean HTTP 400", async () => {
    const reg = await call("POST", "/api/auth/sync", {
      body: { email: "uri-test@example.com", password: "secret123", consentTerms: true },
    });
    assert.strictEqual(reg.status, 200);
    const bad = await call("GET", "/api/chat/job/%E0%A4%A", {
      headers: { Authorization: `Bearer ${reg.json.token}` },
    });
    assert.strictEqual(bad.status, 400);
  });

  test("8. CORS blocks wildcard tunnel origins and blocks proxied origin-less mutations", () => {
    assert.strictEqual(isOriginAllowed("https://evil-tunnel.trycloudflare.com"), false);
    assert.strictEqual(isOriginAllowed("https://attacker.ts.net"), false);
    assert.strictEqual(isOriginAllowed("https://hainbuchki.web.app"), true);
    assert.strictEqual(isOriginAllowed("https://34-141-114-133.sslip.io"), true);
    assert.strictEqual(isOriginAllowed("tauri://localhost"), true);
    assert.strictEqual(isOriginAllowed("https://localhost"), true);

    assert.strictEqual(
      isMutationOriginAllowed({ headers: { "x-forwarded-for": "198.51.100.10" } }),
      false
    );
    assert.strictEqual(
      isMutationOriginAllowed({ headers: { "x-forwarded-for": "198.51.100.10", origin: "https://hainbuchki.web.app" } }),
      true
    );
  });

  test("9. Desktop SSE push stream authenticates, receives notifications, and closes on logout/delete", async () => {
    const reg = await call("POST", "/api/auth/sync", {
      body: { email: "sse-desktop@example.com", password: "secret123", consentTerms: true },
    });
    assert.strictEqual(reg.status, 200);
    const token = reg.json.token;
    const uid = reg.json.user.id;

    // Missing Bearer -> 401
    const unauth = await fetch(base + "/api/push/stream", { headers: { "x-app-key": "harden-app-key" } });
    assert.strictEqual(unauth.status, 401);

    // Valid Bearer + x-app-key -> 200 SSE stream
    const ac = new AbortController();
    const sseResp = await fetch(base + "/api/push/stream", {
      headers: {
        "x-app-key": "harden-app-key",
        Authorization: `Bearer ${token}`,
        Accept: "text/event-stream",
      },
      signal: ac.signal,
    });
    assert.strictEqual(sseResp.status, 200);
    const reader = sseResp.body.getReader();
    const decoder = new TextDecoder();

    // Read initial connected event
    const first = await reader.read();
    assert.ok(decoder.decode(first.value).includes("event: connected"));

    // Emit notification -> client receives it in real time
    const sent = await pushService.notifyUser(uid, { title: "Test Title", body: "Test Body" });
    assert.ok(sent >= 1);
    const second = await reader.read();
    const txt = decoder.decode(second.value);
    assert.ok(txt.includes("event: notification") && txt.includes("Test Title"));

    // Global channel stats reflect live SSE client
    assert.ok(pushService.getGlobalChannelStats().desktopSse >= 1);

    // Logout closes the SSE stream cleanly on server
    const out = await call("POST", "/api/auth/logout", { headers: { Authorization: `Bearer ${token}` } });
    assert.strictEqual(out.status, 200);
    const closedChunk = await reader.read();
    assert.strictEqual(closedChunk.done, true);
    ac.abort();
  });

  test("10. Response cache isolates custom machines with same ID but different spindle specs", () => {
    responseCache.clearCache();
    responseCache.setCachedResponse(
      {
        questionText: "Spannmittel fuer C45 Rundteil 50mm",
        uiLang: "de",
        machineId: "custom-1",
        machineFingerprint: "custom-1|CNC A|A2-6|M60|",
        modelId: "gemini-4-helium",
        intent: "engineering",
      },
      { message: "Empfehlung fuer A2-6 Spindel mit TOPlus 65." }
    );
    const hitSame = responseCache.getCachedResponse({
      questionText: "Spannmittel fuer C45 Rundteil 50mm",
      uiLang: "de",
      machineId: "custom-1",
      machineFingerprint: "custom-1|CNC A|A2-6|M60|",
      modelId: "gemini-4-helium",
      intent: "engineering",
    });
    assert.ok(hitSame && hitSame.message.includes("A2-6"));

    const hitDifferentSpindle = responseCache.getCachedResponse({
      questionText: "Spannmittel fuer C45 Rundteil 50mm",
      uiLang: "de",
      machineId: "custom-1",
      machineFingerprint: "custom-1|CNC B|A2-8|M80|",
      modelId: "gemini-4-helium",
      intent: "engineering",
    });
    assert.strictEqual(hitDifferentSpindle, null, "Different custom machine specs must never collide in cache");
  });

  test("11. Static audit of critical frontend & Android push invariants", () => {
    const root = path.resolve(__dirname, "..");
    const notifSrc = fs.readFileSync(path.join(root, "src/lib/notifications.ts"), "utf8");
    assert.ok(notifSrc.includes("apiHeaders({ Accept: 'text/event-stream' })"), "Desktop SSE must send apiHeaders()");
    assert.ok(notifSrc.includes("fred-replies-v2"), "Android push channel must be bumped to fred-replies-v2");
    assert.ok(!notifSrc.includes("sound: 'default'"), "Capacitor createChannel must NOT pass sound: 'default'");
    assert.ok(notifSrc.includes("export async function unregisterPushOnLogout"), "Logout push unregister must exist");

    const gradleSrc = fs.readFileSync(path.join(root, "android/app/build.gradle"), "utf8");
    assert.ok(gradleSrc.includes("targetSdkVersion rootProject.ext.targetSdkVersion"), "build.gradle must pin targetSdkVersion");

    const manifestSrc = fs.readFileSync(path.join(root, "android/app/src/main/AndroidManifest.xml"), "utf8");
    assert.ok(manifestSrc.includes('android:allowBackup="false"'));
    assert.ok(manifestSrc.includes('android:windowSoftInputMode="adjustResize"'));
    assert.ok(manifestSrc.includes('android:value="fred-replies-v2"'));
    assert.ok(manifestSrc.includes('@drawable/ic_stat_hainbuch'));

    const msgSrc = fs.readFileSync(path.join(root, "src/components/chat/MessageText.tsx"), "utf8");
    assert.ok(msgSrc.includes("/^(?:\\*\\*)?(?:Quellen|📚)/i"), "ROI regex must be grouped to prevent infinite loop");
  });
});
