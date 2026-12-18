import { apiJson } from './apiClient';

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

function isAppBackgrounded(): boolean {
  if (typeof document === 'undefined') return false;
  if (document.hidden) return true;
  if (typeof document.hasFocus === 'function' && !document.hasFocus()) return true;
  return false;
}

let capChannelCreated = false;
async function getCapLocalNotifications() {
  try {
    const mod = await import('@capacitor/local-notifications');
    return mod.LocalNotifications;
  } catch {
    return null;
  }
}

async function ensureCapacitorChannel(): Promise<void> {
  if (capChannelCreated || !isCapacitorNative()) return;
  try {
    const ln = await getCapLocalNotifications();
    if (!ln || typeof ln.createChannel !== 'function') return;
    await ln.createChannel({
      id: 'fred-replies',
      name: 'Fred Antworten',
      description: 'Benachrichtigungen, wenn Fred eine Antwort im Hintergrund fertigstellt',
      importance: 4,
      visibility: 1,
      vibration: true,
    });
    capChannelCreated = true;
  } catch {
    // createChannel is Android-only; safely ignored on iOS
    capChannelCreated = true;
  }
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
      if (!force) {
        const core = await import('@tauri-apps/api/core');
        void core.invoke('request_window_attention').catch(() => {});
      }
    } catch (err) {
      console.warn('[tauri-notif] failed:', err);
    }
    return;
  }

  const desktop = getDesktopBridge();

  // 1. Native Desktop (Windows / macOS / Linux via Electron)
  if (desktop) {
    if (!force && !isAppBackgrounded()) return;
    if (typeof desktop.notify === 'function') {
      desktop.notify({ title, body, force });
      return;
    }
    // Fallback for older Electron builds without preload notify()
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

export async function enableNotifications(
  isAuthenticated: boolean,
  options?: { sendTest?: boolean; lang?: string }
): Promise<NotifState> {
  const sendTest = Boolean(options?.sendTest);
  const isDe = !options?.lang || options.lang === 'de';
  const testTitle = isDe ? 'HAINBUCH Fred — Benachrichtigungen aktiv' : 'HAINBUCH Fred — Notifications active';
  const testBody = isDe
    ? 'Du wirst automatisch benachrichtigt, sobald Fred eine Antwort im Hintergrund fertigstellt.'
    : 'You will be notified automatically whenever Fred finishes an answer in the background.';

  // 0. Tauri 2 Desktop (Windows / macOS / Linux)
  if (isTauriDesktop()) {
    try {
      const notif = await import('@tauri-apps/plugin-notification');
      let granted = await notif.isPermissionGranted();
      if (!granted) {
        const res = await notif.requestPermission();
        granted = res === 'granted';
      }
      if (granted && sendTest) {
        await fireNativeOrWebNotification(testTitle, testBody, { force: true });
      }
      return granted ? 'granted' : 'denied';
    } catch {
      return 'granted';
    }
  }

  // 1. Electron Desktop (Windows / macOS / Linux)
  if (getDesktopBridge()) {
    if (sendTest) {
      await fireNativeOrWebNotification(testTitle, testBody, { force: true });
    }
    return 'granted';
  }

  // 2. Capacitor Native (Android / iOS)
  if (isCapacitorNative()) {
    try {
      const ln = await getCapLocalNotifications();
      if (!ln) return 'unsupported';
      let status = await ln.checkPermissions();
      if (status.display !== 'granted') {
        status = await ln.requestPermissions();
      }
      if (status.display === 'granted') {
        await ensureCapacitorChannel();
        if (sendTest) {
          await fireNativeOrWebNotification(testTitle, testBody, { force: true });
        }
        return 'granted';
      }
      return status.display === 'denied' ? 'denied' : 'default';
    } catch {
      return 'default';
    }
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
      await fireNativeOrWebNotification(testTitle, testBody, { force: true });
    }
  }
  return perm as NotifState;
}

export async function syncPushSubscriptionIfGranted(isAuthenticated: boolean): Promise<void> {
  if (isTauriDesktop() || getDesktopBridge() || isCapacitorNative()) return;
  if (!isAuthenticated || !isNotificationSupported()) return;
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
