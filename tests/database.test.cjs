const { test, describe, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

// Isolate test database completely from production data/app.db
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "hb-db-test-"));
const tmpDbPath = path.join(tmpDir, "test-app.db");
process.env.APP_DB_PATH = tmpDbPath;
process.env.MAX_SESSIONS_PER_USER = "3";
process.env.SESSION_TTL_DAYS = "30";

// Clear cached lib/db.cjs if another test loaded it in the same worker
delete require.cache[require.resolve("../lib/db.cjs")];
const db = require("../lib/db.cjs");

describe("Production SQLite Layer (Migrations, Transactions, FTS5, Retention, VACUUM INTO)", () => {
  after(() => {
    try { db.close(); } catch {}
    try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch {}
  });

  test("initializes WAL pragmas, user_version v3, FTS5 index, and rich health stats", () => {
    assert.strictEqual(db.ok(), true);
    const st = db.stats();
    assert.strictEqual(st.schemaVersion, 3);
    assert.strictEqual(st.ftsEnabled, true);
    assert.ok(st.dbBytes > 0);
  });

  test("addChatTurn persists user + assistant atomically with deterministic same-second ordering", () => {
    const user = db.upsertUser({ email: "order@example.com", password: "secretpassword", consentTerms: true });
    const conv = db.createConversation({ userId: user.id, title: "Flanschwelle 42CrMo4" });
    const turn = db.addChatTurn({
      conversationId: conv.id,
      userText: "Flanschwelle 42CrMo4 Ø 65 h6 auf A2-6",
      assistantText: "Empfehlung: TOPlus premium Gr. 65 mit Spannkopf SK 100 BZG (Mat.-Nr. 10009530).",
      model: "gemini-4",
      durationMs: 850,
    });
    assert.ok(turn.userMsgId && turn.asstMsgId);

    const loaded = db.getConversation(conv.id, user.id);
    assert.strictEqual(loaded.message_count, 2);
    assert.strictEqual(loaded.messages.length, 2);
    assert.strictEqual(loaded.messages[0].role, "user");
    assert.strictEqual(loaded.messages[1].role, "assistant");
  });

  test("FTS5 full-text search finds material numbers & materials inside messages, isolates users, and paginates", () => {
    const u1 = db.upsertUser({ email: "fts1@example.com", password: "secretpassword", consentTerms: true });
    const u2 = db.upsertUser({ email: "fts2@example.com", password: "secretpassword", consentTerms: true });

    const c1 = db.createConversation({ userId: u1.id, title: "Allgemeine Beratung 1" });
    db.addChatTurn({
      conversationId: c1.id,
      userText: "Welle aus 16MnCr5",
      assistantText: "Passendes Spannelement: Mat.-Nr. 10009530 mit TOPlus mini.",
    });

    const c2 = db.createConversation({ userId: u1.id, title: "Allgemeine Beratung 2" });
    db.addChatTurn({
      conversationId: c2.id,
      userText: "Lagerbock aus AlMgSi1",
      assistantText: "MANOK plus Stationärspanner mit Backenmodul.",
    });

    const c3 = db.createConversation({ userId: u1.id, title: "Allgemeine Beratung 3" });
    db.addChatTurn({
      conversationId: c3.id,
      userText: "Buchse aus 16MnCr5",
      assistantText: "MANDO Adapt für Bohrung Ø 40 H7.",
    });

    // Other user's private conversation containing the same material number
    const cOther = db.createConversation({ userId: u2.id, title: "Fremdes Projekt" });
    db.addChatTurn({
      conversationId: cOther.id,
      userText: "Geheimteil",
      assistantText: "Mat.-Nr. 10009530",
    });

    // Search by material number buried only inside assistant message (not title!)
    const hitMat = db.searchConversations(u1.id, { q: "10009530", limit: 10, offset: 0 });
    assert.strictEqual(hitMat.conversations.length, 1);
    assert.strictEqual(hitMat.conversations[0].id, c1.id);

    // Search with tricky FTS punctuation / operators must never throw
    const hitSafe = db.searchConversations(u1.id, { q: '16MnCr5 "OR NOT * ^ : (Ø)', limit: 10, offset: 0 });
    assert.strictEqual(hitSafe.conversations.length, 2);

    // Pagination check (3 conversations total for u1, page size 2)
    const p1 = db.searchConversations(u1.id, { limit: 2, offset: 0 });
    assert.strictEqual(p1.conversations.length, 2);
    assert.strictEqual(p1.hasMore, true);
    const p2 = db.searchConversations(u1.id, { limit: 2, offset: 2 });
    assert.strictEqual(p2.conversations.length, 1);
    assert.strictEqual(p2.hasMore, false);
  });

  test("enforces MAX_SESSIONS_PER_USER rotation and throttled sliding TTL", () => {
    const u = db.upsertUser({ email: "sessions@example.com", password: "secretpassword", consentTerms: true });
    const t1 = db.createSession(u.id);
    const t2 = db.createSession(u.id);
    const t3 = db.createSession(u.id);
    const t4 = db.createSession(u.id); // Exceeds cap=3 -> t1 must be rotated out

    assert.strictEqual(db.getUserByToken(t1), null, "Oldest session token should be evicted when cap exceeded");
    assert.strictEqual(db.getUserByToken(t2)?.id, u.id);
    assert.strictEqual(db.getUserByToken(t3)?.id, u.id);
    assert.strictEqual(db.getUserByToken(t4)?.id, u.id);

    // Sliding TTL: backdate expires_at by 3 days -> getUserByToken extends it back toward 30 days
    const { DatabaseSync } = require("node:sqlite");
    const raw = new DatabaseSync(tmpDbPath);
    const crypto = require("crypto");
    const h4 = crypto.createHash("sha256").update(t4).digest("hex");
    const oldExp = new Date(Date.now() + 25 * 86400_000).toISOString();
    raw.prepare("UPDATE sessions SET expires_at = ? WHERE token_hash = ?").run(oldExp, h4);
    raw.close();

    assert.strictEqual(db.getUserByToken(t4)?.id, u.id);
    const raw2 = new DatabaseSync(tmpDbPath, { readOnly: true });
    const updatedRow = raw2.prepare("SELECT expires_at FROM sessions WHERE token_hash = ?").get(h4);
    raw2.close();
    assert.ok(Date.parse(updatedRow.expires_at) > Date.parse(oldExp) + 3 * 86400_000, "Sliding TTL should extend active session");
  });

  test("exportTrainingData omits PII (email/display_name) and excludes soft-deleted conversations", () => {
    const u = db.upsertUser({ email: "pii-secret@example.com", displayName: "Max Mustermann", password: "secretpassword", consentTerms: true });
    const cKeep = db.createConversation({ userId: u.id, title: "Behalten" });
    db.addChatTurn({ conversationId: cKeep.id, userText: "Behalten Frage", assistantText: "Behalten Antwort" });
    const cDel = db.createConversation({ userId: u.id, title: "Geloescht" });
    db.addChatTurn({ conversationId: cDel.id, userText: "Geloescht Frage", assistantText: "Geloescht Antwort" });
    db.deleteConversation(cDel.id, u.id);

    const exp = db.exportTrainingData("1970-01-01");
    assert.ok(exp.users.every((row) => !("email" in row) && !("display_name" in row)), "Users export must contain zero PII");
    assert.ok(!exp.conversations.some((c) => c.id === cDel.id), "Soft-deleted conversation must not be exported");
    assert.ok(!exp.messages.some((m) => m.conversation_id === cDel.id), "Messages of soft-deleted conversation must not be exported");
    assert.ok(exp.messages.some((m) => m.conversation_id === cKeep.id));
  });

  test("saveFeedback & listFeedback persist country and requestId as SQLite Single Source of Truth", () => {
    const id = db.saveFeedback({
      userId: "",
      conversationId: "c_demo",
      rating: "up",
      message: "Top Spannlösung!",
      country: "DE",
      requestId: "hb-fb-trace-1",
    });
    assert.ok(id);
    const list = db.listFeedback(10);
    const hit = list.find((f) => f.id === id);
    assert.ok(hit);
    assert.strictEqual(hit.country, "DE");
    assert.strictEqual(hit.request_id, "hb-fb-trace-1");
    assert.strictEqual(hit.rating, "up");
  });

  test("runMaintenance purges expired sessions & old soft-deleted chats, and backupTo creates verified VACUUM INTO snapshot", () => {
    const u = db.upsertUser({ email: "maint@example.com", password: "secretpassword", consentTerms: true });
    const cOld = db.createConversation({ userId: u.id, title: "Alt geloescht" });
    db.addChatTurn({ conversationId: cOld.id, userText: "Alt", assistantText: "Antwort alt" });
    db.deleteConversation(cOld.id, u.id);

    // Backdate deleted_at by 45 days and insert an expired session
    const { DatabaseSync } = require("node:sqlite");
    const raw = new DatabaseSync(tmpDbPath);
    raw.prepare("UPDATE conversations SET deleted_at = datetime('now', '-45 days') WHERE id = ?").run(cOld.id);
    raw.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?, ?, ?)").run(
      "expired_hash_123",
      u.id,
      new Date(Date.now() - 86400_000).toISOString()
    );
    raw.close();

    const m = db.runMaintenance({ softDeleteRetentionDays: 30, rateUsageRetentionDays: 7 });
    assert.strictEqual(m.ok, true);
    assert.ok(m.expiredSessions >= 1);
    assert.ok(m.purgedConversations >= 1);
    assert.ok(m.purgedMessages >= 2);

    // Verify atomic VACUUM INTO backup
    const backupFile = path.join(tmpDir, "snapshot.db");
    const b = db.backupTo(backupFile);
    assert.strictEqual(b.ok, true);
    assert.strictEqual(b.check, "ok");
    assert.ok(b.bytes > 0);
    assert.ok(fs.existsSync(backupFile));

    // Verify snapshot actually contains persisted users even if WAL wasn't manually truncated
    const snap = new DatabaseSync(backupFile, { readOnly: true });
    const cnt = snap.prepare("SELECT COUNT(*) c FROM users").get().c;
    snap.close();
    assert.ok(cnt >= 4);
  });

  test("DSGVO deleteUserAccount atomically erases user, chats, messages, and FTS5 hits", () => {
    const u = db.upsertUser({ email: "dsgvo-wipe@example.com", password: "secretpassword", consentTerms: true });
    const c = db.createConversation({ userId: u.id, title: "Streng geheim" });
    db.addChatTurn({
      conversationId: c.id,
      userText: "Sonderteil-XYZ-998877",
      assistantText: "Vertrauliche Auslegung XYZ-998877",
    });
    assert.strictEqual(db.searchConversations(u.id, { q: "XYZ-998877" }).conversations.length, 1);

    const ok = db.deleteUserAccount(u.id);
    assert.strictEqual(ok, true);
    assert.strictEqual(db.getUserById(u.id), null);
    assert.strictEqual(db.searchConversations(u.id, { q: "XYZ-998877" }).conversations.length, 0);
  });
});
