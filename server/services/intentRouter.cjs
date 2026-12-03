// 5-Way deterministic AI Intent Router + Model Tiering + Task-Tuned Temperature
const { MODEL_ID, MODEL_FALLBACK } = require("../config.cjs");

const GCODE_RE = /\b(g[\s-]?code|gcode|nc[\s-]?programm|cnc[\s-]?programm|nc[\s-]?code|sinumerik[\s-]?code|heidenhain[\s-]?klartext|cycle\s*9[57]|slot1|g71|g76)\b/i;
const SMALLTALK_RE = /^(hi|hey|hello|hallo|guten\s*(tag|morgen|abend)?|moin|servus|grüezi|danke|thanks?|bitte|ok|okay|ja|nein|tschüss|bye|ciao|merci|grazie|hola|merhaba)\b[.!?\s]*$/i;
const TECH_TERM_RE = /[Øø]|\bmm\b|\bµm\b|\bISO\b|\bH[5-9]\b|\bh[5-9]\b|\bk[4-7]\b|\bg[5-7]\b|spann|futter|mando|toplus|manok|hydrok|torok|inoflex|centrotex|docklock|maxxos|b-?tex|b-?top|dreh|fräs|bohr|reib|werkst|passung|schnitt|maschine|rüstzeit|fliehkraft|drehzahl/i;

const DIMENSION_SIGNAL_RE = /(?:[Øø]\s*\d|\b\d{1,4}(?:[.,]\d+)?\s*(?:x|×)\s*\d{1,4}|\b\d{1,3}(?:[.,]\d+)?\s*(?:mm\b)?\s*(?:H[5-9]|h[5-9]|g[5-7]|f[6-8]|k[4-7]|js[5-8]|P[6-9])\b|\bM\d{1,3}(?:[x×]\d)?\b|wandstärke\s*\d|wall\s*thickness\s*\d|\bSW\s*\d{1,3}\b|(?:außen|innen|bohrung|durchmesser|rohdurchmesser|länge|breite|höhe)\s*[:=]?\s*\d|\b\d{1,3}(?:[.,]\d+)?\s*(?:mm\s*)?(?:außen[\s-]*|innen[\s-]*)?(?:durchmesser|diameter)\b|\b\d{1,3}er\s+(?:rohr|welle|stange|rundmaterial|rohling)\b|(?:rohmaterial|rohr[\s-]*material|rohr|rundmaterial|stange)\b[^.;,\n]{0,20}\b\d{2,3}\b)/i;
const PRODUCT_QA_RE = /(?:unterschied|vergleich|difference|compare|vs\.?|versus|was\s+ist|what\s+is|wie\s+funktioniert|how\s+does|welche\s+baugrößen|max\.?\s*drehzahl|spannbereich|rundlauf|wiederholgenauigkeit|vorteil|datenblatt|katalog|zeit-?\s*&?\s*kostenersparnis|umrüstung)/i;
const HAINBUCH_PRODUCT_RE = /\b(toplus|spanntop|manok|hydrok|torok|inoflex|mando|maxxos|microspanndorn|b-?tex|b-?top|centrotex|docklock|monteq|testit|spannkopf|backenmodul|magnetmodul|vario)\b/i;
const WORKPIECE_NOUN_RE = /\b(welle|flansch|buchse|hülse|ring|scheibe|bremsscheibe|lagerbock|verteilerblock|gehäuse|block|quader|teil|werkstück|bauteil|stange|bolzen|zapfen|zahnrad|nabe|kolben|deckel|shaft|flange|sleeve|bushing|housing|part|workpiece)\b/i;
const FOLLOWUP_SIGNAL_RE = /\b(nachrechnen|fliehkraft|spannkraft|materialnummer|mat\.?-?nr|stückliste|bom|alternative|automation|schnellwechsel|kosten|ersparnis|roi|details?|warum|wieso|genauer|und\s+für|was\s+ist\s+mit|wie\s+sieht|recalculate|centrifugal|clamping\s*force|part\s*number|automation|quick[\s-]*change)\b/i;

