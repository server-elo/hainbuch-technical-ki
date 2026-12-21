// Unified Push Notification Service:
// 1. Web Push (VAPID) for browsers & PWAs
// 2. Firebase Cloud Messaging (FCM HTTP v1, zero-dependency JWT) for native Android / iOS apps (works even when app is closed!)
// 3. Live SSE Push Stream for native Desktop Tray apps (Windows / macOS / Linux Tauri 2)
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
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
const FCM_TOKENS_PATH = path.join(DATA_DIR, "fcm_tokens.json");
const FCM_SA_PATH = process.env.FCM_SERVICE_ACCOUNT_PATH || path.join(DATA_DIR, "fcm-service-account.json");
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || "mailto:advisor@hainbuch.de";
const FCM_SCOPE = "https://www.googleapis.com/auth/firebase.messaging";

let vapidKeys = null;
let subsByUser = {}; // { [userId]: Array<{ endpoint, keys: { p256dh, auth }, updatedAt }> }
let subsMtimeMs = 0;

let fcmTokensByUser = {}; // { [userId]: Array<{ token, platform, updatedAt }> }
let fcmTokensMtimeMs = 0;

let fcmServiceAccount = null;
let fcmSaChecked = false;
let fcmAccessToken = null;
let fcmAccessTokenExpMs = 0;
let fcmTokenInFlight = null;

// Connected Desktop/Web SSE clients: Map<userId, Set<http.ServerResponse>>
const sseClientsByUser = new Map();
const MAX_SSE_PER_USER = Math.max(1, Number(process.env.MAX_SSE_PER_USER || 5));
const MAX_SSE_GLOBAL = Math.max(10, Number(process.env.MAX_SSE_GLOBAL || 250));
const ANDROID_PUSH_CHANNEL_ID = "fred-replies-v2";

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

function loadSubscriptions(force = false) {
  try {
    if (!fs.existsSync(SUBS_PATH)) return;
    const stat = fs.statSync(SUBS_PATH);
    if (!force && stat.mtimeMs === subsMtimeMs) return;
    const parsed = JSON.parse(fs.readFileSync(SUBS_PATH, "utf8"));
    if (parsed && typeof parsed === "object") {
      subsByUser = parsed;
      subsMtimeMs = stat.mtimeMs;
    }
  } catch {
    if (force) subsByUser = {};
  }
}

function persistSubscriptions() {
  ensureDataDir();
  try {
    const tmp = `${SUBS_PATH}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(subsByUser, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, SUBS_PATH);
    subsMtimeMs = fs.statSync(SUBS_PATH).mtimeMs;
  } catch (e) {
    console.warn("[push] failed to persist subscriptions:", e.message);
  }
}

function loadFcmTokens(force = false) {
  try {
    if (!fs.existsSync(FCM_TOKENS_PATH)) return;
    const stat = fs.statSync(FCM_TOKENS_PATH);
    if (!force && stat.mtimeMs === fcmTokensMtimeMs) return;
    const parsed = JSON.parse(fs.readFileSync(FCM_TOKENS_PATH, "utf8"));
    if (parsed && typeof parsed === "object") {
      fcmTokensByUser = parsed;
      fcmTokensMtimeMs = stat.mtimeMs;
    }
  } catch {
    if (force) fcmTokensByUser = {};
  }
}

function persistFcmTokens() {
  ensureDataDir();
  try {
    const tmp = `${FCM_TOKENS_PATH}.${process.pid}.${crypto.randomBytes(4).toString("hex")}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(fcmTokensByUser, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, FCM_TOKENS_PATH);
    fcmTokensMtimeMs = fs.statSync(FCM_TOKENS_PATH).mtimeMs;
  } catch (e) {
    console.warn("[push] failed to persist fcm_tokens.json:", e.message);
  }
}

function loadFcmServiceAccount() {
  if (fcmServiceAccount) return fcmServiceAccount;
  if (fcmSaChecked && !fs.existsSync(FCM_SA_PATH)) return null;
  fcmSaChecked = true;
  try {
    if (!fs.existsSync(FCM_SA_PATH)) return null;
    const parsed = JSON.parse(fs.readFileSync(FCM_SA_PATH, "utf8"));
    if (parsed && parsed.project_id && parsed.client_email && parsed.private_key) {
      fcmServiceAccount = parsed;
      return fcmServiceAccount;
    }
  } catch (e) {
    console.warn("[push] failed to read FCM service account:", e.message);
  }
  return null;
}

