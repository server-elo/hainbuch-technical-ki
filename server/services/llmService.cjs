// LLM Gateway and interaction service (supports real SSE token streaming + async logging)
const fs = require("fs");
const path = require("path");
const {
  LLM_URL,
  MODEL_ID,
  MODEL_QA,
  MODEL_FALLBACK,
  ROOT_DIR,
  BASE_URL,
} = require("../config.cjs");

const { readJsonBody } = require("../utils/http.cjs");

let histDb = null;
try { histDb = require("../../lib/db.cjs"); } catch {}

const LLM_URLS = (process.env.LLM_URLS || LLM_URL).split(",").map((s) => s.trim()).filter(Boolean);
const FALLBACK_CHAIN = [MODEL_FALLBACK, "gemini-3-flash", "gemini-3.5-flash-lite", "gemini-4-argon-high"].filter(Boolean);
const FIRST_TOKEN_TIMEOUT_MS = Number(process.env.LLM_FIRST_TOKEN_TIMEOUT_MS || 25000);
const INTER_CHUNK_TIMEOUT_MS = Number(process.env.LLM_INTER_CHUNK_TIMEOUT_MS || 35000);
const NON_STREAM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS || 40000);

function modelOrderFor(requested) {
  const out = [];
  for (const m of [requested || MODEL_ID, ...FALLBACK_CHAIN]) {
    if (m && !out.includes(m)) out.push(m);
  }
  return out;
}

function statLlm(kind, model, ms, usage, error) {
  try {
    if (histDb && histDb.recordLlmStat) histDb.recordLlmStat({ kind, model, ms, usage, error });
  } catch {}
}

async function llmFetch(payload, signal, kind) {
  const models = modelOrderFor(payload.model);
  let lastErr = null;
  for (const m of models) {
    for (const u of LLM_URLS) {
      for (let t = 0; t < 2; t++) {
        const started = Date.now();
        try {
          const attemptSig = signal
            ? AbortSignal.any([signal, AbortSignal.timeout(NON_STREAM_TIMEOUT_MS)])
            : AbortSignal.timeout(NON_STREAM_TIMEOUT_MS);
          const r = await fetch(u, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...payload, model: m, stream: false }),
            signal: attemptSig,
          });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const j = await r.json();
          statLlm(kind, m, Date.now() - started, j.usage, null);
          return { res: j, model: m };
        } catch (e) {
          lastErr = e;
          statLlm(kind, m, Date.now() - started, null, String((e && e.message) || e).slice(0, 120));
          if (signal && signal.aborted) throw e;
          if (e && e.name === "TimeoutError") break; // Move immediately to next model in fallback chain
          await new Promise((r) => setTimeout(r, 350 * (t + 1)));
        }
      }
    }
  }
  throw lastErr;
}

/**
 * Stream chat completions via OpenAI SSE format and invoke `onDelta(text)` as chunks arrive.
 * Includes both a first-token watchdog (auto-failover) and an inter-chunk stall watchdog (35s).
 */
