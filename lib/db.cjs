// Persistent storage for users, conversations, messages, sessions, rate quotas & feedback.
// Uses built-in node:sqlite (zero native deps) with WAL mode, busy_timeout, versioned
// PRAGMA user_version migrations, BEGIN IMMEDIATE transactions, FTS5 full-text search,
// atomic VACUUM INTO backups, retention pruning, and statement caching.
// All failures are contained: if the DB can't open, ok() returns false and the chat
// pipeline keeps working on jsonl logs alone.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const DATA_DIR = path.join(__dirname, "..", "data");
const DB_PATH = process.env.APP_DB_PATH || path.join(DATA_DIR, "app.db");
const CURRENT_SCHEMA_VERSION = 4;

let db = null;
let disabledReason = null;
let ftsEnabled = false;
let txDepth = 0;
const stmtCache = new Map();

function stmt(d, sql) {
  let s = stmtCache.get(sql);
  if (!s) {
    s = d.prepare(sql);
    stmtCache.set(sql, s);
  }
  return s;
}

function withTransaction(d, fn) {
  const depth = txDepth;
  const sp = `sp_${depth}`;
  if (depth === 0) d.exec("BEGIN IMMEDIATE;");
  else d.exec(`SAVEPOINT ${sp};`);
  txDepth++;
  try {
    const res = fn(d);
    if (depth === 0) d.exec("COMMIT;");
    else d.exec(`RELEASE SAVEPOINT ${sp};`);
    return res;
  } catch (err) {
    try {
      if (depth === 0) d.exec("ROLLBACK;");
      else d.exec(`ROLLBACK TO SAVEPOINT ${sp}; RELEASE SAVEPOINT ${sp};`);
    } catch { /* ignore rollback error */ }
    throw err;
  } finally {
    txDepth = Math.max(0, txDepth - 1);
  }
}

