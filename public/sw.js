// Network-first Service Worker for HAINBUCH Technical Advisor PWA + Background Web Push Notifications.
// Never caches /api/* or /runtime-config.json so live updates & backend routing are always fresh.
const SW_VERSION = 'fred-pwa-v3';

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SW_VERSION)
      .then((cache) => cache.add('/index.html').catch(() => {}))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== SW_VERSION).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname === '/runtime-config.json') return;

  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((resp) => {
          if (resp && resp.ok) {
            const copy = resp.clone();
            caches.open(SW_VERSION).then((c) => c.put('/index.html', copy)).catch(() => {});
          }
          return resp;
        })
        .catch(async () => {
          const cached = await caches.match('/index.html');
          if (cached) return cached;
          return new Response(
            '<!doctype html><html lang="de"><meta charset="utf-8"><title>HAINBUCH Fred (Offline)</title><body style="font-family:sans-serif;padding:2rem;text-align:center"><h2>Offline</h2><p>Keine Internetverbindung — bitte Verbindung prüfen und neu laden.</p></body></html>',
            { status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
          );
        })
    );
  }
});

// Background Web Push notification when Fred finishes an answer while app is closed/backgrounded
self.addEventListener('push', (event) => {
  let payload = {
    title: 'HAINBUCH Fred — Antwort fertig',
    body: 'Deine Antwort im HAINBUCH Technical Advisor ist bereit.',
    url: '/',
    conversationId: null,
    requestId: null,
  };
  try {
    if (event.data) {
      const parsed = event.data.json();
      if (parsed && typeof parsed === 'object') {
        payload = { ...payload, ...parsed };
      }
    }
  } catch {
    try {
      const txt = event.data && event.data.text();
      if (txt) payload.body = txt;
    } catch {}
  }

  const tag = payload.requestId || payload.conversationId || `fred-${Date.now()}`;

  event.waitUntil(
    self.registration.showNotification(payload.title, {
      body: payload.body,
      icon: '/icon-192.png',
      badge: '/icon-192.png',
      tag,
      renotify: true,
      vibrate: [120, 60, 120],
      data: {
        url: payload.url || '/',
        conversationId: payload.conversationId || null,
      },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};
  const targetUrl = (typeof data.url === 'string' && data.url.startsWith('/')) ? data.url : '/';
  const convId = data.conversationId || null;

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(async (clientList) => {
      for (const client of clientList) {
        if ('focus' in client) {
          await client.focus();
          try {
            client.postMessage({ type: 'OPEN_NOTIFICATION_URL', url: targetUrl, conversationId: convId });
          } catch {}
          if (targetUrl !== '/' && 'navigate' in client) {
            try {
              const cur = new URL(client.url);
              if (cur.pathname + cur.search !== targetUrl) {
                await client.navigate(targetUrl);
              }
            } catch {}
          }
          return;
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});