function b64url(input) {
  return Buffer.from(input)
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

async function getFcmAccessToken(forceRefresh = false) {
  const sa = loadFcmServiceAccount();
  if (!sa) return null;
  const now = Date.now();
  if (!forceRefresh && fcmAccessToken && now < fcmAccessTokenExpMs - 60_000) {
    return fcmAccessToken;
  }
  if (!forceRefresh && fcmTokenInFlight) {
    return fcmTokenInFlight;
  }
  const fetchPromise = (async () => {
    const iat = Math.floor(Date.now() / 1000);
    const exp = iat + 3600;
    const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
    const claim = b64url(
      JSON.stringify({
        iss: sa.client_email,
        scope: FCM_SCOPE,
        aud: sa.token_uri || "https://oauth2.googleapis.com/token",
        iat,
        exp,
      })
    );
    const unsigned = `${header}.${claim}`;
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(unsigned);
    const sig = b64url(signer.sign(sa.private_key));
    const assertion = `${unsigned}.${sig}`;

    const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
    const resp = await fetch(tokenUri, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: `grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer&assertion=${encodeURIComponent(assertion)}`,
      signal: AbortSignal.timeout(10_000),
    });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => "");
      throw new Error(`FCM OAuth token error HTTP ${resp.status}: ${txt.slice(0, 160)}`);
    }
    const data = await resp.json();
    if (!data?.access_token) throw new Error("FCM OAuth token response missing access_token");
    fcmAccessToken = data.access_token;
    fcmAccessTokenExpMs = Date.now() + Number(data.expires_in || 3600) * 1000;
    return fcmAccessToken;
  })();

  fcmTokenInFlight = fetchPromise;
  try {
    return await fetchPromise;
  } finally {
    if (fcmTokenInFlight === fetchPromise) fcmTokenInFlight = null;
  }
}

loadSubscriptions(true);
loadFcmTokens(true);
loadOrCreateVapid();
loadFcmServiceAccount();

function getPublicKey() {
  const keys = loadOrCreateVapid();
  return keys ? keys.publicKey : null;
}

function isFcmEnabled() {
  return Boolean(loadFcmServiceAccount());
}

function saveSubscription(userId, sub) {
  loadSubscriptions();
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
  loadSubscriptions();
  const uid = String(userId || "").trim();
  if (!uid || !endpoint || !Array.isArray(subsByUser[uid])) return false;
  const next = subsByUser[uid].filter((s) => s.endpoint !== endpoint);
  if (next.length === 0) delete subsByUser[uid];
  else subsByUser[uid] = next;
  persistSubscriptions();
  return true;
}

function saveDeviceToken(userId, token, platform = "android") {
  loadFcmTokens();
  const uid = String(userId || "").trim();
  const tok = String(token || "").trim();
  if (!uid || tok.length < 20 || tok.length > 4096) return false;
  const cleanPlat = ["android", "ios"].includes(String(platform).toLowerCase())
    ? String(platform).toLowerCase()
    : "android";

  // Ensure a physical device token belongs only to the latest logged-in user
  for (const existingUid of Object.keys(fcmTokensByUser)) {
    if (existingUid === uid) continue;
    const arr = fcmTokensByUser[existingUid];
    if (Array.isArray(arr) && arr.some((d) => d.token === tok)) {
      const rem = arr.filter((d) => d.token !== tok);
      if (rem.length === 0) delete fcmTokensByUser[existingUid];
      else fcmTokensByUser[existingUid] = rem;
    }
  }

  const list = Array.isArray(fcmTokensByUser[uid]) ? fcmTokensByUser[uid] : [];
  const filtered = list.filter((d) => d.token !== tok).slice(-9);
  filtered.push({ token: tok, platform: cleanPlat, updatedAt: Date.now() });
  fcmTokensByUser[uid] = filtered;
  persistFcmTokens();
  return true;
}

function removeDeviceToken(userId, token) {
  loadFcmTokens();
  const uid = String(userId || "").trim();
  const tok = String(token || "").trim();
  if (!uid || !tok || !Array.isArray(fcmTokensByUser[uid])) return false;
  const next = fcmTokensByUser[uid].filter((d) => d.token !== tok);
  if (next.length === 0) delete fcmTokensByUser[uid];
  else fcmTokensByUser[uid] = next;
  persistFcmTokens();
  return true;
}

function totalSseCount() {
  let total = 0;
  for (const set of sseClientsByUser.values()) total += set.size;
  return total;
}

