#!/usr/bin/env node
// HAINBUCH storage maintenance:
// 1) DB retention pruning (expired sessions, soft-deleted chats >30d, old rate rows)
// 2) Atomic VACUUM INTO backup -> quick_check -> gzip (.db.gz, keep 14) -> optional BACKUP_MIRROR_DIR SHA-256 mirror
// 3) WAL checkpoint (TRUNCATE with PASSIVE fallback)
// 4) Gzip rotated chats.jsonl (>= 5MB, keep 7) & >7d daily JSONL logs (keep 30d; reports/candidates kept)
// 5) Copy-truncate cap (5MB) on lite-server.log & /tmp/hainbuch-maintenance.log (chats.jsonl.bak untouched)
// 6) Archive legacy root feedback.jsonl into data/backups/legacy-feedback.jsonl.gz
// 7) Harden owner-only filesystem permissions (0700/0600) + report storage & disk health warnings
// Usage: node scripts/maintenance.cjs [--dry-run]
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");

const DRY = process.argv.includes("--dry-run");
const ROOT = path.join(__dirname, "..");
const LOGS = path.join(ROOT, "logs");
const DAILY = path.join(LOGS, "daily");
const DATA = path.join(ROOT, "data");
const BACKUPS = path.join(DATA, "backups");
const DB = process.env.APP_DB_PATH || path.join(DATA, "app.db");
const MIRROR_DIR = (process.env.BACKUP_MIRROR_DIR || "").trim();

const CHATS = path.join(LOGS, "chats.jsonl");
const LEGACY_FEEDBACK = path.join(ROOT, "feedback.jsonl");
const CHATS_MAX_BYTES = 5 * 1024 * 1024;
const SERVER_LOG_MAX_BYTES = 5 * 1024 * 1024;
const SERVER_LOG_TAIL_BYTES = 1 * 1024 * 1024;
const KEEP_ROTATED_CHATS = 7;
const KEEP_BACKUPS = 14;
const DAILY_COMPRESS_DAYS = 7;
const DAILY_KEEP_DAYS = 30;
const SOFT_DELETE_RETENTION_DAYS = Number(process.env.SOFT_DELETE_RETENTION_DAYS || 30);

const stamp = () => new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const mb = (n) => (n / 1048576).toFixed(2) + "MB";
const sha256 = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const log = (...a) => console.log("[maintenance]", ...a);
const rm = (f) => { if (!DRY) fs.rmSync(f, { force: true }); };

const histDb = require("../lib/db.cjs");
const { hardenStoragePermissions, getStorageHealth } = require("../server/services/storageHealthService.cjs");

function runDbRetention() {
  if (!fs.existsSync(DB)) return "no db file, skipped";
  if (DRY) return `dry-run (would prune expired sessions & soft-deleted chats > ${SOFT_DELETE_RETENTION_DAYS}d)`;
  try {
    const res = histDb.runMaintenance({
      softDeleteRetentionDays: SOFT_DELETE_RETENTION_DAYS,
      rateUsageRetentionDays: 7,
    });
    return `sessions=-${res.expiredSessions}, convs=-${res.purgedConversations}, msgs=-${res.purgedMessages}, rate=-${res.prunedRateUsage}`;
  } catch (e) {
    return `retention failed (non-fatal): ${e.message}`;
  }
}

function checkpointWal() {
  try {
    const { DatabaseSync } = require("node:sqlite");
    if (!fs.existsSync(DB)) return "no db file, skipped";
    const before = fs.existsSync(DB + "-wal") ? fs.statSync(DB + "-wal").size : 0;
    if (DRY) return `dry-run (WAL currently ${mb(before)})`;
    const db = new DatabaseSync(DB);
    db.exec("PRAGMA busy_timeout = 5000;");
    let r = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
    if (!r || r.busy) r = db.prepare("PRAGMA wal_checkpoint(PASSIVE)").get();
    db.close();
    const after = fs.existsSync(DB + "-wal") ? fs.statSync(DB + "-wal").size : 0;
    return `WAL ${mb(before)} -> ${mb(after)} (${JSON.stringify(r)})`;
  } catch (e) {
    return `checkpoint failed (non-fatal): ${e.message}`;
  }
}

