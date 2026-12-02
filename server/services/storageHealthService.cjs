// Storage security (owner-only permissions) & disk/backup health telemetry
const fs = require("fs");
const path = require("path");
const { ROOT_DIR } = require("../config.cjs");

const LOW_DISK_THRESHOLD_BYTES = 5 * 1024 * 1024 * 1024; // 5 GB
const STALE_BACKUP_HOURS = 12;
const CHATS_LOG_WARN_BYTES = 10 * 1024 * 1024; // 10 MB

/** Safely compute total byte size of a directory without following symlinks. */
function dirBytes(dirPath, maxDepth = 4) {
  if (!dirPath || maxDepth < 0) return 0;
  let total = 0;
  let entries;
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const ent of entries) {
    if (ent.isSymbolicLink()) continue;
    const full = path.join(dirPath, ent.name);
    if (ent.isFile()) {
      try {
        total += fs.statSync(full).size;
      } catch {}
    } else if (ent.isDirectory()) {
      total += dirBytes(full, maxDepth - 1);
    }
  }
  return total;
}

function safeChmod(targetPath, mode) {
  try {
    if (!fs.existsSync(targetPath)) return false;
    const st = fs.lstatSync(targetPath);
    if (st.isSymbolicLink()) return false;
    if ((st.mode & 0o777) === mode) return false;
    fs.chmodSync(targetPath, mode);
    return true;
  } catch {
    return false;
  }
}

/**
 * Enforce owner-only filesystem permissions on private data, backups, logs, and secrets.
 * Directories -> 0700 (rwx------), private files -> 0600 (rw-------).
 */
function hardenStoragePermissions({ rootDir = ROOT_DIR, dbPath = null } = {}) {
  const dataDir = path.join(rootDir, "data");
  const backupsDir = path.join(dataDir, "backups");
  const logsDir = path.join(rootDir, "logs");
  const dailyDir = path.join(logsDir, "daily");
  const resolvedDb = dbPath || path.join(dataDir, "app.db");

  let dirsHardened = 0;
  let filesHardened = 0;

  for (const d of [dataDir, backupsDir, logsDir, dailyDir]) {
    if (safeChmod(d, 0o700)) dirsHardened++;
  }

  const secretFiles = [
    path.join(rootDir, ".env"),
    path.join(rootDir, ".app_key"),
    resolvedDb,
    resolvedDb + "-wal",
    resolvedDb + "-shm",
    path.join(logsDir, "chats.jsonl"),
    path.join(logsDir, "chats.jsonl.bak"),
    path.join(logsDir, "voice.jsonl"),
    path.join(logsDir, "lite-server.log"),
  ];
  for (const f of secretFiles) {
    if (safeChmod(f, 0o600)) filesHardened++;
  }

  for (const dir of [backupsDir, dailyDir, logsDir]) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.isFile() || ent.isSymbolicLink()) continue;
      if (/\.(db|db\.gz|jsonl|jsonl\.gz|log|json|md)$/i.test(ent.name)) {
        if (safeChmod(path.join(dir, ent.name), 0o600)) filesHardened++;
      }
    }
  }

  return { dirsHardened, filesHardened };
}

/**
 * Collect comprehensive storage, disk free space, backup freshness, and health warnings.
 */
