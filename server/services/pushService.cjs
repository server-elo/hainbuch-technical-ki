// Web Push (VAPID) notification service so Fred can notify users even when the
// browser / PWA / mobile app is backgrounded or closed.
const fs = require("fs");
const path = require("path");
const { ROOT_DIR } = require("../config.cjs");

let webpush = null;
try {
  webpush = require("web-push");
} catch {
  console.warn("[push] web-push not installed; background Web Push disabled.");
}

const DATA_DIR = path.join(ROOT_DIR, "data");
const VAPID_PATH = path.join(DATA_DIR, "vapid.json");
const SUBS_PATH = path.join(DATA_DIR, "push_subscriptions.json");
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || "mailto:advisor@hainbuch.de";

let vapidKeys = null;
let subsByUser = {}; // { [userId]: Array<{ endpoint, keys: { p256dh, auth }, updatedAt }> }

function ensureDataDir() {
  try {
    if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  } catch {}
}

function loadOrCreateVapid() {
  if (!webpush) return null;
  if (vapidKeys) return vapidKeys;
  ensureDataDir();
  try {
    if (fs.existsSync(VAPID_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(VAPID_PATH, "utf8"));
      if (parsed && parsed.publicKey && parsed.privateKey) {
        vapidKeys = parsed;
      }
    }
  } catch (e) {
    console.warn("[push] failed to read vapid.json:", e.message);
  }
  if (!vapidKeys) {
    vapidKeys = webpush.generateVAPIDKeys();
    try {
      fs.writeFileSync(VAPID_PATH, JSON.stringify(vapidKeys, null, 2), { mode: 0o600 });
    } catch (e) {
      console.warn("[push] failed to persist vapid.json:", e.message);
    }
  }
  try {
    webpush.setVapidDetails(VAPID_SUBJECT, vapidKeys.publicKey, vapidKeys.privateKey);
  } catch (e) {
    console.warn("[push] setVapidDetails error:", e.message);
    return null;
  }
  return vapidKeys;
}

function loadSubscriptions() {
  try {
    if (fs.existsSync(SUBS_PATH)) {
      const parsed = JSON.parse(fs.readFileSync(SUBS_PATH, "utf8"));
      if (parsed && typeof parsed === "object") subsByUser = parsed;
    }
  } catch {
    subsByUser = {};
  }
}

function persistSubscriptions() {
  ensureDataDir();
  try {
    const tmp = `${SUBS_PATH}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(subsByUser, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, SUBS_PATH);
  } catch (e) {
    console.warn("[push] failed to persist subscriptions:", e.message);
  }
}

loadSubscriptions();
loadOrCreateVapid();

function getPublicKey() {
  const keys = loadOrCreateVapid();
  return keys ? keys.publicKey : null;
}

function saveSubscription(userId, sub) {
  const uid = String(userId || "").trim();
  if (!uid || !sub || typeof sub.endpoint !== "string" || !sub.keys?.p256dh || !sub.keys?.auth) {
    return false;
  }
  const clean = {
    endpoint: sub.endpoint.slice(0, 2000),
    keys: {
      p256dh: String(sub.keys.p256dh).slice(0, 500),
      auth: String(sub.keys.auth).slice(0, 500),
    },
    updatedAt: Date.now(),
  };
  const list = Array.isArray(subsByUser[uid]) ? subsByUser[uid] : [];
  const filtered = list.filter((s) => s.endpoint !== clean.endpoint).slice(-9);
  filtered.push(clean);
  subsByUser[uid] = filtered;
  persistSubscriptions();
  return true;
}

function removeSubscription(userId, endpoint) {
  const uid = String(userId || "").trim();
  if (!uid || !endpoint || !Array.isArray(subsByUser[uid])) return false;
  const next = subsByUser[uid].filter((s) => s.endpoint !== endpoint);
  if (next.length === 0) delete subsByUser[uid];
  else subsByUser[uid] = next;
  persistSubscriptions();
  return true;
}

function stripMarkdownForNotification(text) {
  return String(text || "")
    .replace(/!\[[^\]]*\]\([^)]+\)/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/[#*_`>|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

async function notifyUser(userId, { title, body, conversationId, requestId, url } = {}) {
  const uid = String(userId || "").trim();
  if (!uid || !webpush || !loadOrCreateVapid()) return 0;
  const list = Array.isArray(subsByUser[uid]) ? subsByUser[uid] : [];
  if (!list.length) return 0;

  const payload = JSON.stringify({
    title: title || "HAINBUCH Fred",
    body: stripMarkdownForNotification(body) || "Deine Antwort ist fertig.",
    conversationId: conversationId || null,
    requestId: requestId || null,
    url: url || (conversationId ? `/?conv=${encodeURIComponent(conversationId)}` : "/"),
  });

  let sent = 0;
  const expiredEndpoints = new Set();
  await Promise.allSettled(
    list.map(async (sub) => {
      try {
        await webpush.sendNotification(sub, payload, { TTL: 300, urgency: "high" });
        sent++;
      } catch (err) {
        const status = Number(err?.statusCode || 0);
        if (status === 404 || status === 410) {
          expiredEndpoints.add(sub.endpoint);
        } else {
          console.warn("[push] send failed:", status || err?.message);
        }
      }
    })
  );

  if (expiredEndpoints.size > 0) {
    subsByUser[uid] = list.filter((s) => !expiredEndpoints.has(s.endpoint));
    if (subsByUser[uid].length === 0) delete subsByUser[uid];
    persistSubscriptions();
  }
  return sent;
}

module.exports = {
  getPublicKey,
  saveSubscription,
  removeSubscription,
  notifyUser,
};