function mirrorBackupFile(srcGzPath, gzBuf, srcHash) {
  if (!MIRROR_DIR) return "mirror=off";
  try {
    fs.mkdirSync(MIRROR_DIR, { recursive: true, mode: 0o700 });
    const base = path.basename(srcGzPath);
    const dest = path.join(MIRROR_DIR, base);
    const tmp = dest + ".tmp";
    fs.writeFileSync(tmp, gzBuf, { mode: 0o600 });
    const verifyHash = sha256(fs.readFileSync(tmp));
    if (verifyHash !== srcHash) {
      fs.rmSync(tmp, { force: true });
      throw new Error("mirror SHA-256 checksum mismatch");
    }
    fs.renameSync(tmp, dest);
    const mirrored = fs.readdirSync(MIRROR_DIR).filter((f) => /^app-.*\.db\.gz$/.test(f)).sort();
    while (mirrored.length > KEEP_BACKUPS) {
      fs.rmSync(path.join(MIRROR_DIR, mirrored.shift()), { force: true });
    }
    return `mirror=ok(${mirrored.length} in ${MIRROR_DIR})`;
  } catch (e) {
    return `mirror=failed(${e.message})`;
  }
}

function backupDb() {
  if (!fs.existsSync(DB)) return "no db file, skipped";
  if (!DRY) fs.mkdirSync(BACKUPS, { recursive: true, mode: 0o700 });
  const ts = stamp();
  const tmpRaw = path.join(BACKUPS, `app-${ts}.db.tmp`);
  const destGz = path.join(BACKUPS, `app-${ts}.db.gz`);
  if (DRY) {
    return `dry-run (would VACUUM INTO + quick_check -> ${path.basename(destGz)}, keep ${KEEP_BACKUPS}, mirror=${MIRROR_DIR || "off"})`;
  }
  try {
    const res = histDb.backupTo(tmpRaw);
    const rawBuf = fs.readFileSync(tmpRaw);
    const gzBuf = zlib.gzipSync(rawBuf, { level: 9 });
    fs.writeFileSync(destGz + ".tmp", gzBuf, { mode: 0o600 });
    fs.renameSync(destGz + ".tmp", destGz);
    fs.rmSync(tmpRaw, { force: true });

    // Verify compressed archive integrity (gunzip + SQLite magic header)
    const verifyRaw = zlib.gunzipSync(fs.readFileSync(destGz));
    if (verifyRaw.subarray(0, 16).toString("utf8") !== "SQLite format 3\0") {
      fs.rmSync(destGz, { force: true });
      throw new Error("gzip backup verification failed: invalid SQLite header");
    }

    const srcHash = sha256(gzBuf);
    const mirrorStatus = mirrorBackupFile(destGz, gzBuf, srcHash);

    // Prune older snapshots (compress/retire old uncompressed .db files once .db.gz snapshots exist)
    const allSnaps = fs.readdirSync(BACKUPS)
      .filter((f) => /^app-.*\.db(\.gz)?$/.test(f))
      .sort();
    while (allSnaps.length > KEEP_BACKUPS) rm(path.join(BACKUPS, allSnaps.shift()));

    return `VACUUM INTO -> ${path.basename(destGz)} (${mb(res.bytes)} -> ${mb(gzBuf.length)} gz, quick_check=${res.check}), kept ${allSnaps.length}, ${mirrorStatus}`;
  } finally {
    try { if (fs.existsSync(tmpRaw)) fs.rmSync(tmpRaw, { force: true }); } catch {}
    try { if (fs.existsSync(destGz + ".tmp")) fs.rmSync(destGz + ".tmp", { force: true }); } catch {}
  }
}

function rotateChats() {
  if (!fs.existsSync(CHATS)) return "no chats.jsonl, skipped";
  const size = fs.statSync(CHATS).size;
  if (size < CHATS_MAX_BYTES) return `chats.jsonl ${mb(size)} < 5MB, kept`;
  const destGz = path.join(LOGS, `chats-${stamp()}.jsonl.gz`);
  if (!DRY) {
    const gzBuf = zlib.gzipSync(fs.readFileSync(CHATS), { level: 9 });
    fs.writeFileSync(destGz, gzBuf, { mode: 0o600 });
    fs.truncateSync(CHATS, 0);
  }
  const rotated = fs.readdirSync(LOGS).filter((f) => /^chats-.*\.jsonl(\.gz)?$/.test(f)).sort();
  while (rotated.length > KEEP_ROTATED_CHATS) rm(path.join(LOGS, rotated.shift()));
  return `rotated & gzipped ${mb(size)} -> ${path.basename(destGz)} (kept ${rotated.length})`;
}

