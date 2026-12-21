import { apiFetch, apiHeaders, apiJson } from './apiClient';

export type NotifState = 'granted' | 'denied' | 'default' | 'unsupported';
export const ANDROID_PUSH_CHANNEL_ID = 'fred-replies-v2';

function notifyPermissionChanged(state: NotifState) {
  if (typeof window === 'undefined') return;
  try {
    window.dispatchEvent(new CustomEvent('hb-notif-permission-changed', { detail: state }));
  } catch {}
}

function dispatchNotificationNavigation(url?: string | null, conversationId?: string | null) {
  if (typeof window === 'undefined') return;
  const cleanUrl = (url && url.startsWith('/'))
    ? url
    : (conversationId ? `/?conv=${encodeURIComponent(conversationId)}` : '/');
  try {
    window.dispatchEvent(
      new CustomEvent('hb-open-notification-url', {
        detail: { url: cleanUrl, conversationId: conversationId || null },
      })
    );
  } catch {}
}

interface DesktopBridge {
  isDesktop?: boolean;
  platform?: string;
  notify?: (payload: { title: string; body: string; force?: boolean }) => void;
}

function getDesktopBridge(): DesktopBridge | null {
  if (typeof window === 'undefined') return null;
  const b = (window as any).hainbuchDesktop as DesktopBridge | undefined;
  return b && b.isDesktop ? b : null;
}

export function isTauriDesktop(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as any).__TAURI_INTERNALS__);
}

function isCapacitorNative(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return Boolean((window as any).Capacitor?.isNativePlatform?.());
  } catch {
    return false;
  }
}

function getCapacitorPlatform(): 'android' | 'ios' {
  try {
    const p = String((window as any).Capacitor?.getPlatform?.() || 'android').toLowerCase();
    return p === 'ios' ? 'ios' : 'android';
  } catch {
    return 'android';
  }
}

function isAppBackgrounded(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.hidden) return true;
  if (typeof document.hasFocus === 'function' && !document.hasFocus()) return true;
  return false;
}

let capChannelCreated = false;
let capPushListenersAttached = false;
let swMessageListenerAttached = false;
let cachedFcmToken: string | null = null;
let lastRegisteredFcmToken: string | null = null;
let fcmUploadInFlight: Promise<boolean> | null = null;
let fcmTokenWaiters: Array<() => void> = [];
let isCurrentlyAuthenticated = false;

async function getCapLocalNotifications() {
  try {
    const mod = await import('@capacitor/local-notifications');
    return mod.LocalNotifications;
  } catch {
    return null;
  }
}

async function getCapPushNotifications() {
  try {
    const mod = await import('@capacitor/push-notifications');
    return mod.PushNotifications;
  } catch {
    return null;
  }
}

async function ensureCapacitorChannel(): Promise<void> {
  if (capChannelCreated || !isCapacitorNative()) return;
  try {
    // Omit `sound` so Android uses the system default notification sound (passing 'default' resolves to missing res/raw/default!)
    const ln = await getCapLocalNotifications();
    if (ln && typeof ln.createChannel === 'function') {
      await ln.createChannel({
        id: ANDROID_PUSH_CHANNEL_ID,
        name: 'HAINBUCH Fred',
        description: 'Push-Benachrichtigungen für Antworten & Berichte von Fred',
        importance: 4,
        visibility: 1,
        vibration: true,
      });
    }
    const pn = await getCapPushNotifications();
    if (pn && typeof pn.createChannel === 'function') {
      await pn.createChannel({
        id: ANDROID_PUSH_CHANNEL_ID,
        name: 'HAINBUCH Fred',
        description: 'Push-Benachrichtigungen für Antworten & Berichte von Fred',
        importance: 4,
        visibility: 1,
        vibration: true,
      });
    }
    capChannelCreated = true;
  } catch {
    capChannelCreated = true;
  }
}

