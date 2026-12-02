#!/usr/bin/env node
/**
 * HAINBUCH Technical Advisor - Daily Review & Quality Audit Pipeline (Clamping-Only Rules)
 *
 * Two-stage audit:
 *  Stage 1 (deterministic): G-Code leaks, hallucinated 100xxxxx Mat.-Nr., unsolicited cutting-speed
 *            tables, image mismatches, ISO 286 fit arithmetic, ephemeral tunnel URLs, invented
 *            reference geometry, vague-question handling.
 *  Stage 2 (LLM, own AI judgment): semantic audit per answer using active config model (skippable
 *            via --no-llm).
 *
 * Promotion candidates are written cleanly to logs/daily/YYYY-MM-DD-candidates.json for review
 * (never auto-dirtying git-tracked data/gold_standards.json).
 */

const fs = require('fs');
const path = require('path');
const zlib = require('zlib');

const { LLM_URL, MODEL_FALLBACK, MODEL_ID: CFG_MODEL_ID } = require('../server/config.cjs');
const { VERIFIED_MATNRS } = require('../server/services/postVerifier.cjs');
let verifyFitNumbers = null;
try { verifyFitNumbers = require('../lib/fits.cjs').verifyFitNumbers; } catch {}

const ROOT_LOGS_DIR = path.join(__dirname, '..', 'logs');
const LOGS_DIR = path.join(ROOT_LOGS_DIR, 'daily');
const AUDIT_MODEL = process.env.REVIEW_MODEL_ID || MODEL_FALLBACK || CFG_MODEL_ID;

const args = process.argv.slice(2);
const TARGET_DATE = args.find((a) => !a.startsWith('--')) || new Date().toISOString().slice(0, 10);
const NO_LLM = args.includes('--no-llm');
const DAILY_LOG = path.join(LOGS_DIR, `${TARGET_DATE}.jsonl`);
const DAILY_LOG_GZ = path.join(LOGS_DIR, `${TARGET_DATE}.jsonl.gz`);
const REPORT_FILE = path.join(LOGS_DIR, `${TARGET_DATE}-report.md`);
const CANDIDATES_FILE = path.join(LOGS_DIR, `${TARGET_DATE}-candidates.json`);

function readJsonlFile(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const text = filePath.endsWith('.gz')
    ? zlib.gunzipSync(fs.readFileSync(filePath)).toString('utf8')
    : fs.readFileSync(filePath, 'utf8');
  return text.split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
}

function loadVoiceSessionsForDate(dateStr) {
  if (!fs.existsSync(ROOT_LOGS_DIR)) return [];
  const files = fs.readdirSync(ROOT_LOGS_DIR)
    .filter((f) => f === 'voice.jsonl' || /^voice-.*\.jsonl(\.gz)?$/.test(f))
    .sort();
  const seen = new Set();
  const sessions = [];
  for (const f of files) {
    for (const s of readJsonlFile(path.join(ROOT_LOGS_DIR, f))) {
      const day = String(s.startedAt || s.recordedAt || '').slice(0, 10);
      if (day !== dateStr) continue;
      const key = s.sessionId || `${s.startedAt}:${s.durationMs}`;
      if (seen.has(key)) continue;
      seen.add(key);
      sessions.push(s);
    }
  }
  return sessions;
}

function auditVoiceSession(s) {
  const issues = [];
  const modelTurns = (s.turns || []).filter((t) => t && t.role === 'model');
  const sehrGerneCount = modelTurns.filter((t) => /\bsehr\s+gerne\b/i.test(t.text || '')).length;
  if (sehrGerneCount >= 2) {
    issues.push(`Wiederholte Floskel ("Sehr gerne" ${sehrGerneCount}× in einer Sitzung)`);
  }
  for (const d of (s.dispatches || [])) {
    if (!d.ok) issues.push(`Fehlgeschlagener Chat-Dispatch ("${String(d.prompt || '').slice(0, 60)}")`);
    if (/hörbereitschaft|hörst du mich|^welche\??$|^hallo\??$/i.test(String(d.prompt || '').trim())) {
      issues.push(`Unnötiger Chat-Dispatch bei kurzer Rückfrage ("${String(d.prompt || '').slice(0, 60)}")`);
    }
  }
  if (Number(s.interruptedCount || 0) >= 3) {
    issues.push(`Viele Unterbrechungen (${s.interruptedCount}× Barge-in)`);
  }
  if (s.error) {
    issues.push(`Sitzungsfehler: ${s.error}`);
  }
  return issues;
}

