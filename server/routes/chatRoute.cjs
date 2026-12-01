// Chat route handler (/api/chat) with real token streaming, DXF parsing,
// progressive multi-stage status events, structured ISO 286 fitSolutions & 2-pass QA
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
  buildKbContext,
  retrieveShop,
  getHeroForProduct,
} = require("../services/catalogService.cjs");
const {
  retrieveCatalog,
  retrieveGoldStandards,
} = require("../services/goldStandardService.cjs");
const {
  precomputeFits,
  extractFitSolutions,
  verifyFitNumbers,
} = require("../services/fitsService.cjs");
const { parseDxfBase64 } = require("../services/dxfService.cjs");
const {
  buildDeterministicAnchor,
  parseDrawingDimensions,
  extractClampingDossier,
} = require("../services/workholdingEngine.cjs");
const {
  clientIp,
  hashIp,
} = require("../middleware/rateLimiter.cjs");
const {
  UI_LANG_MAP,
  getStatusLabel,
  SYSTEM_PROMPT_BODY,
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
    // Only verified sessions get server-side history; guests are logged to
    // chats.jsonl only. Never trust a claimed email (body or header).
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

      // Parse DXF CAD files server-side so their geometry & dimensions reach the model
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

  const lastQuestion = [...messages].reverse().find((m) => m.role === "user");
  const questionText =
    typeof lastQuestion?.content === "string"
      ? lastQuestion.content
      : Array.isArray(lastQuestion?.content)
        ? lastQuestion.content.filter((c) => c.type === "text").map((c) => c.text).join(" ")
        : "";

  const allMessagesText = messages
    .map((m) =>
      typeof m.content === "string"
        ? m.content
        : Array.isArray(m.content)
          ? m.content.filter((c) => c.type === "text").map((c) => c.text).join(" ")
          : ""
    )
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

  // Fast-path for smalltalk ("Hey", "Danke", ...)
  const isSmalltalk = (() => {
    if (hasImages || hasDxf) return false;
    const q = (questionText || "").trim();
    if (!q || q.length > 40) return false;
    if (/\d/.test(q)) return false;
    if (/[Øø]|\bmm\b|\bµm\b|\bISO\b|\bH7\b|\bh6\b|\bk6\b|spann|futter|mando|toplus|manok|inoflex|centrotex|dreh|fräs|bohr|reib|werkst|passung|schnitt|maschine/i.test(q)) return false;
    return /^(hi|hey|hello|hallo|guten\s*(tag|morgen|abend)?|moin|servus|grüezi|danke|thanks?|bitte|ok|okay|ja|nein|tschüss|bye|ciao)\b[.!?\s]*$/i.test(q);
  })();

  // Hard server-side block for direct G-Code / NC-program requests
  const isGcodeRequest = (() => {
    if (hasImages || hasDxf) return false;
    const q = (questionText || "").trim();
    if (!q) return false;
    return /\b(g[\s-]?code|gcode|nc[\s-]?programm|cnc[\s-]?programm|nc[\s-]?code|sinumerik[\s-]?code|heidenhain[\s-]?klartext|cycle\s*9[57]|slot1|g71|g76)\b/i.test(q);
  })();

  const stripGcodeBlocks = (txt) =>
    String(txt || "").replace(/```(?:gcode|g-code|nc|cnc|sinumerik|heidenhain|fanuc|iso)[\s\S]*?```/gi, "").replace(/\n{3,}/g, "\n\n").trim();

  try {
    if (isGcodeRequest) {
      const gcodeRefusal = uiLang === "de"
        ? "CNC-Programme bzw. **G-Code** werden hier allgemein nicht erstellt. Ich unterstütze Sie jedoch gerne vollständig bei der **HAINBUCH-Spannmittel-Auslegung**, der optimalen **1-Futter-Baukasten-Strategie (OP 10)**, **Spannkraft- & ROI-Checks** sowie **ISO-286-Passungen**. Beschreiben Sie einfach Ihr Bauteil oder laden Sie eine Zeichnung hoch!"
        : "CNC programs / **G-code** are generally not generated here. However, I am happy to help with **HAINBUCH workholding selection**, **1-chuck modular clamping strategy (OP 10)**, **clamping-force & ROI checks**, and **ISO 286 fits**. Simply describe your workpiece or upload a drawing!";
      const convIdRefusal = await persistChatTurn(req, parsed, questionText, gcodeRefusal, Date.now() - startTime, "guard", null);
      emit(res, { type: "result", data: { message: gcodeRefusal, conversationId: convIdRefusal, requestId: req.requestId } });
      return;
    }

    if (isSmalltalk) {
      emit(res, { type: "status", stage: "chat", label: getStatusLabel("moment", uiLang) });
      const smalltalkSys = uiLang === "de"
        ? "Du bist der HAINBUCH Technical Advisor. Antworte kurz und freundlich auf Deutsch (1-2 Sätze): begrüße, stelle dich als Spanntechnik-Berater vor und bitte um Werkstückdaten / Zeichnung / Toleranzen. Keine Arbeitspläne, keine Tabellen, keine Quellen."
        : `You are the HAINBUCH Technical Advisor. Respond briefly and kindly in ${langInfo.name} (1-2 sentences): greet the user, introduce yourself as the HAINBUCH clamping technology advisor, and invite them to describe their workpiece or upload a technical drawing/tolerances. You MUST write strictly and exclusively in ${langInfo.name}. No operation plans, no tables, no sources.`;

      const { text: sRaw, model: fastModel } = await llmFetchStream({
        model: MODEL_FALLBACK || MODEL_ID,
        messages: [
          { role: "system", content: smalltalkSys },
          ...messages.slice(-4),
        ],
      }, llmSignal(), "fast", (delta) => emit(res, { type: "delta", text: delta }));

      const defaultWelcome = uiLang === "de"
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

    // Stage 1: Vision / DXF transcription (uses fast Flash OCR model so drawing uploads start streaming ~3x faster)
    let visionTranscript = "";
    let drawingTranscript = dxfSummaries.join("\n\n");
    if (hasImages) {
      emit(res, { type: "status", stage: "retrieval-material", label: getStatusLabel("transcribing", uiLang) });
      try {
        const tr = await llmFetch({
          model: MODEL_FALLBACK || MODEL_ID,
          messages: [
            { role: "system", content: "Du bist ein präziser Zeichnungs-Transkribierer. Lies das/die angehängte(n) Bild(er) oder PDF-Dokument(e) ZEICHENGETREU ab und liste ALLE sichtbaren technischen Angaben auf: Nennmaße mit Toleranzklassen und Abmaßen (z. B. Ø30 g6 -0,007/-0,020), Gewindebezeichnungen vollständig (z. B. M18x1,5 6g + Länge + Freistich), Form-/Lagetoleranzen MIT ihren Bezügen exakt wie dargestellt (z. B. Rundheit 0,003 |A — Bezüge niemals weglassen), Passfedernuten mit Norm, Oberflächen (Ra), Werkstoff, Härte, Losgröße, Zeichnungsnummer, Rev.-Stand. Erfinde NICHTS — Unleserliches als [unleserlich] markieren. Nüchterne Liste, keine Auslegung, keine Empfehlungen." },
            ...messages,
          ],
        }, llmSignal(), "transcribe");
        const imgText = String(tr.res.choices?.[0]?.message?.content || "").slice(0, 4000);
        if (imgText) {
          visionTranscript = imgText;
          drawingTranscript = drawingTranscript ? `${drawingTranscript}\n\n${imgText}` : imgText;
        }
      } catch { /* best-effort */ }
    } else {
      emit(res, { type: "status", stage: "retrieval-material", label: getStatusLabel("rag", uiLang) });
    }

    const prevPlan = parsed?.lastAnalysis;
    const carriedDrawingSummary = !drawingTranscript && typeof prevPlan?.drawingSummary === "string"
      ? prevPlan.drawingSummary.slice(0, 2500)
      : "";

    const drawingDimensions = (hasImages || hasDxf)
      ? parseDrawingDimensions({ visionTranscript, dxfParsedList, questionText })
      : [];
    if (drawingDimensions.length) {
      emit(res, { type: "info", label: `${drawingDimensions.length} Zeichnungsmaße strukturiert erfasst` });
    }

    // Stage 2: Retrieval across KB, Shop, Catalog, Gold Standards & Deterministic Workholding Anchor
    const combinedQuery = `${questionText} ${allMessagesText} ${drawingTranscript || carriedDrawingSummary}`.trim();
    emit(res, { type: "status", stage: "retrieval-catalog", label: getStatusLabel("searching", uiLang) });

    const context = buildKbContext(combinedQuery);
    const shopHits = retrieveShop(combinedQuery, 10);
    let shopContext = "";
    if (shopHits.length) {
      const lines = shopHits.map(
        (p) =>
          `- ${p.title} | Mat-Nr: ${p.materialNo || "—"} | Größe: ${p.size || "—"}${p.clampDiaMm ? " | Spann-Ø: " + p.clampDiaMm + " mm" : ""}${p.fits ? " | Passend für: " + p.fits.replace(/\n/g, ", ") : ""}${p.image ? ` | Foto: ![${p.title}](/shop-img/${p.image})` : ""}`
      );
      shopContext = `\n\nKONKRETE HAINBUCH-SHOP-PRODUKTE MIT MAT-NUMMERN & FOTO ZU DIESER ANFRAGE (übernimm diese realen Artikelnummern in Stücklisten und Spann-Datenblatt):\n${lines.join("\n")}`;
    }

    const catalogHits = retrieveCatalog(combinedQuery, 8);
    const fitsContext = precomputeFits(combinedQuery);
    const machine = parsed?.machine;
    const anchor = buildDeterministicAnchor({ query: combinedQuery, machine, catalogHits });

    let catalogContext = "";
    if (catalogHits.length) {
      const lines = catalogHits.map((p) => {
        const hero = getHeroForProduct(p.name);
        const img = hero ? ` | Foto: ![${p.name}](/hero-img/${hero})` : "";
        return `- ${p.name}${p.fields ? " | Technische Daten: " + catalogText(p) : ""} | Materialnummern: ${(p.matnr || []).join(", ") || "—"}${img}`;
      });
      catalogContext = `\n\nHAINBUCH-KATALOG-PRODUKTE MIT OFFIZIELLEN TECHNISCHEN DATEN (maßgeblich – diese Werte in Tabellen übernehmen; Fotos direkt einbinden):\n${lines.join("\n")}`;
    }

    if (catalogHits.length || shopHits.length) {
      emit(res, { type: "info", label: `${catalogHits.length} Katalog- & ${shopHits.length} Shop-Treffer abgeglichen` });
    }

    let machineContext = "";
    if (machine && machine.name) {
      machineContext = `\n\nKUNDEN-MASCHINENPROFIL:\n- Ausgewählte Maschine: ${machine.name}\n- Spindelschnittstelle: ${machine.spindle || "Standard"}\n${machine.drawtube ? "- Zugrohranbindung: " + machine.drawtube + "\n" : ""}${machine.table ? "- Maschinentisch: " + machine.table + "\n" : ""}WICHTIG: Nutze diese Spindelschnittstelle, Zugrohr- bzw. Tischdaten für die passende HAINBUCH-Flansch- und Spannmittel-Auslegung (erstelle keinen G-Code / keine CNC-Programme).\n`;
    }

    const goldContext = retrieveGoldStandards(combinedQuery);
    let followupContext = "";
    if (prevPlan && typeof prevPlan === "object") {
      try {
        const slimPlan = { ...prevPlan };
        delete slimPlan.drawingSummary;
        const s = JSON.stringify(slimPlan).slice(0, 2000);
        if (s.length > 20) followupContext = `\n\nVORHERIGES SPANNKONZEPT (Folgefrage bezieht sich ggf. darauf):\n${s}`;
      } catch {}
    }

    const activeTranscript = drawingTranscript || carriedDrawingSummary;
    const transcriptContext = activeTranscript
      ? `\n\nZEICHNUNGS-TRANSKRIPT (wörtlich abgelesen / aus DXF extrahiert, VERBINDLICH für alle Zahlen — hat Vorrang vor jeder Normtabelle):\n${activeTranscript}`
      : "";

    // Stage 3: Primary LLM Generation with real-time token streaming
    emit(res, {
      type: "status",
      stage: "plan",
      label: hasImages
        ? getStatusLabel("drawing", uiLang)
        : getStatusLabel("draft", uiLang),
    });

    const langInstruction = uiLang === "de"
      ? "\n\nSPRACHE: Antworte auf Deutsch.\n"
      : `\n\n═══════════════════════════════════════════════════════════════
STRICT LANGUAGE REQUIREMENT:
The user has chosen ${langInfo.name} (code: '${uiLang}').
You MUST formulate your ENTIRE response, engineering analysis, clamping strategy, table contents, and recommendations in ${langInfo.name}.
Keep product names and trademarks (e.g. SPANNTOP nova, TOPlus, InoFlex, centroteX, MANOK plus, MANDO) as they are, but all surrounding technical descriptions, steps, and explanations MUST be completely in ${langInfo.name}!
═══════════════════════════════════════════════════════════════\n`;

    const sysPrompt =
      SYSTEM_PROMPT_BODY.replace(/BASE_URL_PLACEHOLDER/g, "") +
      machineContext +
      anchor.block +
      goldContext +
      followupContext +
      fitsContext +
      catalogContext +
      shopContext +
      context +
      transcriptContext +
      langInstruction;

    const { text: rawStreamText, model: mainModel } = await llmFetchStream({
      model: MODEL_ID,
      messages: [
        { role: "system", content: sysPrompt },
        ...messages,
      ],
    }, llmSignal(), "main", (delta) => {
      emit(res, { type: "delta", text: delta });
    });

    const answer = cleanLaTeX(
      rawStreamText || "Es ist ein Fehler bei der Modellabfrage aufgetreten. Bitte versuche es erneut.",
      ""
    );

    // Stage 4: Optional 2nd-pass QA (opt-in via ENABLE_QA_PASS=1)
    let finalAnswer = answer;
    const needsQa = process.env.ENABLE_QA_PASS === "1" && hasImages && answer.length > 400;

    if (needsQa) {
      emit(res, { type: "status", stage: "calc", label: getStatusLabel("qa", uiLang) });
      const qaSysPrompt = buildQaSystemPrompt(uiLang);
      try {
        const { res: qj } = await llmFetch({
          model: MODEL_QA,
          messages: [
            { role: "system", content: qaSysPrompt },
            { role: "user", content: `NUTZERFRAGE:\n${questionText}\n\nVORBEBERECHNETE PASSUNGEN:\n${fitsContext || "—"}\n\nKATALOG-KONTEXT:\n${catalogContext || "—"}\n\nSHOP-KONTEXT:\n${shopContext || "—"}\n\nZEICHNUNGS-TRANSKRIPT (verbindlich, wörtlich abgelesen):\n${activeTranscript || "—"}\n\nENTWURF ZU PRÜFEN:\n${answer}` },
          ],
        }, llmSignal(), "qa");
        const fixed = qj.choices?.[0]?.message?.content;
        if (fixed && fixed.length > 500) finalAnswer = fixed;
      } catch {}
    }

    try {
      const v = verifyFitNumbers(finalAnswer);
      if (v.corrections.length && v.corrections.length <= 4) {
        finalAnswer = v.fixed;
      } else if (v.corrections.length) {
        console.warn(`[fits] ${v.corrections.length} mismatches left untouched:`, v.corrections.map((c) => `${c.fit}: ${c.wrong}→${c.right}`).join("; "));
      }
    } catch (e) {
      console.warn("[fits] verifier failed:", e.message);
    }

    const cleaned = stripGcodeBlocks(cleanLaTeX(finalAnswer, ""));
    const fitSolutions = extractFitSolutions(`${questionText}\n${activeTranscript}\n${cleaned}`, 4);
    const clampingDossier = extractClampingDossier({
      text: cleaned,
      questionText,
      machine,
      shopHits,
      catalogHits,
      anchorCandidates: anchor.candidates,
    });
    const drawingSummary = activeTranscript ? activeTranscript.slice(0, 2500) : undefined;

    const analysisPayload =
      fitSolutions.length || clampingDossier || drawingDimensions.length || drawingSummary
        ? {
            ...(fitSolutions.length ? { fitSolutions } : {}),
            ...(clampingDossier ? { clampingDossier } : {}),
            ...(drawingDimensions.length ? { drawingDimensions } : {}),
            ...(drawingSummary ? { drawingSummary } : {}),
          }
        : null;

    const imagesCited = (cleaned.match(/!\[[^\]]*\]\(([^)]+)\)/g) || []);
    logChatInteraction({
      requestId: req.requestId || null,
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
        ...(fitSolutions.length ? { fitSolutions } : {}),
        ...(clampingDossier ? { clampingDossier } : {}),
        ...(drawingDimensions.length ? { drawingDimensions } : {}),
        ...(drawingSummary ? { drawingSummary } : {}),
      },
    });
  } catch (e) {
    const aborted = aborter.signal.aborted;
    if (!aborted) {
      const isTimeout = e && e.name === "TimeoutError";
      logChatInteraction({
        requestId: req.requestId || null,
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