function runMigrations(d) {
  const verRow = d.prepare("PRAGMA user_version;").get();
  let version = Number(verRow?.user_version || 0);

  // Migration v1: Base schema + legacy column guards
  if (version < 1) {
    withTransaction(d, () => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS users (
          id TEXT PRIMARY KEY,
          email TEXT UNIQUE,
          display_name TEXT DEFAULT '',
          country_code TEXT DEFAULT '',
          ui_lang TEXT DEFAULT '',
          consent_terms_at TEXT DEFAULT '',
          consent_marketing INTEGER DEFAULT 0,
          password_hash TEXT DEFAULT '',
          created_at TEXT DEFAULT (datetime('now')),
          last_seen TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS conversations (
          id TEXT PRIMARY KEY,
          user_id TEXT DEFAULT '',
          title TEXT DEFAULT '',
          country_code TEXT DEFAULT '',
          ui_lang TEXT DEFAULT '',
          machine_profile TEXT DEFAULT '',
          message_count INTEGER DEFAULT 0,
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now')),
          deleted_at TEXT DEFAULT ''
        );
        CREATE INDEX IF NOT EXISTS idx_conv_user ON conversations(user_id, updated_at DESC);
        CREATE TABLE IF NOT EXISTS messages (
          id TEXT PRIMARY KEY,
          conversation_id TEXT NOT NULL,
          role TEXT NOT NULL,
          content TEXT DEFAULT '',
          images_meta TEXT DEFAULT '',
          analysis TEXT DEFAULT '',
          model TEXT DEFAULT '',
          duration_ms INTEGER DEFAULT 0,
          created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE INDEX IF NOT EXISTS idx_msg_conv ON messages(conversation_id, created_at);
        CREATE TABLE IF NOT EXISTS llm_stats (
          day TEXT NOT NULL,
          kind TEXT NOT NULL,
          model TEXT NOT NULL,
          calls INTEGER DEFAULT 0,
          errors INTEGER DEFAULT 0,
          in_tokens INTEGER DEFAULT 0,
          out_tokens INTEGER DEFAULT 0,
          latency_ms INTEGER DEFAULT 0,
          PRIMARY KEY (day, kind, model)
        );
        CREATE TABLE IF NOT EXISTS feedback_db (
          id TEXT PRIMARY KEY,
          user_id TEXT DEFAULT '',
          conversation_id TEXT DEFAULT '',
          rating TEXT DEFAULT '',
          message TEXT DEFAULT '',
          created_at TEXT DEFAULT (datetime('now'))
        );
        CREATE TABLE IF NOT EXISTS sessions (
          token_hash TEXT PRIMARY KEY,
          user_id TEXT NOT NULL,
          created_at TEXT DEFAULT (datetime('now')),
          expires_at TEXT DEFAULT ''
        );
        CREATE TABLE IF NOT EXISTS rate_usage (
          day TEXT NOT NULL,
          bucket TEXT NOT NULL,
          hits INTEGER DEFAULT 0,
          PRIMARY KEY (day, bucket)
        );
      `);
      try { d.exec("ALTER TABLE users ADD COLUMN password_hash TEXT DEFAULT '';"); } catch {}
      try { d.exec("ALTER TABLE sessions ADD COLUMN expires_at TEXT DEFAULT '';"); } catch {}
      d.exec("PRAGMA user_version = 1;");
    });
    version = 1;
  }

  // Migration v2: Composite indexes & feedback metadata columns (country, request_id)
  if (version < 2) {
    withTransaction(d, () => {
      d.exec(`
        CREATE INDEX IF NOT EXISTS idx_conv_user_active ON conversations(user_id, deleted_at, updated_at DESC);
        CREATE INDEX IF NOT EXISTS idx_conv_deleted ON conversations(deleted_at) WHERE deleted_at <> '';
        CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
        CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
        CREATE INDEX IF NOT EXISTS idx_feedback_user_created ON feedback_db(user_id, created_at DESC);
        CREATE INDEX IF NOT EXISTS idx_feedback_created ON feedback_db(created_at DESC);
      `);
      try { d.exec("ALTER TABLE feedback_db ADD COLUMN country TEXT DEFAULT '';"); } catch {}
      try { d.exec("ALTER TABLE feedback_db ADD COLUMN request_id TEXT DEFAULT '';"); } catch {}
      d.exec("PRAGMA user_version = 2;");
    });
    version = 2;
  }

  // Migration v3: SQLite FTS5 content-table full-text search index + auto-sync triggers
  // Decoupled check so transient failures retry cleanly even after schema reaches v4.
  const ensureFts = () => {
    try {
      const ftsRow = d.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='messages_fts'").get();
      if (ftsRow) {
        ftsEnabled = true;
        return true;
      }
      withTransaction(d, () => {
        d.exec(`
          CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
            content,
            content='messages',
            content_rowid='rowid',
            tokenize='unicode61 remove_diacritics 2'
          );
          CREATE TRIGGER IF NOT EXISTS trg_messages_fts_ai AFTER INSERT ON messages BEGIN
            INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
          END;
          CREATE TRIGGER IF NOT EXISTS trg_messages_fts_ad AFTER DELETE ON messages BEGIN
            INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.rowid, old.content);
          END;
          CREATE TRIGGER IF NOT EXISTS trg_messages_fts_au AFTER UPDATE OF content ON messages BEGIN
            INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.rowid, old.content);
            INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
          END;
          INSERT INTO messages_fts(messages_fts) VALUES('rebuild');
        `);
      });
      ftsEnabled = true;
      return true;
    } catch (e) {
      console.warn("[db] FTS5 initialization skipped:", e.message);
      ftsEnabled = false;
      return false;
    }
  };

  if (version < 3) {
    if (ensureFts()) {
      d.exec("PRAGMA user_version = 3;");
      version = 3;
    }
  } else {
    ensureFts();
  }

  // Migration v4: Cross-device custom CNC machine profiles per authenticated user
  if (version < 4) {
    withTransaction(d, () => {
      d.exec(`
        CREATE TABLE IF NOT EXISTS user_machines (
          id TEXT NOT NULL,
          user_id TEXT NOT NULL,
          name TEXT NOT NULL,
          type TEXT NOT NULL DEFAULT 'lathe',
          spindle TEXT DEFAULT '',
          drawtube TEXT DEFAULT '',
          table_spec TEXT DEFAULT '',
          created_at TEXT DEFAULT (datetime('now')),
          updated_at TEXT DEFAULT (datetime('now')),
          PRIMARY KEY (user_id, id)
        );
        CREATE INDEX IF NOT EXISTS idx_user_machines_user ON user_machines(user_id, updated_at DESC);
      `);
      if (version >= 3) {
        d.exec("PRAGMA user_version = 4;");
      }
    });
    if (version >= 3) version = 4;
  }
}

function open() {
  if (db || disabledReason) return db;
  try {
    const dir = path.dirname(DB_PATH);
    if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
    const { DatabaseSync } = require("node:sqlite");
    db = new DatabaseSync(DB_PATH);
    db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA busy_timeout = 5000;
      PRAGMA foreign_keys = ON;
      PRAGMA temp_store = MEMORY;
      PRAGMA cache_size = -16000;
    `);
    runMigrations(db);
    // Lightweight startup prune of stale rate_usage rows (> 7 days)
    try {
      db.exec("DELETE FROM rate_usage WHERE day < date('now', '-7 days');");
    } catch { /* ignore cleanup error */ }
  } catch (e) {
    disabledReason = String((e && e.message) || e);
    db = null;
    console.warn("[db] disabled:", disabledReason);
  }
  return db;
}

function close() {
  if (!db) return;
  try { db.exec("PRAGMA optimize;"); } catch {}
  try { db.close(); } catch {}
  stmtCache.clear();
  db = null;
  txDepth = 0;
}

function ok() {
  return !!open();
}

function uid(prefix) {
  return `${prefix}_${crypto.randomBytes(9).toString("hex")}`;
}

function normalizeEmail(e) {
  const s = String(e || "").trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(s)) return "";
  return s.slice(0, 160);
}

function hashPassword(password) {
  if (!password || typeof password !== "string") return "";
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `${salt}:${hash}`;
}

function verifyPassword(password, stored) {
  if (!stored || typeof stored !== "string" || !stored.includes(":")) return false;
  try {
    const [salt, hash] = stored.split(":");
    const testHash = crypto.scryptSync(password, salt, 64).toString("hex");
    return crypto.timingSafeEqual(Buffer.from(hash, "hex"), Buffer.from(testHash, "hex"));
  } catch {
    return false;
  }
}

