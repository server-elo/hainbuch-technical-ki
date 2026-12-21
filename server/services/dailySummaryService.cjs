// Daily Usage Summary Builder + 18:00 Europe/Berlin Admin Push Notifier
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { ROOT_DIR, ADMIN_EMAILS } = require("../config.cjs");
const pushService = require("./pushService.cjs");

let histDb = null;
try { histDb = require("../../lib/db.cjs"); } catch {}

const LOGS_DIR = path.join(ROOT_DIR, "logs");
const DAILY_DIR = path.join(LOGS_DIR, "daily");
const CHATS_LOG = path.join(LOGS_DIR, "chats.jsonl");
const VOICE_LOG = path.join(LOGS_DIR, "voice.jsonl");
const BERLIN_TZ = "Europe/Berlin";

function formatBerlinDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: BERLIN_TZ,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(date);
  const y = parts.find((p) => p.type === "year")?.value || "2026";
  const m = parts.find((p) => p.type === "month")?.value || "01";
  const d = parts.find((p) => p.type === "day")?.value || "01";
  return `${y}-${m}-${d}`;
}

function berlinDayBoundsUtc(dateStr) {
  // Compute exact UTC start/end timestamps for YYYY-MM-DD in Europe/Berlin (handles CET/CEST)
  const clean = /^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || ""))
    ? String(dateStr)
    : formatBerlinDate(new Date());
  const [y, m, d] = clean.split("-").map(Number);

  function localMidnightToUtcMs(yr, mo, dy) {
    // Guess UTC midnight, measure Berlin clock offset at that instant, adjust
    let guess = Date.UTC(yr, mo - 1, dy, 0, 0, 0);
    for (let i = 0; i < 2; i++) {
      const p = new Intl.DateTimeFormat("en-GB", {
        timeZone: BERLIN_TZ,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
      }).formatToParts(new Date(guess));
      const gy = Number(p.find((x) => x.type === "year").value);
      const gm = Number(p.find((x) => x.type === "month").value);
      const gd = Number(p.find((x) => x.type === "day").value);
      const gh = Number(p.find((x) => x.type === "hour").value) % 24;
      const gmin = Number(p.find((x) => x.type === "minute").value);
      const gsec = Number(p.find((x) => x.type === "second").value);
      const asUtc = Date.UTC(gy, gm - 1, gd, gh, gmin, gsec);
      const target = Date.UTC(yr, mo - 1, dy, 0, 0, 0);
      const diff = asUtc - target;
      if (diff === 0) break;
      guess -= diff;
    }
    return guess;
  }

  const startMs = localMidnightToUtcMs(y, m, d);
  const nextDate = new Date(Date.UTC(y, m - 1, d + 1));
  const endMs = localMidnightToUtcMs(
    nextDate.getUTCFullYear(),
    nextDate.getUTCMonth() + 1,
    nextDate.getUTCDate()
  );

  const toSqliteUtc = (ms) => new Date(ms).toISOString().replace("T", " ").slice(0, 19);
  return {
    date: clean,
    startMs,
    endMs,
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
    startSql: toSqliteUtc(startMs),
    endSql: toSqliteUtc(endMs),
  };
}

function readTailJsonl(filePath, maxBytes = 2 * 1024 * 1024) {
  try {
    if (!fs.existsSync(filePath)) return [];
    const stat = fs.statSync(filePath);
    const start = Math.max(0, stat.size - maxBytes);
    const fd = fs.openSync(filePath, "r");
    let buf;
    let bytesRead = 0;
    try {
      buf = Buffer.alloc(stat.size - start);
      bytesRead = fs.readSync(fd, buf, 0, buf.length, start);
    } finally {
      fs.closeSync(fd);
    }
    const raw = buf.subarray(0, bytesRead).toString("utf8");
    const lines = (start > 0 ? raw.slice(raw.indexOf("\n") + 1) : raw).split("\n").filter(Boolean);
    const out = [];
    for (const l of lines) {
      try { out.push(JSON.parse(l)); } catch {}
    }
    return out;
  } catch {
    return [];
  }
}

function isAdminEmail(email) {
  const e = String(email || "").trim().toLowerCase();
  return Boolean(e && ADMIN_EMAILS.includes(e));
}