async function uploadFcmTokenToServer(token: string): Promise<boolean> {
  const clean = String(token || '').trim();
  if (!clean || !isCurrentlyAuthenticated) return false;
  const p = (async () => {
    try {
      await apiJson('/api/push/register-device', {
        method: 'POST',
        body: JSON.stringify({ token: clean, platform: getCapacitorPlatform() }),
        timeoutMs: 8000,
        retryTransient: true,
      });
      lastRegisteredFcmToken = clean;
      return true;
    } catch (err) {
      console.warn('[push/fcm] register-device failed:', err);
      return false;
    }
  })();
  fcmUploadInFlight = p;
  try {
    return await p;
  } finally {
    if (fcmUploadInFlight === p) fcmUploadInFlight = null;
    const waiters = fcmTokenWaiters.splice(0);
    for (const w of waiters) {
      try { w(); } catch {}
    }
  }
}

function attachSwNotificationBridge(): void {
  if (swMessageListenerAttached || typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
  swMessageListenerAttached = true;
  navigator.serviceWorker.addEventListener('message', (event) => {
    const data = event.data as { type?: string; url?: string; conversationId?: string | null } | null;
    if (data && data.type === 'OPEN_NOTIFICATION_URL') {
      dispatchNotificationNavigation(data.url, data.conversationId);
    }
  });
}

async function attachCapacitorPushListeners(): Promise<void> {
  if (capPushListenersAttached || !isCapacitorNative()) return;
  capPushListenersAttached = true;

  try {
    const pn = await getCapPushNotifications();
    if (pn) {
      await pn.addListener('registration', (token) => {
        if (token?.value) {
          cachedFcmToken = token.value;
          void uploadFcmTokenToServer(token.value);
        }
      });

      await pn.addListener('registrationError', (err) => {
        console.warn('[push/fcm] registrationError:', err);
      });

      // Foreground presentation is handled natively by Capacitor PushNotifications.presentationOptions
      // (['badge', 'sound', 'banner', 'list']) on both Android & iOS — never double-post via LocalNotifications.
      await pn.addListener('pushNotificationReceived', () => {});

      await pn.addListener('pushNotificationActionPerformed', (action) => {
        const data = (action?.notification?.data || {}) as Record<string, string>;
        dispatchNotificationNavigation(data.url || null, data.conversationId || null);
      });
    }

    const ln = await getCapLocalNotifications();
    if (ln) {
      await ln.addListener('localNotificationActionPerformed', (action) => {
        const extra = (action?.notification?.extra || {}) as Record<string, string>;
        dispatchNotificationNavigation(extra.url || null, extra.conversationId || null);
      });
    }
  } catch (err) {
    console.warn('[push/fcm] listener setup error:', err);
  }
}

async function registerCapacitorPush(requestPermission: boolean): Promise<NotifState> {
  if (!isCapacitorNative()) return 'unsupported';
  await ensureCapacitorChannel();
  await attachCapacitorPushListeners();

  const pn = await getCapPushNotifications();
  const ln = await getCapLocalNotifications();

  try {
    if (pn) {
      let perm = await pn.checkPermissions();
      if (perm.receive !== 'granted' && requestPermission) {
        perm = await pn.requestPermissions();
      }
      if (perm.receive === 'granted') {
        // Also ensure local notification permission is granted for foreground banners
        if (ln) {
          const lperm = await ln.checkPermissions().catch(() => null);
          if (lperm && lperm.display !== 'granted' && requestPermission) {
            await ln.requestPermissions().catch(() => {});
          }
        }
        await pn.register();
        if (cachedFcmToken && cachedFcmToken !== lastRegisteredFcmToken) {
          await uploadFcmTokenToServer(cachedFcmToken);
        } else if (cachedFcmToken) {
          void uploadFcmTokenToServer(cachedFcmToken);
        }
        return 'granted';
      }
      return perm.receive === 'denied' ? 'denied' : 'default';
    }
  } catch (err) {
    console.warn('[push/fcm] register failed, falling back to local notifications:', err);
  }

  // Fallback to LocalNotifications only if PushNotifications unavailable
  if (!ln) return 'unsupported';
  try {
    let status = await ln.checkPermissions();
    if (status.display !== 'granted' && requestPermission) {
      status = await ln.requestPermissions();
    }
    if (status.display === 'granted') return 'granted';
    return status.display === 'denied' ? 'denied' : 'default';
  } catch {
    return 'default';
  }
}

// --- Desktop Native (Tauri 2) Live SSE Push Stream ---
let desktopSseAbort: AbortController | null = null;
let desktopSseTimer: number | null = null;
let desktopSseRunning = false;
let desktopSseGen = 0;

export function stopDesktopPushStream(): void {
  desktopSseRunning = false;
  desktopSseGen += 1;
  if (desktopSseTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(desktopSseTimer);
    desktopSseTimer = null;
  }
  if (desktopSseAbort) {
    try { desktopSseAbort.abort(); } catch {}
    desktopSseAbort = null;
  }
}

export function startDesktopPushStream(forceRestart = false): void {
  if (!isTauriDesktop() && !getDesktopBridge()) return;
  if (!isCurrentlyAuthenticated) return;
  if (desktopSseRunning && !forceRestart) return;
  stopDesktopPushStream();
  desktopSseRunning = true;
  const gen = ++desktopSseGen;

  let backoffMs = 3000;

  const connect = async () => {
    if (!desktopSseRunning || !isCurrentlyAuthenticated || gen !== desktopSseGen) return;
    const ac = new AbortController();
    desktopSseAbort = ac;
    let authRejected = false;
    try {
      // Attach x-app-key + Authorization: Bearer <token> via apiHeaders() on every connect
      const headers = apiHeaders({ Accept: 'text/event-stream' });
      delete headers['Content-Type'];
      const resp = await apiFetch('/api/push/stream', {
        method: 'GET',
        headers,
        timeoutMs: 0,
        retryTransient: false,
        signal: ac.signal,
      });
      if (resp.status === 401 || resp.status === 403) {
        authRejected = true;
        return;
      }
      if (!resp.ok || !resp.body) {
        throw new Error(`HTTP ${resp.status}`);
      }
      backoffMs = 3000;
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let currentEvent = 'message';

      while (desktopSseRunning && gen === desktopSseGen && !ac.signal.aborted) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx: number;
        while ((idx = buf.indexOf('\n')) !== -1) {
          const line = buf.slice(0, idx).replace(/\r$/, '');
          buf = buf.slice(idx + 1);
          if (!line) {
            currentEvent = 'message';
            continue;
          }
          if (line.startsWith(':')) continue;
          if (line.startsWith('event:')) {
            currentEvent = line.slice(6).trim();
          } else if (line.startsWith('data:') && currentEvent === 'notification') {
            try {
              const payload = JSON.parse(line.slice(5).trim());
              if (payload?.title || payload?.body) {
                await fireNativeOrWebNotification(
                  payload.title || 'HAINBUCH Fred',
                  payload.body || '',
                  { force: true, conversationId: payload.conversationId || null }
                );
              }
            } catch {}
          }
        }
      }
    } catch {
      // Transient drop / sleep / reconnect
    } finally {
      if (desktopSseAbort === ac) desktopSseAbort = null;
      if (authRejected) {
        if (gen === desktopSseGen) desktopSseRunning = false;
        return;
      }
      if (
        desktopSseRunning &&
        isCurrentlyAuthenticated &&
        gen === desktopSseGen &&
        !ac.signal.aborted &&
        typeof window !== 'undefined'
      ) {
        if (desktopSseTimer !== null) window.clearTimeout(desktopSseTimer);
        desktopSseTimer = window.setTimeout(() => {
          desktopSseTimer = null;
          void connect();
        }, backoffMs);
        backoffMs = Math.min(30_000, Math.round(backoffMs * 1.6));
      }
    }
  };

  void connect();
}