/**
 * Route an incoming chat turn to one of 6 deterministic pipelines:
 *  - gcode_guard: immediate server refusal (0 LLM calls)
 *  - smalltalk: fast Flash greeting (temp 0.5)
 *  - product_qa: concise catalog/product Q&A & comparisons (Flash, temp 0.2)
 *  - clarify: vague workpiece inquiry without dimensions -> short orientation + 3-4 questions (Flash, temp 0.2)
 *  - followup: targeted follow-up / deep-dive calculation on existing concept (Main model, temp 0.15)
 *  - engineering: full 5-section clamping engineering dossier & drawing analysis (Main model, temp 0.2)
 */
function classifyIntent({
  questionText = "",
  hasImages = false,
  hasDxf = false,
  hasPriorAnalysis = false,
  turnCount = 1,
}) {
  const q = String(questionText || "").trim();

  // 1. Hard G-Code / NC-Program refusal
  if (!hasImages && !hasDxf && q && GCODE_RE.test(q)) {
    return {
      intent: "gcode_guard",
      model: "guard",
      temperature: 0,
      useFullDossierPrompt: false,
      useGoldStandards: false,
      topCatalog: 0,
      topShop: 0,
      topKb: 0,
    };
  }

  // 2. Pure smalltalk ("Hallo", "Danke", ...)
  if (!hasImages && !hasDxf && q && q.length <= 45 && !/\d/.test(q) && !TECH_TERM_RE.test(q) && SMALLTALK_RE.test(q)) {
    return {
      intent: "smalltalk",
      model: MODEL_FALLBACK || MODEL_ID,
      temperature: 0.5,
      useFullDossierPrompt: false,
      useGoldStandards: false,
      topCatalog: 0,
      topShop: 0,
      topKb: 0,
    };
  }

  // 3. Any drawing / PDF / DXF upload -> always full high-reasoning engineering pipeline
  if (hasImages || hasDxf) {
    return {
      intent: "engineering",
      model: MODEL_ID,
      temperature: 0.2,
      useFullDossierPrompt: true,
      useGoldStandards: true,
      topCatalog: 6,
      topShop: 8,
      topKb: 5,
    };
  }

  const hasDims = DIMENSION_SIGNAL_RE.test(q);
  const mentionsProduct = HAINBUCH_PRODUCT_RE.test(q);
  const mentionsWorkpiece = WORKPIECE_NOUN_RE.test(q);
  const asksProductInfo = PRODUCT_QA_RE.test(q);

  // 4. Follow-up turn on an existing analysis (unless user provides a brand-new workpiece with dimensions)
  if ((hasPriorAnalysis || turnCount >= 2) && !hasDims && (FOLLOWUP_SIGNAL_RE.test(q) || q.length < 180)) {
    return {
      intent: "followup",
      model: MODEL_ID,
      temperature: 0.15,
      useFullDossierPrompt: false,
      useGoldStandards: false,
      topCatalog: 5,
      topShop: 8,
      topKb: 4,
    };
  }

  // 5. Concrete workpiece dimensions / tolerances present -> full 5-section engineering dossier
  if (hasDims) {
    return {
      intent: "engineering",
      model: MODEL_ID,
      temperature: 0.2,
      useFullDossierPrompt: true,
      useGoldStandards: true,
      topCatalog: 6,
      topShop: 8,
      topKb: 5,
    };
  }

  // 6. Product / catalog Q&A or comparison without workpiece dimensions
  if ((mentionsProduct || asksProductInfo) && !mentionsWorkpiece) {
    return {
      intent: "product_qa",
      model: MODEL_FALLBACK || MODEL_ID,
      temperature: 0.2,
      useFullDossierPrompt: false,
      useGoldStandards: false,
      topCatalog: 5,
      topShop: 5,
      topKb: 5,
    };
  }

  // 7. Vague workpiece / batch inquiry without dimensions -> concise orientation + 3-4 clarification questions
  if (mentionsWorkpiece || q.length < 90) {
    return {
      intent: "clarify",
      model: MODEL_FALLBACK || MODEL_ID,
      temperature: 0.2,
      useFullDossierPrompt: false,
      useGoldStandards: false,
      topCatalog: 4,
      topShop: 0,
      topKb: 3,
    };
  }

  // Default fallback: full engineering pipeline
  return {
    intent: "engineering",
    model: MODEL_ID,
    temperature: 0.2,
    useFullDossierPrompt: true,
    useGoldStandards: true,
    topCatalog: 6,
    topShop: 8,
    topKb: 5,
  };
}

module.exports = {
  classifyIntent,
  GCODE_RE,
  SMALLTALK_RE,
  DIMENSION_SIGNAL_RE,
};