function buildDailySummary(dateStr) {
  const bounds = berlinDayBoundsUtc(dateStr);
  const adminSet = new Set(ADMIN_EMAILS.map((e) => e.toLowerCase()));

  const dbMessages = histDb && histDb.ok()
    ? histDb.adminQueryMessagesRange(bounds.startSql, bounds.endSql, 1500)
    : [];
  const newUsers = histDb && histDb.ok()
    ? histDb.adminNewUsersRange(bounds.startIso, bounds.endIso)
    : [];
  const dbStats = histDb && histDb.ok() ? histDb.stats() : null;
  const usersTotal = Number(dbStats?.users || 0);

  // Pair user questions with Fred's replies inside SQLite messages
  const byUser = new Map();
  const turns = [];
  const lastUserTurnByConv = new Map();

  for (const m of dbMessages) {
    const email = String(m.email || "gast").toLowerCase();
    const isAdmin = adminSet.has(email);
    if (m.role === "user") {
      const entry = {
        conversationId: m.conversation_id,
        email,
        displayName: m.display_name || "",
        isAdmin,
        question: String(m.content || "").trim(),
        answerPreview: "",
        model: "",
        durationMs: 0,
        createdAt: m.created_at,
      };
      turns.push(entry);
      lastUserTurnByConv.set(m.conversation_id, entry);

      if (!byUser.has(email)) {
        byUser.set(email, { email, displayName: m.display_name || "", isAdmin, questions: 0, convIds: new Set() });
      }
      const u = byUser.get(email);
      u.questions++;
      u.convIds.add(m.conversation_id);
    } else if (m.role === "model" || m.role === "assistant") {
      const prev = lastUserTurnByConv.get(m.conversation_id);
      if (prev && !prev.answerPreview) {
        prev.answerPreview = String(m.content || "").replace(/\s+/g, " ").trim().slice(0, 260);
        prev.model = m.model || "";
        prev.durationMs = Number(m.duration_ms || 0);
      }
    }
  }

  // Enrich with chats.jsonl metrics (latency, models, errors, intents)
  const chatLogs = readTailJsonl(CHATS_LOG).filter((e) => {
    const t = Date.parse(e.recordedAt || "");
    return !Number.isNaN(t) && t >= bounds.startMs && t < bounds.endMs;
  });

  const intentCounts = {};
  const modelCounts = {};
  let totalDur = 0;
  let durCount = 0;
  let maxDur = 0;
  let errorCount = 0;

  for (const e of chatLogs) {
    const intent = e.intent || "unknown";
    intentCounts[intent] = (intentCounts[intent] || 0) + 1;
    const model = e.model || "guard";
    modelCounts[model] = (modelCounts[model] || 0) + 1;
    const ms = Number(e.durationMs || 0);
    if (ms > 0) {
      totalDur += ms;
      durCount++;
      if (ms > maxDur) maxDur = ms;
    }
    if (e.stage && e.stage !== "success") errorCount++;
  }

  // Voice sessions for the day
  const voiceLogs = readTailJsonl(VOICE_LOG, 512 * 1024).filter((v) => {
    const t = Date.parse(v.startedAt || v.endedAt || v.recordedAt || "");
    return !Number.isNaN(t) && t >= bounds.startMs && t < bounds.endMs;
  });

  const userList = Array.from(byUser.values())
    .map((u) => ({
      email: u.email,
      displayName: u.displayName,
      isAdmin: u.isAdmin,
      questions: u.questions,
      conversations: u.convIds.size,
    }))
    .sort((a, b) => Number(a.isAdmin) - Number(b.isAdmin) || b.questions - a.questions);

  const colleagueUsers = userList.filter((u) => !u.isAdmin);
  const colleagueTurns = turns.filter((t) => !t.isAdmin);

  return {
    date: bounds.date,
    timezone: BERLIN_TZ,
    generatedAt: new Date().toISOString(),
    totals: {
      usersTotal,
      newUsersToday: newUsers.length,
      activeUsersToday: userList.length,
      activeColleaguesToday: colleagueUsers.length,
      questionsToday: turns.length,
      colleagueQuestionsToday: colleagueTurns.length,
      voiceSessionsToday: voiceLogs.length,
      avgDurationMs: durCount ? Math.round(totalDur / durCount) : 0,
      maxDurationMs: maxDur,
      errorsToday: errorCount,
    },
    newUsers: newUsers.map((u) => ({ email: u.email, displayName: u.display_name || "", createdAt: u.created_at })),
    activeUsers: userList,
    intents: intentCounts,
    models: modelCounts,
    voiceSessions: voiceLogs.map((v) => ({
      startedAt: v.startedAt || v.recordedAt || "",
      durationMs: Number(v.durationMs || 0),
      turns: Array.isArray(v.turns) ? v.turns.length : 0,
    })),
    highlights: (colleagueTurns.length ? colleagueTurns : turns).slice(-25).reverse(),
  };
}