export function isNotificationSupported(): boolean {
  if (typeof window === 'undefined') return false;
  if (isTauriDesktop()) return true;
  if (getDesktopBridge()) return true;
  if (isCapacitorNative()) return true;
  return 'Notification' in window;
}

export function getNotificationPermission(): NotifState {
  if (typeof window === 'undefined') return 'unsupported';
  if (isTauriDesktop()) return 'granted';
  if (getDesktopBridge()) return 'granted';
  if (isCapacitorNative()) return 'default';
  if (!('Notification' in window)) return 'unsupported';
  return Notification.permission as NotifState;
}

export async function getNotificationPermissionAsync(): Promise<NotifState> {
  if (typeof window === 'undefined') return 'unsupported';
  if (isTauriDesktop()) {
    try {
      const mod = await import('@tauri-apps/plugin-notification');
      const ok = await mod.isPermissionGranted();
      return ok ? 'granted' : 'default';
    } catch {
      return 'granted';
    }
  }
  if (getDesktopBridge()) return 'granted';
  if (isCapacitorNative()) {
    try {
      const pn = await getCapPushNotifications();
      if (pn) {
        const st = await pn.checkPermissions();
        if (st.receive === 'granted') return 'granted';
        if (st.receive === 'denied') return 'denied';
        return 'default';
      }
      const ln = await getCapLocalNotifications();
      if (!ln) return 'unsupported';
      const status = await ln.checkPermissions();
      if (status.display === 'granted') return 'granted';
      if (status.display === 'denied') return 'denied';
      return 'default';
    } catch {
      return 'default';
    }
  }
  return getNotificationPermission();
}

