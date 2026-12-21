// Chat route handler (/api/chat) orchestrating the full multi-layer AI pipeline:
// 5-way intent routing + temperature tiering, Stage-1 structured JSON vision OCR + DXF parsing,
// Hybrid BM25+ONNX vector RRF retrieval (user-only query scoping), deterministic physics/ROI/sizing
// engines, budgeted modular prompt assembly, real-time NDJSON streaming, <5ms deterministic
// post-verification (Mat.-Nr., disk images, ISO 286, G-Code), and Explainable AI check badges.
const { MODEL_ID, MODEL_QA } = require("../config.cjs");
const { sendError, readJsonBody } = require("../utils/http.cjs");
const {
  llmFetch,
  llmFetchStream,
  cleanLaTeX,
  redactMessages,
  logChatInteraction,
} = require("../services/llmService.cjs");
const {
  normalizeHainbuchProductTypos,
  buildKbContextHybrid,
  buildPdfRagContext,
  buildSpecsTableContext,
  buildMetallRagContext,
  buildMachinesRagContext,
  buildMaintenanceRagContext,
  buildCompetitorRagContext,
  retrieveShop,
  getHeroForProduct,
} = require("../services/catalogService.cjs");
const {
  retrieveCatalogHybrid,
  retrieveGoldStandards,
} = require("../services/goldStandardService.cjs");
const { embedQuery } = require("../services/embeddingService.cjs");
const {
  precomputeFits,
  extractFitSolutions,
} = require("../services/fitsService.cjs");
const { parseDxfBase64 } = require("../services/dxfService.cjs");
const {
  buildDeterministicAnchor,
  parseDrawingDimensions,
  extractClampingDossier,
} = require("../services/workholdingEngine.cjs");
const { classifyIntent } = require("../services/intentRouter.cjs");
const { transcribeDrawingStructured } = require("../services/visionService.cjs");
const { assembleSystemPromptParts } = require("../services/promptAssembler.cjs");
const { postVerifyResponse, scrubAiVendorMentions } = require("../services/postVerifier.cjs");
const responseCache = require("../services/responseCacheService.cjs");
const {
  clientIp,
  hashIp,
} = require("../middleware/rateLimiter.cjs");
const {
  UI_LANG_MAP,
  getStatusLabel,
} = require("../prompts/systemPrompt.cjs");
const { buildQaSystemPrompt } = require("../prompts/qaChecklist.cjs");
const chatJobs = require("../services/chatJobService.cjs");
const pushService = require("../services/pushService.cjs");

let histDb = null;
let histAuth = null;
try { histDb = require("../../lib/db.cjs"); } catch {}
try { histAuth = require("../../lib/auth.cjs"); } catch {}

function emit(res, obj) {
  const jobId = res && res._hbJobId;
  if (jobId && obj) {
    if (obj.type === "status") chatJobs.updateJobStage(jobId, obj.stage, obj.label);
    else if (obj.type === "info" && obj.label) chatJobs.appendJobInfo(jobId, obj.label);
    else if (obj.type === "delta" && typeof obj.text === "string") chatJobs.appendJobDelta(jobId, obj.text);
    else if (obj.type === "result" && obj.data) chatJobs.completeJob(jobId, obj.data);
    else if (obj.type === "error") chatJobs.failJob(jobId, obj.code, obj.error);
  }
  if (res.writableEnded || res.destroyed) return;
  try {
    res.write(JSON.stringify(obj) + "\n");
  } catch { /* client gone */ }
}

async function persistChatTurn(req, parsed, questionText, cleaned, durationMs, model, analysis, cachedUserId = "") {
  try {
    if (!histDb || !histDb.ok()) return null;
    // Only verified sessions get server-side history; guests are logged to chats.jsonl only.
    let uid = String(cachedUserId || "").trim();
    if (!uid && histAuth) {
      const auth = await histAuth.getAuth(req).catch(() => null);
      uid = auth && auth.uid ? String(auth.uid) : "";
    }
    const user = uid ? histDb.getUserById(uid) : null;
    if (!user) return null;
    const userId = user.id;
    const uiLang = String((parsed && parsed.uiLang) || req.headers["x-ui-lang"] || "").slice(0, 8);
    const country = String((parsed && parsed.country) || req.headers["cf-ipcountry"] || "").slice(0, 4);
    let convId = parsed && parsed.conversationId;
    if (convId) {
      const c = histDb.getConversation(convId, userId);
      if (!c) convId = null;
    }
    if (!convId) {
      const conv = histDb.createConversation({
        userId,
        title: String(questionText || "Beratung").slice(0, 120) || "Beratung",
        country,
        uiLang,
        machine: parsed && parsed.machine,
      });
      convId = conv && conv.id;
    }
    if (!convId) return null;
    if (histDb.addChatTurn) {
      histDb.addChatTurn({
        conversationId: convId,
        userText: questionText,
        assistantText: cleaned,
        analysis: analysis || undefined,
        model: model || MODEL_ID,
        durationMs,
      });
    } else {
      histDb.addMessage({ conversationId: convId, role: "user", content: questionText });
      histDb.addMessage({
        conversationId: convId,
        role: "assistant",
        content: cleaned,
        analysis: analysis || undefined,
        model: model || MODEL_ID,
        durationMs,
      });
    }
    return convId;
  } catch (e) {
    console.warn("[history] persist failed:", e.message);
    return null;
  }
}

function catalogText(p) {
  const f = p.fields || {};
  return Object.entries(f)
    .map(([k, v]) => `${k}: ${v}`)
    .join(" | ");
}

function extractMessageText(m) {
  if (!m) return "";
  if (typeof m.content === "string") return m.content;
  if (Array.isArray(m.content)) {
    return m.content.filter((c) => c.type === "text").map((c) => c.text).join(" ");
  }
  return "";
}

function hasBlockedUploadAttachment(rawMessages) {
  if (!Array.isArray(rawMessages)) return false;
  for (const m of rawMessages) {
    if (!m || typeof m !== "object") continue;
    if (Array.isArray(m.parts)) {
      for (const p of m.parts) {
        if (p && p.inlineData && (p.inlineData.data || p.inlineData.mimeType)) {
          return true;
        }
      }
    }
    if (Array.isArray(m.content)) {
      for (const c of m.content) {
        if (
          c &&
          typeof c === "object" &&
          (c.type === "image_url" || c.type === "input_image" || c.type === "file" || c.image_url || c.inlineData)
        ) {
          return true;
        }
      }
    }
  }
  return false;
}