function saveDailySummary(summary) {
  try {
    if (!fs.existsSync(DAILY_DIR)) fs.mkdirSync(DAILY_DIR, { recursive: true });
    const file = path.join(DAILY_DIR, `summary-${summary.date}.json`);
    const tmp = `${file}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(summary, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, file);
    return file;
  } catch (e) {
    console.warn("[daily-summary] save failed:", e.message);
    return null;
  }
}

function listDailySummaries(limit = 30) {
  const results = [];
  try {
    if (fs.existsSync(DAILY_DIR)) {
      const files = fs.readdirSync(DAILY_DIR)
        .filter((f) => /^summary-\d{4}-\d{2}-\d{2}\.json$/.test(f))
        .sort()
        .reverse()
        .slice(0, limit);
      for (const f of files) {
        try {
          const parsed = JSON.parse(fs.readFileSync(path.join(DAILY_DIR, f), "utf8"));
          if (parsed && parsed.date) results.push(parsed);
        } catch {}
      }
    }
  } catch {}
  return results;
}

function formatSummaryPushBody(summary) {
  const t = summary.totals || {};
  const colleagues = (summary.activeUsers || []).filter((u) => !u.isAdmin);
  if (t.colleagueQuestionsToday === 0 && t.newUsersToday === 0 && t.voiceSessionsToday === 0) {
    return `Heute (${summary.date}): Keine Kollegen-Anfragen, ${t.questionsToday || 0} eigene Tests, ${t.errorsToday || 0} Fehler.`;
  }
  const names = colleagues.slice(0, 4).map((u) => u.email.split("@")[0]).join(", ");
  const more = colleagues.length > 4 ? ` +${colleagues.length - 4}` : "";
  const newTxt = t.newUsersToday > 0 ? ` · ${t.newUsersToday} neu` : "";
  const voiceTxt = t.voiceSessionsToday > 0 ? ` · ${t.voiceSessionsToday} Voice` : "";
  return `${t.activeColleaguesToday} Kollegen (${names}${more}): ${t.colleagueQuestionsToday} Fragen${voiceTxt}${newTxt} · ${t.errorsToday || 0} Fehler.`;
}

async function runDailySummaryAndNotify(dateStr, { sendPush = true, forwardInternalSse = true } = {}) {
  const summary = buildDailySummary(dateStr);
  saveDailySummary(summary);
  let pushSent = 0;

  if (sendPush && histDb && histDb.ok()) {
    const title = `HAINBUCH Fred — Tagesbericht (${summary.date})`;
    const body = formatSummaryPushBody(summary);
    for (const email of ADMIN_EMAILS) {
      const user = histDb.getUserByEmail(email);
      if (user && user.id) {
        try {
          pushSent += await pushService.notifyUser(user.id, {
            title,
            body,
            conversationId: null,
            requestId: `daily-${summary.date}`,
            url: "/?admin=reports",
          });
          // When running in a standalone cron process (daily_summary_push.cjs), also forward
          // to live Desktop Tray SSE clients in the main server process via dedicated ADMIN_KEY.
          const internalKey = (process.env.INTERNAL_KEY || process.env.ADMIN_KEY || "").trim();
          const port = process.env.PORT || 3002;
          if (forwardInternalSse && internalKey) {
            const r = await fetch(`http://127.0.0.1:${port}/api/push/internal-sse`, {
              method: "POST",
              headers: { "Content-Type": "application/json", "x-internal-key": internalKey },
              body: JSON.stringify({
                userId: user.id,
                title,
                body,
                requestId: `daily-${summary.date}`,
                url: "/?admin=reports",
              }),
              signal: AbortSignal.timeout(5000),
            }).catch(() => null);
            if (r && r.ok) {
              const j = await r.json().catch(() => null);
              if (j && j.sent) pushSent += Number(j.sent);
            }
          }
        } catch {}
      }
    }
  }

  return { summary, pushSent };
}

module.exports = {
  formatBerlinDate,
  berlinDayBoundsUtc,
  isAdminEmail,
  buildDailySummary,
  saveDailySummary,
  listDailySummaries,
  runDailySummaryAndNotify,
  readTailJsonl,
  CHATS_LOG,
  VOICE_LOG,
};
