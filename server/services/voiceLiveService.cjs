// Gemini 3.8 Live Speech-to-Speech WebSocket proxy (zero-PIN direct button UX)
// - Keeps GEMINI_API_KEY 100% server-side (never exposed to browser)
// - POST /api/voice/session (protected by x-app-key + Origin + per-IP rate limit) issues a
//   short-lived (10 min) HMAC-signed WebSocket ticket for WS /api/voice/live
// - Real-time bidirectional PCM audio (16kHz in -> 24kHz out) + live captions + barge-in
const crypto = require("crypto");
const { WebSocketServer } = require("ws");
const {
  APP_KEY,
  GEMINI_API_KEY,
  VOICE_MODEL,
  VOICE_FALLBACK_MODEL,
} = require("../config.cjs");
const { sendJson, sendError, requireAppKey } = require("../utils/http.cjs");
const { clientIp } = require("../middleware/rateLimiter.cjs");

const GEMINI_LIVE_WS_BASE =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

const ALLOWED_VOICES = new Set(["Aoede", "Kore", "Puck", "Charon", "Fenrir"]);
const VOICE_TICKET_TTL_SEC = 10 * 60; // 10 minutes
const MAX_SESSION_MS = 15 * 60 * 1000; // 15 min max duration per call
const MAX_SESSIONS_PER_HOUR_IP = 30;
const SESSION_WINDOW_MS = 60 * 60 * 1000;

const sessionHitsByIp = new Map();

function getVoiceConfig() {
  const apiKey = (process.env.GEMINI_API_KEY || GEMINI_API_KEY || "").trim();
  const appKey = (process.env.APP_KEY || APP_KEY || "").trim();
  const model = (process.env.VOICE_MODEL || VOICE_MODEL || "models/gemini-3.8-live").trim();
  const fallbackModel = (
    process.env.VOICE_FALLBACK_MODEL ||
    VOICE_FALLBACK_MODEL ||
    "models/gemini-3.1-flash-live-preview"
  ).trim();
  return { apiKey, appKey, model, fallbackModel };
}

function isVoiceConfigured() {
  return Boolean(getVoiceConfig().apiKey);
}

function signingSecret() {
  const { apiKey, appKey } = getVoiceConfig();
  return crypto.createHash("sha256").update(`hb-voice-session-v1:${appKey}:${apiKey}`).digest();
}