function compressAndPruneDaily() {
  if (!fs.existsSync(DAILY)) return "no daily dir, skipped";
  const now = Date.now();
  const compressCutoff = now - DAILY_COMPRESS_DAYS * 86400000;
  const pruneCutoff = now - DAILY_KEEP_DAYS * 86400000;
  let compressed = 0;
  let pruned = 0;

  for (const f of fs.readdirSync(DAILY)) {
    const full = path.join(DAILY, f);
    if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)) {
      const mtime = fs.statSync(full).mtimeMs;
      if (mtime < pruneCutoff) {
        rm(full);
        pruned++;
      } else if (mtime < compressCutoff) {
        if (!DRY) {
          const gzPath = full + ".gz";
          fs.writeFileSync(gzPath, zlib.gzipSync(fs.readFileSync(full), { level: 9 }), { mode: 0o600 });
          fs.rmSync(full, { force: true });
        }
        compressed++;
      }
    } else if (/^\d{4}-\d{2}-\d{2}\.jsonl\.gz$/.test(f)) {
      const mtime = fs.statSync(full).mtimeMs;
      if (mtime < pruneCutoff) {
        rm(full);
        pruned++;
      }
    }
  }
  return `compressed ${compressed} daily logs (> ${DAILY_COMPRESS_DAYS}d), pruned ${pruned} (> ${DAILY_KEEP_DAYS}d; reports & candidates kept)`;
}

function capServiceLogs() {
  const targets = [
    path.join(LOGS, "lite-server.log"),
    "/tmp/hainbuch-maintenance.log",
  ];
  const results = [];
  for (const target of targets) {
    try {
      if (!fs.existsSync(target)) continue;
      const size = fs.statSync(target).size;
      if (size <= SERVER_LOG_MAX_BYTES) {
        results.push(`${path.basename(target)}=${mb(size)}(ok)`);
        continue;
      }
      if (!DRY) {
        // Copy-truncate preserves open file descriptors for launchd services
        const fd = fs.openSync(target, "r");
        const keep = Math.min(size, SERVER_LOG_TAIL_BYTES);
        const buf = Buffer.alloc(keep);
        fs.readSync(fd, buf, 0, keep, size - keep);
        fs.closeSync(fd);
        fs.writeFileSync(target, buf);
      }
      results.push(`${path.basename(target)}=${mb(size)}->${mb(SERVER_LOG_TAIL_BYTES)}`);
    } catch (e) {
      results.push(`${path.basename(target)}=err(${e.message})`);
    }
  }
  return results.join(", ") || "no service logs";
}

function archiveLegacyFeedback() {
  if (!fs.existsSync(LEGACY_FEEDBACK)) return "no legacy feedback.jsonl";
  const dest = path.join(BACKUPS, "legacy-feedback.jsonl.gz");
  if (DRY) return `dry-run (would archive feedback.jsonl -> ${path.basename(dest)})`;
  fs.mkdirSync(BACKUPS, { recursive: true, mode: 0o700 });
  const raw = fs.readFileSync(LEGACY_FEEDBACK);
  const gz = zlib.gzipSync(raw, { level: 9 });
  fs.writeFileSync(dest, gz, { mode: 0o600 });
  // Verify gunzip matches original before removing root file
  if (sha256(zlib.gunzipSync(fs.readFileSync(dest))) !== sha256(raw)) {
    throw new Error("legacy feedback.jsonl archive verification failed");
  }
  fs.rmSync(LEGACY_FEEDBACK, { force: true });
  return `archived feedback.jsonl (${raw.length}B -> ${gz.length}B gz in data/backups/)`;
}

log(DRY ? "dry run" : "run", new Date().toISOString());
log("retention:", runDbRetention());
log("backup:", backupDb());
log("checkpoint:", checkpointWal());
log("rotate:", rotateChats());
log("daily:", compressAndPruneDaily());
log("service-logs:", capServiceLogs());
log("legacy:", archiveLegacyFeedback());
if (!DRY) {
  const perms = hardenStoragePermissions({ rootDir: ROOT, dbPath: DB });
  log("permissions:", `hardened ${perms.dirsHardened} dirs (0700), ${perms.filesHardened} files (0600)`);
}
const health = getStorageHealth({ rootDir: ROOT, dbPath: DB, mirrorDir: MIRROR_DIR });
log(
  "health:",
  `data=${mb(health.folders.dataBytes)} backups=${mb(health.folders.backupsBytes)} logs=${mb(health.folders.logsBytes)} free=${health.disk.freeBytes ? (health.disk.freeBytes / 1073741824).toFixed(1) + "GB" : "?"} warnings=${health.warnings.length}`
);
if (health.warnings.length) {
  for (const w of health.warnings) log("WARNING:", w.code, "-", w.message);
}
try { histDb.close(); } catch {}
log("done.");