function getStorageHealth({
  rootDir = ROOT_DIR,
  dbPath = null,
  mirrorDir = process.env.BACKUP_MIRROR_DIR || "",
} = {}) {
  const dataDir = path.join(rootDir, "data");
  const backupsDir = path.join(dataDir, "backups");
  const logsDir = path.join(rootDir, "logs");
  const dailyDir = path.join(logsDir, "daily");
  const catalogDir = path.join(rootDir, "catalog");
  const cacheDir = path.join(rootDir, ".cache");
  const chatsPath = path.join(logsDir, "chats.jsonl");
  const voicePath = path.join(logsDir, "voice.jsonl");

  const dataBytes = dirBytes(dataDir);
  const backupsBytes = dirBytes(backupsDir);
  const logsBytes = dirBytes(logsDir);
  const catalogBytes = dirBytes(catalogDir);
  const cacheBytes = dirBytes(cacheDir);
  const chatsLogBytes = (() => {
    try {
      return fs.existsSync(chatsPath) ? fs.statSync(chatsPath).size : 0;
    } catch {
      return 0;
    }
  })();
  const voiceLogBytes = (() => {
    try {
      return fs.existsSync(voicePath) ? fs.statSync(voicePath).size : 0;
    } catch {
      return 0;
    }
  })();
  const archivedLogsCount = (() => {
    let count = 0;
    for (const dir of [logsDir, dailyDir]) {
      try {
        if (fs.existsSync(dir)) {
          count += fs.readdirSync(dir).filter((f) => /\.jsonl\.gz$/i.test(f)).length;
        }
      } catch {}
    }
    return count;
  })();

  let diskFreeBytes = null;
  let diskTotalBytes = null;
  let diskFreePct = null;
  try {
    if (typeof fs.statfsSync === "function") {
      const s = fs.statfsSync(rootDir);
      diskFreeBytes = Number(s.bavail) * Number(s.bsize);
      diskTotalBytes = Number(s.blocks) * Number(s.bsize);
      if (diskTotalBytes > 0) {
        diskFreePct = Math.round((diskFreeBytes / diskTotalBytes) * 1000) / 10;
      }
    }
  } catch {}

  let backups = [];
  try {
    if (fs.existsSync(backupsDir)) {
      backups = fs
        .readdirSync(backupsDir)
        .filter((f) => /^app-.*\.db(\.gz)?$/.test(f))
        .map((f) => {
          const st = fs.statSync(path.join(backupsDir, f));
          return {
            name: f,
            bytes: st.size,
            mtimeMs: st.mtimeMs,
            mtimeIso: new Date(st.mtimeMs).toISOString(),
            compressed: f.endsWith(".gz"),
          };
        })
        .sort((a, b) => b.mtimeMs - a.mtimeMs);
    }
  } catch {}

  const latest = backups[0] || null;
  const ageHours = latest ? Math.round(((Date.now() - latest.mtimeMs) / 3600000) * 10) / 10 : null;

  const warnings = [];
  if (diskFreeBytes !== null && diskFreeBytes < LOW_DISK_THRESHOLD_BYTES) {
    warnings.push({
      code: "LOW_DISK_SPACE",
      message: `Free disk space is ${(diskFreeBytes / 1073741824).toFixed(2)} GB (< 5 GB threshold)`,
    });
  }
  if (!latest) {
    warnings.push({
      code: "NO_BACKUP",
      message: "No verified SQLite backup found in data/backups/",
    });
  } else if (ageHours > STALE_BACKUP_HOURS) {
    warnings.push({
      code: "STALE_BACKUP",
      message: `Latest backup (${latest.name}) is ${ageHours}h old (> ${STALE_BACKUP_HOURS}h)`,
    });
  }
  if (chatsLogBytes > CHATS_LOG_WARN_BYTES) {
    warnings.push({
      code: "CHATS_LOG_LARGE",
      message: `logs/chats.jsonl is ${(chatsLogBytes / 1048576).toFixed(2)} MB`,
    });
  }

  return {
    ok: warnings.length === 0,
    folders: {
      dataBytes,
      backupsBytes,
      logsBytes,
      catalogBytes,
      cacheBytes,
      chatsLogBytes,
      voiceLogBytes,
      archivedLogsCount,
    },
    disk: {
      freeBytes: diskFreeBytes,
      totalBytes: diskTotalBytes,
      freePct: diskFreePct,
    },
    backup: {
      count: backups.length,
      mirrorConfigured: Boolean(String(mirrorDir || "").trim()),
      latest: latest
        ? {
            name: latest.name,
            bytes: latest.bytes,
            mtimeIso: latest.mtimeIso,
            ageHours,
            compressed: latest.compressed,
          }
        : null,
    },
    warnings,
  };
}

module.exports = {
  dirBytes,
  hardenStoragePermissions,
  getStorageHealth,
  LOW_DISK_THRESHOLD_BYTES,
  STALE_BACKUP_HOURS,
};
