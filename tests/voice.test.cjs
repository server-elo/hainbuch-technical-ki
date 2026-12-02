const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const http = require("http");
const WebSocket = require("ws");

process.env.APP_KEY = "test-voice-app-key";
process.env.GEMINI_API_KEY = "test-fake-gemini-key";
process.env.VOICE_MODEL = "models/gemini-3.8-live";

delete require.cache[require.resolve("../server/config.cjs")];
delete require.cache[require.resolve("../server/services/voiceLiveService.cjs")];
delete require.cache[require.resolve("../server/app.cjs")];

const { createServer } = require("../server/app.cjs");
const {
  issueVoiceTicket,
  verifyVoiceTicket,
  executeVoiceTool,
  VOICE_TOOL_DECLARATIONS,
} = require("../server/services/voiceLiveService.cjs");

let server;
let baseUrl;
let wsBaseUrl;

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
          const text = Buffer.concat(chunks).toString("utf8");
          let json = null;
          try { json = JSON.parse(text); } catch {}
          resolve({ status: res.statusCode, headers: res.headers, json, text });
        });
      }
    );
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

describe("Gemini 3.8 Live Speech-to-Speech Voice Proxy & Grounded HAINBUCH Tools", () => {
  before(async () => {
    server = createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
  });

  test("POST /api/voice/session requires x-app-key and issues a valid short-lived HMAC ticket", async () => {
    const noKey = await request("/api/voice/session", { method: "POST" });
    assert.strictEqual(noKey.status, 401);

    const ok = await request("/api/voice/session", {
      method: "POST",
      headers: { "x-app-key": "test-voice-app-key", "Content-Type": "application/json" },
      body: "{}",
    });
    assert.strictEqual(ok.status, 200);
    assert.strictEqual(ok.json.ok, true);
    assert.strictEqual(ok.json.model, "gemini-3.8-live");
    assert.ok(typeof ok.json.voiceToken === "string" && ok.json.voiceToken.startsWith("v1."));
    assert.strictEqual(verifyVoiceTicket(ok.json.voiceToken), true);
    assert.strictEqual(verifyVoiceTicket(ok.json.voiceToken + "tamper"), false);
  });

  test("WS /api/voice/live rejects missing/forged tickets (401) and disallowed origins (403)", async () => {
    const waitStatus = (url, headers = {}) =>
      new Promise((resolve) => {
        const ws = new WebSocket(url, { headers });
        ws.on("unexpected-response", (_req, res) => resolve(res.statusCode));
        ws.on("open", () => { ws.close(); resolve(101); });
        ws.on("error", () => {});
      });

    const missingTok = await waitStatus(`${wsBaseUrl}/api/voice/live`);
    assert.strictEqual(missingTok, 401);

    const forgedTok = await waitStatus(`${wsBaseUrl}/api/voice/live?token=v1.9999999999.abc.bad`);
    assert.strictEqual(forgedTok, 401);

    const valid = issueVoiceTicket();
    const badOrigin = await waitStatus(`${wsBaseUrl}/api/voice/live?token=${encodeURIComponent(valid.voiceToken)}`, {
      Origin: "https://evil-site.example.com",
    });
    assert.strictEqual(badOrigin, 403);
  });

  test("executeVoiceTool grounds strictly in local HAINBUCH catalog, physics/ROI, ISO 286, and refuses unknown products", async () => {
    assert.strictEqual(VOICE_TOOL_DECLARATIONS.length, 5);
    assert.ok(VOICE_TOOL_DECLARATIONS.some((t) => t.name === "create_full_advisor_plan"));
    assert.ok(VOICE_TOOL_DECLARATIONS.some((t) => t.name === "end_voice_call"));

    // 1) Real catalog lookup returns verified HAINBUCH TOPlus specs
    const cat = await executeVoiceTool("lookup_hainbuch_catalog", { query: "TOPlus Modular 52" });
    assert.ok(cat.toolResult.includes("TOPlus"), "Should return TOPlus catalog facts");
    assert.ok(cat.toolResult.includes("108"), "Should include real 108 kN radial force");
    assert.ok(cat.uiSummary.sources.length > 0);

    // 2) Unknown/invented product returns explicit NOT_FOUND_IN_DATABASE guard
    const unknown = await executeVoiceTool("lookup_hainbuch_catalog", { query: "QuantumZange X99999 Fantasie" });
    assert.ok(unknown.toolResult.includes("NOT_FOUND_IN_DATABASE"));

    // 3) ISO 286 fit calculation returns exact tolerance limits
    const fit = await executeVoiceTool("calculate_iso286_fit", { spec: "60 H7/h6" });
    assert.ok(fit.toolResult.includes("60,030") || fit.toolResult.includes("60.030") || fit.toolResult.includes("+30"));

    // 4) Full deterministic clamping analysis computes thin-wall risk + Euro ROI + sizing
    const analysis = await executeVoiceTool("analyze_clamping_case", {
      description: "Dünnwandige Titan-Hülse Ø 48 h6, Innen-Ø 46 H7, 300 Stk., 4500 1/min",
      machine: "DMG NLX 2500 (A2-6)",
    });
    assert.ok(analysis.toolResult.includes("DETERMINISTISCHER BAUGRÖSSEN"));
    assert.ok(analysis.uiSummary.checks.some((c) => c.id === "thin_wall"));
    assert.ok(analysis.uiSummary.checks.some((c) => c.id === "roi"));
  });
});
