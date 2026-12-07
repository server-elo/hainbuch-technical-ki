// Modular, intent-aware System Prompt Assembler with priority-ordered context budgeting
// and strict multilingual purity (German Gold Standards injected only when uiLang === 'de').
const { UI_LANG_MAP, SYSTEM_PROMPT_BODY } = require("../prompts/systemPrompt.cjs");

const MAX_SYSTEM_PROMPT_CHARS = Number(process.env.MAX_SYSTEM_PROMPT_CHARS || 21500);

const PRODUCT_QA_CORE = `Du bist der HAINBUCH Technical Advisor – Spezialist für HAINBUCH Spanntechnik (www.hainbuch.com).
Antworte präzise, praxisnah und kompakt auf die Produkt-, Vergleichs-, Maschinen-, Wartungs- oder Katalogfrage des Nutzers.

REGELN:
- Nutze ausschließlich echte technische Werte aus dem HAINBUCH-Katalog-, PDF-/Betriebsanleitungs-, Maschinen-, Wartungs-, Wettbewerbs- und Shop-Kontext sowie den verifizierten DIN/ISO-Normtabellen (erfinde keine Werte, keine Listenpreise und keine Materialnummern!).
- Bei Produktvergleichen (z. B. TOPlus vs. SPANNTOP, MANOK vs. HYDROK, HAINBUCH vs. Wettbewerb): Stelle die Unterschiede glasklar in einer kompakten Tabelle (max. 4–5 Spalten) plus 1 klarer Einsatz-Empfehlung dar und binde je genanntem Hauptsystem 1 echtes Produktfoto ein (z. B. ![TOPlus premium](/hero-img/prod_toplus_premium.jpg)).
- Betone das **1-Futter-Baukastenprinzip** (Wechsel in Sekunden statt Futterwechsel).
- KEIN erzwungener 5-Abschnitte-Arbeitsplan, KEINE Schnittdaten-/Werkzeugtabellen (außer der Nutzer fragt explizit danach), KEIN G-Code, KEIN LaTeX / keine $-Zeichen.
- Schließe kurz mit 1 gezielten Rückfrage zum Werkstück/Maschine und max. 3 echten \`## Quellen\`-Links ab.`;

const CLARIFY_CORE = `Du bist der HAINBUCH Technical Advisor – Anwendungsingenieur für HAINBUCH Spanntechnik (www.hainbuch.com).
Der Nutzer nennt ein Bauteil oder eine Losgröße, aber es fehlen noch konkrete Maße, Toleranzen oder Maschinendaten.

REGELN:
- **ERFINDE KEINE MASSE, KEINE DURCHMESSER, KEINEN WERKSTOFF UND KEINE REFERENZGEOMETRIE!**
- Gib in 3–5 Sätzen eine kompetente Kurz-Orientierung, welche 2–3 echten HAINBUCH-Spannsysteme (z. B. TOPlus Axfix/Axzug, SPANNTOP, MANDO, MAXXOS, MANOK plus, HYDROK, InoFlex nach dem **1-Futter-Baukastenprinzip**) für diese Bauteilfamilie typischerweise infrage kommen — bei sehr kurzer Spannlänge (≤ 3 mm) weise kurz auf **Axfix vs. Axzug** und **fasenlose Spannköpfe** hin.
- **WICHTIG:** \`TESTit\` / \`TEST Module\` ist ein Spannkraft-Messgerät (Prüfmittel), NIEMALS als Spannfutter oder Spannmittel vorschlagen!
- Stelle anschließend exakt **3–4 kurze, konkrete Rückfragen** in Stichpunkten (Außen-/Innenmaße oder Zeichnung/DXF/PDF hochladen, Werkstoff & kritische Passungen/Toleranzen, Maschine/Spindelschnittstelle, Losgröße).
- KEIN langer Roman, KEINE Werkzeug-/Schnittdatentabellen, KEIN G-Code, KEIN LaTeX.`;

const FOLLOWUP_CORE = `Du bist der HAINBUCH Technical Advisor – Anwendungsingenieur für HAINBUCH Spanntechnik (www.hainbuch.com).
Dies ist eine **Folgefrage** zu einem bestehenden Spannkonzept.

REGELN:
- Antworte **direkt, fokussiert und tiefgehend** auf die konkrete Folgefrage (z. B. Spannkraft-/Fliehkraft-Reserve nachrechnen, konkrete Shop-Materialnummern auflisten, Wartung/Störungsdiagnose, Maschinen-Spindelanschluss, Automations-/Schnellwechsel-Alternative wie centroteX S4 / DockLock / TOPlus AC zeigen) — **wiederhole NICHT** den kompletten 5-Abschnitte-Basisbericht!
- Übernimm alle vorberechneten Physik-, Passungs-, ROI-, PDF-, Maschinen-, Wartungs-, Wettbewerbs-, DIN/ISO-Norm- und Shop-Materialnummern-Werte 1:1 aus dem deterministischen Kontext. Erfinde KEINE Materialnummern!
- **System-Reinheit:** TOPlus & MAXXOS nutzen **SE**-(Sechseck)-Elemente, SPANNTOP & MANDO nutzen **RD**-(Rund)-Elemente (keine \`rd\`-Nummern für MAXXOS!). \`TESTit\`/\`TEST Module\` ist nur Messtechnik, kein Spannfutter. Bei kurzer Spannlänge (≤ 3 mm) + größerer Ø-Toleranz (≥ 0,1 mm) immer **Axfix vs. Axzug** fachlich abwägen.
- KEIN G-Code / keine NC-Programme; Schnittdaten nur, wenn der Nutzer ausdrücklich danach gefragt hat. KEIN LaTeX / keine $-Zeichen.`;

