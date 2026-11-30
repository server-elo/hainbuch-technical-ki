/** API endpoint configuration with self-healing Cloudflare tunnel discovery.
 *  Local dev: same origin (empty base).
 *  Online (Firebase Hosting): starts with build-time VITE_API_BASE and silently
 *  syncs with `/runtime-config.json` on load and on any network/tunnel error so
 *  already-open smartphone tabs keep working across Mac sleep/tunnel rotations. */
export const API_BASE: string = import.meta.env.VITE_API_BASE || '';
export const APP_KEY: string = import.meta.env.VITE_APP_KEY || '';

let liveApiBase: string = API_BASE;
let inflightRefresh: Promise<string> | null = null;

export function getApiBase(): string {
  return liveApiBase;
}

/** Fetch fresh `/runtime-config.json` (uncached on Firebase Hosting) to pick up a rotated tunnel URL. */
export async function refreshApiBase(): Promise<string> {
  // In local dev (empty VITE_API_BASE), API lives on the same origin — never override it.
  if (!API_BASE) return liveApiBase;
  if (inflightRefresh) return inflightRefresh;
  inflightRefresh = (async () => {
    try {
      const r = await fetch(`/runtime-config.json?t=${Date.now()}`, { cache: 'no-store' });
      if (r.ok) {
        const j = await r.json();
        const candidate = typeof j?.apiBase === 'string' ? j.apiBase.trim().replace(/\/+$/, '') : '';
        if (/^https:\/\/[a-z0-9.-]+$/i.test(candidate)) {
          liveApiBase = candidate;
        }
      }
    } catch {
      /* ignore offline / parse errors */
    } finally {
      inflightRefresh = null;
    }
    return liveApiBase;
  })();
  return inflightRefresh;
}

// Proactively refresh once on startup in production so stale cached bundles heal immediately
if (typeof window !== 'undefined' && API_BASE) {
  void refreshApiBase();
}

/** Wrapper around fetch() that automatically refreshes tunnel URL and retries once on dead-tunnel errors. */
export async function apiFetch(path: string, init?: RequestInit): Promise<Response> {
  const baseBefore = getApiBase();
  try {
    const res = await fetch(`${baseBefore}${path}`, init);
    // Cloudflare returns 502 / 503 / 530 when a Quick Tunnel origin died & rotated
    if (API_BASE && (res.status === 502 || res.status === 503 || res.status === 530)) {
      const nextBase = await refreshApiBase();
      if (nextBase && nextBase !== baseBefore) {
        return fetch(`${nextBase}${path}`, init);
      }
    }
    return res;
  } catch (err: any) {
    if (err?.name === 'AbortError' || init?.signal?.aborted) throw err;
    if (API_BASE) {
      const nextBase = await refreshApiBase();
      if (nextBase && nextBase !== baseBefore) {
        return fetch(`${nextBase}${path}`, init);
      }
    }
    throw err;
  }
}

export const apiHeaders = (): Record<string, string> => {
  const h: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(APP_KEY ? { 'x-app-key': APP_KEY } : {}),
  };
  // Identity + language for history/experiments. Best-effort: never break chat.
  try {
    const raw = localStorage.getItem('hb-profile-v1');
    if (raw) {
      const p = JSON.parse(raw);
      if (p && typeof p.token === 'string' && p.token) h['Authorization'] = `Bearer ${p.token}`;
      if (p && typeof p.uiLangOverride === 'string' && p.uiLangOverride) h['x-ui-lang'] = p.uiLangOverride;
      else {
        const l = localStorage.getItem('ui-lang');
        if (l) h['x-ui-lang'] = l;
      }
    } else {
      const l = localStorage.getItem('ui-lang');
      if (l) h['x-ui-lang'] = l;
    }
  } catch { /* storage unavailable */ }
  return h;
};
