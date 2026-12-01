const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("http");
const zlib = require("zlib");

// Isolate test SQLite DB from production data/app.db
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hb-storage-test-"));
process.env.APP_DB_PATH = path.join(tmpDir, "storage-test.db");
process.env.APP_KEY = "test-storage-key";
process.env.ADMIN_KEY = "test-admin-key";

delete require.cache[require.resolve("../lib/db.cjs")];
delete require.cache[require.resolve("../server/config.cjs")];
delete require.cache[require.resolve("../server/app.cjs")];

const db = require("../lib/db.cjs");
const { createServer } = require("../server/app.cjs");
const { hardenStoragePermissions, getStorageHealth } = require("../server/services/storageHealthService.cjs");

let server;
let baseUrl;

function request(urlPath, { method = "GET", headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(urlPath, baseUrl);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port,
        path: u.pathname + u.search,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          let json = null;
          try { json = JSON.parse(buf.toString("utf8")); } catch {}
          resolve({ status: res.statusCode, headers: res.headers, body: buf, json });
        });
      }
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

describe("Storage Layer (Media Caching, PNG Optimization, Custom Machines Sync, Permissions & Health)", () => {
  before(async () => {
    server = createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    try { db.close(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  test("static /hero-img/ serves ETag, Last-Modified, 30-day Cache-Control, and 304 Not Modified", async () => {
    const first = await request("/hero-img/hero_48.jpg");
    assert.strictEqual(first.status, 200);
    assert.ok(first.headers.etag && first.headers.etag.startsWith('W/"'));
    assert.ok(first.headers["last-modified"]);
    assert.ok(String(first.headers["cache-control"]).includes("max-age=2592000"));
    assert.ok(first.body.length > 5000);

    const second = await request("/hero-img/hero_48.jpg", {
      headers: { "If-None-Match": first.headers.etag },
    });
    assert.strictEqual(second.status, 304);
    assert.strictEqual(second.body.length, 0);
  });

  test("optimized prod_*.png assets are valid PNGs and all stay under 500 KB", () => {
    const root = path.join(__dirname, "..");
    for (const dir of [path.join(root, "catalog"), path.join(root, "public", "hero-img")]) {
      const files = fs.readdirSync(dir).filter((f) => /^prod_.*\.png$/i.test(f));
      assert.ok(files.length >= 15, `Expected >= 15 prod_*.png files in ${dir}`);
      for (const f of files) {
        const full = path.join(dir, f);
        const buf = fs.readFileSync(full);
        // Valid 8-byte PNG signature
        assert.strictEqual(buf.subarray(0, 8).toString("hex"), "89504e470d0a1a0a", `Invalid PNG header: ${f}`);
        assert.ok(buf.length > 2000, `PNG suspiciously tiny: ${f}`);
        assert.ok(buf.length < 500 * 1024, `PNG exceeds 500 KB budget (${buf.length}B): ${f}`);
      }
    }
  });

  test("authenticated /api/machines isolates users, persists across sessions, and cascades on DSGVO delete", async () => {
    // Unauthenticated rejected with 401
    const unauth = await request("/api/machines", {
      headers: { "x-app-key": "test-storage-key" },
    });
    assert.strictEqual(unauth.status, 401);

    const u1 = db.upsertUser({ email: "mach1@example.com", password: "password123", consentTerms: true });
    const t1 = db.createSession(u1.id);
    const u2 = db.upsertUser({ email: "mach2@example.com", password: "password123", consentTerms: true });
    const t2 = db.createSession(u2.id);

    const h1 = { "x-app-key": "test-storage-key", Authorization: `Bearer ${t1}`, "Content-Type": "application/json" };
    const h2 = { "x-app-key": "test-storage-key", Authorization: `Bearer ${t2}`, "Content-Type": "application/json" };

    // Save machine as user 1
    const created = await request("/api/machines", {
      method: "POST",
      headers: h1,
      body: JSON.stringify({
        id: "custom-nlx-1",
        name: "DMG MORI NLX 2500/700",
        type: "lathe",
        spindle: "A2-6",
        drawtube: "M75x2",
      }),
    });
    assert.strictEqual(created.status, 200);
    assert.strictEqual(created.json.machine.name, "DMG MORI NLX 2500/700");

    // User 1 sees it; User 2 does NOT and cannot delete it
    const list1 = await request("/api/machines", { headers: h1 });
    assert.strictEqual(list1.json.machines.length, 1);
    const list2 = await request("/api/machines", { headers: h2 });
    assert.strictEqual(list2.json.machines.length, 0);
    const delForbidden = await request("/api/machines/custom-nlx-1", { method: "DELETE", headers: h2 });
    assert.strictEqual(delForbidden.status, 404);

    // DSGVO delete removes user 1's machines atomically
    assert.strictEqual(db.deleteUserAccount(u1.id), true);
    assert.strictEqual(db.listUserMachines(u1.id).length, 0);
  });

  test("hardenStoragePermissions enforces 0700/0600 and getStorageHealth detects stale/fresh backups", () => {
    const sandbox = fs.mkdtempSync(path.join(tmpDir, "health-"));
    const dataDir = path.join(sandbox, "data");
    const backupsDir = path.join(dataDir, "backups");
    const logsDir = path.join(sandbox, "logs");
    fs.mkdirSync(backupsDir, { recursive: true, mode: 0o755 });
    fs.mkdirSync(logsDir, { recursive: true, mode: 0o755 });
    const envFile = path.join(sandbox, ".env");
    fs.writeFileSync(envFile, "SECRET=1\n", { mode: 0o644 });

    const permRes = hardenStoragePermissions({ rootDir: sandbox });
    assert.ok(permRes.dirsHardened >= 2);
    assert.strictEqual(fs.statSync(dataDir).mode & 0o777, 0o700);
    assert.strictEqual(fs.statSync(envFile).mode & 0o777, 0o600);

    // Without backup -> NO_BACKUP warning
    const hEmpty = getStorageHealth({ rootDir: sandbox });
    assert.ok(hEmpty.warnings.some((w) => w.code === "NO_BACKUP"));

    // With fresh gzip backup -> NO_BACKUP / STALE_BACKUP cleared
    const gz = zlib.gzipSync(Buffer.from("SQLite format 3\0test"));
    fs.writeFileSync(path.join(backupsDir, "app-2026-12-01T18-00-00.db.gz"), gz, { mode: 0o600 });
    const hFresh = getStorageHealth({ rootDir: sandbox, mirrorDir: "/tmp/example-mirror" });
    assert.strictEqual(hFresh.backup.count, 1);
    assert.strictEqual(hFresh.backup.latest.compressed, true);
    assert.strictEqual(hFresh.backup.mirrorConfigured, true);
    assert.ok(!hFresh.warnings.some((w) => w.code === "NO_BACKUP" || w.code === "STALE_BACKUP"));
  });

  test("GET /api/admin exposes storage telemetry alongside db stats", async () => {
    const res = await request("/api/admin", {
      headers: { "x-admin-key": "test-admin-key" },
    });
    assert.strictEqual(res.status, 200);
    assert.ok(res.json.storage);
    assert.ok(typeof res.json.storage.folders.dataBytes === "number");
    assert.ok(typeof res.json.storage.disk.freeBytes === "number");
    assert.ok(Array.isArray(res.json.storage.warnings));
  });
});
