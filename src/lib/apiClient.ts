/**
 * Centralized frontend API & communication layer:
 * - Self-healing Cloudflare Quick Tunnel discovery (`/runtime-config.json` + live subscribers)
 * - End-to-end `x-request-id` correlation on every request & error
 * - Default timeouts on non-streaming calls + single short retry on transient 502/503/530 blips
 * - Global `401 login required` session-expiry notification
 * - NDJSON stream reader with client-side 45s idle/heartbeat watchdog
 */

export const API_BASE: string = import.meta.env.VITE_API_BASE || '';
export const APP_KEY: string = import.meta.env.VITE_APP_KEY || '';

export type ApiErrorKind =
  | 'rate'
  | 'offline'
  | 'timeout'
  | 'payload_too_large'
  | 'unauthorized'
  | 'server';

export class ApiError extends Error {
  readonly status?: number;
  readonly code?: string;
  readonly requestId?: string;
  readonly retryAfterSec?: number;
  readonly kind: ApiErrorKind;

  constructor(
    message: string,
    opts: {
      status?: number;
      code?: string;
      requestId?: string;
      retryAfterSec?: number;
      kind: ApiErrorKind;
    }
  ) {
    super(message);
    this.name = 'ApiError';
    this.status = opts.status;
    this.code = opts.code;
    this.requestId = opts.requestId;
    this.retryAfterSec = opts.retryAfterSec;
    this.kind = opts.kind;
  }
}

export interface ApiFetchOptions extends RequestInit {
  /** Timeout in ms for non-streaming requests. Pass `0` to disable (e.g. NDJSON streams). Default: 12000. */
  timeoutMs?: number;
  /** Retry once on Cloudflare 502/503/530 or rotated tunnel URL. Default: true. */
  retryTransient?: boolean;
  /** Explicit correlation ID (auto-generated if omitted). */
  requestId?: string;
}

export interface StatusPayload {
  model?: string;
  llmOnline?: boolean;
  mode?: string;
  kb?: number;
  catalog?: number;
  history?: boolean;
  authMode?: string;
  country?: string | null;
}

export interface NdjsonEvent {
  type: 'status' | 'info' | 'delta' | 'result' | 'error' | 'ping';
  stage?: string;
  label?: string;
  text?: string;
  data?: any;
  code?: string;
  error?: string;
  requestId?: string;
}

let liveApiBase: string = API_BASE;
let inflightRefresh: Promise<string> | null = null;
const apiBaseListeners = new Set<(nextBase: string) => void>();
const sessionExpiredListeners = new Set<(reason: string) => void>();
let lastSessionExpiredAt = 0;

export function getApiBase(): string {
  return liveApiBase;
}

export function onApiBaseChange(listener: (nextBase: string) => void): () => void {
  apiBaseListeners.add(listener);
  return () => {
    apiBaseListeners.delete(listener);
  };
}

export function onSessionExpired(listener: (reason: string) => void): () => void {
  sessionExpiredListeners.add(listener);
  return () => {
    sessionExpiredListeners.delete(listener);
  };
}

function notifySessionExpired(reason: string) {
  const now = Date.now();
  // Debounce concurrent 401s (e.g. history + chat firing together)
  if (now - lastSessionExpiredAt < 3000) return;
  lastSessionExpiredAt = now;
  for (const fn of sessionExpiredListeners) {
    try { fn(reason); } catch { /* ignore listener errors */ }
  }
}

export function generateRequestId(): string {
  const ts = Date.now().toString(36);
  const rand = typeof crypto !== 'undefined' && crypto.getRandomValues
    ? Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, '0')).join('')
    : Math.random().toString(36).slice(2, 10);
  return `hb-${ts}-${rand}`;
}