function registerSseClient(userId, res) {
  const uid = String(userId || "").trim();
  if (!uid || !res) return null;
  if (totalSseCount() >= MAX_SSE_GLOBAL) return null;
  if (!sseClientsByUser.has(uid)) sseClientsByUser.set(uid, new Set());
  const set = sseClientsByUser.get(uid);
  // Evict oldest connection for this user if per-user cap reached
  while (set.size >= MAX_SSE_PER_USER) {
    const oldest = set.values().next().value;
    if (!oldest) break;
    set.delete(oldest);
    try { oldest.end(); } catch {}
  }
  set.add(res);
  return () => {
    set.delete(res);
    if (set.size === 0) sseClientsByUser.delete(uid);
  };
}

function disconnectUserSse(userId) {
  const uid = String(userId || "").trim();
  const set = sseClientsByUser.get(uid);
  if (!set) return 0;
  let closed = 0;
  for (const res of Array.from(set)) {
    set.delete(res);
    try { res.end(); } catch {}
    closed++;
  }
  sseClientsByUser.delete(uid);
  return closed;
}

function closeAllSseClients() {
  let closed = 0;
  for (const [uid, set] of Array.from(sseClientsByUser.entries())) {
    for (const res of Array.from(set)) {
      try { res.end(); } catch {}
      closed++;
    }
    sseClientsByUser.delete(uid);
  }
  return closed;
}

function removeAllUserPushChannels(userId) {
  const uid = String(userId || "").trim();
  if (!uid) return;
  loadSubscriptions();
  if (subsByUser[uid]) {
    delete subsByUser[uid];
    persistSubscriptions();
  }
  loadFcmTokens();
  if (fcmTokensByUser[uid]) {
    delete fcmTokensByUser[uid];
    persistFcmTokens();
  }
  disconnectUserSse(uid);
}

function emitSseToUser(userId, payloadObj) {
  const uid = String(userId || "").trim();
  const set = sseClientsByUser.get(uid);
  if (!set || set.size === 0) return 0;
  const frame = `event: notification\ndata: ${JSON.stringify(payloadObj)}\n\n`;
  let sent = 0;
  for (const res of Array.from(set)) {
    try {
      if (res.writableEnded || res.destroyed) {
        set.delete(res);
        continue;
      }
      res.write(frame);
      sent++;
    } catch {
      set.delete(res);
      try { res.destroy(); } catch {}
    }
  }
  if (set.size === 0) sseClientsByUser.delete(uid);
  return sent;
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

async function sendFcmToUser(uid, payloadObj) {
  loadFcmTokens();
  const snapshot = Array.isArray(fcmTokensByUser[uid]) ? [...fcmTokensByUser[uid]] : [];
  if (!snapshot.length) return 0;
  const sa = loadFcmServiceAccount();
  if (!sa) return 0;

  let accessToken = null;
  try {
    accessToken = await getFcmAccessToken();
  } catch (e) {
    console.warn("[push/fcm] auth failed:", e.message);
    return 0;
  }
  if (!accessToken) return 0;

  const endpoint = `https://fcm.googleapis.com/v1/projects/${encodeURIComponent(sa.project_id)}/messages:send`;
  let sent = 0;
  const deadTokens = new Set();

  const postOne = async (message, bearer) => fetch(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      Authorization: `Bearer ${bearer}`,
    },
    body: JSON.stringify({ message }),
    signal: AbortSignal.timeout(10_000),
  });

  await Promise.allSettled(
    snapshot.map(async (entry) => {
      try {
        const message = {
          token: entry.token,
          notification: {
            title: payloadObj.title,
            body: payloadObj.body,
          },
          data: {
            title: String(payloadObj.title || ""),
            body: String(payloadObj.body || ""),
            conversationId: String(payloadObj.conversationId || ""),
            requestId: String(payloadObj.requestId || ""),
            url: String(payloadObj.url || "/"),
          },
          android: {
            priority: "HIGH",
            ttl: "3600s",
            notification: {
              channel_id: ANDROID_PUSH_CHANNEL_ID,
              color: "#D40511",
              default_sound: true,
              default_vibrate_timings: true,
              notification_priority: "PRIORITY_HIGH",
            },
          },
          apns: {
            headers: { "apns-priority": "10" },
            payload: {
              aps: {
                sound: "default",
                badge: 1,
              },
            },
          },
        };
        let resp = await postOne(message, accessToken);
        if (resp.status === 401) {
          fcmAccessToken = null;
          fcmAccessTokenExpMs = 0;
          const refreshed = await getFcmAccessToken(true).catch(() => null);
          if (refreshed) {
            accessToken = refreshed;
            resp = await postOne(message, refreshed);
          }
        }
        if (resp.ok) {
          sent++;
        } else {
          const txt = await resp.text().catch(() => "");
          const isDeadToken =
            resp.status === 404 ||
            /\bUNREGISTERED\b/i.test(txt) ||
            (/\bINVALID_ARGUMENT\b/i.test(txt) && /registration token|not a valid FCM/i.test(txt));
          if (isDeadToken) {
            deadTokens.add(entry.token);
          } else {
            console.warn("[push/fcm] send failed:", resp.status, txt.slice(0, 160));
          }
        }
      } catch (err) {
        console.warn("[push/fcm] network error:", err?.message || err);
      }
    })
  );

  if (deadTokens.size > 0) {
    // Reload latest state after async sends so concurrently registered devices aren't overwritten
    loadFcmTokens(true);
    const current = Array.isArray(fcmTokensByUser[uid]) ? fcmTokensByUser[uid] : [];
    const next = current.filter((d) => !deadTokens.has(d.token));
    if (next.length === 0) delete fcmTokensByUser[uid];
    else fcmTokensByUser[uid] = next;
    persistFcmTokens();
  }
  return sent;
}