function upsertUser({ id, email, displayName, country, uiLang, consentTerms, consentMarketing, password }) {
  const d = open();
  if (!d) return null;
  return withTransaction(d, () => {
    const now = new Date().toISOString();
    email = normalizeEmail(email);
    let userId = id || "";
    if (!userId && email) {
      const row = stmt(d, "SELECT id FROM users WHERE email = ?").get(email);
      if (row) userId = row.id;
    }
    if (!userId) userId = uid("u");
    const prev = stmt(d, "SELECT * FROM users WHERE id = ?").get(userId);
    const pwdHash = password ? hashPassword(password) : "";
    if (prev) {
      const marketingVal = typeof consentMarketing === "boolean" ? (consentMarketing ? 1 : 0) : -1;
      stmt(d, `UPDATE users SET email = COALESCE(NULLIF(?, ''), email),
        display_name = COALESCE(NULLIF(?, ''), display_name),
        country_code = COALESCE(NULLIF(?, ''), country_code),
        ui_lang = COALESCE(NULLIF(?, ''), ui_lang),
        consent_terms_at = CASE WHEN ? <> '' THEN ? ELSE consent_terms_at END,
        consent_marketing = CASE WHEN ? IN (0, 1) THEN ? ELSE consent_marketing END,
        password_hash = CASE WHEN ? <> '' THEN ? ELSE password_hash END,
        last_seen = ? WHERE id = ?`).run(
        email, displayName || "", country || "", uiLang || "",
        consentTerms ? "1" : "", now,
        marketingVal, marketingVal,
        pwdHash, pwdHash,
        now, userId
      );
    } else {
      stmt(d, `INSERT INTO users (id, email, display_name, country_code, ui_lang,
        consent_terms_at, consent_marketing, password_hash, created_at, last_seen)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
        userId, email, displayName || "", country || "", uiLang || "",
        consentTerms ? now : "", consentMarketing ? 1 : 0, pwdHash, now, now
      );
    }
    return stmt(d, "SELECT * FROM users WHERE id = ?").get(userId);
  });
}

function getUserById(id) {
  const d = open();
  if (!d || !id) return null;
  return stmt(d, "SELECT * FROM users WHERE id = ?").get(id) || null;
}

function getUserByEmail(email) {
  const d = open();
  email = normalizeEmail(email);
  if (!d || !email) return null;
  return stmt(d, "SELECT * FROM users WHERE email = ?").get(email) || null;
}

function createConversation({ userId, title, country, uiLang, machine }) {
  const d = open();
  if (!d) return null;
  const id = uid("c");
  stmt(d, `INSERT INTO conversations (id, user_id, title, country_code, ui_lang, machine_profile)
    VALUES (?, ?, ?, ?, ?, ?)`).run(
    id, userId || "",
    String(title || "Neue Beratung").slice(0, 120), country || "", uiLang || "",
    machine ? JSON.stringify(machine).slice(0, 2000) : ""
  );
  return stmt(d, "SELECT * FROM conversations WHERE id = ?").get(id);
}

function touchConversation(id, title, delta = 1) {
  const d = open();
  if (!d || !id) return;
  if (title) {
    stmt(d, "UPDATE conversations SET message_count = message_count + ?, updated_at = datetime('now'), title = ? WHERE id = ?")
      .run(delta, String(title).slice(0, 120), id);
  } else {
    stmt(d, "UPDATE conversations SET message_count = message_count + ?, updated_at = datetime('now') WHERE id = ?")
      .run(delta, id);
  }
}

function addMessage({ conversationId, role, content, imagesMeta, analysis, model, durationMs }) {
  const d = open();
  if (!d || !conversationId) return null;
  return withTransaction(d, () => {
    const id = uid("m");
    stmt(d, `INSERT INTO messages (id, conversation_id, role, content, images_meta, analysis, model, duration_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      id, conversationId, role,
      String(content || "").slice(0, 60000),
      imagesMeta ? String(imagesMeta).slice(0, 4000) : "",
      analysis ? JSON.stringify(analysis).slice(0, 60000) : "",
      model || "", durationMs || 0
    );
    touchConversation(conversationId, null, 1);
    return id;
  });
}

/** Atomically persist a full user + assistant chat turn in one BEGIN IMMEDIATE transaction. */
function addChatTurn({ conversationId, userText, assistantText, imagesMeta, analysis, model, durationMs }) {
  const d = open();
  if (!d || !conversationId) return null;
  return withTransaction(d, () => {
    const userMsgId = uid("m");
    const asstMsgId = uid("m");
    const insertMsg = stmt(d, `INSERT INTO messages (id, conversation_id, role, content, images_meta, analysis, model, duration_ms)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    insertMsg.run(userMsgId, conversationId, "user", String(userText || "").slice(0, 60000), "", "", "", 0);
    insertMsg.run(
      asstMsgId,
      conversationId,
      "assistant",
      String(assistantText || "").slice(0, 60000),
      imagesMeta ? String(imagesMeta).slice(0, 4000) : "",
      analysis ? JSON.stringify(analysis).slice(0, 60000) : "",
      model || "",
      durationMs || 0
    );
    touchConversation(conversationId, null, 2);
    return { userMsgId, asstMsgId };
  });
}

/** Build an injection-safe FTS5 prefix query from arbitrary user text (e.g. "42CrMo4 Ø 65 h6" -> '"42CrMo4"* "65"* "h6"*'). */
function buildFtsQuery(raw) {
  const tokens = String(raw || "")
    .replace(/["*^():;!?/\\,<>[\]{}|~+=]+/g, " ")
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/^[^A-Za-z0-9ÄÖÜäöüß._-]+|[^A-Za-z0-9ÄÖÜäöüß._-]+$/g, ""))
    .filter((t) => t.length >= 1 && !/^(AND|OR|NOT|NEAR)$/i.test(t))
    .slice(0, 8);
  if (!tokens.length) return "";
  return tokens.map((t) => `"${t.replace(/"/g, "")}"*`).join(" ");
}

/**
 * Paginated conversation listing + optional SQLite FTS5 full-text search across titles & all messages.
 */
function searchConversations(userId, { q = "", limit = 30, offset = 0 } = {}) {
  const d = open();
  if (!d) return { conversations: [], hasMore: false };
  const safeLimit = Math.min(100, Math.max(1, Number(limit) || 30));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const query = String(q || "").trim().slice(0, 120);

  let rows;
  if (!query) {
    rows = stmt(d, `SELECT id, title, country_code, ui_lang, message_count, created_at, updated_at
      FROM conversations
      WHERE user_id = ? AND (deleted_at IS NULL OR deleted_at = '')
      ORDER BY updated_at DESC, rowid DESC
      LIMIT ? OFFSET ?`).all(userId || "", safeLimit + 1, safeOffset);
  } else {
    const likePattern = `%${query.replace(/[%_]/g, "\\$&")}%`;
    const ftsQuery = ftsEnabled ? buildFtsQuery(query) : "";
    if (ftsQuery) {
      try {
        rows = stmt(d, `SELECT c.id, c.title, c.country_code, c.ui_lang, c.message_count, c.created_at, c.updated_at
          FROM conversations c
          WHERE c.user_id = ?
            AND (c.deleted_at IS NULL OR c.deleted_at = '')
            AND (
              c.title LIKE ? ESCAPE '\\'
              OR EXISTS (
                SELECT 1
                FROM messages_fts f
                JOIN messages m ON m.rowid = f.rowid
                WHERE m.conversation_id = c.id AND messages_fts MATCH ?
              )
            )
          ORDER BY c.updated_at DESC, c.rowid DESC
          LIMIT ? OFFSET ?`).all(userId || "", likePattern, ftsQuery, safeLimit + 1, safeOffset);
      } catch {
        rows = null;
      }
    }
    if (!rows) {
      // Safe LIKE fallback if FTS5 is unavailable or query has only punctuation
      rows = stmt(d, `SELECT c.id, c.title, c.country_code, c.ui_lang, c.message_count, c.created_at, c.updated_at
        FROM conversations c
        WHERE c.user_id = ?
          AND (c.deleted_at IS NULL OR c.deleted_at = '')
          AND (
            c.title LIKE ? ESCAPE '\\'
            OR EXISTS (
              SELECT 1 FROM messages m
              WHERE m.conversation_id = c.id AND m.content LIKE ? ESCAPE '\\'
            )
          )
        ORDER BY c.updated_at DESC, c.rowid DESC
        LIMIT ? OFFSET ?`).all(userId || "", likePattern, likePattern, safeLimit + 1, safeOffset);
    }
  }

  const hasMore = rows.length > safeLimit;
  return {
    conversations: hasMore ? rows.slice(0, safeLimit) : rows,
    hasMore,
  };
}

function listConversations(userId, limit = 50) {
  return searchConversations(userId, { limit: Math.min(Number(limit) || 50, 200), offset: 0 }).conversations;
}

function getConversation(id, userId) {
  const d = open();
  if (!d || !id || !userId) return null;
  const conv = stmt(d, "SELECT * FROM conversations WHERE id = ?").get(id);
  if (!conv || conv.deleted_at) return null;
  if (!conv.user_id || conv.user_id !== userId) return null;
  // Tie-break by rowid ASC so user + assistant messages written in the same second stay strictly ordered
  const msgs = stmt(d, `SELECT role, content, images_meta, analysis, model, duration_ms, created_at
    FROM messages
    WHERE conversation_id = ?
    ORDER BY created_at ASC, rowid ASC
    LIMIT 200`).all(id);
  return { ...conv, messages: msgs };
}

function renameConversation(id, userId, title) {
  const d = open();
  if (!d || !id || !userId) return false;
  const conv = stmt(d, "SELECT user_id, deleted_at FROM conversations WHERE id = ?").get(id);
  if (!conv || conv.deleted_at) return false;
  if (!conv.user_id || conv.user_id !== userId) return false;
  stmt(d, "UPDATE conversations SET title = ?, updated_at = datetime('now') WHERE id = ?")
    .run(String(title || "").slice(0, 120) || "Beratung", id);
  return true;
}

function deleteConversation(id, userId) {
  const d = open();
  if (!d || !id || !userId) return false;
  const conv = stmt(d, "SELECT user_id, deleted_at FROM conversations WHERE id = ?").get(id);
  if (!conv || conv.deleted_at) return false;
  if (!conv.user_id || conv.user_id !== userId) return false;
  stmt(d, "UPDATE conversations SET deleted_at = datetime('now') WHERE id = ?").run(id);
  return true;
}

const SESSION_TTL_DAYS = Math.max(1, Number(process.env.SESSION_TTL_DAYS || 30));
const MAX_SESSIONS_PER_USER = Math.max(1, Number(process.env.MAX_SESSIONS_PER_USER || 10));
const SESSION_SLIDING_STEP_MS = 86400_000; // Extend active sessions at most once per 24h

function createSession(userId) {
  const d = open();
  if (!d || !userId) return null;
  return withTransaction(d, () => {
    const now = Date.now();
    const nowIso = new Date(now).toISOString();
    const token = crypto.randomBytes(24).toString("hex");
    const hash = crypto.createHash("sha256").update(token).digest("hex");
    const expiresAt = new Date(now + SESSION_TTL_DAYS * 86400_000).toISOString();
    stmt(d, "INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(hash, userId, expiresAt);
    // Prune already-expired tokens for this user and enforce max active device cap (oldest rotated out)
    stmt(d, "DELETE FROM sessions WHERE user_id = ? AND expires_at <> '' AND expires_at < ?").run(userId, nowIso);
    stmt(d, `DELETE FROM sessions
      WHERE user_id = ?
        AND token_hash NOT IN (
          SELECT token_hash FROM sessions
          WHERE user_id = ?
          ORDER BY created_at DESC, rowid DESC
          LIMIT ?
        )`).run(userId, userId, MAX_SESSIONS_PER_USER);
    return token;
  });
}

function getUserByToken(token) {
  const d = open();
  if (!d || !token) return null;
  const hash = crypto.createHash("sha256").update(String(token)).digest("hex");
  const row = stmt(d, "SELECT user_id, expires_at FROM sessions WHERE token_hash = ?").get(hash);
  if (!row) return null;
  const now = Date.now();
  const expMs = row.expires_at ? Date.parse(row.expires_at) : NaN;
  if (Number.isFinite(expMs) && expMs < now) {
    try { stmt(d, "DELETE FROM sessions WHERE token_hash = ?").run(hash); } catch {}
    return null;
  }
  // Sliding TTL: extend active session at most once every 24h to keep WAL writes minimal
  const fullTargetMs = now + SESSION_TTL_DAYS * 86400_000;
  if (Number.isFinite(expMs) && fullTargetMs - expMs >= SESSION_SLIDING_STEP_MS) {
    try {
      stmt(d, "UPDATE sessions SET expires_at = ? WHERE token_hash = ?").run(new Date(fullTargetMs).toISOString(), hash);
    } catch {}
  }
  return stmt(d, "SELECT * FROM users WHERE id = ?").get(row.user_id) || null;
}

function revokeSession(token) {
  const d = open();
  if (!d || !token) return false;
  const hash = crypto.createHash("sha256").update(String(token)).digest("hex");
  const info = stmt(d, "DELETE FROM sessions WHERE token_hash = ?").run(hash);
  return (info && info.changes > 0) || false;
}

/** Atomically update password hash, revoke all prior sessions, and issue a fresh session token. */
function updateUserPassword(userId, newPassword) {
  const d = open();
  if (!d || !userId || !newPassword) return null;
  const pwdHash = hashPassword(newPassword);
  if (!pwdHash) return null;
  return withTransaction(d, () => {
    const now = new Date().toISOString();
    const info = stmt(d, "UPDATE users SET password_hash = ?, last_seen = ? WHERE id = ?").run(pwdHash, now, userId);
    if (!info || info.changes < 1) return null;
    stmt(d, "DELETE FROM sessions WHERE user_id = ?").run(userId);
    return createSession(userId);
  });
}

/** DSGVO Art. 17: atomically erase user account, sessions, conversations, messages (+ FTS5), custom machines, and feedback. */
function deleteUserAccount(userId) {
  const d = open();
  if (!d || !userId) return false;
  return withTransaction(d, () => {
    stmt(d, "DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE user_id = ?)").run(userId);
    stmt(d, "DELETE FROM conversations WHERE user_id = ?").run(userId);
    stmt(d, "DELETE FROM user_machines WHERE user_id = ?").run(userId);
    stmt(d, "DELETE FROM feedback_db WHERE user_id = ?").run(userId);
    stmt(d, "DELETE FROM sessions WHERE user_id = ?").run(userId);
    const info = stmt(d, "DELETE FROM users WHERE id = ?").run(userId);
    return (info && info.changes > 0) || false;
  });
}

const VALID_MACHINE_TYPES = new Set(["lathe", "mill", "millturn"]);
const MAX_CUSTOM_MACHINES_PER_USER = 50;

function mapMachineRow(r) {
  if (!r) return null;
  return {
    id: r.id,
    name: r.name,
    category: "custom",
    type: VALID_MACHINE_TYPES.has(r.type) ? r.type : "lathe",
    spindle: r.spindle || "",
    ...(r.drawtube ? { drawtube: r.drawtube } : {}),
    ...(r.table_spec ? { table: r.table_spec } : {}),
    isCustom: true,
    updatedAt: r.updated_at || r.created_at || "",
  };
}

function listUserMachines(userId) {
  const d = open();
  if (!d || !userId) return [];
  const rows = stmt(
    d,
    "SELECT id, name, type, spindle, drawtube, table_spec, created_at, updated_at FROM user_machines WHERE user_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT ?"
  ).all(userId, MAX_CUSTOM_MACHINES_PER_USER);
  return rows.map(mapMachineRow);
}

function upsertUserMachine(userId, { id, name, type, spindle, drawtube, table } = {}) {
  const d = open();
  if (!d || !userId) return null;
  const cleanName = String(name || "").trim().slice(0, 80);
  if (cleanName.length < 2) return null;
  const cleanType = VALID_MACHINE_TYPES.has(type) ? type : "lathe";
  const cleanId = String(id || "").trim().replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 48) || `custom-${uid("m")}`;
  const cleanSpindle = String(spindle || "").trim().slice(0, 120);
  const cleanDrawtube = cleanType !== "mill" ? String(drawtube || "").trim().slice(0, 80) : "";
  const cleanTable = cleanType === "mill" ? String(table || "").trim().slice(0, 80) : "";

  return withTransaction(d, () => {
    stmt(
      d,
      `INSERT INTO user_machines (id, user_id, name, type, spindle, drawtube, table_spec, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))
       ON CONFLICT(user_id, id) DO UPDATE SET
         name = excluded.name,
         type = excluded.type,
         spindle = excluded.spindle,
         drawtube = excluded.drawtube,
         table_spec = excluded.table_spec,
         updated_at = datetime('now')`
    ).run(cleanId, userId, cleanName, cleanType, cleanSpindle, cleanDrawtube, cleanTable);

    // Enforce bounded per-user custom machine quota
    stmt(
      d,
      `DELETE FROM user_machines WHERE user_id = ? AND id NOT IN (
        SELECT id FROM user_machines WHERE user_id = ? ORDER BY updated_at DESC, rowid DESC LIMIT ?
      )`
    ).run(userId, userId, MAX_CUSTOM_MACHINES_PER_USER);

    const row = stmt(
      d,
      "SELECT id, name, type, spindle, drawtube, table_spec, created_at, updated_at FROM user_machines WHERE user_id = ? AND id = ?"
    ).get(userId, cleanId);
    return mapMachineRow(row);
  });
}

function deleteUserMachine(userId, machineId) {
  const d = open();
  if (!d || !userId || !machineId) return false;
  const info = stmt(d, "DELETE FROM user_machines WHERE user_id = ? AND id = ?").run(userId, String(machineId).slice(0, 64));
  return (info && info.changes > 0) || false;
}

function saveFeedback({ userId, conversationId, rating, message, country, requestId }) {
  const d = open();
  if (!d) return null;
  const id = uid("f");
  stmt(d, `INSERT INTO feedback_db (id, user_id, conversation_id, rating, message, country, request_id)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(
    id,
    userId || "",
    conversationId || "",
    rating || "",
    String(message || "").slice(0, 4000),
    String(country || "").slice(0, 8),
    String(requestId || "").slice(0, 64)
  );
  return id;
}

function listFeedback(limit = 50) {
  const d = open();
  if (!d) return [];
  const safeLimit = Math.min(200, Math.max(1, Number(limit) || 50));
  return stmt(d, `SELECT id, conversation_id, rating, message, country, request_id, created_at AS ts
    FROM feedback_db
    ORDER BY created_at DESC, rowid DESC
    LIMIT ?`).all(safeLimit);
}

/**
 * Privacy-safe training export:
 * - Never includes raw PII (no email or display_name)
 * - Excludes soft-deleted conversations and their messages
 */
function exportTrainingData(since) {
  const d = open();
  if (!d) return null;
  const s = since || "1970-01-01";
  return {
    exportedAt: new Date().toISOString(),
    users: stmt(d, `SELECT id, country_code, ui_lang, consent_marketing, created_at
      FROM users WHERE created_at >= ?`).all(s),
    conversations: stmt(d, `SELECT id, user_id, title, country_code, ui_lang, machine_profile, message_count, created_at, updated_at
      FROM conversations
      WHERE created_at >= ? AND (deleted_at IS NULL OR deleted_at = '')`).all(s),
    messages: stmt(d, `SELECT m.*
      FROM messages m
      JOIN conversations c ON c.id = m.conversation_id
      WHERE m.created_at >= ? AND (c.deleted_at IS NULL OR c.deleted_at = '')
      ORDER BY m.created_at ASC, m.rowid ASC`).all(s),
    feedback: stmt(d, "SELECT id, user_id, conversation_id, rating, message, country, request_id, created_at FROM feedback_db WHERE created_at >= ? ORDER BY created_at ASC, rowid ASC").all(s),
  };
}

function recordLlmStat(s) {
  const d = open();
  if (!d) return;
  try {
    const day = new Date().toISOString().slice(0, 10);
    const kind = String((s && s.kind) || "?").slice(0, 16);
    const model = String((s && s.model) || "?").slice(0, 80);
    const inp = (s && s.usage && Number(s.usage.prompt_tokens)) || 0;
    const out = (s && s.usage && Number(s.usage.completion_tokens)) || 0;
    const ms = Math.max(0, Number((s && s.ms) || 0)) | 0;
    const err = s && s.error ? 1 : 0;
    stmt(d, `INSERT INTO llm_stats (day, kind, model, calls, errors, in_tokens, out_tokens, latency_ms)
      VALUES (?, ?, ?, 1, ?, ?, ?, ?)
      ON CONFLICT(day, kind, model) DO UPDATE SET calls = calls + 1, errors = errors + excluded.errors,
      in_tokens = in_tokens + excluded.in_tokens, out_tokens = out_tokens + excluded.out_tokens,
      latency_ms = latency_ms + excluded.latency_ms`).run(day, kind, model, err, inp, out, ms);
  } catch {}
}

function getLlmStats(days) {
  const d = open();
  if (!d) return [];
  try {
    const n = Math.min(90, Math.max(1, Number(days) || 7));
    return stmt(d, "SELECT * FROM llm_stats WHERE day >= date('now', '-' || ? || ' days') ORDER BY day DESC, kind").all(n);
  } catch { return []; }
}

/**
 * Retention & hygiene maintenance:
 * - Prune expired sessions
 * - Hard-delete soft-deleted conversations older than retention window (+ their messages & FTS entries)
 * - Prune stale rate_usage rows
 * - Run PRAGMA optimize
 */
function runMaintenance({ softDeleteRetentionDays = 30, rateUsageRetentionDays = 7 } = {}) {
  const d = open();
  if (!d) return { ok: false, disabled: true };
  const nowIso = new Date().toISOString();
  const softDays = Math.max(0, Number(softDeleteRetentionDays) || 0);
  const rateDays = Math.max(1, Number(rateUsageRetentionDays) || 7);

  const summary = withTransaction(d, () => {
    const expInfo = stmt(d, "DELETE FROM sessions WHERE expires_at <> '' AND expires_at < ?").run(nowIso);
    const msgInfo = softDays === 0
      ? stmt(d, "DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE deleted_at <> '')").run()
      : stmt(d, "DELETE FROM messages WHERE conversation_id IN (SELECT id FROM conversations WHERE deleted_at <> '' AND deleted_at < datetime('now', '-' || ? || ' days'))").run(softDays);
    const convInfo = softDays === 0
      ? stmt(d, "DELETE FROM conversations WHERE deleted_at <> ''").run()
      : stmt(d, "DELETE FROM conversations WHERE deleted_at <> '' AND deleted_at < datetime('now', '-' || ? || ' days')").run(softDays);
    const rateInfo = stmt(d, "DELETE FROM rate_usage WHERE day < date('now', '-' || ? || ' days')").run(rateDays);

    return {
      ok: true,
      expiredSessions: Number(expInfo?.changes || 0),
      purgedMessages: Number(msgInfo?.changes || 0),
      purgedConversations: Number(convInfo?.changes || 0),
      prunedRateUsage: Number(rateInfo?.changes || 0),
    };
  });

  try { d.exec("PRAGMA optimize;"); } catch {}
  return summary;
}

/**
 * Create a 100% consistent, standalone live backup via SQLite VACUUM INTO
 * and verify it immediately with PRAGMA quick_check.
 */
function backupTo(destPath) {
  const d = open();
  if (!d) throw new Error("database disabled");
  const absDest = path.resolve(destPath);
  const dir = path.dirname(absDest);
  if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
  if (fs.existsSync(absDest)) fs.rmSync(absDest, { force: true });

  d.prepare("VACUUM INTO ?;").run(absDest);

  const { DatabaseSync } = require("node:sqlite");
  const checkDb = new DatabaseSync(absDest, { readOnly: true });
  let checkResult = "unknown";
  try {
    const row = checkDb.prepare("PRAGMA quick_check;").get();
    checkResult = String(row?.quick_check || "unknown");
  } finally {
    checkDb.close();
  }
  if (checkResult !== "ok") {
    try { fs.rmSync(absDest, { force: true }); } catch {}
    throw new Error(`backup integrity check failed: ${checkResult}`);
  }
  return {
    ok: true,
    path: absDest,
    bytes: fs.statSync(absDest).size,
    check: checkResult,
  };
}

function stats() {
  const d = open();
  if (!d) return { disabled: disabledReason || true };
  const nowIso = new Date().toISOString();
  const ver = d.prepare("PRAGMA user_version;").get();
  let dbBytes = 0;
  let walBytes = 0;
  try { if (fs.existsSync(DB_PATH)) dbBytes = fs.statSync(DB_PATH).size; } catch {}
  try { if (fs.existsSync(DB_PATH + "-wal")) walBytes = fs.statSync(DB_PATH + "-wal").size; } catch {}
  return {
    users: stmt(d, "SELECT COUNT(*) c FROM users").get().c,
    conversations: stmt(d, "SELECT COUNT(*) c FROM conversations WHERE deleted_at = '' OR deleted_at IS NULL").get().c,
    softDeletedConversations: stmt(d, "SELECT COUNT(*) c FROM conversations WHERE deleted_at <> ''").get().c,
    messages: stmt(d, "SELECT COUNT(*) c FROM messages").get().c,
    feedback: stmt(d, "SELECT COUNT(*) c FROM feedback_db").get().c,
    customMachines: stmt(d, "SELECT COUNT(*) c FROM user_machines").get().c,
    activeSessions: stmt(d, "SELECT COUNT(*) c FROM sessions WHERE expires_at = '' OR expires_at >= ?").get(nowIso).c,
    schemaVersion: Number(ver?.user_version || 0),
    ftsEnabled,
    dbBytes,
    walBytes,
  };
}

function consumeRateQuota({ ipBucket, ipLimit, globalLimit }) {
  const d = open();
  if (!d) return { allowed: true, persisted: false };
  try {
    return withTransaction(d, () => {
      const day = new Date().toISOString().slice(0, 10);
      const getStmt = stmt(d, "SELECT hits FROM rate_usage WHERE day = ? AND bucket = ?");
      const ipRow = ipBucket ? getStmt.get(day, ipBucket) : null;
      const ipHits = (ipRow && ipRow.hits) || 0;
      if (ipBucket && ipHits >= ipLimit) {
        return { allowed: false, scope: "ip", used: ipHits, persisted: true };
      }
      const globRow = getStmt.get(day, "global");
      const globHits = (globRow && globRow.hits) || 0;
      if (globHits >= globalLimit) {
        return { allowed: false, scope: "global", used: globHits, persisted: true };
      }
      const incStmt = stmt(
        d,
        "INSERT INTO rate_usage (day, bucket, hits) VALUES (?, ?, 1) ON CONFLICT(day, bucket) DO UPDATE SET hits = hits + 1"
      );
      if (ipBucket) incStmt.run(day, ipBucket);
      incStmt.run(day, "global");
      return { allowed: true, used: ipHits + 1, globalUsed: globHits + 1, persisted: true };
    });
  } catch {
    return { allowed: true, persisted: false };
  }
}

function adminListUsers(limit = 100) {
  const d = open();
  if (!d) return [];
  const lim = Math.min(250, Math.max(1, Number(limit) || 100));
  return stmt(
    d,
    `SELECT u.id, u.email, u.display_name, u.country_code, u.ui_lang, u.created_at, u.last_seen,
            (SELECT COUNT(*) FROM conversations c WHERE c.user_id = u.id AND (c.deleted_at = '' OR c.deleted_at IS NULL)) AS conversation_count,
            (SELECT COUNT(*) FROM messages m JOIN conversations c ON c.id = m.conversation_id WHERE c.user_id = u.id AND m.role = 'user') AS question_count
     FROM users u
     ORDER BY u.created_at DESC
     LIMIT ?`
  ).all(lim);
}

function adminListConversations({ limit = 80, email = "", sinceUtc = "", untilUtc = "" } = {}) {
  const d = open();
  if (!d) return [];
  const lim = Math.min(250, Math.max(1, Number(limit) || 80));
  const conds = ["(c.deleted_at = '' OR c.deleted_at IS NULL)"];
  const params = [];
  if (email) {
    conds.push("LOWER(u.email) = LOWER(?)");
    params.push(String(email).trim());
  }
  if (sinceUtc) {
    conds.push("c.updated_at >= ?");
    params.push(sinceUtc);
  }
  if (untilUtc) {
    conds.push("c.updated_at < ?");
    params.push(untilUtc);
  }
  params.push(lim);
  const sql = `SELECT c.id, c.user_id, COALESCE(u.email, '') AS email, COALESCE(u.display_name, '') AS display_name,
                      c.title, c.ui_lang, c.country_code, c.message_count, c.created_at, c.updated_at
               FROM conversations c
               LEFT JOIN users u ON u.id = c.user_id
               WHERE ${conds.join(" AND ")}
               ORDER BY c.updated_at DESC
               LIMIT ?`;
  return d.prepare(sql).all(...params);
}

function adminGetConversation(convId) {
  const d = open();
  if (!d || !convId) return null;
  const conv = stmt(
    d,
    `SELECT c.id, c.user_id, COALESCE(u.email, '') AS email, COALESCE(u.display_name, '') AS display_name,
            c.title, c.ui_lang, c.country_code, c.machine_profile, c.message_count, c.created_at, c.updated_at
     FROM conversations c
     LEFT JOIN users u ON u.id = c.user_id
     WHERE c.id = ?`
  ).get(convId);
  if (!conv) return null;
  const messages = stmt(
    d,
    `SELECT id, role, content, model, duration_ms, created_at
     FROM messages
     WHERE conversation_id = ?
     ORDER BY created_at ASC, rowid ASC`
  ).all(convId);
  return { conversation: conv, messages };
}

function adminQueryMessagesRange(sinceUtc, untilUtc, limit = 500) {
  const d = open();
  if (!d) return [];
  const lim = Math.min(2000, Math.max(1, Number(limit) || 500));
  return stmt(
    d,
    `SELECT m.id, m.conversation_id, m.role, m.content, m.model, m.duration_ms, m.created_at,
            COALESCE(u.email, '') AS email, COALESCE(u.display_name, '') AS display_name,
            COALESCE(c.title, '') AS conv_title
     FROM messages m
     LEFT JOIN conversations c ON c.id = m.conversation_id
     LEFT JOIN users u ON u.id = c.user_id
     WHERE m.created_at >= ? AND m.created_at < ?
     ORDER BY m.created_at ASC, m.rowid ASC
     LIMIT ?`
  ).all(sinceUtc, untilUtc, lim);
}

function adminNewUsersRange(sinceIso, untilIso) {
  const d = open();
  if (!d) return [];
  return stmt(
    d,
    `SELECT id, email, display_name, created_at
     FROM users
     WHERE created_at >= ? AND created_at < ?
     ORDER BY created_at DESC`
  ).all(sinceIso, untilIso);
}

module.exports = {
  ok,
  close,
  disabledReason: () => disabledReason,
  dbPath: DB_PATH,
  schemaVersion: CURRENT_SCHEMA_VERSION,
  normalizeEmail,
  upsertUser,
  getUserById,
  getUserByEmail,
  hashPassword,
  verifyPassword,
  createSession,
  getUserByToken,
  revokeSession,
  updateUserPassword,
  deleteUserAccount,
  listUserMachines,
  upsertUserMachine,
  deleteUserMachine,
  createConversation,
  touchConversation,
  addMessage,
  addChatTurn,
  buildFtsQuery,
  searchConversations,
  listConversations,
  getConversation,
  renameConversation,
  deleteConversation,
  saveFeedback,
  listFeedback,
  exportTrainingData,
  stats,
  adminListUsers,
  adminListConversations,
  adminGetConversation,
  adminQueryMessagesRange,
  adminNewUsersRange,
  recordLlmStat,
  getLlmStats,
  consumeRateQuota,
  runMaintenance,
  backupTo,
};