/** Fetch fresh `/runtime-config.json` (uncached on Firebase Hosting) to pick up a rotated tunnel URL. */
export async function refreshApiBase(): Promise<string> {
  if (!API_BASE) return liveApiBase;
  if (inflightRefresh) return inflightRefresh;
  inflightRefresh = (async () => {
    try {
      const r = await fetch(`/runtime-config.json?t=${Date.now()}`, {
        cache: 'no-store',
        signal: typeof AbortSignal !== 'undefined' && 'timeout' in AbortSignal ? AbortSignal.timeout(5000) : undefined,
      });
      if (r.ok) {
        const j = await r.json();
        const candidate = typeof j?.apiBase === 'string' ? j.apiBase.trim().replace(/\/+$/, '') : '';
        if (/^https:\/\/[a-z0-9.-]+$/i.test(candidate) && candidate !== liveApiBase) {
          liveApiBase = candidate;
          for (const fn of apiBaseListeners) {
            try { fn(liveApiBase); } catch { /* ignore */ }
          }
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

if (typeof window !== 'undefined' && API_BASE) {
  void refreshApiBase();
}

export function apiHeaders(extra?: Record<string, string>): Record<string, string> {
  const h: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(APP_KEY ? { 'x-app-key': APP_KEY } : {}),
  };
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
  return extra ? { ...h, ...extra } : h;
}

function classifyStatus(status: number): ApiErrorKind {
  if (status === 429) return 'rate';
  if (status === 413) return 'payload_too_large';
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 408 || status === 504) return 'timeout';
  return 'server';
}

function buildTimedSignal(outer?: AbortSignal | null, timeoutMs?: number): {
  signal?: AbortSignal;
  cleanup: () => void;
  didTimeout: () => boolean;
} {
  if (!timeoutMs || timeoutMs <= 0) {
    return { signal: outer || undefined, cleanup: () => {}, didTimeout: () => false };
  }
  const ac = new AbortController();
  let timedOut = false;
  const onOuter = () => ac.abort(outer?.reason);
  if (outer) {
    if (outer.aborted) {
      ac.abort(outer.reason);
      return { signal: ac.signal, cleanup: () => {}, didTimeout: () => false };
    }
    outer.addEventListener('abort', onOuter, { once: true });
  }
  const timer = setTimeout(() => {
    timedOut = true;
    ac.abort(new DOMException('Request timeout', 'TimeoutError'));
  }, timeoutMs);
  return {
    signal: ac.signal,
    cleanup: () => {
      clearTimeout(timer);
      if (outer) outer.removeEventListener('abort', onOuter);
    },
    didTimeout: () => timedOut,
  };
}

function normalizeHeaders(headersInit?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headersInit) return out;
  if (headersInit instanceof Headers) {
    headersInit.forEach((v, k) => { out[k] = v; });
  } else if (Array.isArray(headersInit)) {
    for (const [k, v] of headersInit) out[k] = v;
  } else {
    Object.assign(out, headersInit);
  }
  return out;
}

function sleep(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason || new DOMException('Aborted', 'AbortError'));
      return;
    }
    const t = setTimeout(() => {
      if (signal) signal.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(t);
      reject(signal?.reason || new DOMException('Aborted', 'AbortError'));
    };
    if (signal) signal.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Core fetch wrapper with Request-ID, default timeout, self-healing tunnel refresh,
 * and single short retry on Cloudflare transient 502/503/530 responses.
 */
export async function apiFetch(path: string, init?: ApiFetchOptions): Promise<Response> {
  const timeoutMs = init?.timeoutMs !== undefined ? init.timeoutMs : 12_000;
  const retryTransient = init?.retryTransient !== false;
  const headers = normalizeHeaders(init?.headers);
  const reqId = init?.requestId || headers['x-request-id'] || generateRequestId();
  headers['x-request-id'] = reqId;

  const { timeoutMs: _t, retryTransient: _r, requestId: _id, signal: outerSignal, ...rest } = init || {};

  const attempt = async (base: string): Promise<Response> => {
    const timed = buildTimedSignal(outerSignal, timeoutMs);
    try {
      return await fetch(`${base}${path}`, {
        ...rest,
        headers,
        signal: timed.signal,
      });
    } catch (err: any) {
      if (timed.didTimeout()) {
        throw new ApiError('Request timed out', { kind: 'timeout', requestId: reqId });
      }
      throw err;
    } finally {
      timed.cleanup();
    }
  };

  const baseBefore = getApiBase();
  try {
    const res = await attempt(baseBefore);
    if (retryTransient && (res.status === 502 || res.status === 503 || res.status === 530)) {
      if (API_BASE) {
        const nextBase = await refreshApiBase();
        if (nextBase && nextBase !== baseBefore) {
          return attempt(nextBase);
        }
      }
      // Brief backend restart blip on the same tunnel URL -> wait 700ms and retry once
      await sleep(700, outerSignal);
      return attempt(getApiBase());
    }
    return res;
  } catch (err: any) {
    if (err?.name === 'AbortError' || outerSignal?.aborted) throw err;
    if (retryTransient && API_BASE && !(err instanceof ApiError && err.kind === 'timeout')) {
      const nextBase = await refreshApiBase();
      if (nextBase && nextBase !== baseBefore) {
        return attempt(nextBase);
      }
    }
    throw err;
  }
}

async function parseErrorResponse(
  res: Response,
  fallbackReqId: string,
  sentBearer: boolean,
  path: string
): Promise<ApiError> {
  const requestId = res.headers.get('x-request-id') || fallbackReqId;
  const retryAfter = Number(res.headers.get('Retry-After') || 0);
  const retryAfterSec = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined;
  let code: string | undefined;
  let serverMsg: string | undefined;
  try {
    const j = await res.json();
    if (typeof j?.error === 'string') code = j.error;
    if (typeof j?.message === 'string') serverMsg = j.message;
  } catch { /* non-JSON error body (e.g. Cloudflare HTML 502) */ }

  // Emit global session-expired event ONLY when a stored Bearer session was rejected with 'login required'
  if (res.status === 401 && sentBearer && code === 'login required' && !path.startsWith('/api/auth/sync')) {
    notifySessionExpired(code);
  }

  return new ApiError(serverMsg || code || `HTTP ${res.status}`, {
    status: res.status,
    code,
    requestId,
    retryAfterSec,
    kind: classifyStatus(res.status),
  });
}

/** Typed JSON API helper with unified ApiError, Request-ID, timeout, and 401 session detection. */
export async function apiJson<T = any>(path: string, init?: ApiFetchOptions): Promise<T> {
  const reqId = init?.requestId || generateRequestId();
  const mergedHeaders = { ...apiHeaders(), ...normalizeHeaders(init?.headers), 'x-request-id': reqId };
  const sentBearer = typeof mergedHeaders['Authorization'] === 'string' && mergedHeaders['Authorization'].startsWith('Bearer ');
  try {
    const res = await apiFetch(path, {
      ...(init || {}),
      requestId: reqId,
      headers: mergedHeaders,
    });
    if (!res.ok) {
      throw await parseErrorResponse(res, reqId, sentBearer, path);
    }
    return (await res.json()) as T;
  } catch (err: any) {
    if (err instanceof ApiError) throw err;
    if (err?.name === 'AbortError' || init?.signal?.aborted) throw err;
    const isOffline = (typeof navigator !== 'undefined' && navigator.onLine === false)
      || err instanceof TypeError
      || err?.message === 'Failed to fetch';
    throw new ApiError(err?.message || 'Network error', {
      kind: isOffline ? 'offline' : 'server',
      requestId: reqId,
    });
  }
}

/**
 * Stream NDJSON events from a POST endpoint with a client-side idle watchdog (45s).
 * Server sends `{ type: "ping" }` every 15s, so 45s silence reliably indicates a dead mobile TCP socket.
 */
export async function streamNdjson(
  path: string,
  init: Omit<ApiFetchOptions, 'timeoutMs'>,
  handlers: {
    onEvent: (ev: NdjsonEvent) => void;
    idleTimeoutMs?: number;
  }
): Promise<{ requestId: string }> {
  const reqId = init.requestId || generateRequestId();
  const idleTimeoutMs = handlers.idleTimeoutMs ?? 45_000;
  const mergedHeaders = { ...apiHeaders(), ...normalizeHeaders(init.headers), 'x-request-id': reqId };
  const sentBearer = typeof mergedHeaders['Authorization'] === 'string' && mergedHeaders['Authorization'].startsWith('Bearer ');

  const streamAc = new AbortController();
  const outer = init.signal;
  const onOuter = () => streamAc.abort(outer?.reason);
  if (outer) {
    if (outer.aborted) throw outer.reason || new DOMException('Aborted', 'AbortError');
    outer.addEventListener('abort', onOuter, { once: true });
  }

  let idleTimedOut = false;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  const resetIdle = () => {
    if (idleTimer) clearTimeout(idleTimer);
    if (idleTimeoutMs > 0) {
      idleTimer = setTimeout(() => {
        idleTimedOut = true;
        streamAc.abort(new DOMException('Stream idle timeout', 'TimeoutError'));
      }, idleTimeoutMs);
    }
  };

  try {
    resetIdle();
    const res = await apiFetch(path, {
      ...init,
      requestId: reqId,
      headers: mergedHeaders,
      signal: streamAc.signal,
      timeoutMs: 0,
      retryTransient: true,
    });

    const responseReqId = res.headers.get('x-request-id') || reqId;
    if (!res.ok || !res.body) {
      throw await parseErrorResponse(res, responseReqId, sentBearer, path);
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';

    for (;;) {
      resetIdle();
      const { done, value } = await reader.read();
      if (done) break;
      resetIdle();
      buf += decoder.decode(value, { stream: true });
      const lines = buf.split('\n');
      buf = lines.pop() || '';
      for (const line of lines) {
        if (!line.trim()) continue;
        let ev: NdjsonEvent;
        try { ev = JSON.parse(line); } catch { continue; }
        handlers.onEvent(ev);
      }
    }
    if (buf.trim()) {
      try { handlers.onEvent(JSON.parse(buf)); } catch { /* ignore trailing partial JSON */ }
    }
    return { requestId: responseReqId };
  } catch (err: any) {
    if (idleTimedOut) {
      throw new ApiError('Stream idle timeout', { kind: 'timeout', requestId: reqId });
    }
    if (err instanceof ApiError) throw err;
    if (err?.name === 'AbortError' || outer?.aborted) throw err;
    const isOffline = (typeof navigator !== 'undefined' && navigator.onLine === false)
      || err instanceof TypeError
      || err?.message === 'Failed to fetch';
    throw new ApiError(err?.message || 'Stream error', {
      kind: isOffline ? 'offline' : 'server',
      requestId: reqId,
    });
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
    if (outer) outer.removeEventListener('abort', onOuter);
  }
}

export async function fetchStatus(): Promise<StatusPayload> {
  return apiJson<StatusPayload>('/api/status', { timeoutMs: 8000, retryTransient: true });
}

export async function sendFeedback(payload: {
  rating: 'up' | 'down';
  message: string;
  conversationId?: string;
}): Promise<void> {
  await apiJson('/api/feedback', {
    method: 'POST',
    body: JSON.stringify(payload),
    timeoutMs: 8000,
    retryTransient: false,
  });
}
