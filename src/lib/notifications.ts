import { apiFetch, apiJson } from './apiClient';

export type NotifState = 'granted' | 'denied' | 'default' | 'unsupported';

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
let cachedFcmToken: string | null = null;
let lastRegisteredFcmToken: string | null = null;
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
    const ln = await getCapLocalNotifications();
    if (ln && typeof ln.createChannel === 'function') {
      await ln.createChannel({
        id: 'fred-replies',
        name: 'HAINBUCH Fred',
        description: 'Push-Benachrichtigungen für Antworten & Berichte von Fred',
        importance: 4,
        visibility: 1,
        vibration: true,
        sound: 'default',
      });
    }
    const pn = await getCapPushNotifications();
    if (pn && typeof pn.createChannel === 'function') {
      await pn.createChannel({
        id: 'fred-replies',
        name: 'HAINBUCH Fred',
        description: 'Push-Benachrichtigungen für Antworten & Berichte von Fred',
        importance: 4,
        visibility: 1,
        vibration: true,
        sound: 'default',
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
}

async function attachCapacitorPushListeners(): Promise<void> {
  if (capPushListenersAttached || !isCapacitorNative()) return;
  const pn = await getCapPushNotifications();
  if (!pn) return;
  capPushListenersAttached = true;

  try {
    await pn.addListener('registration', (token) => {
      if (token?.value) {
        cachedFcmToken = token.value;
        void uploadFcmTokenToServer(token.value);
      }
    });

    await pn.addListener('registrationError', (err) => {
      console.warn('[push/fcm] registrationError:', err);
    });

    await pn.addListener('pushNotificationReceived', (notification) => {
      // Show a crisp local banner even when user has the app open in foreground
      const title = notification?.title || 'HAINBUCH Fred';
      const body = notification?.body || '';
      const convId = (notification?.data as any)?.conversationId || null;
      if (body) {
        void fireNativeOrWebNotification(title, body, { force: true, conversationId: convId });
      }
    });

    await pn.addListener('pushNotificationActionPerformed', (action) => {
      const data = (action?.notification?.data || {}) as Record<string, string>;
      const url = data.url || (data.conversationId ? `/?conv=${encodeURIComponent(data.conversationId)}` : '');
      if (url && typeof window !== 'undefined' && url.startsWith('/')) {
        try {
          if (window.location.pathname + window.location.search !== url) {
            window.location.href = url;
          }
        } catch {}
      }
    });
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

export function stopDesktopPushStream(): void {
  desktopSseRunning = false;
  if (desktopSseTimer !== null && typeof window !== 'undefined') {
    window.clearTimeout(desktopSseTimer);
    desktopSseTimer = null;
  }
  if (desktopSseAbort) {
    try { desktopSseAbort.abort(); } catch {}
    desktopSseAbort = null;
  }
}

export function startDesktopPushStream(): void {
  if (!isTauriDesktop() && !getDesktopBridge()) return;
  if (desktopSseRunning || !isCurrentlyAuthenticated) return;
  desktopSseRunning = true;

  let backoffMs = 3000;

  const connect = async () => {
    if (!desktopSseRunning || !isCurrentlyAuthenticated) return;
    const ac = new AbortController();
    desktopSseAbort = ac;
    try {
      const resp = await apiFetch('/api/push/stream', {
        method: 'GET',
        headers: { Accept: 'text/event-stream' },
        timeoutMs: 0,
        retryTransient: false,
        signal: ac.signal,
      });
      if (!resp.ok || !resp.body) {
        throw new Error(`HTTP ${resp.status}`);
      }
      backoffMs = 3000;
      const reader = resp.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let currentEvent = 'message';

      while (desktopSseRunning && !ac.signal.aborted) {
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
      if (desktopSseRunning && isCurrentlyAuthenticated && typeof window !== 'undefined') {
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
            channelId: 'fred-replies',
            autoCancel: true,
            extra: { conversationId: opts.conversationId || null },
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
      return granted ? 'granted' : 'denied';
    } catch {
      return 'granted';
    }
  }

  // 1. Electron Desktop (legacy)
  if (getDesktopBridge()) {
    if (isAuthenticated) startDesktopPushStream();
    if (sendTest) {
      await fireNativeOrWebNotification(testTitle, testBody, { force: true });
    }
    return 'granted';
  }

  // 2. Capacitor Native (Android FCM / iOS APNs)
  if (isCapacitorNative()) {
    const state = await registerCapacitorPush(true);
    if (state === 'granted' && sendTest) {
      // Wait briefly for FCM registration token callback on very first enable
      if (!cachedFcmToken) await new Promise((r) => setTimeout(r, 900));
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

export async function syncPushSubscriptionIfGranted(isAuthenticated: boolean): Promise<void> {
  isCurrentlyAuthenticated = Boolean(isAuthenticated);
  if (!isAuthenticated) {
    stopDesktopPushStream();
    return;
  }
  if (isTauriDesktop() || getDesktopBridge()) {
    startDesktopPushStream();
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
    await registerCapacitorPush(shouldRequest);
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
