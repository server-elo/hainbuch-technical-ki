// LLM Gateway and interaction service (supports real SSE token streaming + async logging)
const fs = require("fs");
const path = require("path");
const {
  LLM_URL,
  MODEL_ID,
  MODEL_QA,
  MODEL_FALLBACK,
  GEMINI_API_KEY,
  ROOT_DIR,
  BASE_URL,
} = require("../config.cjs");

const { readJsonBody } = require("../utils/http.cjs");

let histDb = null;
try { histDb = require("../../lib/db.cjs"); } catch {}

const LLM_URLS = (process.env.LLM_URLS || LLM_URL).split(",").map((s) => s.trim()).filter(Boolean);
// Strictly locked to MODEL_ID (gemini-4-hydrogen) — never fail over to Flash/Lite/Argon
const FALLBACK_CHAIN = [];
const FIRST_TOKEN_TIMEOUT_MS = Number(process.env.LLM_FIRST_TOKEN_TIMEOUT_MS || 45000);
const PRIMARY_FAILOVER_TIMEOUT_MS = Number(process.env.LLM_PRIMARY_TIMEOUT_MS || 18000);
const INTER_CHUNK_TIMEOUT_MS = Number(process.env.LLM_INTER_CHUNK_TIMEOUT_MS || 45000);
const NON_STREAM_TIMEOUT_MS = Number(process.env.LLM_TIMEOUT_MS || 60000);
const LLM_MAX_CONCURRENT = Math.max(1, Number(process.env.LLM_MAX_CONCURRENT || 2));
const CIRCUIT_COOLDOWN_MS = Number(process.env.LLM_CIRCUIT_COOLDOWN_MS || 90000);

let primaryCooldownUntil = 0;

function getFailoverTargets() {
  const targets = [];
  const gModels = (process.env.LLM_GOOGLE_FALLBACK_MODELS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const gKey = (process.env.GEMINI_API_KEY || GEMINI_API_KEY || "").trim();
  if (gModels.length && gKey) {
    for (const gm of gModels) {
      targets.push({
        url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
        model: gm,
        apiKey: gKey,
        firstTokenTimeoutMs: 25000,
        nonStreamTimeoutMs: 35000,
        retries: 1,
        isPrimary: false,
      });
    }
  }
  const fbUrl = (process.env.LLM_FALLBACK_URL || "").trim();
  const fbModel = (process.env.LLM_FALLBACK_MODEL || "").trim();
  const fbKey = (process.env.LLM_FALLBACK_API_KEY || "").trim();
  if (fbUrl && fbModel) {
    targets.push({
      url: fbUrl,
      model: fbModel,
      apiKey: fbKey,
      firstTokenTimeoutMs: FIRST_TOKEN_TIMEOUT_MS,
      nonStreamTimeoutMs: NON_STREAM_TIMEOUT_MS,
      retries: 1,
      isPrimary: false,
    });
  }
  return targets;
}

function buildTargetPlan(requestedModel) {
  const models = modelOrderFor(requestedModel);
  const fallbacks = getFailoverTargets();
  const hasFallbacks = fallbacks.length > 0;
  const primaryTargets = [];
  for (const m of models) {
    for (const u of LLM_URLS) {
      primaryTargets.push({
        url: u,
        model: m,
        apiKey: "",
        firstTokenTimeoutMs: hasFallbacks ? PRIMARY_FAILOVER_TIMEOUT_MS : FIRST_TOKEN_TIMEOUT_MS,
        nonStreamTimeoutMs: hasFallbacks ? Math.min(NON_STREAM_TIMEOUT_MS, PRIMARY_FAILOVER_TIMEOUT_MS + 7000) : NON_STREAM_TIMEOUT_MS,
        retries: hasFallbacks ? 1 : 2,
        isPrimary: true,
      });
    }
  }
  if (hasFallbacks && Date.now() < primaryCooldownUntil) {
    // Primary is in circuit-breaker cooldown: try fast failovers first, keep primary as last resort
    return [...fallbacks, ...primaryTargets];
  }
  return [...primaryTargets, ...fallbacks];
}

let activeLlmSlots = 0;
const llmWaitQueue = [];

function acquireLlmSlot(signal) {
  if (activeLlmSlots < LLM_MAX_CONCURRENT) {
    activeLlmSlots++;
    return Promise.resolve(() => releaseLlmSlot());
  }
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      return reject(signal.reason || new DOMException("Aborted", "AbortError"));
    }
    const waiter = {
      resolve: () => {
        if (signal) signal.removeEventListener("abort", onAbort);
        resolve(() => releaseLlmSlot());
      },
      reject,
    };
    const onAbort = () => {
      const idx = llmWaitQueue.indexOf(waiter);
      if (idx !== -1) llmWaitQueue.splice(idx, 1);
      reject(signal.reason || new DOMException("Aborted", "AbortError"));
    };
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    llmWaitQueue.push(waiter);
  });
}