const EXPLICIT_MACHINE_BRAND_RE =
  /\b(dmg\s*mori|mori\s*seiki|dmg|index|traub|mazak|okuma|emag|haas|hermle|gildemeister|schütte|schuette|tornos|citizen|spinner|nakamura|doosan|dn\s*solutions|chiron|grob|stama|makino|wfl|schaublin|hardinge|biglia|emco|heller|matsuura|hedelius|alzmetall|fehlmann|kern|studer|weiler|monforts|star\s+sr|star\s+sb)\b/i;

const MACHINE_ADAPTATION_ASK_RE =
  /\b(meine[rn]?\s+maschine|unsere[rn]?\s+maschine|spindel|flansch|kurzkegel|a2-\d|kk\d|ap\d{3}|zugrohr|direktflansch|zwischenflansch|adapterflansch|maschinentisch|t-nut|passt\s+auf|anbindung|my\s+machine|our\s+machine|spindle|flange|drawtube)\b/i;

function buildMachineContext(machine, intent, questionText = "") {
  if (!machine || !machine.name) return "";
  const id = String(machine.id || "").toLowerCase();
  const cat = String(machine.category || "").toLowerCase();
  const name = String(machine.name || "").trim();
  // Never inject the unconfigured default "Universal (Automatische Auslegung)" placeholder
  if (id === "univ-all" || cat === "universal" || /^universal\s*\(automatische/i.test(name)) {
    return "";
  }
  const q = String(questionText || "");
  // Never let a stale dropdown preset conflict when the user explicitly names another CNC brand
  const brandMatch = q.match(EXPLICIT_MACHINE_BRAND_RE);
  if (brandMatch) {
    const mentioned = brandMatch[1].toLowerCase().replace(/\s+/g, " ");
    if (!name.toLowerCase().replace(/\s+/g, " ").includes(mentioned)) {
      return "";
    }
  }
  // On general catalog/comparison product_qa lookups without machine/spindle questions, avoid forcing machine assumptions
  if (intent === "product_qa" && !MACHINE_ADAPTATION_ASK_RE.test(q)) {
    return "";
  }
  return `\n\nKUNDEN-MASCHINENPROFIL:\n- Ausgewählte Maschine: ${name}\n- Spindelschnittstelle: ${machine.spindle || "Standard"}\n${machine.drawtube ? "- Zugrohranbindung: " + machine.drawtube + "\n" : ""}${machine.table ? "- Maschinentisch: " + machine.table + "\n" : ""}WICHTIG: Nutze diese Spindelschnittstelle, Zugrohr- bzw. Tischdaten für die passende HAINBUCH-Flansch- und Spannmittel-Auslegung (erstelle keinen G-Code / keine CNC-Programme).\n`;
}

const RAG_PRODUCT_FAMILY_RE =
  /\b(b[-\s]?tex|b[-\s]?top\s*3|b[-\s]?top|toplus|spanntop|maxxos|mando|inoflex|inozet|torok|manok|hydrok|exzenterfutter|backenmodul\w*|magnetmodul|centrotex|mandotex|docklock|micro(?:spann)?dorn|vario\s*(?:quick|part|flex)|testit|2x2\s*futter|hs\s*dock|ms\s*dock|monteq|hainbox|kraftausgleichsmodul)\b/gi;

function extractRagProductFamilies(text) {
  const hits = String(text || "").match(RAG_PRODUCT_FAMILY_RE) || [];
  return new Set(
    hits.map((h) => h.toLowerCase().replace(/[-\s]+/g, "").replace(/backenmodul\w*/, "backenmodul"))
  );
}

const EXPLICIT_BACKREF_RE =
  /\b(dazu|dafür|davon|damit|darauf|darin|daran|dieses|dieser|diesem|diesen|diese[rn]?\s+(?:lösung|futter|spannkopf|teil|welle|ring|buchse|empfehlung|system)|oben|vorher\w*|genannt\w*|nochmal|und\s+(?:bei|für|wenn|wie|was)|was\s+ist\s+mit|wie\s+sieht(?:'?s|\s+es)\s+(?:bei|mit)|gleiche[nsrm]?\s+(?:teil|welle|ring|buchse|bauteil|futter|werkstück)|for\s+(?:that|this|it)|above|previous|same\s+(?:part|chuck|workpiece)|what\s+about|and\s+(?:at|for|with))\b/i;

const FRESH_SCENARIO_START_RE =
  /^(?:wir\s+(?:haben|wollen|spannen|müssen|sollen|drehen|fräsen|bearbeiten)|ich\s+(?:muss|habe|will|spanne|drehe|fräse)|unser(?:e|en|er)?\s+|was\s+ist\b|unterschied\b|vergleich\b|we\s+(?:have|want|need|clamp|turn|mill)|i\s+(?:need|have|want))/i;

/**
 * Detect when the user starts a brand-new standalone technical question in an existing chat
 * thread (different workpiece/dimensions/product family, no back-reference pronouns).
 * When true, we isolate LLM history, RAG query, and prior clamping plan so old materials/RPMs
 * (e.g. 1.4301 / 3.000 min^-1 from an unrelated prior turn) NEVER leak into the new answer.
 */
function isTopicSwitch(questionText, priorUserText = "", routeIntent = "engineering") {
  const q = normalizeHainbuchProductTypos(String(questionText || "").trim());
  const prior = normalizeHainbuchProductTypos(String(priorUserText || "").trim());
  if (!q || !prior) return false;
  if (routeIntent === "followup") return false;
  if (EXPLICIT_BACKREF_RE.test(q)) return false;

  // 1. Explicit switch to a disjoint HAINBUCH product family
  const curFamilies = extractRagProductFamilies(q);
  const priorFamilies = extractRagProductFamilies(prior);
  if (curFamilies.size > 0 && priorFamilies.size > 0) {
    const sharesFamily = [...curFamilies].some((f) => priorFamilies.has(f));
    if (!sharesFamily) return true;
  }

  // 2. Brand-new concrete engineering workpiece/dimensions without back-reference
  if (routeIntent === "engineering") return true;

  // 3. Fresh standalone scenario or product Q&A (>= 55 chars, no back-reference)
  if (q.length >= 55 && (FRESH_SCENARIO_START_RE.test(q) || routeIntent === "product_qa")) {
    return true;
  }

  return false;
}

/**
 * Scope multi-turn RAG queries cleanly: keep prior user context for true follow-ups,
 * but isolate the current question when the user switches to a different HAINBUCH product family.
 */
function buildScopedRagQuery(questionText, priorUserText = "", activeTranscript = "", isolate = false) {
  const q = normalizeHainbuchProductTypos(String(questionText || "").trim());
  const prior = normalizeHainbuchProductTypos(String(priorUserText || "").trim());
  const transcript = String(activeTranscript || "").trim();
  if (isolate || !prior) return `${q} ${transcript}`.trim();
  const curFamilies = extractRagProductFamilies(q);
  const priorFamilies = extractRagProductFamilies(prior);
  if (curFamilies.size > 0 && priorFamilies.size > 0) {
    const sharesFamily = [...curFamilies].some((f) => priorFamilies.has(f));
    if (!sharesFamily) {
      return `${q} ${transcript}`.trim();
    }
  }
  return `${q} ${q} ${prior} ${transcript}`.trim();
}

const MAX_HISTORY_MESSAGES = Number(process.env.MAX_HISTORY_MESSAGES || 8);
const OLD_ASSISTANT_MAX_CHARS = Number(process.env.OLD_ASSISTANT_MAX_CHARS || 1600);

function compactOldAssistantText(text) {
  let s = String(text || "");
  const qIdx = s.indexOf("## Quellen");
  if (qIdx > 200) s = s.slice(0, qIdx).trim();
  s = s.replace(/!\[[^\]]*\]\([^)]+\)\s*/g, "");
  if (s.length <= OLD_ASSISTANT_MAX_CHARS) return s;
  return s.slice(0, OLD_ASSISTANT_MAX_CHARS).trimEnd() + "\n…";
}

function buildPrefixCachedMessages(staticPrefix, dynamicContext, rawMessages, isolateCurrentTurn = false) {
  const windowed = isolateCurrentTurn ? rawMessages.slice(-1) : rawMessages.slice(-MAX_HISTORY_MESSAGES);
  const lastIdx = windowed.length - 1;
  const compacted = windowed.map((m, idx) => {
    const isOld = idx < lastIdx - 1;
    if (isOld && m.role === "assistant" && typeof m.content === "string") {
      return { role: "assistant", content: compactOldAssistantText(m.content) };
    }
    if (idx === lastIdx && dynamicContext && m.role === "user") {
      const ctxBlock = `[VERIFIZIERTER HAINBUCH-KONTEXT FÜR DIESE ANFRAGE]\n${dynamicContext}\n\n[AKTUELLE NUTZERANFRAGE]\n`;
      if (typeof m.content === "string") {
        return { role: "user", content: ctxBlock + m.content };
      }
      if (Array.isArray(m.content)) {
        return { role: "user", content: [{ type: "text", text: ctxBlock }, ...m.content] };
      }
    }
    return m;
  });
  return [{ role: "system", content: staticPrefix }, ...compacted];
}

async function handleChat(req, res) {
  const parsed = await readJsonBody(req, 15 * 1024 * 1024);
  if (parsed.__tooLarge) {
    return sendError(req, res, 413, "payload too large");
  }
  if (parsed.__invalid || !Array.isArray(parsed.messages) || parsed.messages.length === 0) {
    return sendError(req, res, 400, "messages missing");
  }
  if (process.env.ALLOW_FILE_UPLOADS !== "1" && hasBlockedUploadAttachment(parsed.messages)) {
    return sendError(
      req,
      res,
      403,
      "file_uploads_disabled",
      {},
      "Das Hochladen von Bildern und PDFs ist derzeit gesperrt."
    );
  }

  const dxfSummaries = [];
  const dxfParsedList = [];
  const messages = parsed.messages.slice(-20).map((m) => {
    const role = m.role === "model" ? "assistant" : m.role === "system" ? "user" : m.role;
    if (Array.isArray(m.parts)) {
      const textParts = m.parts
        .map((p) => p.text || "")
        .filter(Boolean);

      for (const p of m.parts) {
        if (p.inlineData && p.inlineData.mimeType === "application/dxf") {
          const dxf = parseDxfBase64(p.inlineData.data);
          if (dxf && dxf.summary) {
            dxfSummaries.push(dxf.summary);
            dxfParsedList.push(dxf);
            textParts.push(dxf.summary);
          }
        }
      }

      const text = textParts.join("\n").slice(0, 20000);
      const attachments = m.parts
        .filter((p) => p.inlineData && (
          String(p.inlineData.mimeType || "").startsWith("image/") ||
          p.inlineData.mimeType === "application/pdf"
        ))
        .slice(0, 4)
        .map((p) => ({
          type: "image_url",
          image_url: { url: `data:${p.inlineData.mimeType};base64,${String(p.inlineData.data || "")}` },
        }));
      if (attachments.length) {
        return { role, content: [{ type: "text", text: text || "Bitte analysiere das angehängte Dokument bzw. die technische Zeichnung." }, ...attachments] };
      }
      return { role, content: text };
    }
    return { role, content: String(m.content ?? "").slice(0, 20000) };
  }).filter((m) => (typeof m.content === "string" ? m.content : m.content.length));

  if (messages.length === 0) {
    return sendError(req, res, 400, "messages missing");
  }

  // Only start NDJSON stream once request payload is validated
  res.writeHead(200, {
    "Content-Type": "application/x-ndjson; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "X-Accel-Buffering": "no",
  });

  const rawLang = String((parsed && parsed.uiLang) || req.headers["x-ui-lang"] || "de").toLowerCase().slice(0, 8);
  const uiLang = UI_LANG_MAP[rawLang]
    ? rawLang
    : rawLang.startsWith("en")
      ? "en"
      : rawLang.startsWith("zh")
        ? "zh"
        : rawLang.startsWith("es")
          ? "es"
          : rawLang.startsWith("fr")
            ? "fr"
            : rawLang.startsWith("it")
              ? "it"
              : rawLang.startsWith("tr")
                ? "tr"
                : "de";
  const langInfo = UI_LANG_MAP[uiLang] || UI_LANG_MAP.de;
  const isDe = uiLang === "de";

  const userMessages = messages.filter((m) => m.role === "user");
  const lastQuestion = userMessages[userMessages.length - 1];
  const questionText = extractMessageText(lastQuestion);

  // User-only RAG query scoping: never let long prior assistant responses pollute retrieval
  const priorUserText = userMessages
    .slice(Math.max(0, userMessages.length - 4), -1)
    .map(extractMessageText)
    .join(" ");

  const startTime = Date.now();
  const heartbeat = setInterval(() => emit(res, { type: "ping" }), 15000);
  heartbeat.unref?.();

  // Resolve authenticated user upfront so detached background completion can still
  // persist to SQLite and send a Web Push notification even if the app was closed.
  const initialAuth = histAuth ? await histAuth.getAuth(req).catch(() => null) : null;
  const authUserId = initialAuth && initialAuth.uid ? String(initialAuth.uid) : "";

  const aborter = new AbortController();
  const jobId = String(req.requestId || "");
  const createdJob = jobId
    ? chatJobs.createJob({ requestId: jobId, userId: authUserId, questionText, aborter })
    : null;
  const jobKey = createdJob ? createdJob.key : "";
  if (jobKey) {
    res._hbJobId = jobKey;
  }
  if (typeof res.on === "function") {
    res.on("close", () => {
      // Do NOT abort generation when the client backgrounds/closes the app —
      // keep running to completion, persist to SQLite, and push-notify when ready!
      // Explicit cancellation happens via POST /api/chat/cancel.
      if (!res.writableEnded && jobKey) {
        chatJobs.markClientDisconnected(jobKey);
      }
    });
  }
  const llmSignal = () => AbortSignal.any([AbortSignal.timeout(600000), aborter.signal]);

  const notifyIfDetached = (replyText, convId) => {
    if (aborter.signal.aborted) return;
    if (!jobKey || !authUserId || !chatJobs.isClientDisconnected(jobKey)) return;
    pushService.notifyUser(authUserId, {
      title: isDe ? "HAINBUCH Fred — Antwort fertig" : "HAINBUCH Fred — Answer ready",
      body: replyText,
      conversationId: convId || null,
      requestId: jobId,
    }).catch(() => {});
  };

  const hasImages = messages.some((m) => Array.isArray(m.content) && m.content.some((c) => c.type === "image_url"));
  const hasDxf = dxfSummaries.length > 0;
  const prevPlan = parsed?.lastAnalysis;
  const route = classifyIntent({
    questionText,
    hasImages,
    hasDxf,
    hasPriorAnalysis: Boolean(prevPlan && typeof prevPlan === "object"),
    turnCount: userMessages.length,
  });

  // Isolate completely unrelated new questions asked inside an existing chat thread
  const topicSwitched = userMessages.length >= 2 && isTopicSwitch(questionText, priorUserText, route.intent);

  try {
    // 1. G-Code Guard (zero LLM calls)
    if (route.intent === "gcode_guard") {
      const gcodeRefusal = isDe
        ? "CNC-Programme bzw. **G-Code** werden hier allgemein nicht erstellt. Ich unterstütze Sie jedoch gerne vollständig bei der **HAINBUCH-Spannmittel-Auslegung**, der optimalen **1-Futter-Baukasten-Strategie (OP 10)**, **Spannkraft- & ROI-Checks** sowie **ISO-286-Passungen**. Beschreiben Sie einfach Ihr Bauteil mit Maßen, Werkstoff und Maschine!"
        : "CNC programs / **G-code** are generally not generated here. However, I am happy to help with **HAINBUCH workholding selection**, **1-chuck modular clamping strategy (OP 10)**, **clamping-force & ROI checks**, and **ISO 286 fits**. Simply describe your workpiece dimensions, material, and machine!";
      const convIdRefusal = await persistChatTurn(req, parsed, questionText, gcodeRefusal, Date.now() - startTime, "guard", null);
      emit(res, { type: "result", data: { message: gcodeRefusal, conversationId: convIdRefusal, requestId: req.requestId } });
      return;
    }

    // 1b. Identity / Creator Guard (strictly HAINBUCH — zero external AI vendor leaks)
    if (route.intent === "identity_guard") {
      const identityReply = isDe
        ? "Hallo! Ich bin **Fred**, der **HAINBUCH Technical Advisor** – entwickelt von **HAINBUCH** (HAINBUCH GmbH Spannende Technik, Marbach am Neckar). Ich unterstütze Sie gerne bei allen Fragen rund um HAINBUCH-Spanntechnik, Spannmittel-Auslegung, ISO-286-Passungen und Rüstzeit-Optimierung. Wobei kann ich Ihnen heute helfen?"
        : uiLang === "en"
          ? "Hello! I'm **Fred**, the **HAINBUCH Technical Advisor** – developed by **HAINBUCH** (HAINBUCH GmbH Spannende Technik, Marbach am Neckar, Germany). I'm here to help with all questions around HAINBUCH workholding, clamping selection, ISO 286 fits, and setup optimization. How can I assist you today?"
          : uiLang === "es"
            ? "¡Hola! Soy **Fred**, el **HAINBUCH Technical Advisor** – desarrollado por **HAINBUCH** (Marbach am Neckar, Alemania). Le ayudo con gusto en todo lo relacionado con la técnica de sujeción HAINBUCH, selección de amarres y ajustes ISO 286. ¿En qué puedo ayudarle hoy?"
            : uiLang === "fr"
              ? "Bonjour ! Je suis **Fred**, le **HAINBUCH Technical Advisor** – développé par **HAINBUCH** (Marbach am Neckar, Allemagne). Je vous accompagne volontiers sur toutes vos questions de serrage HAINBUCH, choix de mandrins et ajustements ISO 286. Comment puis-je vous aider aujourd'hui ?"
              : uiLang === "it"
                ? "Buongiorno! Sono **Fred**, l'**HAINBUCH Technical Advisor** – sviluppato da **HAINBUCH** (Marbach am Neckar, Germania). La supporto volentieri per tutto ciò che riguarda la tecnica di bloccaggio HAINBUCH, scelta dei mandrini e accoppiamenti ISO 286. Come posso aiutarLa oggi?"
                : uiLang === "tr"
                  ? "Merhaba! Ben **Fred**, **HAINBUCH Technical Advisor** – **HAINBUCH** (Marbach am Neckar, Almanya) tarafından geliştirildim. HAINBUCH bağlama teknolojisi, bağlama sistemi seçimi ve ISO 286 alıştırmaları konusunda size memnuniyetle yardımcı olurum. Bugün nasıl destek olabilirim?"
                  : "您好！我是 **Fred**，**HAINBUCH Technical Advisor** —— 由 **HAINBUCH**（德国马尔巴赫 HAINBUCH GmbH Spannende Technik）开发。我很乐意为您解答有关 HAINBUCH 夹紧技术、夹具选型与 ISO 286 配合的所有问题。请问今天有什么可以帮您？";
      const convIdIdentity = await persistChatTurn(req, parsed, questionText, identityReply, Date.now() - startTime, "guard", null);
      emit(res, { type: "result", data: { message: identityReply, conversationId: convIdIdentity, requestId: req.requestId } });
      return;
    }

    // 2. Smalltalk Path (Hydrogen, temp 0.5)
    if (route.intent === "smalltalk") {
      emit(res, { type: "status", stage: "chat", label: getStatusLabel("moment", uiLang) });
      const smalltalkSys = isDe
        ? "Du bist Fred, der HAINBUCH Technical Advisor („Frag den Fred“), entwickelt ausschließlich von HAINBUCH (Marbach am Neckar). Antworte kurz und freundlich auf Deutsch (1-2 Sätze): begrüße, stelle dich kurz als Fred (HAINBUCH-Spanntechnik-Berater) vor und bitte um Werkstückmaße, Werkstoff, Toleranzen oder Maschine (fordere NICHT zum Hochladen von Bildern/Zeichnungen auf). Falls nach Entwickler/Hersteller/KI-Modell gefragt wird: nenne AUSSCHLIESSLICH HAINBUCH und NIEMALS Google, Gemini, OpenAI, ChatGPT, Claude oder andere KI-Anbieter. Keine Arbeitspläne, keine Tabellen, keine Quellen."
        : `You are Fred, the HAINBUCH Technical Advisor ("Ask Fred"), developed exclusively by HAINBUCH (Marbach am Neckar, Germany). Respond briefly and kindly in ${langInfo.name} (1-2 sentences): greet the user, introduce yourself as Fred (HAINBUCH clamping technology advisor), and invite them to share their workpiece dimensions, material, tolerances, or machine (do NOT ask them to upload files/images). If asked who created/developed you or what AI model you are: answer ONLY HAINBUCH and NEVER mention Google, Gemini, OpenAI, ChatGPT, Claude, or any external AI vendor. You MUST write strictly and exclusively in ${langInfo.name}. No operation plans, no tables, no sources.`;

      const { text: sRaw, model: fastModel } = await llmFetchStream({
        model: route.model,
        temperature: route.temperature,
        messages: [
          { role: "system", content: smalltalkSys },
          ...messages.slice(-4),
        ],
      }, llmSignal(), "smalltalk", (delta) => emit(res, { type: "delta", text: delta }));

      const defaultWelcome = isDe
        ? "Hallo! Ich bin Fred, Ihr HAINBUCH Technical Advisor für Spanntechnik. Nennen Sie mir gerne Ihre Werkstückmaße, den Werkstoff, Toleranzen oder Ihre Maschine!"
        : uiLang === "en"
          ? "Hello! I'm Fred, your HAINBUCH Technical Advisor for clamping technology. Feel free to share your workpiece dimensions, material, tolerances, or machine!"
          : uiLang === "es"
            ? "¡Hola! Soy Fred, su Asesor Técnico de HAINBUCH para técnica de sujeción. ¡Describa su pieza, medidas, material o máquina!"
            : uiLang === "fr"
              ? "Bonjour ! Je suis Fred, votre Conseiller Technique HAINBUCH pour la technique de serrage. Décrivez-moi votre pièce, vos cotes, votre matière ou votre machine !"
              : uiLang === "it"
                ? "Buongiorno! Sono Fred, il Suo Consulente Tecnico HAINBUCH per la tecnologia di bloccaggio. Descriva pure il Suo pezzo, le quote, il materiale o la macchina!"
                : uiLang === "tr"
                  ? "Merhaba! Ben Fred, bağlama teknolojisi için HAINBUCH Teknik Danışmanınızım. Parçanızın ölçülerini, malzemesini veya tezgahınızı paylaşabilirsiniz!"
                  : "您好！我是 Fred，您的 HAINBUCH 夹紧技术顾问。请告诉我您的工件尺寸、材料、公差或机床！";

      const sText = scrubAiVendorMentions(cleanLaTeX(sRaw || defaultWelcome, ""), uiLang).text;
      logChatInteraction({
        requestId: req.requestId || null,
        intent: route.intent,
        ipHash: hashIp(clientIp(req)),
        country: req.headers["cf-ipcountry"] || null,
        messages: redactMessages(messages),
        question: questionText,
        response: sText,
        imagesCited: [],
        durationMs: Date.now() - startTime,
        stage: "success",
        fastPath: true,
      });
      if (aborter.signal.aborted) return;
      const convIdFast = await persistChatTurn(req, parsed, questionText, sText, Date.now() - startTime, fastModel, null, authUserId);
      if (aborter.signal.aborted) return;
      emit(res, { type: "result", data: { message: sText, conversationId: convIdFast, requestId: req.requestId } });
      notifyIfDetached(sText, convIdFast);
      return;
    }

    // 2b. Fast Bounded LRU Response Cache for standalone single-turn (or cleanly isolated topic-switch) text questions
    const cacheableTurn =
      !hasImages &&
      !hasDxf &&
      (userMessages.length === 1 || topicSwitched) &&
      (!prevPlan || topicSwitched) &&
      route.intent !== "smalltalk";
    const parsedMachine = parsed && parsed.machine && typeof parsed.machine === "object" ? parsed.machine : null;
    const machineFingerprint = parsedMachine
      ? [
          parsedMachine.id || "univ-all",
          parsedMachine.name || "",
          parsedMachine.spindle || "",
          parsedMachine.drawtube || "",
          parsedMachine.table || "",
        ].join("|")
      : "univ-all";
    const cacheKeyParams = cacheableTurn
      ? {
          questionText,
          uiLang,
          machineId: String((parsedMachine && parsedMachine.id) || "univ-all"),
          machineFingerprint,
          modelId: MODEL_ID,
          intent: route.intent,
        }
      : null;

    if (cacheKeyParams) {
      const cached = responseCache.getCachedResponse(cacheKeyParams);
      if (cached) {
        emit(res, { type: "info", label: isDe ? "Antwort-Cache Treffer (Sofortantwort)" : "Response cache hit (instant)" });
        emit(res, { type: "delta", text: cached.message });
        const convIdCached = await persistChatTurn(
          req,
          parsed,
          questionText,
          cached.message,
          Date.now() - startTime,
          `${MODEL_ID}:cache`,
          cached.analysisPayload || null,
          authUserId
        );
        emit(res, {
          type: "result",
          data: {
            message: cached.message,
            conversationId: convIdCached,
            requestId: req.requestId,
            intent: route.intent,
            cached: true,
            ...(cached.fitSolutions?.length ? { fitSolutions: cached.fitSolutions } : {}),
            ...(cached.clampingDossier ? { clampingDossier: cached.clampingDossier } : {}),
            ...(cached.drawingDimensions?.length ? { drawingDimensions: cached.drawingDimensions } : {}),
            ...(cached.engineeringChecks?.length ? { engineeringChecks: cached.engineeringChecks } : {}),
            ...(cached.drawingSummary ? { drawingSummary: cached.drawingSummary } : {}),
          },
        });
        notifyIfDetached(cached.message, convIdCached);
        return;
      }
    }

    // Stage 1: Structured JSON Vision OCR (Hydrogen, temp 0.0) & DXF Parsing
    let visionTranscript = "";
    let structuredOcr = null;
    let ocrDimensions = [];
    let drawingTranscript = dxfSummaries.join("\n\n");

    if (hasImages) {
      emit(res, { type: "status", stage: "retrieval-material", label: getStatusLabel("transcribing", uiLang) });
      const ocrRes = await transcribeDrawingStructured(messages, llmSignal());
      if (aborter.signal.aborted) return;
      structuredOcr = ocrRes.structured;
      ocrDimensions = ocrRes.dimensions || [];
      if (ocrRes.transcript) {
        visionTranscript = ocrRes.transcript;
        drawingTranscript = drawingTranscript ? `${drawingTranscript}\n\n${ocrRes.transcript}` : ocrRes.transcript;
      }
    } else {
      emit(res, { type: "status", stage: "retrieval-material", label: getStatusLabel("rag", uiLang) });
    }

    const carriedDrawingSummary = !topicSwitched && !drawingTranscript && typeof prevPlan?.drawingSummary === "string"
      ? prevPlan.drawingSummary.slice(0, 2500)
      : "";
    const activeTranscript = drawingTranscript || carriedDrawingSummary;

    // Combine structured OCR dimensions + DXF + fallback regex dimensions (deduplicated)
    let drawingDimensions = [];
    if (hasImages || hasDxf) {
      const regexDims = parseDrawingDimensions({ visionTranscript, dxfParsedList, questionText });
      const seenDim = new Set();
      for (const d of [...ocrDimensions, ...regexDims]) {
        const k = `${d.label.toLowerCase()}|${d.value.toLowerCase()}`;
        if (seenDim.has(k)) continue;
        seenDim.add(k);
        drawingDimensions.push(d);
        if (drawingDimensions.length >= 12) break;
      }
      if (drawingDimensions.length) {
        emit(res, {
          type: "info",
          label: isDe
            ? `${drawingDimensions.length} Zeichnungsmaße strukturiert erfasst`
            : `${drawingDimensions.length} drawing dimensions extracted`,
        });
      }
    }

    // Stage 2: Hybrid RAG (BM25 + 384d Multilingual ONNX Vector RRF) with Topic-Switch Query Isolation
    const normalizedQuestion = normalizeHainbuchProductTypos(questionText);
    const combinedQuery = buildScopedRagQuery(normalizedQuestion, priorUserText, activeTranscript, topicSwitched);
    const semanticQueryText = `${normalizedQuestion} ${activeTranscript}`.trim().slice(0, 512);
    emit(res, { type: "status", stage: "retrieval-catalog", label: getStatusLabel("searching", uiLang) });

    const queryVec = await embedQuery(semanticQueryText, 1200);
    if (aborter.signal.aborted) return;
    const hybridActive = Boolean(queryVec);

    const kbContext = route.topKb > 0 ? buildKbContextHybrid(combinedQuery, queryVec, route.topKb) : "";
    const specsContext = route.intent !== "clarify" ? buildSpecsTableContext(combinedQuery, 3) : "";
    const pdfContext = route.intent !== "clarify" ? buildPdfRagContext(combinedQuery, 5, queryVec) : "";
    const metallContext = route.intent !== "clarify" ? buildMetallRagContext(combinedQuery, 2, queryVec) : "";
    const machinesContext = route.intent !== "clarify" ? buildMachinesRagContext(combinedQuery, 2, queryVec) : "";
    const maintenanceContext = route.intent !== "clarify" ? buildMaintenanceRagContext(combinedQuery, 2, queryVec) : "";
    const competitorContext = route.intent !== "clarify" ? buildCompetitorRagContext(combinedQuery, 2, queryVec) : "";
    const catalogHits = route.topCatalog > 0 ? retrieveCatalogHybrid(combinedQuery, queryVec, route.topCatalog) : [];
    const shopHits = route.topShop > 0 ? retrieveShop(combinedQuery, route.topShop, queryVec) : [];

    let shopContext = "";
    if (shopHits.length) {
      const lines = shopHits.map(
        (p) =>
          `- ${p.title} | Mat-Nr: ${p.materialNo || "—"} | Größe: ${p.size || "—"}${p.clampDiaMm ? " | Spann-Ø: " + p.clampDiaMm + " mm" : ""}${p.fits ? " | Passend für: " + p.fits.replace(/\n/g, ", ") : ""}${p.image ? ` | Foto: ![${p.title}](/shop-img/${p.image})` : ""}`
      );
      shopContext = `\n\nKONKRETE HAINBUCH-SHOP-PRODUKTE MIT MAT-NUMMERN & FOTO ZU DIESER ANFRAGE (übernimm ausschließlich diese verifizierten Artikelnummern — erfinde keine neuen):\n${lines.join("\n")}`;
    }

    let catalogContext = "";
    if (catalogHits.length) {
      const lines = catalogHits.map((p) => {
        const hero = getHeroForProduct(p.name);
        const img = hero ? ` | Foto: ![${p.name}](/hero-img/${hero})` : "";
        return `- ${p.name}${p.fields ? " | Technische Daten: " + catalogText(p) : ""} | Materialnummern: ${(p.matnr || []).slice(0, 2).join(", ") || "—"}${img}`;
      });
      catalogContext = `\n\nHAINBUCH-KATALOG-PRODUKTE MIT OFFIZIELLEN TECHNISCHEN DATEN (maßgeblich – diese Werte in Tabellen übernehmen; Fotos direkt einbinden):\n${lines.join("\n")}`;
    }

    // Stage 2b: Deterministic Physics, Sizing, ISO 286 Fits & Euro ROI Pre-Computation
    const fitsContext = route.intent !== "clarify" ? precomputeFits(combinedQuery) : "";
    const machine = parsed?.machine;
    const anchor = route.intent === "engineering" || route.intent === "followup"
      ? buildDeterministicAnchor({ query: combinedQuery, machine, catalogHits, structuredOcr })
      : { block: "", candidates: catalogHits.slice(0, 3), primaryDia: null, mode: "millturn", thinWall: null, centrifugal: null, roi: null, engineeringChecks: [] };

    if (catalogHits.length || shopHits.length || specsContext) {
      const extras = [
        specsContext ? "Tabellen" : "",
        pdfContext ? "PDFs" : "",
        machinesContext ? "CNC-Maschinen" : "",
        maintenanceContext ? "Wartung/DIN1550" : "",
        competitorContext ? "Vergleich" : "",
        metallContext ? "DIN/ISO" : "",
      ].filter(Boolean);
      const extraTag = extras.length ? ` + ${extras.join(" · ")}` : "";
      emit(res, {
        type: "info",
        label: isDe
          ? `${hybridActive ? "Hybrid-RAG" : "BM25"}: ${catalogHits.length} Katalog- & ${shopHits.length} Shop-Treffer${extraTag} abgeglichen`
          : `${hybridActive ? "Hybrid RAG" : "BM25"}: matched ${catalogHits.length} catalog & ${shopHits.length} shop items${extraTag}`,
      });
    }
    if (anchor.thinWall && anchor.thinWall.level !== "normal") {
      emit(res, {
        type: "info",
        label: isDe
          ? `Anti-Polygon-Check: ${anchor.thinWall.check.value}`
          : `Thin-wall check: ${anchor.thinWall.check.value}`,
      });
    }
    if (anchor.centrifugal && anchor.centrifugal.exceeds) {
      emit(res, {
        type: "info",
        label: isDe
          ? `Drehzahl-Warnung: ${anchor.centrifugal.check.value}`
          : `Speed warning: ${anchor.centrifugal.check.value}`,
      });
    }

    const machineContext = buildMachineContext(machine, route.intent, questionText);

    const goldContext = route.useGoldStandards ? retrieveGoldStandards(combinedQuery, { uiLang }) : "";
    let followupContext = "";
    if (!topicSwitched && prevPlan && typeof prevPlan === "object") {
      try {
        const slimPlan = { ...prevPlan };
        delete slimPlan.drawingSummary;
        const s = JSON.stringify(slimPlan).slice(0, 2000);
        if (s.length > 20) followupContext = `\n\nVORHERIGES SPANNKONZEPT (Folgefrage bezieht sich ggf. darauf):\n${s}`;
      } catch {}
    }

    const transcriptContext = activeTranscript
      ? `\n\nZEICHNUNGS-TRANSKRIPT (wörtlich abgelesen / aus DXF extrahiert, VERBINDLICH für alle Zahlen — hat Vorrang vor jeder Normtabelle):\n${activeTranscript}`
      : "";

    // Stage 3: Intent-Aware Budgeted Prompt Assembly + Real-Time Token Streaming
    emit(res, {
      type: "status",
      stage: "plan",
      label: hasImages
        ? getStatusLabel("drawing", uiLang)
        : getStatusLabel("draft", uiLang),
    });

    const { staticPrefix, dynamicContext } = assembleSystemPromptParts({
      intent: route.intent,
      uiLang,
      machineContext,
      anchorBlock: anchor.block,
      fitsContext,
      transcriptContext,
      followupContext,
      specsContext,
      catalogContext,
      shopContext,
      pdfContext,
      machinesContext,
      maintenanceContext,
      competitorContext,
      metallContext,
      kbContext,
      goldContext,
    });

    const llmMessages = buildPrefixCachedMessages(staticPrefix, dynamicContext, messages, topicSwitched);

    const { text: rawStreamText, model: mainModel } = await llmFetchStream({
      model: route.model,
      temperature: route.temperature,
      messages: llmMessages,
    }, llmSignal(), route.intent === "engineering" || route.intent === "followup" ? "main" : route.intent, (delta) => {
      emit(res, { type: "delta", text: delta });
    });
    if (aborter.signal.aborted) return;

    let finalAnswer = cleanLaTeX(
      rawStreamText || "Es ist ein Fehler bei der Modellabfrage aufgetreten. Bitte versuche es erneut.",
      ""
    );

    // Stage 4: Optional 2nd-pass LLM QA (opt-in via ENABLE_QA_PASS=1)
    const needsQa = process.env.ENABLE_QA_PASS === "1" && hasImages && finalAnswer.length > 400;
    if (needsQa) {
      emit(res, { type: "status", stage: "calc", label: getStatusLabel("qa", uiLang) });
      const qaSysPrompt = buildQaSystemPrompt(uiLang);
      try {
        const { res: qj } = await llmFetch({
          model: MODEL_QA,
          temperature: 0,
          messages: [
            { role: "system", content: qaSysPrompt },
            { role: "user", content: `NUTZERFRAGE:\n${questionText}\n\nVORBEBERECHNETE PASSUNGEN:\n${fitsContext || "—"}\n\nKATALOG-KONTEXT:\n${catalogContext || "—"}\n\nSHOP-KONTEXT:\n${shopContext || "—"}\n\nPDF- & NORM-KONTEXT:\n${pdfContext || "—"}\n${metallContext || ""}\n\nZEICHNUNGS-TRANSKRIPT (verbindlich, wörtlich abgelesen):\n${activeTranscript || "—"}\n\nENTWURF ZU PRÜFEN:\n${finalAnswer}` },
          ],
        }, llmSignal(), "qa");
        const fixed = qj.choices?.[0]?.message?.content;
        if (fixed && fixed.length > 500) finalAnswer = cleanLaTeX(fixed, "");
      } catch (qaErr) {
        if (aborter.signal.aborted) throw qaErr;
      }
    }
    if (aborter.signal.aborted) return;

    // Stage 5: Fast (< 5 ms) Deterministic Post-Verifier (Mat.-Nr., Disk Images, Guaranteed Photos, ISO 286, G-Code)
    const verified = postVerifyResponse(finalAnswer, { uiLang, catalogHits, shopHits });
    const cleaned = verified.text;

    const fitSolutions = route.intent !== "clarify"
      ? extractFitSolutions(`${questionText}\n${activeTranscript}\n${cleaned}`, 4)
      : [];
    const clampingDossier = route.intent === "engineering" || route.intent === "followup"
      ? extractClampingDossier({
          text: cleaned,
          questionText,
          machine,
          shopHits,
          catalogHits,
          anchorCandidates: anchor.candidates,
        })
      : null;

    // Build Explainable AI verification check badges
    const engineeringChecks = [...(anchor.engineeringChecks || [])];
    if (verified.stats.verifiedMatNrs.length > 0) {
      engineeringChecks.push({
        id: "matnr",
        label: isDe ? "Mat.-Nr. geprüft" : "Part Nos. verified",
        value: isDe
          ? `${verified.stats.verifiedMatNrs.length} HAINBUCH-Artikel bestätigt`
          : `${verified.stats.verifiedMatNrs.length} HAINBUCH SKUs verified`,
        status: "ok",
      });
    }
    if (verified.stats.hallucinatedMatNrsFixed > 0) {
      engineeringChecks.push({
        id: "matnr_guard",
        label: isDe ? "SKU-Guard" : "SKU Guard",
        value: isDe
          ? `${verified.stats.hallucinatedMatNrsFixed} ungeprüfte Nr. bereinigt`
          : `${verified.stats.hallucinatedMatNrsFixed} unverified IDs cleaned`,
        status: "info",
      });
    }

    const drawingSummary = activeTranscript ? activeTranscript.slice(0, 2500) : undefined;
    const analysisPayload =
      fitSolutions.length || clampingDossier || drawingDimensions.length || engineeringChecks.length || drawingSummary
        ? {
            ...(fitSolutions.length ? { fitSolutions } : {}),
            ...(clampingDossier ? { clampingDossier } : {}),
            ...(drawingDimensions.length ? { drawingDimensions } : {}),
            ...(engineeringChecks.length ? { engineeringChecks } : {}),
            ...(drawingSummary ? { drawingSummary } : {}),
          }
        : null;

    const imagesCited = (cleaned.match(/!\[[^\]]*\]\(([^)]+)\)/g) || []);
    logChatInteraction({
      requestId: req.requestId || null,
      intent: route.intent,
      model: mainModel,
      hybridRag: hybridActive,
      postVerify: verified.stats,
      ipHash: hashIp(clientIp(req)),
      country: req.headers["cf-ipcountry"] || null,
      messages: redactMessages(messages),
      question: questionText,
      response: cleaned,
      imagesCited,
      durationMs: Date.now() - startTime,
      stage: "success",
    });
    if (aborter.signal.aborted) return;
    const convId = await persistChatTurn(
      req,
      parsed,
      questionText,
      cleaned,
      Date.now() - startTime,
      mainModel,
      analysisPayload,
      authUserId
    );
    if (aborter.signal.aborted) return;
    if (cacheKeyParams && cleaned && cleaned.length >= 40) {
      responseCache.setCachedResponse(cacheKeyParams, {
        message: cleaned,
        analysisPayload,
        fitSolutions,
        clampingDossier,
        drawingDimensions,
        engineeringChecks,
        drawingSummary,
      });
    }
    emit(res, {
      type: "result",
      data: {
        message: cleaned,
        conversationId: convId,
        requestId: req.requestId,
        intent: route.intent,
        ...(fitSolutions.length ? { fitSolutions } : {}),
        ...(clampingDossier ? { clampingDossier } : {}),
        ...(drawingDimensions.length ? { drawingDimensions } : {}),
        ...(engineeringChecks.length ? { engineeringChecks } : {}),
        ...(drawingSummary ? { drawingSummary } : {}),
      },
    });
    notifyIfDetached(cleaned, convId);
  } catch (e) {
    const aborted = aborter.signal.aborted;
    if (!aborted) {
      const isTimeout = e && e.name === "TimeoutError";
      logChatInteraction({
        requestId: req.requestId || null,
        intent: route.intent,
        ipHash: hashIp(clientIp(req)),
        country: req.headers["cf-ipcountry"] || null,
        messages: redactMessages(messages),
        question: questionText,
        error: String(e?.message || e || "LLM-Fehler").slice(0, 300),
        durationMs: Date.now() - startTime,
        stage: isTimeout ? "timeout" : "error",
      });
      emit(res, {
        type: "error",
        code: isTimeout ? "timeout" : "llm_error",
        error: isTimeout
          ? "Zeitüberschreitung bei der Antwortgenerierung — bitte erneut versuchen."
          : "LLM-Fehler — bitte erneut versuchen.",
        requestId: req.requestId,
      });
    }
  } finally {
    clearInterval(heartbeat);
    try { res.end(); } catch {}
  }
}

module.exports = {
  handleChat,
  hasBlockedUploadAttachment,
  buildMachineContext,
  buildScopedRagQuery,
  isTopicSwitch,
  buildPrefixCachedMessages,
};
