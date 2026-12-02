#!/usr/bin/env node
// Pull the training-data export from the running backend, merge the (much
// richer) anonymous jsonl chat logs, SANITIZE everything, and store it under
// data/training/. Needs ADMIN_KEY (+ APP_KEY if set).
//
// Sanitizing (why: this file may be shared / used for fine-tuning):
// - ids (message/conversation/user) -> per-run salted hashes (joins stay
//   intact WITHIN one file, unlinkable ACROSS files)
// - photo hosts (localhost, rotated trycloudflare tunnels) -> __BACKEND__
//   placeholder (trains structure, not dead hosts)
// - base64 image payloads -> dropped (filenames/dimensions kept)
// - e-mails / display names are never exported (DB users table is excluded;
//   only pseudonymous chat rows are used)
// Known limitation: free-text may contain user-pasted PII (names, order
// numbers) — the manual review step in TRAINING.md stays mandatory.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");

const ROOT = path.join(__dirname, "..");
try { require("dotenv").config({ path: path.join(ROOT, ".env"), quiet: true }); } catch {}

function readKeyFile(fileName) {
  const full = path.join(ROOT, fileName);
  return fs.existsSync(full) ? String(fs.readFileSync(full, "utf8")).trim() : "";
}

const cleanHosts = (s) => String(s || "")
  .replace(/http:\/\/localhost:\d+/g, "__BACKEND__")
  .replace(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/g, "__BACKEND__");
const stripB64 = (s) => String(s || "").replace(/data:image\/[a-zA-Z+.-]+;base64,[A-Za-z0-9+/=]+/g, "[image-payload-removed]");

function readJsonlMaybeGz(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const raw = filePath.endsWith(".gz")
    ? zlib.gunzipSync(fs.readFileSync(filePath)).toString("utf8")
    : fs.readFileSync(filePath, "utf8");
  const out = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line));
    } catch { /* skip malformed */ }
  }
  return out;
}

function makeSanitizers(salt, sinceMs) {
  const hid = (v) => (v ? crypto.createHash("sha256").update(salt + String(v)).digest("hex").slice(0, 16) : "");

  const sanitizeMessage = (m) => ({
    type: "message",
    id: hid(m.id),
    conversation_id: hid(m.conversation_id),
    role: m.role,
    content: cleanHosts(stripB64(m.content)).slice(0, 60000),
    images_meta: stripB64(m.images_meta || "").slice(0, 2000),
    analysis: stripB64(m.analysis || "").slice(0, 2000),
    model: m.model || "",
    duration_ms: m.duration_ms || 0,
    created_at: m.created_at || "",
  });

  const sanitizeFeedback = (f) => ({
    type: "feedback",
    id: hid(f.id),
    user_id: hid(f.user_id),
    conversation_id: hid(f.conversation_id),
    rating: f.rating,
    message: cleanHosts(stripB64(f.message || "")).slice(0, 2000),
    created_at: f.created_at || "",
  });

  const sanitizeChatLog = (e) => {
    const ts = Date.parse(e.recordedAt || e.ts || "") || 0;
    if (ts < sinceMs) return null;
    const messages = Array.isArray(e.messages) ? e.messages.map((m) => ({
      role: m.role,
      content: cleanHosts(stripB64(typeof m.content === "string" ? m.content : JSON.stringify(m.content || ""))).slice(0, 20000),
    })) : [];
    return {
      type: "chat",
      intent: e.intent || "",
      model: e.model || "",
      question: cleanHosts(stripB64(e.question || "")).slice(0, 20000),
      response: cleanHosts(stripB64(e.response || e.error || "")).slice(0, 60000),
      messages: messages.slice(-10),
      imagesCited: Array.isArray(e.imagesCited) ? e.imagesCited.map(cleanHosts).slice(0, 10) : [],
      durationMs: e.durationMs || 0,
      stage: e.stage || "",
      fastPath: !!e.fastPath,
      day: (e.recordedAt || "").slice(0, 10),
    };
  };

  const sanitizeVoiceSession = (e) => {
    const ts = Date.parse(e.recordedAt || e.startedAt || "") || 0;
    if (ts < sinceMs) return null;
    const turns = Array.isArray(e.turns)
      ? e.turns
          .filter((t) => t && typeof t.text === "string" && t.text.trim())
          .slice(0, 200)
          .map((t) => ({
            role: t.role === "user" ? "user" : "model",
            text: cleanHosts(stripB64(t.text)).slice(0, 4000),
          }))
      : [];
    const dispatches = Array.isArray(e.dispatches)
      ? e.dispatches.slice(0, 50).map((d) => ({
          prompt: cleanHosts(stripB64(d.prompt || "")).slice(0, 1000),
          ok: Boolean(d.ok),
          replyChars: Number(d.replyChars || 0),
          durationMs: Number(d.durationMs || 0),
        }))
      : [];
    return {
      type: "voice_session",
      session_id: hid(e.sessionId || `${e.startedAt}-${e.durationMs}`),
      model: e.model || "",
      voice: e.voice || "",
      lang: e.lang || "de",
      machine: String(e.machine || "").slice(0, 120),
      durationMs: Number(e.durationMs || 0),
      turnCount: turns.length,
      dispatchCount: dispatches.length,
      interruptedCount: Number(e.interruptedCount || 0),
      hangupReason: e.hangupReason || null,
      hadChatContext: Boolean(e.hadChatContext),
      turns,
      dispatches,
      day: (e.recordedAt || e.startedAt || "").slice(0, 10),
    };
  };

  return { sanitizeMessage, sanitizeFeedback, sanitizeChatLog, sanitizeVoiceSession };
}

