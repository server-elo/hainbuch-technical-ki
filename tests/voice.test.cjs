const { test, describe, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const zlib = require("zlib");
const http = require("http");
const WebSocket = require("ws");

const voiceTmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hb-voice-auth-"));
process.env.APP_DB_PATH = path.join(voiceTmpDir, "voice-test.db");
process.env.APP_KEY = "test-voice-app-key";
process.env.GEMINI_API_KEY = "test-fake-gemini-key";
process.env.VOICE_MODEL = "models/gemini-3.8-live";

delete require.cache[require.resolve("../lib/db.cjs")];
delete require.cache[require.resolve("../lib/auth.cjs")];
delete require.cache[require.resolve("../server/config.cjs")];
delete require.cache[require.resolve("../server/services/voiceLiveService.cjs")];
delete require.cache[require.resolve("../server/app.cjs")];

const voiceDb = require("../lib/db.cjs");
const { createServer } = require("../server/app.cjs");
const {
  issueVoiceTicket,
  parseVoiceTicket,
  verifyVoiceTicket,
  normalizeVoiceHainbuchPhonetics,
  executeVoiceTool,
  buildVoiceSystemPrompt,
  logVoiceSession,
  VOICE_TOOL_DECLARATIONS,
  LIVE_SESSION_TOOLS,
  MAX_VOICE_CHAT_CONTEXT_CHARS,
  MAX_VOICE_DISPATCH_SUMMARY_CHARS,
} = require("../server/services/voiceLiveService.cjs");
const { runExport } = require("../scripts/export_training.cjs");
const { auditVoiceSession } = require("../scripts/daily_review.cjs");

let server;
let baseUrl;
let wsBaseUrl;
let authToken;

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
    const u = voiceDb.upsertUser({ email: "voiceuser@example.com", password: "password123", consentTerms: true });
    authToken = voiceDb.createSession(u.id);
    server = createServer();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const addr = server.address();
    baseUrl = `http://127.0.0.1:${addr.port}`;
    wsBaseUrl = `ws://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    if (server) await new Promise((resolve) => server.close(resolve));
    try { voiceDb.close(); } catch {}
    fs.rmSync(voiceTmpDir, { recursive: true, force: true });
  });

  test("POST /api/voice/session requires x-app-key + login and issues a valid short-lived HMAC ticket", async () => {
    const noKey = await request("/api/voice/session", { method: "POST" });
    assert.strictEqual(noKey.status, 401);

    const noLogin = await request("/api/voice/session", {
      method: "POST",
      headers: { "x-app-key": "test-voice-app-key", "Content-Type": "application/json" },
      body: "{}",
    });
    assert.strictEqual(noLogin.status, 401);
    assert.strictEqual(noLogin.json.error, "login required");

    const ok = await request("/api/voice/session", {
      method: "POST",
      headers: {
        "x-app-key": "test-voice-app-key",
        Authorization: `Bearer ${authToken}`,
        "Content-Type": "application/json",
      },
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

  test("Smart-Routing prompt, expanded 10k/12k memory limits, and logs/voice.jsonl persistence work cleanly", () => {
    const prompt = buildVoiceSystemPrompt({ lang: "de", machine: "DMG NLX 2500" });
    assert.ok(prompt.includes("SMART-ROUTING"), "Prompt must enforce Smart-Routing");
    assert.ok(prompt.includes("Welche?"), "Prompt must address short 'Welche?' clarifications without re-dispatching");
    assert.ok(prompt.includes("Wiederholen Sie niemals zweimal 'Sehr gerne'"), "Prompt must ban repetitive 'Sehr gerne'");
    assert.strictEqual(LIVE_SESSION_TOOLS.length, 2);
    assert.ok(MAX_VOICE_CHAT_CONTEXT_CHARS >= 10000);
    assert.ok(MAX_VOICE_DISPATCH_SUMMARY_CHARS >= 12000);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hb-voice-log-"));
    const prevPath = process.env.VOICE_LOG_PATH;
    try {
      const logFile = path.join(tmpDir, "logs", "voice.jsonl");
      process.env.VOICE_LOG_PATH = logFile;
      const ok = logVoiceSession({
        type: "voice_session",
        sessionId: "v-test01",
        startedAt: "2026-12-02T21:18:00.000Z",
        durationMs: 12300,
        turns: [
          { role: "user", text: "Welche?" },
          { role: "model", text: "MANOK plus Größe 65 und HYDROK Größe 65." },
        ],
        dispatches: [],
      });
      assert.strictEqual(ok, true);
      assert.ok(fs.existsSync(logFile));
      const parsed = JSON.parse(fs.readFileSync(logFile, "utf8").trim());
      assert.strictEqual(parsed.sessionId, "v-test01");
      assert.strictEqual(parsed.turns.length, 2);
      assert.ok(parsed.recordedAt);
    } finally {
      if (prevPath === undefined) delete process.env.VOICE_LOG_PATH;
      else process.env.VOICE_LOG_PATH = prevPath;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("export_training merges live + gzipped chat & voice archives and daily_review audits voice quality issues", async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "hb-train-export-"));
    try {
      const logsDir = path.join(tmpRoot, "logs");
      fs.mkdirSync(logsDir, { recursive: true });

      const chat1 = {
        requestId: "hb-1",
        question: "Welle Ø 52 h6",
        response: "TOPlus Gr. 52 ![foto](https://abc-xyz.trycloudflare.com/hero-img/hero_28.jpg)",
        recordedAt: "2026-12-01T10:00:00.000Z",
        stage: "success",
      };
      const chat2 = {
        requestId: "hb-2",
        question: "Lagerbock 30x30 Bohrung 20 H7",
        response: "MANOK plus Gr. 65",
        recordedAt: "2026-12-02T21:18:21.000Z",
        stage: "success",
      };
      // Put chat1 in a compressed archive AND duplicate it in chats.jsonl to verify deduplication
      fs.writeFileSync(
        path.join(logsDir, "chats-2026-12-01.jsonl.gz"),
        zlib.gzipSync(Buffer.from(JSON.stringify(chat1) + "\n", "utf8"))
      );
      fs.writeFileSync(
        path.join(logsDir, "chats.jsonl"),
        JSON.stringify(chat1) + "\n" + JSON.stringify(chat2) + "\n"
      );

      const voice1 = {
        type: "voice_session",
        sessionId: "v-arch-1",
        startedAt: "2026-12-01T12:00:00.000Z",
        durationMs: 25000,
        model: "gemini-3.8-live",
        voice: "Kore",
        lang: "de",
        turns: [
          { role: "user", text: "Welche?" },
          { role: "model", text: "Im Chat oben sind es MANOK plus Größe 65 und HYDROK Größe 65." },
        ],
        dispatches: [],
      };
      const voice2 = {
        type: "voice_session",
        sessionId: "v-live-2",
        startedAt: "2026-12-02T21:19:00.000Z",
        durationMs: 42000,
        model: "gemini-3.8-live",
        voice: "Kore",
        lang: "de",
        interruptedCount: 3,
        turns: [
          { role: "model", text: "Sehr gerne, ich schaue nach." },
          { role: "model", text: "Sehr gerne, ich prüfe nochmal." },
        ],
        dispatches: [{ prompt: "Bestätigung der Hörbereitschaft", ok: true, replyChars: 100, durationMs: 2000 }],
      };
      fs.writeFileSync(
        path.join(logsDir, "voice-2026-12-01.jsonl.gz"),
        zlib.gzipSync(Buffer.from(JSON.stringify(voice1) + "\n", "utf8"))
      );
      fs.writeFileSync(path.join(logsDir, "voice.jsonl"), JSON.stringify(voice2) + "\n");

      const res = await runExport({
        rootDir: tmpRoot,
        since: "2026-01-01",
        baseUrl: "",
        useDirectDbFallback: false,
      });
      assert.strictEqual(res.nChat, 2, "Should deduplicate archived + live chats");
      assert.strictEqual(res.nVoice, 2, "Should include archived + live voice sessions");
      const exported = fs
        .readFileSync(res.dest, "utf8")
        .trim()
        .split("\n")
        .map((l) => JSON.parse(l));
      const chatRec = exported.find((r) => r.type === "chat" && r.question.includes("52"));
      assert.ok(chatRec.response.includes("__BACKEND__/hero-img/hero_28.jpg"), "Should sanitize volatile tunnel host");
      assert.ok(exported.some((r) => r.type === "voice_session" && r.turns.length === 2));

      // Verify daily_review voice quality auditor
      assert.strictEqual(auditVoiceSession(voice1).length, 0);
      const badIssues = auditVoiceSession(voice2);
      assert.ok(badIssues.some((x) => x.includes("Sehr gerne")), "Should flag repetitive 'Sehr gerne'");
      assert.ok(badIssues.some((x) => x.includes("Unnötiger Chat-Dispatch")), "Should flag trivial dispatch");
      assert.ok(badIssues.some((x) => x.includes("Unterbrechungen")), "Should flag high barge-in count");
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  test("Voice phonetics normalize HAINBUCH brand names and BA spec tables answer 'Gewicht Mannok 65'", async () => {
    const norm = normalizeVoiceHainbuchPhonetics(
      "Was ist das Gewicht von Mannok 65 und Maxus 24 oder Top Plus 52 mit Zentrotex und Spantop?"
    );
    assert.ok(norm.includes("MANOK 65"), `Expected MANOK 65, got: ${norm}`);
    assert.ok(norm.includes("MAXXOS 24"), `Expected MAXXOS 24, got: ${norm}`);
    assert.ok(norm.includes("TOPlus 52"), `Expected TOPlus 52, got: ${norm}`);
    assert.ok(norm.includes("centroteX"), `Expected centroteX, got: ${norm}`);
    assert.ok(norm.includes("SPANNTOP"), `Expected SPANNTOP, got: ${norm}`);

    const manokWeight = await executeVoiceTool("lookup_hainbuch_catalog", {
      query: "Was ist das Gewicht von Mannok 65?",
    });
    assert.ok(!manokWeight.toolResult.includes("NOT_FOUND_IN_DATABASE"), "MANOK 65 weight must be found in BA spec tables");
    assert.ok(manokWeight.toolResult.includes("MANOK"), "Result must reference MANOK");
    assert.ok(
      manokWeight.toolResult.includes("13,0") || manokWeight.toolResult.includes("22,0"),
      `Expected verified BA weight (13,0 / 22,0 kg), got: ${manokWeight.toolResult.slice(0, 400)}`
    );

    const prompt = buildVoiceSystemPrompt({ lang: "de" });
    assert.ok(prompt.includes("HAINBUCH-PHONETIK"), "Prompt must teach MANOK vs MANDO phonetics");
    assert.ok(prompt.includes("ausmachen"), "Prompt must trigger immediate hangup on 'ausmachen'");
  });

  test("Server enforces max 1 active Voice WebSocket per authenticated uid without affecting other users on same IP", async () => {
    const sylvia1 = issueVoiceTicket("u_sylvia");
    const sylvia2 = issueVoiceTicket("u_sylvia");
    const mario = issueVoiceTicket("u_mario");

    assert.ok(sylvia1.voiceToken.startsWith("v1."));
    assert.strictEqual(parseVoiceTicket(sylvia1.voiceToken)?.uid, "u_sylvia");
    assert.strictEqual(parseVoiceTicket(mario.voiceToken)?.uid, "u_mario");

    const openWs = (tok) =>
      new Promise((resolve, reject) => {
        const ws = new WebSocket(`${wsBaseUrl}/api/voice/live?token=${encodeURIComponent(tok)}`);
        ws.once("open", () => resolve(ws));
        ws.once("error", reject);
      });

    let wsSylvia1 = null;
    let wsSylvia2 = null;
    let wsMario = null;
    try {
      [wsSylvia1, wsMario] = await Promise.all([openWs(sylvia1.voiceToken), openWs(mario.voiceToken)]);

      const sylvia1Msgs = [];
      const marioMsgs = [];
      const sylvia1Closed = new Promise((resolve) => wsSylvia1.once("close", resolve));
      wsSylvia1.on("message", (d) => {
        try { sylvia1Msgs.push(JSON.parse(d.toString("utf8"))); } catch {}
      });
      wsMario.on("message", (d) => {
        try { marioMsgs.push(JSON.parse(d.toString("utf8"))); } catch {}
      });

      wsSylvia2 = await openWs(sylvia2.voiceToken);
      await sylvia1Closed;

      assert.ok(
        sylvia1Msgs.some((m) => m.type === "replaced"),
        `Expected first session for same uid to receive 'replaced', got: ${JSON.stringify(sylvia1Msgs)}`
      );
      assert.ok(
        marioMsgs.every((m) => m.type !== "replaced"),
        "Different user on same IP must NOT be replaced"
      );
    } finally {
      for (const ws of [wsSylvia1, wsSylvia2, wsMario]) {
        try { if (ws && ws.readyState <= 1) ws.close(); } catch {}
      }
    }
  });
});