function urlBase64ToUint8Array(base64String: string): Uint8Array {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

async function subscribeWebPushIfPossible(): Promise<boolean> {
  if (typeof navigator === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window)) {
    return false;
  }
  try {
    const reg = await navigator.serviceWorker.ready;
    if (!reg || !reg.pushManager) return false;

    const { publicKey } = await apiJson<{ publicKey: string | null }>('/api/push/vapid-public-key', {
      timeoutMs: 8000,
      retryTransient: true,
    });
    if (!publicKey) return false;

    let sub = await reg.pushManager.getSubscription();
    if (!sub) {
      sub = await reg.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlBase64ToUint8Array(publicKey) as unknown as BufferSource,
      });
    }
    if (!sub) return false;

    await apiJson('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({ subscription: sub.toJSON() }),
      timeoutMs: 8000,
      retryTransient: false,
    });
    return true;
  } catch (err) {
    console.warn('[push] subscribe skipped:', err);
    return false;
  }
}

async function fireNativeOrWebNotification(
  title: string,
  body: string,
  opts: { force?: boolean; conversationId?: string | null } = {}
): Promise<void> {
  const force = Boolean(opts.force);

  // 0. Native Tauri 2 Desktop (Windows / macOS / Linux)
  if (isTauriDesktop()) {
    if (!force && !isAppBackgrounded()) return;
    try {
      const notif = await import('@tauri-apps/plugin-notification');
      let granted = await notif.isPermissionGranted();
      if (!granted) {
        const res = await notif.requestPermission();
        granted = res === 'granted';
      }
      if (granted) {
        notif.sendNotification({ title, body });
      }
      const core = await import('@tauri-apps/api/core');
      void core.invoke('request_window_attention').catch(() => {});
    } catch (err) {
      console.warn('[tauri-notif] failed:', err);
    }
    return;
  }

  const desktop = getDesktopBridge();

  // 1. Native Desktop (Electron legacy bridge)
  if (desktop) {
    if (!force && !isAppBackgrounded()) return;
    if (typeof desktop.notify === 'function') {
      desktop.notify({ title, body, force });
      return;
    }
    if ('Notification' in window) {
      try {
        const n = new Notification(title, { body, icon: '/icon-192.png', tag: 'fred-reply' });
        n.onclick = () => {
          try { window.focus(); } catch {}
          n.close();
        };
      } catch {}
    }
    return;
  }

  // 2. Native Mobile (Android APK & iOS via Capacitor LocalNotifications)
  if (isCapacitorNative()) {
    if (!force && !isAppBackgrounded()) return;
    try {
      const ln = await getCapLocalNotifications();
      if (!ln) return;
      const perm = await ln.checkPermissions();
      if (perm.display !== 'granted') return;
      await ensureCapacitorChannel();
      const id = (Math.floor(Date.now() % 2147480000)) || 1;
      await ln.schedule({
        notifications: [
          {
            id,
            title,
            body,
            channelId: ANDROID_PUSH_CHANNEL_ID,
            autoCancel: true,
            extra: {
              conversationId: opts.conversationId || null,
              url: opts.conversationId ? `/?conv=${encodeURIComponent(opts.conversationId)}` : '/',
            },
          },
        ],
      });
    } catch (err) {
      console.warn('[cap-notif] schedule failed:', err);
    }
    return;
  }

  // 3. Web / PWA
  if (!('Notification' in window) || Notification.permission !== 'granted') return;
  if (!force && !isAppBackgrounded()) return;

  const options: NotificationOptions = {
    body,
    icon: '/icon-192.png',
    badge: '/icon-192.png',
    tag: force ? 'fred-test' : 'fred-reply',
    data: {
      url: opts.conversationId ? `/?conv=${encodeURIComponent(opts.conversationId)}` : '/',
      conversationId: opts.conversationId || null,
    },
  };

  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg && 'showNotification' in reg) {
        await reg.showNotification(title, options);
        return;
      }
    }
  } catch { /* fallback to window Notification */ }

  try {
    const n = new Notification(title, options);
    n.onclick = () => {
      try { window.focus(); } catch {}
      n.close();
    };
  } catch { /* ignore */ }
}