async function fetchDbExport({ since, baseUrl, appKey, adminKey, useDirectDbFallback = true }) {
  if (baseUrl) {
    try {
      const url = `${baseUrl}/api/admin/export?since=${encodeURIComponent(since)}&format=jsonl`;
      const r = await fetch(url, {
        headers: {
          ...(appKey ? { "x-app-key": appKey } : {}),
          ...(adminKey ? { "x-admin-key": adminKey } : {}),
        },
        signal: AbortSignal.timeout(8000),
      });
      if (r.ok) {
        const messages = [];
        const feedback = [];
        for (const line of (await r.text()).split("\n").filter(Boolean)) {
          try {
            const o = JSON.parse(line);
            if (o.type === "message") messages.push(o);
            else if (o.type === "feedback") feedback.push(o);
          } catch {}
        }
        return { source: "http", messages, feedback };
      }
    } catch {}
  }

  if (useDirectDbFallback) {
    const histDb = require("../lib/db.cjs");
    if (histDb && histDb.ok()) {
      const data = histDb.exportTrainingData(since);
      return {
        source: "sqlite",
        messages: (data && data.messages) || [],
        feedback: (data && data.feedback) || [],
      };
    }
  }
  return { source: "none", messages: [], feedback: [] };
}

async function runExport({
  rootDir = ROOT,
  since = "1970-01-01",
  baseUrl = process.env.TRAIN_BASE || "http://127.0.0.1:3002",
  appKey = process.env.APP_KEY || readKeyFile(".app_key"),
  adminKey = process.env.ADMIN_KEY || readKeyFile(".admin_key"),
  useDirectDbFallback = true,
} = {}) {
  const sinceMs = Date.parse(since + "T00:00:00Z") || 0;
  const salt = crypto.randomBytes(8).toString("hex");
  const { sanitizeMessage, sanitizeFeedback, sanitizeChatLog, sanitizeVoiceSession } = makeSanitizers(salt, sinceMs);

  const outDir = path.join(rootDir, "data", "training");
  fs.mkdirSync(outDir, { recursive: true, mode: 0o700 });
  const stamp = new Date().toISOString().slice(0, 10);

  const dbData = await fetchDbExport({ since, baseUrl, appKey, adminKey, useDirectDbFallback });
  const out = [];
  let nMsg = 0;
  let nFb = 0;
  let nChat = 0;
  let nVoice = 0;

  for (const m of dbData.messages) {
    out.push(JSON.stringify(sanitizeMessage(m)));
    nMsg++;
  }
  for (const f of dbData.feedback) {
    out.push(JSON.stringify(sanitizeFeedback(f)));
    nFb++;
  }

  // Merge all chat logs (live + all rotated gzip archives), deduplicated
  const logsDir = path.join(rootDir, "logs");
  const chatFiles = fs.existsSync(logsDir)
    ? fs.readdirSync(logsDir).filter((f) => f === "chats.jsonl" || /^chats-.*\.jsonl(\.gz)?$/.test(f)).sort()
    : [];
  const seenChatKeys = new Set();
  for (const f of chatFiles) {
    for (const rawObj of readJsonlMaybeGz(path.join(logsDir, f))) {
      const dedupKey = rawObj.requestId || `${rawObj.recordedAt || ""}:${String(rawObj.question || "").slice(0, 80)}`;
      if (seenChatKeys.has(dedupKey)) continue;
      seenChatKeys.add(dedupKey);
      const s = sanitizeChatLog(rawObj);
      if (s) {
        out.push(JSON.stringify(s));
        nChat++;
      }
    }
  }

  // Merge all live voice sessions (live + all rotated gzip archives), deduplicated
  const voiceFiles = fs.existsSync(logsDir)
    ? fs.readdirSync(logsDir).filter((f) => f === "voice.jsonl" || /^voice-.*\.jsonl(\.gz)?$/.test(f)).sort()
    : [];
  const seenVoiceKeys = new Set();
  for (const f of voiceFiles) {
    for (const rawObj of readJsonlMaybeGz(path.join(logsDir, f))) {
      const dedupKey = rawObj.sessionId || `${rawObj.startedAt || ""}:${rawObj.durationMs || 0}`;
      if (seenVoiceKeys.has(dedupKey)) continue;
      seenVoiceKeys.add(dedupKey);
      const s = sanitizeVoiceSession(rawObj);
      if (s) {
        out.push(JSON.stringify(s));
        nVoice++;
      }
    }
  }

  const dest = path.join(outDir, `export-${stamp}.jsonl`);
  fs.writeFileSync(dest, out.join("\n") + (out.length ? "\n" : ""), { encoding: "utf8", mode: 0o600 });
  return { dest, source: dbData.source, nMsg, nFb, nChat, nVoice, salt: salt.slice(0, 8) };
}

if (require.main === module) {
  runExport({ since: process.argv[2] || "1970-01-01" })
    .then((res) => {
      console.log(
        `wrote ${res.dest} [db=${res.source}] — ${res.nMsg} messages, ${res.nFb} feedback, ${res.nChat} chats, ${res.nVoice} voice sessions (sanitized, salt ${res.salt}…)`
      );
      console.log("next: review lines & daily candidates, promote the best answers into data/gold_standards.json");
    })
    .catch((e) => {
      console.error("export error:", e.message);
      process.exit(1);
    });
}

module.exports = {
  readJsonlMaybeGz,
  makeSanitizers,
  runExport,
};
