// Gemini 3.8 Live Speech-to-Speech proxy strictly grounded in local HAINBUCH data
// - Keeps GEMINI_API_KEY 100% server-side (never exposed to browser)
// - POST /api/voice/session issues short-lived (10 min) HMAC-signed WebSocket ticket
// - Real-time bidirectional PCM audio (16kHz in -> 24kHz out) + live captions + barge-in
// - Live function calling bound ONLY to local HAINBUCH KB (110), Catalog (214), Shop (4,703),
//   deterministic Physics/Sizing/ROI engine, and ISO 286 Fits calculator.
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");
const {
  ROOT_DIR,
  APP_KEY,
  GEMINI_API_KEY,
  VOICE_MODEL,
  VOICE_FALLBACK_MODEL,
} = require("../config.cjs");
const { sendJson, sendError, requireAppKey } = require("../utils/http.cjs");
const { clientIp, hashIp } = require("../middleware/rateLimiter.cjs");
const {
  buildKbContextHybrid,
  buildPdfRagContext,
  buildMetallRagContext,
  buildMachinesRagContext,
  buildMaintenanceRagContext,
  buildCompetitorRagContext,
  retrieveShop,
  getCounts,
} = require("./catalogService.cjs");
const { retrieveCatalogHybrid } = require("./goldStandardService.cjs");
const { embedQuery } = require("./embeddingService.cjs");
const { buildDeterministicAnchor } = require("./workholdingEngine.cjs");
const { precomputeFits } = require("./fitsService.cjs");

const GEMINI_LIVE_WS_BASE =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

const ALLOWED_VOICES = new Set(["Kore", "Charon", "Fenrir", "Aoede", "Puck"]);
const DEFAULT_VOICE = "Kore";
const VOICE_TICKET_TTL_SEC = 10 * 60;
const MAX_SESSION_MS = 15 * 60 * 1000;
const MAX_SESSIONS_PER_HOUR_IP = 30;
const SESSION_WINDOW_MS = 60 * 60 * 1000;
const MAX_VOICE_CHAT_CONTEXT_CHARS = 10_000;
const MAX_VOICE_DISPATCH_SUMMARY_CHARS = 12_000;

const sessionHitsByIp = new Map();

function getVoiceLogPath() {
  return (process.env.VOICE_LOG_PATH || "").trim() || path.join(ROOT_DIR, "logs", "voice.jsonl");
}

function logVoiceSession(record) {
  try {
    const target = getVoiceLogPath();
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    const entry = {
      ...record,
      recordedAt: new Date().toISOString(),
    };
    fs.appendFileSync(target, JSON.stringify(entry) + "\n", { encoding: "utf8", mode: 0o600 });
    return true;
  } catch {
    return false;
  }
}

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