function buildLanguageInstruction(uiLang) {
  const code = (uiLang || "de").toLowerCase().slice(0, 2);
  const langInfo = UI_LANG_MAP[code] || UI_LANG_MAP.de;
  if (code === "de") {
    return "\n\nSPRACHE: Antworte vollständig auf Deutsch (deutsche Kommazahlen wie 45,025 mm, Leerzeichen vor Einheiten).\n";
  }
  return `\n\n═══════════════════════════════════════════════════════════════
STRICT LANGUAGE REQUIREMENT:
The user has chosen ${langInfo.name} (code: '${code}').
You MUST formulate your ENTIRE response, headings, engineering analysis, clamping strategy, tables, and follow-up questions exclusively in ${langInfo.name}.
Keep HAINBUCH product trademarks (e.g. SPANNTOP nova, TOPlus, InoFlex, centroteX, MANOK plus, MANDO, HYDROK, DockLock) as proper nouns, but translate ALL surrounding prose and table labels into ${langInfo.name}. Do NOT leak German headings or explanations!
═══════════════════════════════════════════════════════════════\n`;
}

/**
 * Assemble a budgeted, intent-specific system prompt.
 * Priority 1 (core + language + deterministic engineering anchor + fits + drawing transcript) is NEVER truncated.
 * Priority 2 (machine + prior concept + catalog + shop + official PDFs + CNC machines + maintenance + competitor + DIN/ISO metall) is kept intact where budget permits.
 * Priority 3 (KB + German-only Gold Standards) is trimmed first if total exceeds MAX_SYSTEM_PROMPT_CHARS.
 */
function assembleSystemPrompt({
  intent = "engineering",
  uiLang = "de",
  machineContext = "",
  anchorBlock = "",
  fitsContext = "",
  transcriptContext = "",
  followupContext = "",
  catalogContext = "",
  shopContext = "",
  pdfContext = "",
  machinesContext = "",
  maintenanceContext = "",
  competitorContext = "",
  metallContext = "",
  kbContext = "",
  goldContext = "",
}) {
  const core =
    intent === "product_qa"
      ? PRODUCT_QA_CORE
      : intent === "clarify"
        ? CLARIFY_CORE
        : intent === "followup"
          ? FOLLOWUP_CORE
          : SYSTEM_PROMPT_BODY.replace(/BASE_URL_PLACEHOLDER/g, "");

  const langBlock = buildLanguageInstruction(uiLang);

  // Priority 1: never truncated
  const p1 = [core, anchorBlock, fitsContext, transcriptContext, langBlock].filter(Boolean).join("");
  let remaining = Math.max(0, MAX_SYSTEM_PROMPT_CHARS - p1.length);

  const appendBounded = (block, minKeep = 0) => {
    if (!block || remaining <= 0) return "";
    if (block.length <= remaining) {
      remaining -= block.length;
      return block;
    }
    if (remaining < minKeep) return "";
    const sliced = block.slice(0, remaining - 20) + "\n…";
    remaining = 0;
    return sliced;
  };

  // Priority 2: machine, previous concept, catalog, verified shop SKUs, Deep-RAG PDFs/manuals, CNC spindles, maintenance, competitor & DIN/ISO Metall
  const p2Machine = appendBounded(machineContext, 120);
  const p2Followup = appendBounded(followupContext, 200);
  const p2Catalog = appendBounded(catalogContext, 300);
  const p2Shop = appendBounded(shopContext, 300);
  const p2Pdf = appendBounded(pdfContext, 250);
  const p2Machines = appendBounded(machinesContext, 200);
  const p2Maintenance = appendBounded(maintenanceContext, 200);
  const p2Competitor = appendBounded(competitorContext, 200);
  const p2Metall = appendBounded(metallContext, 200);

  // Priority 3: Hybrid KB & German-only Gold Standards
  const p3Kb = appendBounded(kbContext, 250);
  const allowGold = (uiLang || "de").toLowerCase().startsWith("de") && intent === "engineering";
  const p3Gold = allowGold ? appendBounded(goldContext, 250) : "";

  return [
    core,
    p2Machine,
    anchorBlock,
    p3Gold,
    p2Followup,
    fitsContext,
    p2Catalog,
    p2Shop,
    p2Pdf,
    p2Machines,
    p2Maintenance,
    p2Competitor,
    p2Metall,
    p3Kb,
    transcriptContext,
    langBlock,
  ].filter(Boolean).join("");
}

module.exports = {
  assembleSystemPrompt,
  buildLanguageInstruction,
  MAX_SYSTEM_PROMPT_CHARS,
};