function issueVoiceTicket() {
  const exp = Math.floor(Date.now() / 1000) + VOICE_TICKET_TTL_SEC;
  const nonce = crypto.randomBytes(12).toString("hex");
  const payload = `v1.${exp}.${nonce}`;
  const sig = crypto.createHmac("sha256", signingSecret()).update(payload).digest("hex");
  return {
    voiceToken: `${payload}.${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

function verifyVoiceTicket(token) {
  if (!isVoiceConfigured() || typeof token !== "string") return false;
  const parts = token.trim().split(".");
  if (parts.length !== 4 || parts[0] !== "v1") return false;
  const exp = Number(parts[1]);
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) return false;
  const payload = `${parts[0]}.${parts[1]}.${parts[2]}`;
  const expected = crypto.createHmac("sha256", signingSecret()).update(payload).digest("hex");
  const a = Buffer.from(parts[3], "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function checkSessionRateLimit(ip) {
  const now = Date.now();
  const entry = sessionHitsByIp.get(ip);
  if (!entry || now >= entry.resetAt) {
    sessionHitsByIp.set(ip, { count: 1, resetAt: now + SESSION_WINDOW_MS });
    return { blocked: false };
  }
  if (entry.count >= MAX_SESSIONS_PER_HOUR_IP) {
    return { blocked: true, retryAfterSec: Math.ceil((entry.resetAt - now) / 1000) };
  }
  entry.count++;
  return { blocked: false };
}

function buildVoiceSystemPrompt({ lang = "de", machine = "" }) {
  const langInstruction =
    lang === "en"
      ? "Speak natural, clear English."
      : lang === "fr"
        ? "Parle un français naturel et technique."
        : lang === "it"
          ? "Parla un italiano naturale e tecnico."
          : lang === "es"
            ? "Habla español técnico y natural."
            : lang === "tr"
              ? "Doğal ve teknik Türkçe konuş."
              : lang === "zh"
                ? "用自然、清晰的中文交流。"
                : "Sprich klares, natürliches Deutsch wie ein erfahrener HAINBUCH-Anwendungstechniker.";

  const machineLine = machine
    ? `Der Nutzer arbeitet aktuell mit folgender Maschine: ${machine}. Berücksichtige Spindel-/Tischschnittstelle automatisch.`
    : "";

  return [
    "Du bist der HAINBUCH Technical Advisor im Live-Sprachmodus (Speech-to-Speech).",
    langInstruction,
    "Falls der Nutzer in einer anderen Sprache spricht, wechsle sofort nahtlos in seine gesprochene Sprache.",
    "Antworte direkt, präzise und praxisnah wie ein leitender HAINBUCH-Anwendungstechniker.",
    "Halte gesprochene Antworten kompakt (typisch 2 bis 4 Sätze, außer der Nutzer bittet um Details).",
    "Sprich KEINE Markdown-Symbole, Sternchen, Hashtags oder URLs aus.",
    "Kernfokus: HAINBUCH Spanntechnik & 1-Futter-Baukastenprinzip (TOPlus, SPANNTOP, InoFlex, MANDO T211/T212/T812, MAXXOS, MANOK, HYDROK, centroteX, DockLock, MANDO Adapt, Magnetmodul, 2-/3-Backenmodul, OP 10, dünnwandige Anti-Polygon-Spannung, ISO-286-Passungen, Rüstzeit- & Euro-ROI).",
    "Erstelle niemals CNC-Programme oder G-Code; lehne G-Code freundlich ab und fokussiere auf die optimale Spanntechnik.",
    machineLine,
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * POST /api/voice/session -> issues short-lived HMAC ticket for WS /api/voice/live
 */
async function handleVoiceHttp(req, res, rawUrl) {
  const { appKey, model } = getVoiceConfig();
  if (!requireAppKey(req, res, appKey)) return;

  if (!isVoiceConfigured()) {
    return sendError(req, res, 503, "voice disabled");
  }

  if (rawUrl === "/api/voice/session" && req.method === "POST") {
    const lim = checkSessionRateLimit(clientIp(req));
    if (lim.blocked) {
      res.setHeader("Retry-After", String(lim.retryAfterSec));
      return sendError(req, res, 429, "too many voice sessions");
    }
    const issued = issueVoiceTicket();
    return sendJson(req, res, 200, {
      ok: true,
      ...issued,
      model: model.replace(/^models\//, ""),
    });
  }

  return sendError(req, res, 405, "method not allowed");
}

function sendClientJson(ws, obj) {
  if (ws.readyState === 1) {
    try {
      ws.send(JSON.stringify(obj));
    } catch {}
  }
}

/**
 * Attach WebSocket upgrade handler on /api/voice/live
 * proxying PCM audio & live captions between browser and Gemini 3.8 Live.
 */
function attachVoiceWebSocket(server, isOriginAllowed) {
  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 2 * 1024 * 1024,
  });

  server.on("upgrade", (req, socket, head) => {
    let urlObj;
    try {
      urlObj = new URL(req.url || "/", "http://localhost");
    } catch {
      socket.destroy();
      return;
    }

    if (urlObj.pathname !== "/api/voice/live") {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const origin = req.headers.origin;
    if (origin && isOriginAllowed && !isOriginAllowed(origin)) {
      socket.write("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    const token = urlObj.searchParams.get("token") || String(req.headers["x-voice-token"] || "");
    if (!isVoiceConfigured() || !verifyVoiceTicket(token)) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (clientWs) => {
      wss.emit("connection", clientWs, req, urlObj);
    });
  });

  wss.on("connection", (clientWs, _req, urlObj) => {
    const { apiKey, model: primaryModel, fallbackModel } = getVoiceConfig();
    const lang = (urlObj.searchParams.get("lang") || "de").slice(0, 8);
    const reqVoice = (urlObj.searchParams.get("voice") || "Aoede").trim();
    const voiceName = ALLOWED_VOICES.has(reqVoice) ? reqVoice : "Aoede";
    const machine = (urlObj.searchParams.get("machine") || "").slice(0, 120);

    let upstreamWs = null;
    let activeModel = primaryModel;
    let setupDone = false;
    let triedFallback = false;
    let closed = false;

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearTimeout(sessionTimer);
      try { if (upstreamWs && upstreamWs.readyState <= 1) upstreamWs.close(); } catch {}
      try { if (clientWs && clientWs.readyState <= 1) clientWs.close(); } catch {}
    };

    const sessionTimer = setTimeout(() => {
      sendClientJson(clientWs, { type: "error", error: "Session limit reached (15 min)." });
      cleanup();
    }, MAX_SESSION_MS);

    function connectUpstream(targetModel) {
      if (closed) return;
      activeModel = targetModel;
      setupDone = false;
      const upstreamUrl = `${GEMINI_LIVE_WS_BASE}?key=${encodeURIComponent(apiKey)}`;
      const ws = new WebSocket(upstreamUrl);
      upstreamWs = ws;

      ws.onopen = () => {
        if (closed) {
          try { ws.close(); } catch {}
          return;
        }
        ws.send(
          JSON.stringify({
            setup: {
              model: targetModel,
              generationConfig: {
                responseModalities: ["AUDIO"],
                speechConfig: {
                  voiceConfig: {
                    prebuiltVoiceConfig: { voiceName },
                  },
                },
              },
              inputAudioTranscription: {},
              outputAudioTranscription: {},
              systemInstruction: {
                parts: [{ text: buildVoiceSystemPrompt({ lang, machine }) }],
              },
            },
          })
        );
      };

      ws.onmessage = async (ev) => {
        if (closed) return;
        let raw;
        try {
          raw =
            typeof ev.data === "string"
              ? ev.data
              : Buffer.from(await ev.data.arrayBuffer()).toString("utf8");
        } catch {
          return;
        }
        let msg;
        try {
          msg = JSON.parse(raw);
        } catch {
          return;
        }

        if (msg.setupComplete) {
          setupDone = true;
          sendClientJson(clientWs, {
            type: "ready",
            model: activeModel.replace(/^models\//, ""),
            voice: voiceName,
          });
          return;
        }

        const sc = msg.serverContent;
        if (!sc) return;

        if (sc.interrupted) {
          sendClientJson(clientWs, { type: "interrupted" });
        }
        if (sc.inputTranscription && sc.inputTranscription.text) {
          sendClientJson(clientWs, {
            type: "transcript",
            role: "user",
            text: sc.inputTranscription.text,
          });
        }
        if (sc.outputTranscription && sc.outputTranscription.text) {
          sendClientJson(clientWs, {
            type: "transcript",
            role: "model",
            text: sc.outputTranscription.text,
          });
        }
        if (sc.modelTurn && Array.isArray(sc.modelTurn.parts)) {
          for (const part of sc.modelTurn.parts) {
            if (part.inlineData && part.inlineData.data) {
              sendClientJson(clientWs, {
                type: "audio",
                data: part.inlineData.data,
                mimeType: part.inlineData.mimeType || "audio/pcm;rate=24000",
              });
            }
          }
        }
        if (sc.turnComplete) {
          sendClientJson(clientWs, { type: "turnComplete" });
        }
      };

      ws.onclose = (ev) => {
        if (closed) return;
        if (!setupDone && !triedFallback && fallbackModel && fallbackModel !== targetModel) {
          triedFallback = true;
          connectUpstream(fallbackModel);
          return;
        }
        sendClientJson(clientWs, {
          type: "closed",
          code: ev.code,
          reason: ev.reason || "Upstream voice session closed",
        });
        cleanup();
      };

      ws.onerror = () => {
        if (closed) return;
        if (!setupDone && !triedFallback && fallbackModel && fallbackModel !== targetModel) {
          triedFallback = true;
          try { ws.close(); } catch {}
          connectUpstream(fallbackModel);
          return;
        }
        sendClientJson(clientWs, { type: "error", error: "Upstream Gemini Live connection error" });
      };
    }

    connectUpstream(primaryModel);

    clientWs.on("message", (raw) => {
      if (closed || !upstreamWs || upstreamWs.readyState !== 1 || !setupDone) return;
      let msg;
      try {
        msg = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"));
      } catch {
        return;
      }
      if (msg.type === "audio" && typeof msg.data === "string" && msg.data.length > 0) {
        upstreamWs.send(
          JSON.stringify({
            realtimeInput: {
              audio: {
                mimeType: "audio/pcm;rate=16000",
                data: msg.data,
              },
            },
          })
        );
      } else if (msg.type === "audioEnd") {
        upstreamWs.send(JSON.stringify({ realtimeInput: { audioStreamEnd: true } }));
      } else if (msg.type === "text" && typeof msg.text === "string" && msg.text.trim()) {
        upstreamWs.send(
          JSON.stringify({
            clientContent: {
              turns: [{ role: "user", parts: [{ text: msg.text.trim().slice(0, 2000) }] }],
              turnComplete: true,
            },
          })
        );
      }
    });

    clientWs.on("close", cleanup);
    clientWs.on("error", cleanup);
  });

  return wss;
}

module.exports = {
  isVoiceConfigured,
  issueVoiceTicket,
  verifyVoiceTicket,
  handleVoiceHttp,
  attachVoiceWebSocket,
  ALLOWED_VOICES,
};