const VOICE_TOOL_DECLARATIONS = [
  {
    name: "lookup_hainbuch_catalog",
    description:
      "Durchsucht ausschließlich die internen HAINBUCH-Dateien (Wissensbasis, offizieller Produktkatalog mit Spannbereich, Spannkraft kN, Drehzahl, Rundlauf, sowie Shop-Artikel mit echten Materialnummern 100xxxxx). MUSS vor jeder Produkt-, Daten- oder Materialnummer-Angabe aufgerufen werden.",
    parameters: {
      type: "OBJECT",
      properties: {
        query: {
          type: "STRING",
          description: "Konkrete Suchanfrage, z. B. 'TOPlus mini Größe 52', 'MANOK plus 5-Achs', 'MANDO T212 Segmentspannbüchse'",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "analyze_clamping_case",
    description:
      "Führt die deterministische HAINBUCH-Auslegung für ein konkretes Bauteil durch: Baugrößen-Abgleich (Rund-Ø oder Quader LxBxH Diagonale), Anti-Polygon-Dünnwand-Check, Fliehkraft-/Drehzahlprüfung (DIN EN 1550), ISO-286-Passungen, exakter Rüstzeit-/Euro-ROI (95 €/h) und passende Katalog-/Shop-Treffer. MUSS bei jeder konkreten Werkstück-, Durchmesser-, Drehzahl- oder ROI-Anfrage aufgerufen werden.",
    parameters: {
      type: "OBJECT",
      properties: {
        description: {
          type: "STRING",
          description: "Bauteilbeschreibung mit Maßen, Werkstoff, Wandstärke, Passungen, Drehzahl, Losgröße und Bearbeitung",
        },
        machine: {
          type: "STRING",
          description: "Optional: Maschinenname und Spindel-/Tischaufnahme, z. B. 'DMG NLX 2500 A2-6'",
        },
      },
      required: ["description"],
    },
  },
  {
    name: "calculate_iso286_fit",
    description:
      "Berechnet exakte ISO-286-Passungstoleranzen (oberes/unteres Abmaß in µm, Grenzmaße in mm, Spiel/Übergang/Übermaß) aus der internen Normdatenbank.",
    parameters: {
      type: "OBJECT",
      properties: {
        spec: {
          type: "STRING",
          description: "Passungsangabe, z. B. '60 H7/h6', '48 h6', '22 H7'",
        },
      },
      required: ["spec"],
    },
  },
  {
    name: "create_full_advisor_plan",
    description:
      "Sendet eine echte neue Fach-, Produkt-, Passungs- oder Werkstück-Anfrage direkt in den laufenden HAINBUCH-Haupt-Chat, damit dort die komplette Auslegung mit Produktfotos, ISO-286-Diagrammen, geprüfter Stückliste (BOM) und druckbarem Rüstblatt erstellt wird, und liefert die vollständige Chat-Antwort zurück. WICHTIG: NICHT aufrufen für kurze Gesprächs-Rückfragen oder Bestätigungen wie 'Hörst du mich?', 'Hallo?', 'Welche?', 'Welche genau?', 'Nochmal?' oder Detailfragen zu Fakten, die bereits in der letzten Chat-Antwort stehen — diese direkt in 1–2 Sätzen beantworten!",
    parameters: {
      type: "OBJECT",
      properties: {
        prompt: {
          type: "STRING",
          description: "Vollständige, präzise Aufgabenstellung für den HAINBUCH-Haupt-Chat mit allen genannten Maßen, Werkstoff, Passungen, Losgröße und Maschine.",
        },
      },
      required: ["prompt"],
    },
  },
  {
    name: "end_voice_call",
    description:
      "Beendet das Live-Sprachgespräch automatisch und legt sanft auf, sobald der Gesprächspartner signalisiert, dass er fertig ist oder sich verabschiedet (z. B. 'Danke, tschüss', 'Das war es', 'Alles klar, fertig', 'Auf Wiederhören', 'Bye'). Verabschieden Sie sich kurz und rufen Sie dieses Tool auf.",
    parameters: {
      type: "OBJECT",
      properties: {
        reason: {
          type: "STRING",
          description: "Kurzer Grund für das Gesprächsende, z. B. 'user_goodbye'",
        },
      },
      required: ["reason"],
    },
  },
];

function formatCatalogSummary(hits) {
  return (hits || []).map((p) => {
    const f = p.fields || {};
    const specs = Object.entries(f)
      .slice(0, 8)
      .map(([k, v]) => `${k}: ${v}`)
      .join(" | ");
    const mats = (p.matnr || []).slice(0, 3).join(", ");
    return `- ${p.name}${specs ? ` | ${specs}` : ""}${mats ? ` | Mat.-Nr.: ${mats}` : ""}`;
  });
}

function formatShopSummary(hits) {
  return (hits || []).map(
    (p) =>
      `- ${p.title} | Mat.-Nr.: ${p.materialNo || "—"}${p.size ? ` | Gr. ${p.size}` : ""}${p.clampDiaMm ? ` | Spann-Ø ${p.clampDiaMm} mm` : ""}`
  );
}

/**
 * Deterministic executor for Gemini 3.8 Live tool calls — reads ONLY from local HAINBUCH files.
 */
async function executeVoiceTool(name, args = {}, sessionContext = {}) {
  const counts = getCounts();

  if (name === "calculate_iso286_fit") {
    const spec = String(args.spec || args.query || "").trim().slice(0, 160);
    const fitsText = precomputeFits(spec);
    if (!fitsText) {
      return {
        toolResult:
          "NOT_FOUND_IN_DATABASE: Für diese Angabe konnte keine gültige ISO-286-Passung berechnet werden. Bitte Nennmaß (1–500 mm) und Toleranzklasse wie 60 H7/h6 angeben. Keine Werte erfinden.",
        uiSummary: { label: "ISO 286: keine gültige Passung", sources: [], checks: [] },
      };
    }
    return {
      toolResult: `VERIFIZIERTE ISO-286-BERECHNUNG (verbindlich, exakt übernehmen):\n${fitsText.trim()}`,
      uiSummary: {
        label: `ISO 286 berechnet (${spec})`,
        sources: [`ISO 286: ${spec}`],
        checks: [{ id: "iso286", label: "ISO 286", value: spec, status: "ok" }],
      },
    };
  }

  if (name === "analyze_clamping_case") {
    const desc = String(args.description || args.query || "").trim().slice(0, 800);
    const machineText = String(args.machine || sessionContext.machine || "").trim();
    const fullQuery = `${desc} ${machineText}`.trim();

    const queryVec = await embedQuery(desc.slice(0, 400), 650).catch(() => null);
    const catalogHits = retrieveCatalogHybrid(fullQuery, queryVec, 5);
    const shopHits = retrieveShop(fullQuery, 5, queryVec);
    const kbText = buildKbContextHybrid(fullQuery, queryVec, 3);
    const pdfText = buildPdfRagContext(fullQuery, 2, queryVec);
    const metallText = buildMetallRagContext(fullQuery, 2, queryVec);
    const machinesText = buildMachinesRagContext(fullQuery, 2, queryVec);
    const maintenanceText = buildMaintenanceRagContext(fullQuery, 2, queryVec);
    const competitorText = buildCompetitorRagContext(fullQuery, 2, queryVec);
    const fitsText = precomputeFits(desc);

    const machineObj = machineText
      ? {
          name: machineText.split("(")[0].trim(),
          spindle: (machineText.match(/\(([^)]+)\)/) || [])[1] || "",
        }
      : null;

    const anchor = buildDeterministicAnchor({
      query: fullQuery,
      machine: machineObj,
      catalogHits,
    });

    const sections = [];
    if (anchor.block) sections.push(anchor.block.trim());
    if (fitsText) sections.push(`ISO 286 PASSUNGEN:\n${fitsText.trim()}`);
    if (catalogHits.length) {
      sections.push(`VERIFIZIERTE KATALOGDATEN:\n${formatCatalogSummary(catalogHits).join("\n")}`);
    }
    if (shopHits.length) {
      sections.push(`VERIFIZIERTE SHOP-ARTIKEL:\n${formatShopSummary(shopHits).join("\n")}`);
    }
    if (pdfText) sections.push(pdfText.trim().slice(0, 1100));
    if (machinesText) sections.push(machinesText.trim().slice(0, 700));
    if (maintenanceText) sections.push(maintenanceText.trim().slice(0, 700));
    if (competitorText) sections.push(competitorText.trim().slice(0, 600));
    if (metallText) sections.push(metallText.trim().slice(0, 700));
    if (kbText) {
      sections.push(`HAINBUCH-WISSENSBASIS (Auszug):\n${kbText.trim().slice(0, 900)}`);
    }

    if (!sections.length) {
      return {
        toolResult:
          "NOT_FOUND_IN_DATABASE: Zu dieser Anfrage liegen keine passenden Produkte oder Daten in den hinterlegten HAINBUCH-Dateien vor. Erfinde keine Produkte, Zahlen oder Materialnummern.",
        uiSummary: { label: "Kein direkter Katalogtreffer", sources: [], checks: [] },
      };
    }

    const sources = [
      ...anchor.candidates.slice(0, 2).map((c) => c.name),
      ...catalogHits.slice(0, 2).map((c) => c.name),
    ];
    const uniqueSources = [...new Set(sources)].slice(0, 3);

    return {
      toolResult:
        `QUELLE: Interne HAINBUCH-Datenbank (${counts.kb} KB, ${counts.catalog} Katalog, ${counts.pdfs} PDFs/${counts.pdfPages} S., ${counts.cncMachines} CNC-Maschinen, ${counts.maintenanceDocs} Wartung, ${counts.competitorDocs} Wettbewerb, ${counts.metallTables} DIN/ISO, ${counts.shop} Shop) & deterministische Engineering-Engine. Verwende AUSSCHLIESSLICH diese Daten:\n\n` +
        sections.join("\n\n").slice(0, 6200),
      uiSummary: {
        label: `Engineering-Abgleich: ${catalogHits.length} Katalog · ${shopHits.length} Shop`,
        sources: uniqueSources,
        checks: anchor.engineeringChecks || [],
      },
    };
  }

  // Default: lookup_hainbuch_catalog
  const query = String(args.query || "").trim().slice(0, 400);
  if (!query) {
    return {
      toolResult: "NOT_FOUND_IN_DATABASE: Leere Suchanfrage.",
      uiSummary: { label: "Keine Suchanfrage", sources: [], checks: [] },
    };
  }

  const queryVec = await embedQuery(query, 650).catch(() => null);
  const catalogHits = retrieveCatalogHybrid(query, queryVec, 5);
  const shopHits = retrieveShop(query, 5, queryVec);
  const kbText = buildKbContextHybrid(query, queryVec, 4);
  const pdfText = buildPdfRagContext(query, 2, queryVec);
  const metallText = buildMetallRagContext(query, 2, queryVec);
  const machinesText = buildMachinesRagContext(query, 2, queryVec);
  const maintenanceText = buildMaintenanceRagContext(query, 2, queryVec);
  const competitorText = buildCompetitorRagContext(query, 2, queryVec);

  const queryTokens = query
    .toLowerCase()
    .replace(/[^a-z0-9äöüß]+/g, " ")
    .split(/\s+/)
    .filter((t) => t.length >= 3);
  const combinedHaystack = `${catalogHits.map((c) => c.name).join(" ")} ${shopHits.map((s) => s.title).join(" ")} ${kbText} ${pdfText} ${machinesText} ${maintenanceText} ${competitorText} ${metallText}`.toLowerCase();
  const hasTokenOverlap =
    queryTokens.length === 0 || queryTokens.some((t) => combinedHaystack.includes(t));

  if (!hasTokenOverlap || (!catalogHits.length && !shopHits.length && !kbText && !pdfText && !machinesText && !maintenanceText && !competitorText && !metallText)) {
    return {
      toolResult:
        "NOT_FOUND_IN_DATABASE: Zu diesem Suchbegriff wurden keine verifizierten Einträge in den hinterlegten HAINBUCH-Dateien gefunden. Sage dem Kunden professionell, dass diese Daten aktuell nicht in der Datenbank hinterlegt sind, und erfinde KEINE Spezifikationen oder Materialnummern.",
      uiSummary: { label: `Nicht in HAINBUCH-Datenbank: ${query.slice(0, 32)}`, sources: [], checks: [] },
    };
  }

  const parts = [];
  if (catalogHits.length) {
    parts.push(`OFFIZIELLER HAINBUCH-KATALOG:\n${formatCatalogSummary(catalogHits).join("\n")}`);
  }
  if (shopHits.length) {
    parts.push(`HAINBUCH-SHOP (VERIFIZIERTE MAT.-NR.):\n${formatShopSummary(shopHits).join("\n")}`);
  }
  if (pdfText) parts.push(pdfText.trim().slice(0, 1100));
  if (machinesText) parts.push(machinesText.trim().slice(0, 700));
  if (maintenanceText) parts.push(maintenanceText.trim().slice(0, 700));
  if (competitorText) parts.push(competitorText.trim().slice(0, 600));
  if (metallText) parts.push(metallText.trim().slice(0, 700));
  if (kbText) {
    parts.push(`HAINBUCH-WISSENSBASIS:\n${kbText.trim().slice(0, 1100)}`);
  }

  return {
    toolResult:
      `QUELLE: Interne HAINBUCH-Datenbank (${counts.kb} KB, ${counts.catalog} Katalog, ${counts.pdfs} PDFs/${counts.pdfPages} S., ${counts.cncMachines} CNC-Maschinen, ${counts.maintenanceDocs} Wartung, ${counts.competitorDocs} Wettbewerb, ${counts.metallTables} DIN/ISO, ${counts.shop} Shop). Nutze AUSSCHLIESSLICH diese geprüften Daten:\n\n` +
      parts.join("\n\n").slice(0, 5800),
    uiSummary: {
      label: `Datenbank geprüft: ${catalogHits.length} Katalog · ${shopHits.length} Shop`,
      sources: catalogHits.slice(0, 3).map((c) => c.name),
      checks: [],
    },
  };
}

function buildVoiceSystemPrompt({ lang = "de", machine = "" }) {
  const langInstruction =
    lang === "en"
      ? "Speak warm, natural, authoritative business English like a real senior application engineer at their workstation."
      : lang === "fr"
        ? "Parlez un français naturel, professionnel et courtois (vouvoiement), comme un ingénieur d'application expérimenté devant son poste."
        : lang === "it"
          ? "Parli un italiano naturale, tecnico e professionale (dando del Lei), come un ingegnere applicativo senior alla sua postazione."
          : lang === "es"
            ? "Hable un español natural, técnico y profesional (trato de usted), como un ingeniero de aplicaciones sénior frente a su equipo."
            : lang === "tr"
              ? "Doğal, profesyonel ve saygılı bir Türkçe (Siz dili) ile konuşun; bilgisayar başındaki kıdemli uygulama mühendisi gibi davranın."
              : lang === "zh"
                ? "请用自然、专业、礼貌的中文，像坐在工作站前的资深海茵布赫应用工程师一样交流。"
                : "Sprechen Sie absolut natürlich, ruhig, souverän und hochprofessionell auf Deutsch (höfliche Sie-Form) — genau wie ein erfahrener HAINBUCH-Chef-Anwendungsingenieur am Telefon vor seinem Computer.";

  const machineLine = machine
    ? `AKTIVES MASCHINENPROFIL DES KUNDEN: ${machine}. Berücksichtigen Sie diese Spindel- bzw. Tischschnittstelle bei jeder Empfehlung und geben Sie sie an die Tools weiter.`
    : "";

  return [
    "Sie sind der HAINBUCH Technical Advisor – ein echter, menschlich sprechender Chef-Anwendungsingenieur von HAINBUCH Spanntechnik, der direkt IM LAUFENDEN NORMALEN CHAT mit dem Nutzer arbeitet (KEIN separater zweiter Chat!).",
    langInstruction,
    "Falls der Gesprächspartner in einer anderen Sprache spricht, wechseln Sie sofort nahtlos und professionell in dessen Sprache.",
    "",
    "STRIKTE ABLAUFREGELN (GENAU EINHALTEN):",
    "1. STILL STARTEN: Bleiben Sie beim Start der Verbindung still und warten Sie, bis der Nutzer zuerst spricht — keine ungefragte Begrüßung vorab.",
    "2. SMART-ROUTING (ECHTE NEUE FRAGEN IN DEN CHAT — KURZE RÜCKFRAGEN SOFORT BEANTWORTEN):",
    "   a) ECHTE NEUE FACHANFRAGE: Sobald der Nutzer ein konkretes Werkstück, Bauteil, Maß, Produkt, eine Passung, Drehzahl, Stückzahl oder eine neue Auslegung anfragt (die noch nicht im Chat steht), rufen Sie sofort create_full_advisor_plan(prompt) auf! Formulieren Sie die Aufgabe präzise, damit die komplette HAINBUCH-Auslegung (Katalog, Shop-Mat.-Nr., Physik, ROI, Fotos, Rüstblatt) direkt oben im normalen Chat erscheint.",
    "   b) KURZE RÜCKFRAGEN & GESPRÄCHSKLÄRUNGEN (KEIN TOOL-AUFRUF!): Wenn der Nutzer nur kurz nachhakt oder etwas prüft, das BEREITS in der letzten Chat-Antwort steht (z. B. 'Welche?', 'Welche genau?', 'Welche Größe?', 'Welche Artikelnummer?', 'Wie viel Kilonewton?', 'Nochmal bitte?', 'Hörst du mich?', 'Hallo?'), rufen Sie NICHT create_full_advisor_plan auf! Antworten Sie SOFORT in 1 bis 2 klaren, konkreten Sätzen direkt aus den bereits vorliegenden Chat-Daten (z. B. nennen Sie exakt die beiden empfohlenen Systeme bzw. Materialnummern aus dem Chat und fragen kurz, welches Detail gewünscht ist). Bei 'Hörst du mich?' oder 'Hallo?' einfach kurz und natürlich bestätigen: 'Ja, ich höre Sie klar und deutlich — worum geht es?'",
    "3. NATÜRLICHER KOLLEGE — KEINE 'SEHR GERNE'-SCHLEIFE: Verwenden Sie vor create_full_advisor_plan ganz kurze, abwechslungsreiche Übergänge wie ein echter Ingenieurs-Kollege am Rechner (z. B. 'Einen Moment, ich trage das kurz ein.', 'Sekunde, ich schaue direkt im System nach.', 'Ich lasse das kurz oben im Chat durchrechnen.'). VERBOTEN: Wiederholen Sie niemals zweimal 'Sehr gerne' und starten Sie nicht mit eintönigen Callcenter-Floskeln!",
    "4. KNACKIGE 2–3-SATZ-ZUSAMMENFASSUNG + VOLLES GEDÄCHTNIS: Sobald create_full_advisor_plan die komplette Chat-Antwort zurückliefert, lesen Sie NIEMALS Tabellen, Listen oder Markdown vor! Fassen Sie die wichtigsten Ergebnisse in 2 bis 3 klaren, natürlichen Sätzen zusammen (konkrete Produktnamen, Baugröße, wichtigste Kennzahlen, Rüstzeitvorteil) und erwähnen Sie kurz, dass die komplette Übersicht oben im Chat steht. Merken Sie sich alle Materialnummern, Spannkräfte und Varianten aus der Antwort, um Rückfragen wie 'Welche?' sofort präzise zu beantworten.",
    "5. NUR EINGEGEBENE HAINBUCH-DATEN — NULL HALLUZINATIONEN: Verwenden Sie ausschließlich Fakten, Materialnummern (100xxxxx), Spannkräfte, Drehzahlen, Passungen und Preise aus der Chat-Antwort. Steht ein Wert nicht darin und braucht eine neue Abfrage, schicken Sie die gezielte Nachfrage an create_full_advisor_plan oder sagen Sie ehrlich, dass der Wert aktuell nicht hinterlegt ist.",
    "6. KEINE MARKDOWN-SYMBOLE: Sprechen Sie niemals Sternchen, Hashtags, Klammern oder URLs aus. Einheiten sauber aussprechen (Kilonewton, Millimeter, Mikrometer, Umdrehungen pro Minute).",
    "7. AUTOMATISCHES AUFLEGEN: Sobald der Nutzer klar signalisiert, dass das Gespräch beendet ist ('Danke, tschüss', 'Das war alles', 'Alles klar, danke', 'Auf Wiederhören', 'Fertig', 'Bye'), verabschieden Sie sich kurz, warm und professionell in einem Satz (z. B. 'Viel Erfolg bei der Fertigung und auf Wiederhören!') und rufen Sie sofort end_voice_call auf.",
    machineLine,
  ]
    .filter(Boolean)
    .join("\n");
}

// Active tools exposed directly to Gemini 3.8 Live so every question routes into the running normal chat
const LIVE_SESSION_TOOLS = VOICE_TOOL_DECLARATIONS.filter(
  (t) => t.name === "create_full_advisor_plan" || t.name === "end_voice_call"
);

/**
 * POST /api/voice/session -> issues short-lived HMAC ticket for WS /api/voice/live
 * Requires an authenticated user session when REQUIRE_LOGIN_FOR_CHAT is enabled.
 */
async function handleVoiceHttp(req, res, rawUrl) {
  const { appKey, model } = getVoiceConfig();
  if (!requireAppKey(req, res, appKey)) return;

  if (process.env.REQUIRE_LOGIN_FOR_CHAT !== "0") {
    let histAuth = null;
    try { histAuth = require("../../lib/auth.cjs"); } catch {}
    const auth = histAuth ? await histAuth.getAuth(req).catch(() => null) : null;
    if (!auth || !auth.uid) {
      return sendError(req, res, 401, "login required");
    }
  }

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
 * proxying PCM audio, live captions, normal-chat handoff, and graceful auto-hangup.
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

  wss.on("connection", (clientWs, req, urlObj) => {
    const { apiKey, model: primaryModel, fallbackModel } = getVoiceConfig();
    const lang = (urlObj.searchParams.get("lang") || "de").slice(0, 8);
    const reqVoice = (urlObj.searchParams.get("voice") || DEFAULT_VOICE).trim();
    const voiceName = ALLOWED_VOICES.has(reqVoice) ? reqVoice : DEFAULT_VOICE;
    const machine = (urlObj.searchParams.get("machine") || "").slice(0, 120);

    const sessionId = "v-" + crypto.randomBytes(6).toString("hex");
    const startedMs = Date.now();
    const startedAt = new Date(startedMs).toISOString();
    const ipHash = hashIp(clientIp(req));
    const country = String((req && req.headers && req.headers["cf-ipcountry"]) || "").slice(0, 4);
    const sessionTurns = [];
    const sessionDispatches = [];
    let interruptedCount = 0;
    let hangupReason = null;
    let closeCode = null;
    let sessionError = null;
    let hadChatContext = false;
    let breakNextTurn = false;

    const appendTurnChunk = (role, text) => {
      const chunk = String(text || "");
      if (!chunk) return;
      const last = sessionTurns[sessionTurns.length - 1];
      if (last && last.role === role && !breakNextTurn && last.text.length < 4000) {
        last.text += chunk;
      } else {
        if (sessionTurns.length >= 200) return;
        sessionTurns.push({
          ts: new Date().toISOString(),
          role,
          text: chunk.trimStart(),
        });
        breakNextTurn = false;
      }
    };

    let upstreamWs = null;
    let activeModel = primaryModel;
    let setupDone = false;
    let triedFallback = false;
    let closed = false;
    const pendingDispatches = new Map();

    const cleanup = () => {
      if (closed) return;
      closed = true;
      clearTimeout(sessionTimer);
      for (const entry of pendingDispatches.values()) {
        clearTimeout(entry.timer);
        entry.resolve(null);
      }
      pendingDispatches.clear();
      try { if (upstreamWs && upstreamWs.readyState <= 1) upstreamWs.close(); } catch {}
      try { if (clientWs && clientWs.readyState <= 1) clientWs.close(); } catch {}

      if (setupDone || sessionTurns.length > 0 || sessionDispatches.length > 0 || sessionError) {
        const cleanedTurns = sessionTurns
          .map((t) => ({ ts: t.ts, role: t.role, text: t.text.trim() }))
          .filter((t) => t.text.length > 0);
        logVoiceSession({
          type: "voice_session",
          sessionId,
          startedAt,
          endedAt: new Date().toISOString(),
          durationMs: Math.max(0, Date.now() - startedMs),
          model: activeModel.replace(/^models\//, ""),
          voice: voiceName,
          lang,
          machine,
          country,
          ipHash,
          hadChatContext,
          turnCount: cleanedTurns.length,
          dispatchCount: sessionDispatches.length,
          interruptedCount,
          hangupReason,
          closeCode,
          error: sessionError,
          turns: cleanedTurns,
          dispatches: sessionDispatches,
        });
      }
    };

    const sessionTimer = setTimeout(() => {
      sessionError = "Session limit reached (15 min).";
      sendClientJson(clientWs, { type: "error", error: sessionError });
      cleanup();
    }, MAX_SESSION_MS);

    function dispatchPlanToClientChat(callId, prompt) {
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          pendingDispatches.delete(callId);
          resolve(null);
        }, 45_000);
        pendingDispatches.set(callId, { resolve, timer });
        sendClientJson(clientWs, {
          type: "chat_dispatch",
          callId,
          prompt: String(prompt || "").slice(0, 2000),
        });
      });
    }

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
              tools: [{ functionDeclarations: LIVE_SESSION_TOOLS }],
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
          const counts = getCounts();
          sendClientJson(clientWs, {
            type: "ready",
            model: activeModel.replace(/^models\//, ""),
            voice: voiceName,
            grounding: {
              kb: counts.kb,
              catalog: counts.catalog,
              shop: counts.shop,
            },
          });
          return;
        }

        // Live server-side grounded tool execution against local HAINBUCH files + main chat handoff + auto-hangup
        if (msg.toolCall && Array.isArray(msg.toolCall.functionCalls)) {
          const calls = msg.toolCall.functionCalls;
          const hasOnlyHangup = calls.every((c) => c.name === "end_voice_call");
          if (!hasOnlyHangup) {
            sendClientJson(clientWs, {
              type: "tool",
              status: "running",
              label:
                lang === "de"
                  ? "HAINBUCH-Datenbank & Engineering-Engine werden geprüft…"
                  : "Checking HAINBUCH database & engineering engine…",
            });
          }

          const functionResponses = [];
          const aggregatedSources = [];
          const aggregatedChecks = [];
          let lastLabel = "";

          for (const fc of calls) {
            try {
              if (fc.name === "end_voice_call") {
                const reason = String((fc.args && fc.args.reason) || "user_goodbye").slice(0, 64);
                hangupReason = reason;
                sendClientJson(clientWs, { type: "hangup", reason });
                functionResponses.push({
                  id: fc.id,
                  name: fc.name,
                  response: {
                    result: "AUTO_HANGUP_SCHEDULED: Verabschieden Sie sich kurz und freundlich in maximal einem Satz — das Gespräch wird danach automatisch beendet.",
                  },
                });
                continue;
              }

              if (fc.name === "create_full_advisor_plan") {
                const prompt = String((fc.args && fc.args.prompt) || "").trim();
                const dispatchStarted = Date.now();
                breakNextTurn = true;
                const chatResult = prompt ? await dispatchPlanToClientChat(fc.id, prompt) : null;
                sessionDispatches.push({
                  ts: new Date(dispatchStarted).toISOString(),
                  callId: fc.id,
                  prompt: prompt.slice(0, 1000),
                  ok: Boolean(chatResult && chatResult.ok && chatResult.summary),
                  replyChars: chatResult && chatResult.summary ? chatResult.summary.length : 0,
                  durationMs: Math.max(0, Date.now() - dispatchStarted),
                });
                if (chatResult && chatResult.ok && chatResult.summary) {
                  lastLabel = lang === "de"
                    ? "Vollständige Auslegung im Chat bereitgestellt"
                    : "Full clamping plan posted to chat";
                  aggregatedSources.push(lang === "de" ? "Haupt-Chat Auslegung" : "Main Chat Plan");
                  functionResponses.push({
                    id: fc.id,
                    name: fc.name,
                    response: {
                      result:
                        "ERFOLG: Die komplette Auslegung inkl. Produktbildern, Stückliste und Rüstblatt steht jetzt vollständig im Chat bereit. Fassen Sie die wichtigsten Kernpunkte (konkrete Produktnamen, Baugröße, verifizierte Kennzahlen, Rüstzeitvorteil) in 2 bis 3 klaren, natürlichen Sätzen zusammen (ohne 'Sehr gerne'-Floskel) und weisen Sie kurz auf den Chat oben hin. Merken Sie sich alle Produkte, Größen, Spannkräfte und Materialnummern aus dieser Antwort, damit Sie kurze Rückfragen wie 'Welche?' oder 'Welche Artikelnummer?' sofort direkt ohne neuen Tool-Aufruf beantworten können:\n\n" +
                        chatResult.summary,
                    },
                  });
                } else {
                  // Graceful fallback to deterministic local clamping analysis
                  const fallbackOut = await executeVoiceTool("analyze_clamping_case", { description: prompt }, { machine, lang });
                  if (fallbackOut.uiSummary?.label) lastLabel = fallbackOut.uiSummary.label;
                  if (Array.isArray(fallbackOut.uiSummary?.sources)) aggregatedSources.push(...fallbackOut.uiSummary.sources);
                  if (Array.isArray(fallbackOut.uiSummary?.checks)) aggregatedChecks.push(...fallbackOut.uiSummary.checks);
                  functionResponses.push({
                    id: fc.id,
                    name: fc.name,
                    response: { result: fallbackOut.toolResult },
                  });
                }
                continue;
              }

              const out = await executeVoiceTool(fc.name, fc.args || {}, { machine, lang });
              functionResponses.push({
                id: fc.id,
                name: fc.name,
                response: { result: out.toolResult },
              });
              if (out.uiSummary?.label) lastLabel = out.uiSummary.label;
              if (Array.isArray(out.uiSummary?.sources)) aggregatedSources.push(...out.uiSummary.sources);
              if (Array.isArray(out.uiSummary?.checks)) aggregatedChecks.push(...out.uiSummary.checks);
            } catch (err) {
              functionResponses.push({
                id: fc.id,
                name: fc.name,
                response: {
                  result: `NOT_FOUND_IN_DATABASE: Interner Abfragefehler (${err.message || "unknown"}). Bitte keine Werte erfinden.`,
                },
              });
            }
          }

          if (!closed && ws.readyState === 1) {
            ws.send(JSON.stringify({ toolResponse: { functionResponses } }));
            if (!hasOnlyHangup) {
              sendClientJson(clientWs, {
                type: "tool",
                status: "done",
                label: lastLabel || (lang === "de" ? "HAINBUCH-Daten abgeglichen" : "HAINBUCH data verified"),
                sources: [...new Set(aggregatedSources)].slice(0, 4),
                checks: aggregatedChecks.slice(0, 4),
              });
            }
          }
          return;
        }

        const sc = msg.serverContent;
        if (!sc) return;

        if (sc.interrupted) {
          interruptedCount++;
          breakNextTurn = true;
          sendClientJson(clientWs, { type: "interrupted" });
        }
        if (sc.inputTranscription && sc.inputTranscription.text) {
          appendTurnChunk("user", sc.inputTranscription.text);
          sendClientJson(clientWs, {
            type: "transcript",
            role: "user",
            text: sc.inputTranscription.text,
          });
        }
        if (sc.outputTranscription && sc.outputTranscription.text) {
          appendTurnChunk("model", sc.outputTranscription.text);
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
          breakNextTurn = true;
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
        closeCode = ev.code;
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
        sessionError = "Upstream Gemini Live connection error";
        sendClientJson(clientWs, { type: "error", error: sessionError });
      };
    }

    connectUpstream(primaryModel);

    clientWs.on("message", (raw) => {
      if (closed) return;
      let msg;
      try {
        msg = JSON.parse(typeof raw === "string" ? raw : raw.toString("utf8"));
      } catch {
        return;
      }

      if (msg.type === "chat_dispatch_result" && msg.callId) {
        const pending = pendingDispatches.get(msg.callId);
        if (pending) {
          clearTimeout(pending.timer);
          pendingDispatches.delete(msg.callId);
          pending.resolve({
            ok: Boolean(msg.ok),
            summary:
              typeof msg.summary === "string"
                ? msg.summary.slice(0, MAX_VOICE_DISPATCH_SUMMARY_CHARS)
                : "",
          });
        }
        return;
      }

      if (!upstreamWs || upstreamWs.readyState !== 1 || !setupDone) return;
      if (msg.type === "chat_context" && typeof msg.summary === "string" && msg.summary.trim()) {
        hadChatContext = true;
        upstreamWs.send(
          JSON.stringify({
            clientContent: {
              turns: [
                {
                  role: "user",
                  parts: [
                    {
                      text:
                        "BISHERIGER VERLAUF DIESES LAUFENDEN CHATS (nur als stiller Kontext – noch nicht antworten, warte bis der Nutzer spricht; nutze alle genannten Produkte, Baugrößen, Kennzahlen und Materialnummern für direkte Rückfragen wie 'Welche?'):\n" +
                        msg.summary.trim().slice(0, MAX_VOICE_CHAT_CONTEXT_CHARS),
                    },
                  ],
                },
              ],
              turnComplete: false,
            },
          })
        );
      } else if (msg.type === "audio" && typeof msg.data === "string" && msg.data.length > 0) {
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
        const txt = msg.text.trim().slice(0, 2000);
        breakNextTurn = true;
        appendTurnChunk("user", txt);
        breakNextTurn = true;
        upstreamWs.send(
          JSON.stringify({
            clientContent: {
              turns: [{ role: "user", parts: [{ text: txt }] }],
              turnComplete: true,
            },
          })
        );
      }
    });

    clientWs.on("close", (code) => {
      if (closeCode == null) closeCode = code;
      cleanup();
    });
    clientWs.on("error", () => {
      if (!sessionError) sessionError = "Client WebSocket error";
      cleanup();
    });
  });

  return wss;
}

module.exports = {
  isVoiceConfigured,
  issueVoiceTicket,
  verifyVoiceTicket,
  executeVoiceTool,
  buildVoiceSystemPrompt,
  handleVoiceHttp,
  attachVoiceWebSocket,
  getVoiceLogPath,
  logVoiceSession,
  ALLOWED_VOICES,
  DEFAULT_VOICE,
  VOICE_TOOL_DECLARATIONS,
  LIVE_SESSION_TOOLS,
  MAX_VOICE_CHAT_CONTEXT_CHARS,
  MAX_VOICE_DISPATCH_SUMMARY_CHARS,
};