async function llmFetchStream(payload, signal, kind, onDelta) {
  const models = modelOrderFor(payload.model);
  let lastErr = null;
  for (const m of models) {
    for (const u of LLM_URLS) {
      for (let t = 0; t < 2; t++) {
        const started = Date.now();
        let emittedAny = false;
        const attemptAborter = new AbortController();
        const onOuterAbort = () => attemptAborter.abort(signal.reason);
        if (signal) {
          if (signal.aborted) throw signal.reason || new DOMException("Aborted", "AbortError");
          signal.addEventListener("abort", onOuterAbort, { once: true });
        }
        let firstTokenTimer = setTimeout(() => {
          if (!emittedAny) attemptAborter.abort(new DOMException("First-token timeout", "TimeoutError"));
        }, FIRST_TOKEN_TIMEOUT_MS);
        let chunkIdleTimer = null;
        const resetChunkWatchdog = () => {
          if (chunkIdleTimer) clearTimeout(chunkIdleTimer);
          chunkIdleTimer = setTimeout(() => {
            attemptAborter.abort(new DOMException("Stream stalled mid-response", "TimeoutError"));
          }, INTER_CHUNK_TIMEOUT_MS);
        };

        try {
          const r = await fetch(u, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ ...payload, model: m, stream: true }),
            signal: attemptAborter.signal,
          });
          if (!r.ok || !r.body) throw new Error(`HTTP ${r.status}`);
          const ct = String(r.headers.get("content-type") || "").toLowerCase();
          if (ct.includes("application/json") && !ct.includes("event-stream")) {
            const j = await r.json();
            clearTimeout(firstTokenTimer);
            const content = String(j.choices?.[0]?.message?.content || "");
            if (content && onDelta) onDelta(content);
            statLlm(kind, m, Date.now() - started, j.usage, null);
            return { text: content, model: m, usage: j.usage || null };
          }

          const reader = r.body.getReader();
          const decoder = new TextDecoder();
          let buf = "";
          let full = "";
          let usage = null;

          for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (emittedAny) resetChunkWatchdog();
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split("\n");
            buf = lines.pop() || "";
            for (const rawLine of lines) {
              const line = rawLine.trim();
              if (!line || !line.startsWith("data:")) continue;
              const data = line.slice(5).trim();
              if (!data || data === "[DONE]") continue;
              let ev;
              try { ev = JSON.parse(data); } catch { continue; }
              if (ev.usage) usage = ev.usage;
              const delta = ev.choices?.[0]?.delta?.content ?? ev.choices?.[0]?.message?.content ?? "";
              if (delta) {
                if (!emittedAny) {
                  emittedAny = true;
                  clearTimeout(firstTokenTimer);
                }
                resetChunkWatchdog();
                full += delta;
                if (onDelta) onDelta(delta);
              }
            }
          }
          clearTimeout(firstTokenTimer);
          if (chunkIdleTimer) clearTimeout(chunkIdleTimer);
          statLlm(kind, m, Date.now() - started, usage, null);
          return { text: full, model: m, usage };
        } catch (e) {
          clearTimeout(firstTokenTimer);
          if (chunkIdleTimer) clearTimeout(chunkIdleTimer);
          const timedOut = attemptAborter.signal.reason && attemptAborter.signal.reason.name === "TimeoutError";
          lastErr = timedOut ? attemptAborter.signal.reason : e;
          statLlm(kind, m, Date.now() - started, null, String((lastErr && lastErr.message) || lastErr).slice(0, 120));
          if (signal && signal.aborted) throw e;
          if (emittedAny) throw lastErr; // Never retry mid-stream after sending partial tokens
          if (timedOut) break; // Move immediately to next fallback model
          await new Promise((r) => setTimeout(r, 350 * (t + 1)));
        } finally {
          clearTimeout(firstTokenTimer);
          if (chunkIdleTimer) clearTimeout(chunkIdleTimer);
          if (signal) signal.removeEventListener("abort", onOuterAbort);
        }
      }
    }
  }
  throw lastErr;
}

const LLM_BASE = LLM_URL.replace(/\/chat\/completions\/?$/, "");
let llmHealth = { ok: false, at: 0 };
async function checkLlm() {
  if (Date.now() - llmHealth.at < 30000) return llmHealth.ok;
  try {
    const r = await fetch(`${LLM_BASE}/models`, { signal: AbortSignal.timeout(2500) });
    llmHealth = { ok: r.ok, at: Date.now() };
  } catch {
    llmHealth = { ok: false, at: Date.now() };
  }
  return llmHealth.ok;
}

const LOGS_DIR = path.join(ROOT_DIR, "logs");
const DAILY_LOGS_DIR = path.join(LOGS_DIR, "daily");
try {
  if (!fs.existsSync(LOGS_DIR)) fs.mkdirSync(LOGS_DIR, { recursive: true });
  if (!fs.existsSync(DAILY_LOGS_DIR)) fs.mkdirSync(DAILY_LOGS_DIR, { recursive: true });
} catch (e) {
  console.warn("Failed to create log dirs:", e.message);
}

function logChatInteraction(entry) {
  const today = new Date().toISOString().slice(0, 10);
  const line = JSON.stringify({ ...entry, recordedAt: new Date().toISOString() }) + "\n";
  // Non-blocking async file append keeps the HTTP event loop responsive under load
  fs.promises.appendFile(path.join(LOGS_DIR, "chats.jsonl"), line, "utf8").catch((err) => {
    console.error("Chat logging error:", err.message);
  });
  fs.promises.appendFile(path.join(DAILY_LOGS_DIR, `${today}.jsonl`), line, "utf8").catch((err) => {
    console.error("Daily chat logging error:", err.message);
  });
}

function redactMessages(messages) {
  if (!Array.isArray(messages)) return [];
  return messages.map((m) => {
    if (!m) return { role: "user", content: "" };
    if (typeof m.content === "string") return { role: m.role, content: m.content.slice(0, 1500) };
    if (Array.isArray(m.content)) {
      return {
        role: m.role,
        content: m.content.map((c) =>
          c.type === "image_url" ? { type: "image_url", image_url: "[omitted]" } : c
        ),
      };
    }
    return { role: m.role, content: "" };
  });
}

