const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const http = require("node:http");
const zlib = require("node:zlib");
const { Readable } = require("node:stream");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hb-apilayer-test-"));
process.env.APP_DB_PATH = path.join(tmpDir, "apilayer-test.db");

delete require.cache[require.resolve("../lib/db.cjs")];
delete require.cache[require.resolve("../lib/auth.cjs")];
delete require.cache[require.resolve("../server/app.cjs")];

const db = require("../lib/db.cjs");
const { createServer } = require("../server/app.cjs");
const { attachRequestId, sendJson, readJsonBody } = require("../server/utils/http.cjs");
const { cleanLaTeX } = require("../server/services/llmService.cjs");

function rawRequest({ port, method = "GET", path: reqPath = "/", headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: reqPath, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const buf = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, raw: buf });
      });
    });
    req.on("error", reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

describe("API & Communication Layer Contracts", () => {
  let server;
  let port;
  let authToken;

  before(async () => {
    const u = db.upsertUser({ email: "apilayer@example.com", password: "password123", consentTerms: true });
    authToken = db.createSession(u.id);
    server = createServer();
    await new Promise((resolve) => {
      server.listen(0, "127.0.0.1", () => {
        port = server.address().port;
        resolve();
      });
    });
  });

  after(async () => {
    await new Promise((resolve) => server.close(resolve));
    try { db.close(); } catch {}
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  test("echoes valid client x-request-id and replaces malformed ones with generated hb- ID", async () => {
    const r1 = await rawRequest({
      port,
      path: "/health",
      headers: { "x-request-id": "hb-client-trace-42" },
    });
    assert.strictEqual(r1.status, 200);
    assert.strictEqual(r1.headers["x-request-id"], "hb-client-trace-42");

    const r2 = await rawRequest({
      port,
      path: "/health",
      headers: { "x-request-id": "bad id with spaces!!" },
    });
    assert.strictEqual(r2.status, 200);
    assert.match(String(r2.headers["x-request-id"]), /^hb-[0-9a-f]{12}$/);
  });

  test("CORS exposes x-request-id & Retry-After and excludes legacy x-user-email", async () => {
    const r = await rawRequest({
      port,
      method: "OPTIONS",
      path: "/api/chat",
      headers: { Origin: "https://hainbuchki.web.app" },
    });
    assert.strictEqual(r.status, 204);
    assert.ok(String(r.headers["access-control-expose-headers"] || "").includes("x-request-id"));
    assert.ok(String(r.headers["access-control-expose-headers"] || "").includes("Retry-After"));
    assert.ok(!String(r.headers["access-control-allow-headers"] || "").includes("x-user-email"));
  });

  test("POST /api/chat blocks anonymous guests with HTTP 401 and validates JSON/messages BEFORE opening NDJSON stream", async () => {
    const appKey = process.env.APP_KEY || "";
    const anonHeaders = {
      "Content-Type": "application/json",
      "x-request-id": "hb-anon-chat-1",
      ...(appKey ? { "x-app-key": appKey } : {}),
    };
    const rAnon = await rawRequest({
      port,
      method: "POST",
      path: "/api/chat",
      headers: anonHeaders,
      body: JSON.stringify({ messages: [{ role: "user", content: "Hallo" }] }),
    });
    assert.strictEqual(rAnon.status, 401);
    const jAnon = JSON.parse(rAnon.raw.toString("utf8"));
    assert.strictEqual(jAnon.error, "login required");
    assert.strictEqual(jAnon.requestId, "hb-anon-chat-1");

    const headers = {
      ...anonHeaders,
      "x-request-id": "hb-bad-chat-1",
      Authorization: `Bearer ${authToken}`,
    };
    const r1 = await rawRequest({ port, method: "POST", path: "/api/chat", headers, body: "{broken-json" });
    assert.strictEqual(r1.status, 400);
    assert.ok(String(r1.headers["content-type"]).includes("application/json"));
    const j1 = JSON.parse(r1.raw.toString("utf8"));
    assert.strictEqual(j1.error, "messages missing");
    assert.strictEqual(j1.requestId, "hb-bad-chat-1");

    const r2 = await rawRequest({ port, method: "POST", path: "/api/chat", headers, body: JSON.stringify({ messages: [] }) });
    assert.strictEqual(r2.status, 400);
  });

  test("GET /api/history with invalid Bearer returns HTTP 401 login required + requestId", async () => {
    const appKey = process.env.APP_KEY || "";
    const r = await rawRequest({
      port,
      path: "/api/history",
      headers: {
        Authorization: "Bearer invalid-expired-token-xyz",
        "x-request-id": "hb-exp-401",
        ...(appKey ? { "x-app-key": appKey } : {}),
      },
    });
    assert.strictEqual(r.status, 401);
    const j = JSON.parse(r.raw.toString("utf8"));
    assert.strictEqual(j.error, "login required");
    assert.strictEqual(j.requestId, "hb-exp-401");
  });

  test("sendJson gzip-compresses JSON payloads >= 1024 bytes when Accept-Encoding: gzip", () => {
    const largePayload = { items: Array.from({ length: 80 }, (_, i) => ({ id: i, title: `HAINBUCH Spannkopf SK ${i}` })) };
    let statusCode = 0;
    let outHeaders = {};
    let outBody = Buffer.alloc(0);
    const fakeReq = { headers: { "accept-encoding": "gzip, deflate, br" } };
    const fakeRes = {
      setHeader(k, v) { outHeaders[k.toLowerCase()] = v; },
      getHeader(k) { return outHeaders[k.toLowerCase()]; },
      writeHead(code, h) {
        statusCode = code;
        for (const [k, v] of Object.entries(h || {})) outHeaders[k.toLowerCase()] = v;
      },
      end(buf) { outBody = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || ""); },
    };
    attachRequestId(fakeReq, fakeRes);
    sendJson(fakeReq, fakeRes, 200, largePayload);

    assert.strictEqual(statusCode, 200);
    assert.strictEqual(outHeaders["content-encoding"], "gzip");
    assert.ok(String(outHeaders["vary"]).toLowerCase().includes("accept-encoding"));
    const inflated = JSON.parse(zlib.gunzipSync(outBody).toString("utf8"));
    assert.strictEqual(inflated.items.length, 80);
  });

  test("readJsonBody enforces accurate UTF-8 byte limits", async () => {
    // 500 4-byte emoji chars = 2000 UTF-8 bytes (> 1024 byte limit, even though string length is 500)
    const multiByteStr = JSON.stringify({ text: "🔧".repeat(400) });
    const req = Readable.from([Buffer.from(multiByteStr, "utf8")]);
    req.destroy = () => {};
    const res = await readJsonBody(req, 1024);
    assert.strictEqual(res.__tooLarge, true);
  });

  test("cleanLaTeX normalizes volatile tunnel/localhost media URLs to canonical relative paths", () => {
    const md = [
      "### Lösung 1: TOPlus premium Gr. 65",
      "![TOPlus premium](https://stale-tunnel-123.trycloudflare.com/hero-img/hero_60.jpg)",
      "![Spannkopf SK 65](https://stale-tunnel-123.trycloudflare.com/shop-img/81157.jpg)",
      "![SPANNTOP nova](http://localhost:3002/hero-img/hero_94.jpg)",
    ].join("\n");
    const cleaned = cleanLaTeX(md, "");
    assert.ok(cleaned.includes("![TOPlus premium](/hero-img/prod_toplus_premium.jpg)"), `Expected canonical prod_toplus_premium.jpg, got:\n${cleaned}`);
    assert.ok(cleaned.includes("![Spannkopf SK 65](/shop-img/81157.jpg)"), `Expected canonical /shop-img/, got:\n${cleaned}`);
    assert.ok(cleaned.includes("![SPANNTOP nova](/hero-img/hero_94.jpg)"), `Expected canonical /hero-img/, got:\n${cleaned}`);
    assert.ok(!cleaned.includes("trycloudflare.com"), "Stale tunnel URL must not remain in cleaned Markdown");
  });

  test("cleanLaTeX strips inline/display LaTeX, superscripts, Greek & degreeC without mangling USD prices", () => {
    const raw = [
      "* **Radiale Spannkraft ($F_rad max$):** $143 kN$, max. $6.000 min^-1$",
      "* Abweichung ($\\Delta l = 0,05 bis 0,30 mm$), Bereich $3 – 52 mm$, Temp. $600 \\degreeC$",
      "* Magnetmodul $140 N/cm^2$, Härte $1.300 N/mm^2$, Rundlauf $≤ 0,015 mm$",
      "* Preisbeispiel USD: $100 bis $200 bzw. $100-$200",
    ].join("\n");
    const out = cleanLaTeX(raw, "");
    assert.ok(out.includes("(F_rad max):** 143 kN, max. 6.000 min⁻¹"), `Unexpected line 1:\n${out}`);
    assert.ok(out.includes("(Δl = 0,05 bis 0,30 mm), Bereich 3 – 52 mm, Temp. 600 °C"), `Unexpected line 2:\n${out}`);
    assert.ok(out.includes("140 N/cm², Härte 1.300 N/mm², Rundlauf ≤ 0,015 mm"), `Unexpected line 3:\n${out}`);
    assert.ok(!out.includes("°reeC"), "Must not corrupt \\degreeC into °reeC");
    assert.ok(out.includes("$100 bis $200") && out.includes("$100-$200"), `USD currency pairs must stay intact:\n${out}`);
  });

  test("buildMachineContext skips generic Universal placeholder, conflicting brands, and general catalog queries", () => {
    const { buildMachineContext } = require("../server/routes/chatRoute.cjs");
    const univDefault = { id: "univ-all", name: "Universal (Automatische Auslegung)", category: "universal", spindle: "Universal-Flansch & Zylinder" };
    const cncLathe = { id: "univ-cnc-lathe", name: "Universal CNC-Drehmaschine (A2-6 / A2-8)", category: "lathe", spindle: "Kurzkegel A2-6 / A2-8 (DIN 55026)" };
    const dmg = { id: "dmg-nlx2500", name: "DMG Mori NLX 2500", category: "lathe", spindle: "Kurzkegel A2-6 (DIN 55026)" };

    assert.strictEqual(buildMachineContext(univDefault, "engineering", "Welle Ø 45 h6"), "");
    assert.strictEqual(buildMachineContext(univDefault, "product_qa", "Welche Beschichtung beim Spannkopf?"), "");
    assert.strictEqual(buildMachineContext(cncLathe, "product_qa", "spannbereich eines maxxos t211 gr.f"), "");
    assert.strictEqual(buildMachineContext(cncLathe, "product_qa", "Wann muss ich ein Axfix-Futter statt Axzug einsetzen?"), "");
    assert.strictEqual(buildMachineContext(cncLathe, "product_qa", "Der Kunde hat eine Index C200 maschine, welche futter kann ich verwenden"), "");
    assert.ok(buildMachineContext(dmg, "product_qa", "Welches Futter passt auf meine Maschine?").includes("DMG Mori NLX 2500"));
    assert.ok(buildMachineContext(dmg, "engineering", "Welle Ø 45 h6, 42CrMo4").includes("DMG Mori NLX 2500"));
  });

  test("assembleSystemPrompt includes vario quick stop and TOPlus Spannkopf terminology guards", () => {
    const { assembleSystemPrompt } = require("../server/services/promptAssembler.cjs");
    const p = assembleSystemPrompt({ intent: "product_qa", uiLang: "de" });
    assert.ok(p.includes("Werkstück-Anschlagsysteme"), "Must clarify vario quick/part/flex as workpiece stop systems");
    assert.ok(p.includes("6 Pyramidenflächen") && p.includes("Segmentspannbüchsen"), "Must distinguish TOPlus 6-flat Spannkopf vs mandrel Segmentspannbüchse");
  });
});