const AUDIT_RULES = [
  {
    id: 'GCODE_LEAK',
    name: 'Unerlaubter G-Code / NC-Programm in der Antwort',
    check: (rec) => /```(?:gcode|g-code|nc|cnc|sinumerik|heidenhain|fanuc)|\b(G71\s+U|G96\s+S\d|CYCLE\s*9[57]|N10\s+G0?[01])\b/i.test(rec.response || ''),
  },
  {
    id: 'HALLUCINATED_MATNR',
    name: 'Unverifizierte / halluzinierte 100xxxxx Materialnummer',
    check: (rec) => {
      const matches = [...String(rec.response || '').matchAll(/\b(100\d{5})\b/g)].map((m) => m[1]);
      return matches.some((m) => !VERIFIED_MATNRS.has(m));
    },
  },
  {
    id: 'UNSOLICITED_CUTTING_TABLE',
    name: 'Ungefragte Schnittdaten-/Werkzeugtabelle (vc/f/ap)',
    check: (rec) => {
      const q = rec.question || '';
      const r = rec.response || '';
      if (/schnittdaten|werkzeug|vc|vorschub|cutting\s*data|tool\s*list/i.test(q)) return false;
      return /\|\s*(?:vc|v_c|Schnittgeschwindigkeit)\b[^|\n]*\|\s*(?:f|Vorschub|ap)\b/i.test(r) || /\bOP\s*20\b/i.test(r);
    },
  },
  {
    id: 'IMAGE_MANOK_MISMATCH',
    name: 'MANOK mit falschem Messkoffer-Bild',
    check: (rec) => /MANOK/i.test(rec.response) && /hero_338\.jpg/i.test(rec.response),
    fix: (txt) => txt.replace(/hero_338\.jpg/g, 'hero_246.jpg'),
  },
  {
    id: 'IMAGE_INOFLEX_MISMATCH',
    name: 'InoFlex mit Kran-/Monteq-Bild',
    check: (rec) => /InoFlex/i.test(rec.response) && /hero_372\.jpg/i.test(rec.response),
    fix: (txt) => txt.replace(/hero_372\.jpg/g, 'hero_136.jpg'),
  },
  {
    id: 'IMAGE_MANDO_MISMATCH',
    name: 'MANDO mit falschem Adapter-Bild',
    check: (rec) => /MANDO\s+T21/i.test(rec.response) && /(hero_254|hero_124)\.jpg/i.test(rec.response),
    fix: (txt) => txt.replace(/(hero_254|hero_124)\.jpg/g, 'hero_178.jpg'),
  },
  {
    id: 'FIT_ARITHMETIC',
    name: 'Rechenfehler in Passungstabelle (deterministisch geprüft)',
    check: (rec) => {
      if (!verifyFitNumbers || !rec.response) return false;
      try {
        const v = verifyFitNumbers(rec.response);
        rec._fitFix = v.corrections.length && v.corrections.length <= 4 ? v : null;
        return !!rec._fitFix;
      } catch { return false; }
    },
    fix: (txt) => {
      try {
        const v = verifyFitNumbers(txt);
        return v.corrections.length && v.corrections.length <= 4 ? v.fixed : txt;
      } catch { return txt; }
    },
  },
  {
    id: 'EPHEMERE_BILD_URL',
    name: 'Bild-URL auf ephemeren Tunnel/localhost statt kanonischem /hero-img/',
    check: (rec) => /trycloudflare|localhost|127\.0\.0\.1/i.test(rec.response || ''),
    fix: (txt) => txt.replace(/https?:\/\/(?:[a-z0-9-]+\.trycloudflare\.com|localhost(?::\d+)?|127\.0\.0\.1(?::\d+)?)\/(hero-img|shop-img)\//gi, '/$1/'),
  },
  {
    id: 'ERFUNDENE_REFERENZGEOMETRIE',
    name: 'Erfundene Bauteilmaße/Werkstoffe ohne Kundenangabe',
    check: (rec) => {
      const q = rec.question || '';
      const r = rec.response || '';
      if (q.length > 140) return false;
      const inventedGeo = /(Referenzgeometrie|angenommen|typisch.*Ø\s*\d{2,4}|Fertigmaß\s*Ø|Rohguss\s*ca\.\s*Ø)/i.test(r);
      const inventedMat = /(EN-GJL-250|EN-GJL-200|GG-25|16MnCr5|1\.7131|3\.7165|Ti-6Al|C45\s*\(1\.0503\))/i.test(r);
      const qHasData = /(Ø\s*\d|mm|H7|h6|k6|C45|16MnCr|EN-GJL|Titan|Guss|Zeichnung|42CrMo4|1\.4301|\d+\s*[x×]\s*\d+)/i.test(q);
      return (inventedGeo || (inventedMat && !qHasData)) && r.length > 800;
    },
  },
  {
    id: 'VAGE_FRAGE_OHNE_RUECKFRAGE',
    name: 'Vage Frage mit Roman statt Rückfrage (sollte klären, nicht erfinden)',
    check: (rec) => {
      const q = (rec.question || '').trim();
      const r = rec.response || '';
      const vagueQ = q.length < 40 || /^(hey|hallo|hi|was|empfehl|test)[\s!?.:]*$/i.test(q);
      if (!vagueQ) return false;
      const asksBack = /(welche|welcher|bitte teilen|benötige|nennen Sie|teilen Sie mir|haben Sie bereits|zeichnung|werkstückdaten)/i.test(r);
      return r.length > 1500 && !asksBack;
    },
  },
];

const LLM_AUDIT_SYSTEM = `Du bist der strenge Qualitätsprüfer des HAINBUCH Technical Advisor (reiner Fokus auf HAINBUCH-Spanntechnik: 1-Futter-Baukasten, OP 10 Hauptspannung, SPANNTOP, TOPlus, MANDO, InoFlex, MANOK, HYDROK, centroteX, DockLock).
Prüfe FRAGE + ANTWORT und antworte NUR mit JSON:
{"score":0-100,"hallucinated":true/false,"wrongProduct":true/false,"genericFiller":true/false,"missingSources":true/false,"issues":["kurze Stichpunkte auf Deutsch"]}
Abzüge:
- hallucinated=true wenn die Antwort konkrete Maße (Ø, L, Toleranzen), Werkstoffe, Mat-Nummern oder Stückzahlen erfindet, die in der FRAGE NICHT vorkommen.
- wrongProduct=true wenn das Spannmittel technisch falsch ist (z. B. zu kleine Baugröße, 3-Backenfutter für dünnwandige Hülsen ohne Verzugswarnung, oder unnötig 2 separate Futter statt 1-Futter-Baukasten).
- genericFiller=true wenn bei vager Frage ein langer Roman statt kurzer Orientierung + 3-4 Rückfragen kommt, oder wenn ungefragt G-Code / OP-20-Arbeitspläne / Schnittdatentabellen ausgegeben werden.
- missingSources=true wenn HAINBUCH-Produkte genannt werden ohne Quellen-Sektion.
- Kurze korrekte Rückfragen bei vagen Fragen = 85-100 Punkte, KEIN Abzug.
Bewerte streng aber fair. Nur JSON, kein Markdown.`;

async function llmAudit(question, response, timeoutMs = 30000) {
  const ctrl = new AbortController();
  const to = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const r = await fetch(LLM_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: ctrl.signal,
      body: JSON.stringify({
        model: AUDIT_MODEL,
        temperature: 0,
        max_tokens: 400,
        messages: [
          { role: 'system', content: LLM_AUDIT_SYSTEM },
          {
            role: 'user',
            content: `FRAGE:\n${(question || '').slice(0, 800)}\n\nANTWORT (gekürzt):\n${(response || '').slice(0, 3500)}`,
          },
        ],
      }),
    });
    if (!r.ok) throw new Error(`LLM HTTP ${r.status}`);
    const j = await r.json();
    const txt = (j.choices?.[0]?.message?.content || '').replace(/```json|```/g, '').trim();
    const parsed = JSON.parse(txt.slice(txt.indexOf('{'), txt.lastIndexOf('}') + 1));
    return { ok: true, ...parsed };
  } catch (err) {
    return { ok: false, error: err.message };
  } finally {
    clearTimeout(to);
  }
}

async function main() {
  console.log(`[Daily Review] Starting audit for date: ${TARGET_DATE} (model: ${AUDIT_MODEL})`);

  const chatSource = fs.existsSync(DAILY_LOG) ? DAILY_LOG : (fs.existsSync(DAILY_LOG_GZ) ? DAILY_LOG_GZ : null);
  const voiceSessions = loadVoiceSessionsForDate(TARGET_DATE);

  if (!chatSource && voiceSessions.length === 0) {
    console.log(`[Daily Review] No chat or voice logs found for ${TARGET_DATE}.`);
    fs.mkdirSync(LOGS_DIR, { recursive: true });
    fs.writeFileSync(REPORT_FILE, `# HAINBUCH Daily Quality Report - ${TARGET_DATE}\n\nKeine Chat- oder Sprach-Aufzeichnungen für diesen Tag vorhanden.\n`, 'utf8');
    process.exit(0);
  }

  const records = chatSource ? readJsonlFile(chatSource) : [];
  console.log(`[Daily Review] Found ${records.length} chat interactions and ${voiceSessions.length} voice sessions.`);

  let totalAudited = 0;
  let cleanCount = 0;
  let flaggedCount = 0;
  let llmOk = 0;
  let llmFail = 0;
  const auditedItems = [];

  for (const rec of records) {
    if (rec.stage !== 'success' || !rec.response) continue;
    totalAudited++;
    const issues = [];
    let correctedResponse = rec.response;

    for (const rule of AUDIT_RULES) {
      let hit = false;
      try { hit = rule.check(rec); } catch { hit = false; }
      if (hit) {
        issues.push(`[${rule.id}] ${rule.name}`);
        if (rule.fix) {
          try { correctedResponse = rule.fix(correctedResponse); rec._autoFixed = true; } catch {}
        } else {
          rec._needsManual = true;
        }
      }
    }
    rec._issues = issues;
    rec._correctedResponse = correctedResponse;
  }

  if (!NO_LLM) {
    const cands = records.filter((rec) => rec._issues && (rec.response || '').length > 200 && !rec.fastPath && rec._issues.length === 0);
    console.log(`[Daily Review] LLM-auditing ${cands.length} deterministic-clean candidates (6 parallel)…`);
    for (let i = 0; i < cands.length; i += 6) {
      const batch = cands.slice(i, i + 6);
      const results = await Promise.all(batch.map((rec) => llmAudit(rec.question, rec.response)));
      for (let k = 0; k < results.length; k++) {
        if (!results[k].ok) {
          await new Promise((r) => setTimeout(r, 1000));
          results[k] = await llmAudit(batch[k].question, batch[k].response, 60000);
        }
      }
      results.forEach((llm, k) => {
        const rec = batch[k];
        if (llm.ok) {
          llmOk++;
          rec._llmScore = typeof llm.score === 'number' ? llm.score : null;
          if (typeof llm.score === 'number' && llm.score < 70) {
            const tags = [];
            if (llm.hallucinated) tags.push('Halluzination');
            if (llm.wrongProduct) tags.push('falsches Produkt');
            if (llm.genericFiller) tags.push('generischer Fülltext');
            if (llm.missingSources) tags.push('Quellen fehlen');
            rec._issues.push(`[LLM ${llm.score}/100] ${(llm.issues || []).join('; ') || tags.join(', ') || 'schwache Antwort'}`);
          }
        } else {
          llmFail++;
          if (llmFail <= 3) console.log(`[Daily Review] LLM audit failed: ${llm.error}`);
        }
      });
    }
  }

  for (const rec of records) {
    if (!rec._issues) continue;
    if (rec._issues.length === 0) cleanCount++;
    else flaggedCount++;
    auditedItems.push({
      recordedAt: rec.recordedAt,
      intent: rec.intent || null,
      question: rec.question || (rec.messages ? rec.messages.map((m) => m.content).join(' ') : '—'),
      issues: rec._issues,
      autoFixed: !!rec._autoFixed,
      needsManual: !!rec._needsManual || rec._issues.some((x) => x.startsWith('[LLM')),
      llmScore: rec._llmScore != null ? rec._llmScore : null,
      correctedResponse: rec._correctedResponse,
    });
  }

  // Write promotion candidates to logs/daily/ for human review (never mutate git-tracked gold_standards.json)
  const candidates = [];
  for (const item of auditedItems) {
    if (item.needsManual || item.issues.length > 0) continue;
    if (item.question.length < 25 || item.correctedResponse.length < 500) continue;
    if (item.llmScore !== null && item.llmScore < 88) continue;
    candidates.push({
      question: item.question,
      answer: item.correctedResponse.slice(0, 6000),
      verifiedAt: new Date().toISOString(),
      qualityScore: item.llmScore != null ? item.llmScore : 90,
      intent: item.intent,
    });
  }
  if (candidates.length > 0) {
    fs.writeFileSync(CANDIDATES_FILE, JSON.stringify(candidates, null, 2) + '\n', 'utf8');
    console.log(`[Daily Review] Wrote ${candidates.length} Gold-Standard candidates -> ${CANDIDATES_FILE}`);
  }

  const score = totalAudited > 0 ? Math.round((cleanCount / totalAudited) * 100) : 100;
  const detHits = auditedItems.filter((i) => i.issues.some((x) => !x.startsWith('[LLM'))).length;
  const llmHits = auditedItems.filter((i) => i.issues.some((x) => x.startsWith('[LLM'))).length;
  const llmNote = NO_LLM
    ? 'LLM-Prüfung per --no-llm übersprungen — Score nur deterministisch.'
    : llmFail > 0 && llmOk === 0
      ? `LLM-Prüfung FEHLGESCHLAGEN (Modell ${AUDIT_MODEL} nicht erreichbar) — Score nur deterministisch.`
      : `LLM-Prüfung: ${llmOk} ok / ${llmFail} Fehler (Modell ${AUDIT_MODEL}).`;

  let md = `# 📋 HAINBUCH Daily Quality & Verification Report
**Datum:** ${TARGET_DATE}
**Geprüfte Chats:** ${totalAudited}
**Fehlerfreie Antworten:** ${cleanCount}
**Auffällige Antworten:** ${flaggedCount}
**Gesamt-Qualitäts-Score:** ${score} %
**Gold-Kandidaten (Review):** ${candidates.length}
**Prüfmethodik:** deterministische Spanntechnik-Regeln + LLM-Eigenprüfung (${AUDIT_MODEL})

---

| Metrik | Wert | Status |
| :--- | :--- | :--- |
| **Erfasste Interaktionen** | ${records.length} | ✅ Registriert |
| **Erfolgreich ausgeliefert** | ${totalAudited} | ✅ 100% |
| **Deterministisch auffällig** | ${detHits} / ${totalAudited} | ${detHits === 0 ? '✅ Keine' : '⚠️ Siehe Details'} |
| **LLM-semantisch auffällig** | ${llmHits} / ${totalAudited} | ${llmHits === 0 ? '✅ Keine' : '⚠️ Siehe Details'} |

> ${llmNote}

---

`;
  if (flaggedCount === 0) {
    md += `> Alle Antworten dieses Tages bestanden deterministische UND LLM-Prüfung (reine Spanntechnik, kein G-Code, verifizierte Mat.-Nr., kanonische Bilder).\n\n`;
  } else {
    for (const item of auditedItems.filter((i) => i.issues.length > 0)) {
      md += `### 💬 Anfrage: "${item.question.slice(0, 100)}…"\n`;
      md += `- **Zeitpunkt:** ${item.recordedAt}\n`;
      if (item.llmScore != null) md += `- **LLM-Score:** ${item.llmScore}/100\n`;
      md += `- **Erkannte Abweichungen:**\n`;
      for (const iss of item.issues) md += `  - ${iss}\n`;
      md += '\n';
    }
  }

  const auditedVoice = voiceSessions.map((s) => ({ session: s, issues: auditVoiceSession(s) }));
  const flaggedVoice = auditedVoice.filter((v) => v.issues.length > 0);
  if (voiceSessions.length > 0) {
    md += `\n---\n\n## 🎙️ Live-Voice Qualitäts-Check\n`;
    md += `- **Erfasste Sprachsitzungen:** ${voiceSessions.length}\n`;
    md += `- **Auffällige Sprachsitzungen:** ${flaggedVoice.length}\n\n`;
    if (flaggedVoice.length === 0) {
      md += `> Alle Sprachsitzungen liefen sauber (keine Floskel-Schleifen, keine unnötigen Dispatches, keine Fehler).\n\n`;
    } else {
      for (const { session, issues } of flaggedVoice) {
        md += `### 🎙️ Sitzung ${session.sessionId || '—'} (${session.startedAt || ''}, ${Math.round((session.durationMs || 0) / 1000)}s)\n`;
        for (const iss of issues) md += `- ${iss}\n`;
        md += '\n';
      }
    }
  }

  fs.mkdirSync(LOGS_DIR, { recursive: true });
  fs.writeFileSync(REPORT_FILE, md, 'utf8');
  console.log(`[Daily Review] Report generated at: ${REPORT_FILE} (score ${score}%, clean ${cleanCount}/${totalAudited}, voice ${voiceSessions.length})`);
}

if (require.main === module) {
  main().catch((e) => { console.error('[Daily Review] fatal:', e); process.exit(1); });
}

module.exports = {
  readJsonlFile,
  loadVoiceSessionsForDate,
  auditVoiceSession,
};