function releaseLlmSlot() {
  if (llmWaitQueue.length > 0) {
    const next = llmWaitQueue.shift();
    next.resolve();
    return;
  }
  activeLlmSlots = Math.max(0, activeLlmSlots - 1);
}

function isGoogleGeminiUrl(url) {
  return String(url || "").includes("generativelanguage.googleapis.com");
}

function getGoogleApiKey() {
  return (process.env.LLM_API_KEY || process.env.GEMINI_API_KEY || GEMINI_API_KEY || "").trim();
}

function buildLlmHeaders(url, overrideApiKey = "") {
  const headers = { "Content-Type": "application/json" };
  if (isGoogleGeminiUrl(url)) {
    const apiKey = (overrideApiKey || getGoogleApiKey()).trim();
    if (apiKey) headers["x-goog-api-key"] = apiKey;
    return headers;
  }
  const apiKey = (overrideApiKey || process.env.LLM_API_KEY || "").trim();
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
  return headers;
}

function resolveLlmUrl(url, model, stream) {
  if (!isGoogleGeminiUrl(url)) return url;
  const cleanModel = String(model || MODEL_ID).replace(/^models\//, "");
  return stream
    ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:streamGenerateContent?alt=sse`
    : `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(cleanModel)}:generateContent`;
}

function toGeminiParts(content) {
  if (typeof content === "string") {
    return content ? [{ text: content }] : [];
  }
  if (!Array.isArray(content)) return [];
  const parts = [];
  for (const item of content) {
    if (!item) continue;
    if (typeof item === "string") {
      if (item) parts.push({ text: item });
      continue;
    }
    if (item.type === "text" && item.text) {
      parts.push({ text: String(item.text) });
      continue;
    }
    const dataUrl = item.image_url?.url || item.file?.file_data || "";
    const m = typeof dataUrl === "string" && dataUrl.match(/^data:([^;]+);base64,(.+)$/s);
    if (m) {
      parts.push({ inlineData: { mimeType: m[1], data: m[2] } });
    }
  }
  return parts;
}

function buildGeminiNativeBody(payload, model) {
  const sysParts = [];
  const contents = [];
  for (const msg of (payload.messages || [])) {
    if (!msg) continue;
    const role = String(msg.role || "user").toLowerCase();
    const parts = toGeminiParts(msg.content);
    if (!parts.length) continue;
    if (role === "system") {
      sysParts.push(...parts);
      continue;
    }
    const gRole = role === "assistant" || role === "model" ? "model" : "user";
    if (contents.length > 0 && contents[contents.length - 1].role === gRole) {
      contents[contents.length - 1].parts.push(...parts);
    } else {
      contents.push({ role: gRole, parts });
    }
  }
  if (contents.length === 0) {
    contents.push({ role: "user", parts: [{ text: "Hallo" }] });
  }
  const generationConfig = {};
  if (typeof payload.temperature === "number") generationConfig.temperature = payload.temperature;
  if (typeof payload.max_tokens === "number") generationConfig.maxOutputTokens = payload.max_tokens;
  if (/^gemini-4-/i.test(String(model || ""))) {
    const level = (process.env.LLM_REASONING_EFFORT || "low").trim().toUpperCase();
    generationConfig.thinkingConfig = { thinkingLevel: level || "LOW" };
  }
  const body = { contents, generationConfig };
  if (sysParts.length) body.systemInstruction = { parts: sysParts };
  return body;
}

function extractGeminiDelta(ev) {
  const parts = ev?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return "";
  let out = "";
  for (const p of parts) {
    if (!p || p.thought === true) continue;
    if (typeof p.text === "string" && p.text) out += p.text;
  }
  return out;
}

function hasGeminiThought(ev) {
  const parts = ev?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return false;
  return parts.some((p) => p && p.thought === true);
}

function isCircuitTrippingError(err) {
  const status = Number(err?.httpStatus || 0);
  // 4xx client errors (except 429 rate-limit / 408 timeout) are request-specific and must not trip global circuit breaker
  if (status >= 400 && status < 500 && status !== 429 && status !== 408) return false;
  return true;
}

function mapGeminiUsage(meta) {
  if (!meta) return null;
  return {
    prompt_tokens: Number(meta.promptTokenCount || 0),
    completion_tokens: Number(meta.candidatesTokenCount || 0) + Number(meta.thoughtsTokenCount || 0),
    total_tokens: Number(meta.totalTokenCount || 0),
  };
}

function buildLlmBody(url, payload, model, stream) {
  if (isGoogleGeminiUrl(url)) {
    return buildGeminiNativeBody(payload, model);
  }
  const body = { ...payload, model, stream };
  const effort = (process.env.LLM_REASONING_EFFORT || "").trim().toLowerCase();
  if (effort && ["minimal", "low", "medium", "high"].includes(effort)) {
    body.reasoning_effort = effort;
  }
  return body;
}

function modelOrderFor(requested) {
  if (requested && (requested === MODEL_QA || requested === MODEL_FALLBACK) && requested !== MODEL_ID) {
    return [requested, MODEL_ID];
  }
  return [MODEL_ID];
}

function statLlm(kind, model, ms, usage, error) {
  try {
    if (histDb && histDb.recordLlmStat) histDb.recordLlmStat({ kind, model, ms, usage, error });
  } catch {}
}

async function llmFetch(payload, signal, kind) {
  const release = await acquireLlmSlot(signal);
  try {
  const targets = buildTargetPlan(payload.model);
  let lastErr = null;
  for (const tgt of targets) {
      const { url: u, model: m, apiKey: keyOverride, nonStreamTimeoutMs, retries, isPrimary } = tgt;
      const nativeGoogle = isGoogleGeminiUrl(u);
      const targetUrl = resolveLlmUrl(u, m, false);
      for (let t = 0; t < retries; t++) {
        const started = Date.now();
        try {
          const attemptSig = signal
            ? AbortSignal.any([signal, AbortSignal.timeout(nonStreamTimeoutMs)])
            : AbortSignal.timeout(nonStreamTimeoutMs);
          const r = await fetch(targetUrl, {
            method: "POST",
            headers: buildLlmHeaders(u, keyOverride),
            body: JSON.stringify(buildLlmBody(u, payload, m, false)),
            signal: attemptSig,
          });
          if (!r.ok) {
            const err = new Error(`HTTP ${r.status}`);
            err.httpStatus = r.status;
            throw err;
          }
          const raw = await r.json();
          const j = nativeGoogle
            ? {
                choices: [{ message: { role: "assistant", content: extractGeminiDelta(raw) } }],
                usage: mapGeminiUsage(raw.usageMetadata),
              }
            : raw;
          if (isPrimary) primaryCooldownUntil = 0;
          statLlm(kind, m, Date.now() - started, j.usage, null);
          return { res: j, model: m };
        } catch (e) {
          lastErr = e;
          statLlm(kind, m, Date.now() - started, null, String((e && e.message) || e).slice(0, 120));
          if (signal && signal.aborted) throw e;
          if (isPrimary && getFailoverTargets().length > 0 && isCircuitTrippingError(e)) {
            primaryCooldownUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
            console.warn(`[llm] Primary ${m} failed (${e && e.message}); failing over (cooldown ${CIRCUIT_COOLDOWN_MS / 1000}s)`);
            break;
          }
          if (e && e.name === "TimeoutError") break;
          await new Promise((r) => setTimeout(r, 350 * (t + 1)));
        }
      }
  }
  throw lastErr;
  } finally {
    release();
  }
}

/**
 * Stream chat completions via native Gemini SSE (for generativelanguage.googleapis.com) or OpenAI SSE,
 * invoking `onDelta(text)` as chunks arrive with first-token & inter-chunk stall watchdogs and
 * automatic circuit-breaker failover when configured.
 */
async function llmFetchStream(payload, signal, kind, onDelta) {
  const release = await acquireLlmSlot(signal);
  try {
  const targets = buildTargetPlan(payload.model);
  let lastErr = null;
  for (const tgt of targets) {
      const { url: u, model: m, apiKey: keyOverride, firstTokenTimeoutMs, retries, isPrimary } = tgt;
      const nativeGoogle = isGoogleGeminiUrl(u);
      const targetUrl = resolveLlmUrl(u, m, true);
      for (let t = 0; t < retries; t++) {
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
        }, firstTokenTimeoutMs);
        let chunkIdleTimer = null;
        const resetChunkWatchdog = () => {
          if (chunkIdleTimer) clearTimeout(chunkIdleTimer);
          chunkIdleTimer = setTimeout(() => {
            attemptAborter.abort(new DOMException("Stream stalled mid-response", "TimeoutError"));
          }, INTER_CHUNK_TIMEOUT_MS);
        };

        try {
          const r = await fetch(targetUrl, {
            method: "POST",
            headers: buildLlmHeaders(u, keyOverride),
            body: JSON.stringify(buildLlmBody(u, payload, m, true)),
            signal: attemptAborter.signal,
          });
          if (!r.ok || !r.body) {
            const err = new Error(`HTTP ${r.status}`);
            err.httpStatus = r.status;
            throw err;
          }
          const ct = String(r.headers.get("content-type") || "").toLowerCase();
          if (ct.includes("application/json") && !ct.includes("event-stream")) {
            const j = await r.json();
            clearTimeout(firstTokenTimer);
            const content = nativeGoogle
              ? extractGeminiDelta(j)
              : String(j.choices?.[0]?.message?.content || "");
            const usageObj = nativeGoogle ? mapGeminiUsage(j.usageMetadata) : (j.usage || null);
            if (isPrimary) primaryCooldownUntil = 0;
            if (content && onDelta) onDelta(content);
            statLlm(kind, m, Date.now() - started, usageObj, null);
            return { text: content, model: m, usage: usageObj };
          }

          const reader = r.body.getReader();
          const decoder = new TextDecoder();
          let buf = "";
          let full = "";
          let usage = null;

          const processSseLine = (rawLine) => {
            const line = rawLine.trim();
            if (!line || !line.startsWith("data:")) return;
            const data = line.slice(5).trim();
            if (!data || data === "[DONE]") return;
            let ev;
            try { ev = JSON.parse(data); } catch { return; }
            if (nativeGoogle) {
              if (ev.usageMetadata) usage = mapGeminiUsage(ev.usageMetadata);
            } else if (ev.usage) {
              usage = ev.usage;
            }
            const hasReasoning = nativeGoogle
              ? hasGeminiThought(ev)
              : Boolean(ev.choices?.[0]?.delta?.reasoning_content ?? ev.choices?.[0]?.delta?.reasoning);
            if (hasReasoning) {
              clearTimeout(firstTokenTimer);
              resetChunkWatchdog();
            }
            const delta = nativeGoogle
              ? extractGeminiDelta(ev)
              : (ev.choices?.[0]?.delta?.content ?? ev.choices?.[0]?.message?.content ?? "");
            if (delta) {
              if (!emittedAny) {
                emittedAny = true;
                clearTimeout(firstTokenTimer);
              }
              resetChunkWatchdog();
              full += delta;
              if (onDelta) onDelta(delta);
            }
          };

          for (;;) {
            const { done, value } = await reader.read();
            if (done) {
              buf += decoder.decode();
              if (buf.trim()) {
                for (const rawLine of buf.split("\n")) processSseLine(rawLine);
              }
              break;
            }
            if (emittedAny) resetChunkWatchdog();
            buf += decoder.decode(value, { stream: true });
            const lines = buf.split("\n");
            buf = lines.pop() || "";
            for (const rawLine of lines) processSseLine(rawLine);
          }
          clearTimeout(firstTokenTimer);
          if (chunkIdleTimer) clearTimeout(chunkIdleTimer);
          if (!full.trim()) {
            throw new Error("Empty model response");
          }
          if (isPrimary) primaryCooldownUntil = 0;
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
          if (isPrimary && getFailoverTargets().length > 0 && isCircuitTrippingError(lastErr)) {
            primaryCooldownUntil = Date.now() + CIRCUIT_COOLDOWN_MS;
            console.warn(`[llm] Primary ${m} stream failed (${lastErr && lastErr.message}); failing over (cooldown ${CIRCUIT_COOLDOWN_MS / 1000}s)`);
            break;
          }
          if (timedOut) break;
          await new Promise((r) => setTimeout(r, 350 * (t + 1)));
        } finally {
          clearTimeout(firstTokenTimer);
          if (chunkIdleTimer) clearTimeout(chunkIdleTimer);
          if (signal) signal.removeEventListener("abort", onOuterAbort);
        }
      }
  }
  throw lastErr;
  } finally {
    release();
  }
}

const LLM_BASE = LLM_URL.replace(/\/chat\/completions\/?$/, "");
let llmHealth = { ok: false, at: 0 };
async function checkLlm() {
  if (Date.now() - llmHealth.at < 30000) return llmHealth.ok;
  try {
    const modelsUrl = isGoogleGeminiUrl(LLM_URL)
      ? `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(String(MODEL_ID || "").replace(/^models\//, ""))}`
      : `${LLM_BASE}/models`;
    const r = await fetch(modelsUrl, {
      headers: buildLlmHeaders(modelsUrl),
      signal: AbortSignal.timeout(2500),
    });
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
  s = s.replace(
    /\\(mu|pi|Omega|sigma|Delta|delta|alpha|beta|gamma|eta|omega|phi|varphi|tau|lambda|rho)\\text\{([^}]*)\}/g,
    (m, g, r) => ({
      mu: "µ", pi: "π", Omega: "Ω", sigma: "σ", Delta: "Δ", delta: "δ",
      alpha: "α", beta: "β", gamma: "γ", eta: "η", omega: "ω",
      phi: "φ", varphi: "φ", tau: "τ", lambda: "λ", rho: "ρ",
    }[g]) + r
  );
  s = s.replace(/\\ddot\{U\}/g, "Ü").replace(/\\ddot\{u\}/g, "ü")
       .replace(/\\ddot\{O\}/g, "Ö").replace(/\\ddot\{o\}/g, "ö")
       .replace(/\\ddot\{A\}/g, "Ä").replace(/\\ddot\{a\}/g, "ä");
  s = s.replace(/\\text\{([^}]*)\}/g, "$1");
  s = s.replace(/\\mathrm\{([^}]*)\}/g, "$1");
  s = s.replace(/\\mathbf\{([^}]*)\}/g, "$1");
  s = s.replace(/\\frac\{([^{}]*)\}\{([^{}]*)\}/g, "$1 / $2");
  s = s.replace(/_\{([^}]*)\}/g, "_$1").replace(/\^\{([^}]*)\}/g, "^$1");
  s = s.replace(/\\circ/g, "°").replace(/\\times/g, "×").replace(/\\cdot/g, "·")
       .replace(/\\pm/g, "±").replace(/\\leq\b/g, "≤").replace(/\\le\b/g, "≤")
       .replace(/\\geq\b/g, "≥").replace(/\\ge\b/g, "≥").replace(/\\neq\b/g, "≠")
       .replace(/\\approx/g, "≈").replace(/\\rightarrow/g, "→").replace(/\\to\b/g, "→")
       .replace(/\\Rightarrow/g, "=>").replace(/\\mu(?![a-zA-Z])/g, "µ").replace(/\\pi\b/g, "π")
       .replace(/\\Delta\s+(?=[a-zA-Z]\b)/g, "Δ").replace(/\\Delta\b/g, "Δ").replace(/\\delta\b/g, "δ")
       .replace(/\\alpha\b/g, "α").replace(/\\beta\b/g, "β").replace(/\\gamma\b/g, "γ")
       .replace(/\\eta\b/g, "η").replace(/\\omega\b/g, "ω").replace(/\\varphi\b/g, "φ").replace(/\\phi\b/g, "φ")
       .replace(/\\sigma\b/g, "σ").replace(/\\tau\b/g, "τ").replace(/\\lambda\b/g, "λ").replace(/\\rho\b/g, "ρ")
       .replace(/\\Omega\b/g, "Ω").replace(/\\infty\b/g, "∞")
       .replace(/\\degree/g, "°").replace(/\\deg\b/g, "°").replace(/\\max\b/g, "max").replace(/\\min\b/g, "min")
       .replace(/\^\s*°/g, "°").replace(/°\s+([CF])\b/g, "°$1");
  s = s.replace(/\b(min|s|mm|cm|m|dm)\s*\^\s*-1\b/g, "$1⁻¹");
  s = s.replace(/\b(mm|cm|m|dm)\s*\^\s*2\b/g, "$1²");
  s = s.replace(/\b(mm|cm|m|dm)\s*\^\s*3\b/g, "$1³");
  s = s.replace(/\\left|\\right/g, "");
  s = s.replace(/\\[,\s;!]/g, " ");
  s = s.replace(/\\\$/g, "$");
  // Unwrap display & inline LaTeX ($...$, $$...$$) without mangling USD currency pairs like "$100-$200" or "$100 bis $200"
  s = s.replace(/\$\$\s*([^$]+?)\s*\$\$/g, "$1");
  s = s.replace(/\$([^\s$\n](?:[^$\n]{0,64}?[^\s$\n])?)\$(?!\d)/g, "$1");
  s = s.replace(/\$\s*([≤≥±≈×°µØΔ][^$\n]{0,30}?)\s*\$/g, "$1");
  s = s.replace(/  +/g, " ");

  // Normalize volatile tunnel/localhost image links to canonical relative /hero-img/ & /shop-img/ paths
  if (!prefix) {
    s = s.replace(
      /(!\[[^\]]*\]\()https?:\/\/(?:[a-z0-9-]+\.trycloudflare\.com|[a-z0-9.-]+\.ts\.net|[a-z0-9-]+\.sslip\.io|localhost(?::\d+)?|127\.0\.0\.1(?::\d+)?)\/(hero-img|shop-img)\//gi,
      "$1/$2/"
    );
  }

  s = s.replace(/(###[^#\n]*SPANNTOP\s+nova[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_94.jpg)`);
  s = s.replace(/(###[^#\n]*SPANNTOP\s+mini[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_74.jpg)`);
  s = s.replace(/(###[^#\n]*TOPlus\s+mini[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_28.jpg)`);
  s = s.replace(/(###[^#\n]*TOPlus\s+premium[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/prod_toplus_premium.jpg)`);
  s = s.replace(/(###[^#\n]*TOPlus\s+(?:nova|kombi)[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_60.jpg)`);
  s = s.replace(/(###[^#\n]*Exzenterfutter[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/prod_exzenter.png)`);
  s = s.replace(/(###[^#\n]*InoFlex[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_136.jpg)`);
  s = s.replace(/(###[^#\n]*MANOK[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_246.jpg)`);
  s = s.replace(/(###[^#\n]*MANDO\s+T21[12][^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_178.jpg)`);
  s = s.replace(/(###[^#\n]*MANDO\s+Adapt[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/hero_272.jpg)`);
  s = s.replace(/(###[^#\n]*centroteX[^#\n]*\n[^#]*?)!\[([^\]]*)\]\([^)]+\)/gi, `$1![$2](${prefix}/hero-img/prod_centrotex_s4.png)`);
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
  FALLBACK_CHAIN,
  modelOrderFor,
  llmFetch,
  llmFetchStream,
  checkLlm,
  cleanLaTeX,
  redactMessages,
  readJsonBody,
  logChatInteraction,
};
