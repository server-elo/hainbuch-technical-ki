// Chat route handler (/api/chat) orchestrating the full multi-layer AI pipeline:
// 5-way intent routing + temperature tiering, Stage-1 structured JSON vision OCR + DXF parsing,
// Hybrid BM25+ONNX vector RRF retrieval (user-only query scoping), deterministic physics/ROI/sizing
// engines, budgeted modular prompt assembly, real-time NDJSON streaming, <5ms deterministic
// post-verification (Mat.-Nr., disk images, ISO 286, G-Code), and Explainable AI check badges.
const { MODEL_ID, MODEL_QA, MODEL_FALLBACK } = require("../config.cjs");
const { sendError, readJsonBody } = require("../utils/http.cjs");
const {
  llmFetch,
  llmFetchStream,
  cleanLaTeX,
  redactMessages,
  logChatInteraction,
} = require("../services/llmService.cjs");
const {
  buildKbContextHybrid,
  buildPdfRagContext,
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
const { assembleSystemPrompt } = require("../services/promptAssembler.cjs");
const { postVerifyResponse } = require("../services/postVerifier.cjs");
const {
  clientIp,
  hashIp,
} = require("../middleware/rateLimiter.cjs");
const {
  UI_LANG_MAP,
  getStatusLabel,
} = require("../prompts/systemPrompt.cjs");
const { buildQaSystemPrompt } = require("../prompts/qaChecklist.cjs");

let histDb = null;
let histAuth = null;
try { histDb = require("../../lib/db.cjs"); } catch {}
try { histAuth = require("../../lib/auth.cjs"); } catch {}

function emit(res, obj) {
  if (res.writableEnded || res.destroyed) return;
  try {
    res.write(JSON.stringify(obj) + "\n");
  } catch { /* client gone */ }
}

async function persistChatTurn(req, parsed, questionText, cleaned, durationMs, model, analysis) {
  try {
    if (!histDb || !histDb.ok()) return null;
    // Only verified sessions get server-side history; guests are logged to chats.jsonl only.
    const auth = histAuth ? await histAuth.getAuth(req).catch(() => null) : null;
    const user = auth && auth.uid ? histDb.getUserById(auth.uid) : null;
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

async function handleChat(req, res) {
  const parsed = await readJsonBody(req, 15 * 1024 * 1024);
  if (parsed.__tooLarge) {
    return sendError(req, res, 413, "payload too large");
  }
  if (parsed.__invalid || !Array.isArray(parsed.messages) || parsed.messages.length === 0) {
    return sendError(req, res, 400, "messages missing");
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
    "Cache-Control": "no-cache",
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

  const aborter = new AbortController();
  res.on("close", () => {
    if (!res.writableEnded) aborter.abort();
  });
  const llmSignal = () => AbortSignal.any([AbortSignal.timeout(600000), aborter.signal]);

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

  try {
    // 1. G-Code Guard (zero LLM calls)
    if (route.intent === "gcode_guard") {
      const gcodeRefusal = isDe
        ? "CNC-Programme bzw. **G-Code** werden hier allgemein nicht erstellt. Ich unterstütze Sie jedoch gerne vollständig bei der **HAINBUCH-Spannmittel-Auslegung**, der optimalen **1-Futter-Baukasten-Strategie (OP 10)**, **Spannkraft- & ROI-Checks** sowie **ISO-286-Passungen**. Beschreiben Sie einfach Ihr Bauteil oder laden Sie eine Zeichnung hoch!"
        : "CNC programs / **G-code** are generally not generated here. However, I am happy to help with **HAINBUCH workholding selection**, **1-chuck modular clamping strategy (OP 10)**, **clamping-force & ROI checks**, and **ISO 286 fits**. Simply describe your workpiece or upload a drawing!";
      const convIdRefusal = await persistChatTurn(req, parsed, questionText, gcodeRefusal, Date.now() - startTime, "guard", null);
      emit(res, { type: "result", data: { message: gcodeRefusal, conversationId: convIdRefusal, requestId: req.requestId } });
      return;
    }

    // 2. Smalltalk Fast-Path (Flash, temp 0.5)
    if (route.intent === "smalltalk") {
      emit(res, { type: "status", stage: "chat", label: getStatusLabel("moment", uiLang) });
      const smalltalkSys = isDe
        ? "Du bist der HAINBUCH Technical Advisor. Antworte kurz und freundlich auf Deutsch (1-2 Sätze): begrüße, stelle dich als Spanntechnik-Berater vor und bitte um Werkstückdaten / Zeichnung / Toleranzen. Keine Arbeitspläne, keine Tabellen, keine Quellen."
        : `You are the HAINBUCH Technical Advisor. Respond briefly and kindly in ${langInfo.name} (1-2 sentences): greet the user, introduce yourself as the HAINBUCH clamping technology advisor, and invite them to describe their workpiece or upload a technical drawing/tolerances. You MUST write strictly and exclusively in ${langInfo.name}. No operation plans, no tables, no sources.`;

      const { text: sRaw, model: fastModel } = await llmFetchStream({
        model: route.model,
        temperature: route.temperature,
        messages: [
          { role: "system", content: smalltalkSys },
          ...messages.slice(-4),
        ],
      }, llmSignal(), "fast", (delta) => emit(res, { type: "delta", text: delta }));

      const defaultWelcome = isDe
        ? "Hallo! Ich bin der HAINBUCH Technical Advisor für Spanntechnik. Beschreiben Sie gern Ihr Werkstück oder laden Sie eine Zeichnung hoch!"
        : uiLang === "en"
          ? "Hello! I am the HAINBUCH Technical Advisor for clamping technology. Feel free to describe your workpiece or upload a technical drawing!"
          : uiLang === "es"
            ? "¡Hola! Soy el HAINBUCH Technical Advisor para técnica de sujeción. ¡Describa su pieza o suba un plano técnico!"
            : uiLang === "fr"
              ? "Bonjour ! Je suis le HAINBUCH Technical Advisor pour la technique de serrage. N'hésitez pas à décrire votre pièce ou à importer un plan technique !"
              : uiLang === "it"
                ? "Buongiorno! Sono l'HAINBUCH Technical Advisor per la tecnologia di bloccaggio. Descriva pure il Suo pezzo o carichi un disegno tecnico!"
                : uiLang === "tr"
                  ? "Merhaba! Bağlama teknolojisi için HAINBUCH Technical Advisor'ım. Lütfen parçanızı tarif edin veya teknik resim yükleyin!"
                  : "您好！我是 HAINBUCH 夹紧技术顾问。请描述您的工件或上传技术图纸！";

      const sText = cleanLaTeX(sRaw || defaultWelcome, "");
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
      const convIdFast = await persistChatTurn(req, parsed, questionText, sText, Date.now() - startTime, fastModel, null);
      emit(res, { type: "result", data: { message: sText, conversationId: convIdFast, requestId: req.requestId } });
      return;
    }

    // Stage 1: Structured JSON Vision OCR (Flash, temp 0.0) & DXF Parsing
    let visionTranscript = "";
    let structuredOcr = null;
    let ocrDimensions = [];
    let drawingTranscript = dxfSummaries.join("\n\n");

    if (hasImages) {
      emit(res, { type: "status", stage: "retrieval-material", label: getStatusLabel("transcribing", uiLang) });
      const ocrRes = await transcribeDrawingStructured(messages, llmSignal());
      structuredOcr = ocrRes.structured;
      ocrDimensions = ocrRes.dimensions || [];
      if (ocrRes.transcript) {
        visionTranscript = ocrRes.transcript;
        drawingTranscript = drawingTranscript ? `${drawingTranscript}\n\n${ocrRes.transcript}` : ocrRes.transcript;
      }
    } else {
      emit(res, { type: "status", stage: "retrieval-material", label: getStatusLabel("rag", uiLang) });
    }

    const carriedDrawingSummary = !drawingTranscript && typeof prevPlan?.drawingSummary === "string"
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

    // Stage 2: Hybrid RAG (BM25 + 384d Multilingual ONNX Vector RRF) with User-Only Query Scoping
    const combinedQuery = `${questionText} ${questionText} ${priorUserText} ${activeTranscript}`.trim();
    const semanticQueryText = `${questionText} ${activeTranscript}`.trim().slice(0, 512);
    emit(res, { type: "status", stage: "retrieval-catalog", label: getStatusLabel("searching", uiLang) });

    const queryVec = await embedQuery(semanticQueryText, 1200);
    const hybridActive = Boolean(queryVec);

    const kbContext = route.topKb > 0 ? buildKbContextHybrid(combinedQuery, queryVec, route.topKb) : "";
    const pdfContext = route.intent !== "clarify" ? buildPdfRagContext(combinedQuery, 3, queryVec) : "";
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

    if (catalogHits.length || shopHits.length) {
      const extras = [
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

    let machineContext = "";
    if (machine && machine.name) {
      machineContext = `\n\nKUNDEN-MASCHINENPROFIL:\n- Ausgewählte Maschine: ${machine.name}\n- Spindelschnittstelle: ${machine.spindle || "Standard"}\n${machine.drawtube ? "- Zugrohranbindung: " + machine.drawtube + "\n" : ""}${machine.table ? "- Maschinentisch: " + machine.table + "\n" : ""}WICHTIG: Nutze diese Spindelschnittstelle, Zugrohr- bzw. Tischdaten für die passende HAINBUCH-Flansch- und Spannmittel-Auslegung (erstelle keinen G-Code / keine CNC-Programme).\n`;
    }

    const goldContext = route.useGoldStandards ? retrieveGoldStandards(combinedQuery, { uiLang }) : "";
    let followupContext = "";
    if (prevPlan && typeof prevPlan === "object") {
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

    const sysPrompt = assembleSystemPrompt({
      intent: route.intent,
      uiLang,
      machineContext,
      anchorBlock: anchor.block,
      fitsContext,
      transcriptContext,
      followupContext,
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

    const { text: rawStreamText, model: mainModel } = await llmFetchStream({
      model: route.model,
      temperature: route.temperature,
      messages: [
        { role: "system", content: sysPrompt },
        ...messages,
      ],
    }, llmSignal(), route.intent === "engineering" || route.intent === "followup" ? "main" : "fast", (delta) => {
      emit(res, { type: "delta", text: delta });
    });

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
      } catch {}
    }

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
    const convId = await persistChatTurn(
      req,
      parsed,
      questionText,
      cleaned,
      Date.now() - startTime,
      mainModel,
      analysisPayload
    );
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
        error: String(e.message || "LLM-Fehler").slice(0, 300),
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
};