async function triggerServerTestPush(lang?: string): Promise<boolean> {
  if (!isCurrentlyAuthenticated) return false;
  try {
    const res = await apiJson<{ ok: boolean; sent: number }>('/api/push/test', {
      method: 'POST',
      body: JSON.stringify({ lang: lang || 'de' }),
      timeoutMs: 8000,
      retryTransient: false,
    });
    return Boolean(res?.ok && res.sent > 0);
  } catch {
    return false;
  }
}

export async function enableNotifications(
  isAuthenticated: boolean,
  options?: { sendTest?: boolean; lang?: string }
): Promise<NotifState> {
  isCurrentlyAuthenticated = Boolean(isAuthenticated);
  const sendTest = Boolean(options?.sendTest);
  const isDe = !options?.lang || options.lang === 'de';
  const testTitle = isDe ? 'HAINBUCH Fred — Push aktiv' : 'HAINBUCH Fred — Push active';
  const testBody = isDe
    ? 'Echte Benachrichtigungen sind aktiv — du wirst auch im Hintergrund automatisch informiert.'
    : 'Real notifications are active — you will be notified automatically even in the background.';

  // 0. Tauri 2 Desktop (Windows / macOS / Linux)
  if (isTauriDesktop()) {
    try {
      const notif = await import('@tauri-apps/plugin-notification');
      let granted = await notif.isPermissionGranted();
      if (!granted) {
        const res = await notif.requestPermission();
        granted = res === 'granted';
      }
      if (granted) {
        if (isAuthenticated) startDesktopPushStream();
        if (sendTest) {
          // Give SSE 400ms to attach on first click, then test real server round-trip
          await new Promise((r) => setTimeout(r, 400));
          const serverSent = await triggerServerTestPush(options?.lang);
          if (!serverSent) {
            await fireNativeOrWebNotification(testTitle, testBody, { force: true });
          }
        }
      }
      const st: NotifState = granted ? 'granted' : 'denied';
      notifyPermissionChanged(st);
      return st;
    } catch {
      notifyPermissionChanged('granted');
      return 'granted';
    }
  }

  // 1. Electron Desktop (legacy)
  if (getDesktopBridge()) {
    if (isAuthenticated) startDesktopPushStream();
    if (sendTest) {
      await fireNativeOrWebNotification(testTitle, testBody, { force: true });
    }
    notifyPermissionChanged('granted');
    return 'granted';
  }

  // 2. Capacitor Native (Android FCM / iOS APNs)
  if (isCapacitorNative()) {
    const state = await registerCapacitorPush(true);
    notifyPermissionChanged(state);
    if (state === 'granted' && sendTest) {
      // Await in-flight FCM registration + token upload (up to 3s) before triggering server test push
      if (fcmUploadInFlight) {
        await Promise.race([fcmUploadInFlight, new Promise((r) => setTimeout(r, 3000))]);
      } else if (!lastRegisteredFcmToken) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2500);
          fcmTokenWaiters.push(() => { clearTimeout(timer); resolve(); });
        });
      }
      const serverSent = await triggerServerTestPush(options?.lang);
      if (!serverSent) {
        await fireNativeOrWebNotification(testTitle, testBody, { force: true });
      }
    }
    return state;
  }

  // 3. Web / PWA
  if (!isNotificationSupported()) return 'unsupported';
  let perm: NotificationPermission = Notification.permission;
  if (perm === 'default') {
    try {
      perm = await Notification.requestPermission();
    } catch {
      return getNotificationPermission();
    }
  }
  notifyPermissionChanged(perm as NotifState);
  if (perm === 'granted') {
    if (isAuthenticated) {
      await subscribeWebPushIfPossible();
    }
    if (sendTest) {
      const serverSent = await triggerServerTestPush(options?.lang);
      if (!serverSent) {
        await fireNativeOrWebNotification(testTitle, testBody, { force: true });
      }
    }
  }
  return perm as NotifState;
}