async function notifyUser(userId, { title, body, conversationId, requestId, url } = {}) {
  const uid = String(userId || "").trim();
  if (!uid) return 0;

  const payloadObj = {
    title: title || "HAINBUCH Fred",
    body: stripMarkdownForNotification(body) || "Deine Antwort ist fertig.",
    conversationId: conversationId || null,
    requestId: requestId || null,
    url: url || (conversationId ? `/?conv=${encodeURIComponent(conversationId)}` : "/"),
    ts: Date.now(),
  };

  let sent = 0;

  // 1. Live Desktop / Tray SSE clients (instant, zero latency)
  sent += emitSseToUser(uid, payloadObj);

  // 2. Native Android / iOS FCM Push (wakes closed app & shows on lockscreen)
  try {
    sent += await sendFcmToUser(uid, payloadObj);
  } catch (e) {
    console.warn("[push/fcm] notifyUser error:", e?.message || e);
  }

  // 3. Web Push (VAPID) for browsers & PWAs
  loadSubscriptions();
  if (webpush && loadOrCreateVapid()) {
    const list = Array.isArray(subsByUser[uid]) ? subsByUser[uid] : [];
    if (list.length) {
      const payload = JSON.stringify(payloadObj);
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
        loadSubscriptions(true);
        const current = Array.isArray(subsByUser[uid]) ? subsByUser[uid] : [];
        const next = current.filter((s) => !expiredEndpoints.has(s.endpoint));
        if (next.length === 0) delete subsByUser[uid];
        else subsByUser[uid] = next;
        persistSubscriptions();
      }
    }
  }

  return sent;
}

function getUserChannelStats(userId) {
  loadSubscriptions();
  loadFcmTokens();
  const uid = String(userId || "").trim();
  return {
    webPush: Array.isArray(subsByUser[uid]) ? subsByUser[uid].length : 0,
    fcmDevices: Array.isArray(fcmTokensByUser[uid]) ? fcmTokensByUser[uid].length : 0,
    desktopSse: sseClientsByUser.get(uid)?.size || 0,
    fcmEnabled: isFcmEnabled(),
  };
}

function getGlobalChannelStats() {
  loadSubscriptions();
  loadFcmTokens();
  const webUsers = Object.keys(subsByUser);
  const fcmUsers = Object.keys(fcmTokensByUser);
  const sseUsers = Array.from(sseClientsByUser.keys());
  const allUsers = new Set([...webUsers, ...fcmUsers, ...sseUsers]);
  const webPush = webUsers.reduce((acc, u) => acc + (Array.isArray(subsByUser[u]) ? subsByUser[u].length : 0), 0);
  const fcmDevices = fcmUsers.reduce((acc, u) => acc + (Array.isArray(fcmTokensByUser[u]) ? fcmTokensByUser[u].length : 0), 0);
  const desktopSse = totalSseCount();
  return {
    users: allUsers.size,
    devices: webPush + fcmDevices + desktopSse,
    webPush,
    fcmDevices,
    desktopSse,
  };
}

module.exports = {
  getPublicKey,
  isFcmEnabled,
  saveSubscription,
  removeSubscription,
  saveDeviceToken,
  removeDeviceToken,
  registerSseClient,
  disconnectUserSse,
  closeAllSseClients,
  removeAllUserPushChannels,
  emitSseToUser,
  getUserChannelStats,
  getGlobalChannelStats,
  notifyUser,
};