function cleanLaTeX(t, baseUrl = "") {
  const prefix = baseUrl ? String(baseUrl).replace(/\/+$/, "") : "";
  let s = t || "";
  s = s.replace(/\\varnothing/g, "Ø");
  s = s.replace(/\\(mu|pi|Omega|sigma)\\text\{([^}]*)\}/g, (m, g, r) => ({mu:"µ",pi:"π",Omega:"Ω",sigma:"σ"}[g]) + r);
  s = s.replace(/\\ddot\{U\}/g, "Ü").replace(/\\ddot\{u\}/g, "ü")
       .replace(/\\ddot\{O\}/g, "Ö").replace(/\\ddot\{o\}/g, "ö")
       .replace(/\\ddot\{A\}/g, "Ä").replace(/\\ddot\{a\}/g, "ä");
  s = s.replace(/\\text\{([^}]*)\}/g, "$1");
  s = s.replace(/\\mathrm\{([^}]*)\}/g, "$1");
  s = s.replace(/\\mathbf\{([^}]*)\}/g, "$1");
  s = s.replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, "$1 / $2");
  s = s.replace(/_\{([^}]*)\}/g, "_$1").replace(/\^\{([^}]*)\}/g, "^$1");
  s = s.replace(/\\circ/g, "°").replace(/\\times/g, "×").replace(/\\cdot/g, "·")
       .replace(/\\pm/g, "±").replace(/\\le\b/g, "≤").replace(/\\ge\b/g, "≥")
       .replace(/\\approx/g, "≈").replace(/\\rightarrow/g, "→").replace(/\\to\b/g, "→")
       .replace(/\\Rightarrow/g, "=>").replace(/\\mu(?![a-zA-Z])/g, "µ").replace(/\\pi\b/g, "π")
       .replace(/\\deg/g, "°").replace(/\\max/g, "max").replace(/\\min/g, "min")
       .replace(/\^\s*°/g, "°");
  s = s.replace(/\\left|\\right/g, "");
  s = s.replace(/\\[,\s;!]/g, " ");
  s = s.replace(/\\\$/g, "$");
  s = s.replace(/  +/g, " ");

  // Normalize volatile tunnel/localhost image links to canonical relative /hero-img/ & /shop-img/ paths
  if (!prefix) {
    s = s.replace(
      /(!\[[^\]]*\]\()https?:\/\/(?:[a-z0-9-]+\.trycloudflare\.com|localhost(?::\d+)?|127\.0\.0\.1(?::\d+)?)\/(hero-img|shop-img)\//gi,
      "$1/$2/"
    );
  }

  s = s.replace(/(###[^#\n]*SPANNTOP\s+nova[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_94.jpg)`);
  s = s.replace(/(###[^#\n]*SPANNTOP\s+mini[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_74.jpg)`);
  s = s.replace(/(###[^#\n]*TOPlus\s+mini[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_28.jpg)`);
  s = s.replace(/(###[^#\n]*TOPlus\s+premium[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_48.jpg)`);
  s = s.replace(/(###[^#\n]*TOPlus\s+(?:nova|kombi)[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_60.jpg)`);
  s = s.replace(/(###[^#\n]*InoFlex[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_136.jpg)`);
  s = s.replace(/(###[^#\n]*MANOK[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_246.jpg)`);
  s = s.replace(/(###[^#\n]*MANDO\s+T21[12][^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_178.jpg)`);
  s = s.replace(/(###[^#\n]*MANDO\s+Adapt[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_272.jpg)`);
  s = s.replace(/(###[^#\n]*centroteX[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_242.jpg)`);
  s = s.replace(/(###[^#\n]*B-Top[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_146.jpg)`);

  if (s.includes("## Quellen")) {
    const qIdx = s.indexOf("## Quellen");
    const bodyPart = s.slice(0, qIdx);
    let quellenPart = s.slice(qIdx);
    quellenPart = quellenPart.replace(/(?<!!)\[([^\]]+)\]\((https?:\/\/[^\s)]+\.(?:jpg|jpeg|png|gif|webp|svg))\)/gi, '[$1](https://www.hainbuch.com)');
    quellenPart = quellenPart.replace(/(?<!!)\[([^\]]+)\]\((https?:\/\/(?:www\.)?(?:bisspecials|directindustry|traceparts)[^\s)]*)\)/gi, '[$1](https://www.hainbuch.com)');
    s = bodyPart + quellenPart;
  }
  return s;
}

module.exports = {
  MODEL_ID,
  MODEL_QA,
  MODEL_FALLBACK,
  llmFetch,
  llmFetchStream,
  checkLlm,
  cleanLaTeX,
  redactMessages,
  readJsonBody,
  logChatInteraction,
};