/**
 * Unregister Web Push / Capacitor FCM device tokens from the server while Bearer token is still valid,
 * and stop Desktop SSE push streams (called before logoutSession() / clearProfile()).
 */
export async function unregisterPushOnLogout(): Promise<void> {
  stopDesktopPushStream();
  try {
    if (isCapacitorNative() && cachedFcmToken) {
      await apiJson('/api/push/unregister-device', {
        method: 'POST',
        body: JSON.stringify({ token: cachedFcmToken }),
        timeoutMs: 4000,
        retryTransient: false,
      }).catch(() => {});
      lastRegisteredFcmToken = null;
    } else if (typeof navigator !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window) {
      const reg = await navigator.serviceWorker.getRegistration();
      const sub = reg?.pushManager ? await reg.pushManager.getSubscription() : null;
      if (sub?.endpoint) {
        await apiJson('/api/push/unsubscribe', {
          method: 'POST',
          body: JSON.stringify({ endpoint: sub.endpoint }),
          timeoutMs: 4000,
          retryTransient: false,
        }).catch(() => {});
      }
    }
  } catch {
    // Best-effort cleanup on logout
  } finally {
    isCurrentlyAuthenticated = false;
  }
}

export async function syncPushSubscriptionIfGranted(isAuthenticated: boolean): Promise<void> {
  attachSwNotificationBridge();
  if (isCapacitorNative()) {
    void attachCapacitorPushListeners();
  }
  isCurrentlyAuthenticated = Boolean(isAuthenticated);
  if (!isAuthenticated) {
    stopDesktopPushStream();
    return;
  }
  if (isTauriDesktop() || getDesktopBridge()) {
    // Force restart so token rotation / account switch always re-authenticates SSE
    startDesktopPushStream(true);
    return;
  }
  if (isCapacitorNative()) {
    let shouldRequest = false;
    try {
      if (window.localStorage.getItem('hb_cap_push_prompted_v1') !== '1') {
        window.localStorage.setItem('hb_cap_push_prompted_v1', '1');
        shouldRequest = true;
      }
    } catch {}
    const st = await registerCapacitorPush(shouldRequest);
    notifyPermissionChanged(st);
    return;
  }
  if (!isNotificationSupported()) return;
  if (Notification.permission !== 'granted') return;
  await subscribeWebPushIfPossible();
}

function stripMarkdownPreview(text: string): string {
  return String(text || '')
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/[#*_`>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 160);
}

export async function showLocalReplyNotification(
  title: string,
  replyText: string,
  conversationId?: string | null
): Promise<void> {
  if (!isNotificationSupported()) return;
  const body = stripMarkdownPreview(replyText) || 'Deine Antwort ist fertig.';
  await fireNativeOrWebNotification(title, body, { force: false, conversationId });
}
