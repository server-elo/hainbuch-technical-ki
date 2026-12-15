// 6-Way deterministic AI Intent Router + Task-Tuned Temperature (Hydrogen-only MODEL_ID)
const { MODEL_ID } = require("../config.cjs");
const { normalizeHainbuchProductTypos } = require("./catalogService.cjs");

const GCODE_RE = /\b(g[\s-]?code|gcode|nc[\s-]?programm|cnc[\s-]?programm|nc[\s-]?code|sinumerik[\s-]?code|heidenhain[\s-]?klartext|cycle\s*9[57]|slot1|g71|g76)\b/i;
const IDENTITY_QUERY_RE = /(?:wer\s+(?:hat|haben)\s+(?:dich|sie|euch)\s+(?:gemacht|entwickelt|programmiert|gebaut|erschaffen|trainiert|erstellt)|von\s+wem\s+(?:wurdest|bist|wurden|sind)\s+(?:du|sie)\s*(?:gemacht|entwickelt|programmiert|gebaut|erschaffen|trainiert|erstellt)?|wer\s+steckt\s+hinter\s+(?:dir|ihnen|fred)|welch(?:es?|er)\s+(?:ki[\s-]*modell|sprachmodell|llm|modell|ki)\s+(?:bist|nutzt|verwendest|läuft|steckt)|(?:bist|sind)\s+(?:du|sie)\s+(?:eine?\s+)?(?:gemini|chatgpt|gpt|openai|google|claude|anthropic|meta|llama|ki\s+von\s+google)|(?:wer|was)\s+(?:bist\s+du|sind\s+sie)\??$|wie\s+(?:heißt\s+du|heißen\s+sie)\??$|who\s+(?:made|created|developed|built|programmed|trained)\s+you|who\s+is\s+behind\s+you|what\s+(?:ai|llm|model)\s+(?:are\s+you|do\s+you\s+use|powers\s+you)|are\s+you\s+(?:gemini|chatgpt|gpt|openai|google|claude|anthropic)|who\s+are\s+you\??$|what\s+is\s+your\s+name\??$|qui[eé]n\s+te\s+(?:cre[oó]|desarroll[oó]|hizo)|qui\s+t['’]a\s+(?:cr[eé][eé]|d[eé]velopp[eé]|fait)|chi\s+ti\s+ha\s+(?:creato|sviluppato|fatto)|seni\s+kim\s+(?:yapt[ıi]|geli[şs]tirdi|olu[şs]turdu)|谁(?:开发|做|创建|研发)了你)/i;
const SMALLTALK_RE = /^(?:hi|hey|hello|hallo|guten\s*(?:tag|morgen|abend)?|gute\s*nacht|moin|servus|grüezi|danke(?:schön)?|vielen\s+dank|thanks?|bitte(?:\s*schön)?|ok|okay|super|perfekt|ja|nein|tschüss|bye|ciao|merci|grazie|hola|merhaba|how\s+are\s+you?|how\s+r\s+u|what'?s\s+up|wie\s+geht(?:'?s|\s+es(?:\s+(?:dir|ihnen))?)|alles\s+(?:klar|gut))(?:\s+(?:fred|dir|ihnen))?[.!?\s]*$/i;
const TECH_TERM_RE = /[Øø]|\bmm\b|\bµm\b|\bISO\b|\bH[5-9]\b|\bh[5-9]\b|\bk[4-7]\b|\bg[5-7]\b|spann|futter|mando|toplus|manok|hydrok|torok|inoflex|centrotex|docklock|maxxos|b-?tex|b-?top|dreh|fräs|bohr|reib|werkst|passung|schnitt|maschine|rüstzeit|fliehkraft|drehzahl/i;

const DIMENSION_SIGNAL_RE = /(?:[Øø]\s*\d|\b\d{1,4}(?:[.,]\d+)?\s*(?:x|×)\s*\d{1,4}(?!\s*[-]?(?:futter|ausgleich|backen))|\b\d{1,3}(?:[.,]\d+)?\s*(?:mm\b)?\s*(?:H[5-9]|h[5-9]|g[5-7]|f[6-8]|k[4-7]|js[5-8]|P[6-9])\b|\bM\d{1,3}(?:[x×]\d)?\b|wandstärke\s*\d|wall\s*thickness\s*\d|\bSW\s*\d{1,3}\b|(?:außen|innen|bohrung|durchmesser|rohdurchmesser|länge|breite|höhe)\s*[:=]?\s*\d|\b\d{1,3}(?:[.,]\d+)?\s*(?:mm\s*)?(?:außen[\s-]*|innen[\s-]*)?(?:durchmesser|diameter)\b|\b\d{1,3}er\s+(?:rohr|welle|stange|rundmaterial|rohling)\b|(?:rohmaterial|rohr[\s-]*material|rohr|rundmaterial|stange)\b[^.;,\n]{0,20}\b\d{2,3}\b)/i;
const FORMULA_RE = /\b(formel\w*|gleichung\w*|formula\w*|wie\s+berechn\w*|womit\s+berechn\w*|din\s*en\s*1550|iso\s*286)\b/i;
const PRODUCT_QA_RE = /(?:unterschied|vergleich|difference|compare|vs\.?|versus|was\s+ist|what\s+is|was\s+weißt\s+du|wie\s+funktioniert|how\s+does|welche\s+(?:standard[\s-]*)?|was\s+für\s+|was\s+gibt\s+es|gibt\s+es\b|baureihen?\b|serien?\b|modelle?\b|übersicht|welche\s+baugrößen|max\.?\s*drehzahl|spannbereich|rundlauf|wiederholgenauigkeit|vorteil|datenblatt|katalog|zeit-?\s*&?\s*kostenersparnis|umrüstung|ausdrehen|ausdrehanleitung|wartung|schmierung|wartungsplan|störung|diagnose|kann\s+ich\b|darf\s+ich\b|ist\s+[^.?]{0,40}möglich|abmaße|abmessungen|baulänge|gesamtlänge|wie\s+(?:lang|groß|schwer|hoch|viel)|durchlass|kopfbohrung|einspanntiefe|einfuttertiefe|spannlänge|einsatzgrenze|kompatibel|geeignet\s+für|can\s+i\b|dimensions?|formel\w*|gleichung\w*|berechn\w*|calculat\w*|drehmoment\w*|fliehkraft|spannkraft|schnittgeschwindigkeit|vorschubgeschwindigkeit|reibwert\w*|reibungskoeffizient\w*|sicherheitsfaktor\w*)/i;
const HAINBUCH_PRODUCT_RE = /\b(toplus|spanntop|manok|hydrok|torok|inoflex|inozet|mando|maxxos|microspanndorn|b-?tex|b-?top|centrotex|centrex|mandotex|docklock|monteq|testit|spannkopf|spannköpfe|backenmodul|magnetmodul|vario|exzenterfutter|exzenter|ausdrehring\w*|ausdrehbolzen|hsw|2x2[\s-]*futter|spannfutter|spanndorn|backenfutter|ms[\s-]*dock|hs[\s-]*dock|stirnmitnehmer|vorschubzange\w*|pflege[\s-]*set|anti[\s-]*haft|axfix|axzug)\b/i;
const WORKPIECE_NOUN_RE = /\b(welle|flansch|buchse|hülse|ring|scheibe|bremsscheibe|lagerbock|verteilerblock|gehäuse|block|quader|teil|werkstück|bauteil|stange|bolzen|zapfen|zahnrad|nabe|kolben|deckel|shaft|flange|sleeve|bushing|housing|part|workpiece)\b/i;
const FOLLOWUP_SIGNAL_RE = /\b(nachrechnen|fliehkraft|spannkraft|materialnummer|mat\.?-?nr|stückliste|bom|alternative|automation|schnellwechsel|kosten|ersparnis|roi|details?|warum|wieso|genauer|und\s+für|was\s+ist\s+mit|wie\s+sieht|recalculate|centrifugal|clamping\s*force|part\s*number|automation|quick[\s-]*change)\b/i;

/**
 * Route an incoming chat turn to deterministic pipelines (all LLM turns strictly on MODEL_ID):
 *  - gcode_guard: immediate server refusal (0 LLM calls)
 *  - identity_guard: strict HAINBUCH-only creator/identity response for Fred (0 LLM calls)
 *  - smalltalk: brief greeting (MODEL_ID, temp 0.5)
 *  - product_qa: catalog/product/formula/norm Q&A & comparisons with full BA/Metall RAG (MODEL_ID, temp 0.2)
 *  - clarify: vague workpiece inquiry without dimensions -> short orientation + 3-4 questions (MODEL_ID, temp 0.2)
 *  - followup: targeted follow-up / deep-dive calculation on existing concept (MODEL_ID, temp 0.15)
 *  - engineering: full 5-section clamping engineering dossier & drawing analysis (MODEL_ID, temp 0.2)
 */
function classifyIntent({
  questionText = "",
  hasImages = false,
  hasDxf = false,
  hasPriorAnalysis = false,
  turnCount = 1,
}) {
  const q = normalizeHainbuchProductTypos(String(questionText || "").trim());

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

  // 1b. Pure identity / creator / AI-vendor query -> strict HAINBUCH-only Fred response (0 LLM calls, zero vendor leak)
  if (
    !hasImages &&
    !hasDxf &&
    q &&
    IDENTITY_QUERY_RE.test(q) &&
    !DIMENSION_SIGNAL_RE.test(q) &&
    !HAINBUCH_PRODUCT_RE.test(q)
  ) {
    return {
      intent: "identity_guard",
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
      model: MODEL_ID,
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
  const asksFormula = FORMULA_RE.test(q);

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

  // 6. Product / catalog Q&A, formula/calculation asks, compatibility check, or comparison without workpiece dimensions
  // Note: explicit HAINBUCH product + compatibility/spec question (e.g. "Kann ich das Magnetmodul für ein Bauteil aus 1.4301 einsetzen?")
  // and formula/physics asks (e.g. "Mit welcher Formel berechne ich das Drehmoment?") MUST go to product_qa (not clarify!).
  if (asksFormula || (mentionsProduct && asksProductInfo) || ((mentionsProduct || asksProductInfo) && !mentionsWorkpiece)) {
    return {
      intent: "product_qa",
      model: MODEL_ID,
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
      model: MODEL_ID,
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
  IDENTITY_QUERY_RE,
  SMALLTALK_RE,
  DIMENSION_SIGNAL_RE,
  FORMULA_RE,
};
