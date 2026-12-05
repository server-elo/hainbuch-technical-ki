/**
 * Microsoft / Outlook OAuth 2.0 (Authorization Code + PKCE S256) frontend client.
 * Supports popup login on desktop and automatic full-page redirect fallback on mobile
 * browsers that block popups. Works with both personal Outlook accounts and corporate
 * Microsoft 365 / Entra ID work accounts (tenant: "common").
 */
import { apiJson } from './apiClient';

export interface MicrosoftAuthConfig {
  enabled: boolean;
  clientId: string;
  tenant: string;
}

export interface MicrosoftPendingRedirect {
  state: string;
  codeVerifier: string;
  redirectUri: string;
  mode: 'login' | 'register';
  displayName?: string;
  country?: string;
  consentTerms?: boolean;
  consentMarketing?: boolean;
  inviteCode?: string;
}

export interface MicrosoftCallbackPayload {
  code?: string;
  state?: string;
  error?: string;
  errorDescription?: string;
}

const MS_MSG_TYPE = 'hb-ms-oauth-v1';
const MS_PENDING_KEY = 'hb-ms-oauth-pending-v1';
const MS_CALLBACK_KEY = 'hb-ms-oauth-callback-v1';
const MS_POPUP_RESULT_KEY = 'hb-ms-oauth-popup-v1';

function toBase64Url(bytes: Uint8Array): string {
  let str = '';
  for (let i = 0; i < bytes.length; i++) str += String.fromCharCode(bytes[i]);
  return btoa(str).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function randomBase64Url(byteLen = 32): string {
  const arr = new Uint8Array(byteLen);
  crypto.getRandomValues(arr);
  return toBase64Url(arr);
}

async function sha256Base64Url(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', data);
  return toBase64Url(new Uint8Array(digest));
}

export function getMicrosoftRedirectUri(): string {
  return `${window.location.origin}/auth/microsoft/callback`;
}

/**
 * Runs in main.tsx before React mounts when landing on /auth/microsoft/callback.
 * Returns true if this window is an OAuth popup that already relayed the code and closed itself.
 */
export function handleMicrosoftCallbackOnBoot(): boolean {
  if (typeof window === 'undefined') return false;
  if (window.location.pathname !== '/auth/microsoft/callback') return false;

  const params = new URLSearchParams(window.location.search);
  const payload: MicrosoftCallbackPayload = {
    code: params.get('code') || undefined,
    state: params.get('state') || undefined,
    error: params.get('error') || undefined,
    errorDescription: params.get('error_description') || undefined,
  };

  // Popup flow: relay back to opener (same-origin) + storage bridge fallback, then close popup
  if (window.opener && window.opener !== window) {
    try {
      window.opener.postMessage({ type: MS_MSG_TYPE, payload }, window.location.origin);
    } catch { /* ignore */ }
    try {
      localStorage.setItem(MS_POPUP_RESULT_KEY, JSON.stringify({ ts: Date.now(), payload }));
    } catch { /* ignore */ }
    try { window.close(); } catch { /* ignore */ }
    return true;
  }

  // Mobile / full-page redirect fallback: stash callback payload and return cleanly to /
  try {
    sessionStorage.setItem(MS_CALLBACK_KEY, JSON.stringify(payload));
  } catch { /* ignore */ }
  try {
    window.history.replaceState({}, document.title, '/');
  } catch { /* ignore */ }
  return false;
}

/** Consume any pending mobile full-page redirect OAuth callback once App mounts. */
export function takePendingMicrosoftRedirect(): {
  pending: MicrosoftPendingRedirect;
  callback: MicrosoftCallbackPayload;
} | null {
  try {
    const rawCb = sessionStorage.getItem(MS_CALLBACK_KEY);
    const rawPending = sessionStorage.getItem(MS_PENDING_KEY);
    if (!rawCb || !rawPending) return null;
    sessionStorage.removeItem(MS_CALLBACK_KEY);
    sessionStorage.removeItem(MS_PENDING_KEY);
    return {
      pending: JSON.parse(rawPending) as MicrosoftPendingRedirect,
      callback: JSON.parse(rawCb) as MicrosoftCallbackPayload,
    };
  } catch {
    return null;
  }
}

/**
 * Launch Microsoft / Outlook sign-in with PKCE.
 * Resolves with { code, codeVerifier, redirectUri } when popup finishes,
 * or navigates via full-page redirect if the browser blocks popups.
 */
export async function signInWithMicrosoft(
  config: MicrosoftAuthConfig,
  redirectContext: Omit<MicrosoftPendingRedirect, 'state' | 'codeVerifier' | 'redirectUri'>
): Promise<{ code: string; codeVerifier: string; redirectUri: string }> {
  const codeVerifier = randomBase64Url(48);
  const codeChallenge = await sha256Base64Url(codeVerifier);
  const state = randomBase64Url(24);
  const redirectUri = getMicrosoftRedirectUri();
  const tenant = encodeURIComponent(config.tenant || 'common');

  const authUrl = new URL(`https://login.microsoftonline.com/${tenant}/oauth2/v2.0/authorize`);
  authUrl.searchParams.set('client_id', config.clientId);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_mode', 'query');
  authUrl.searchParams.set('scope', 'openid profile email');
  authUrl.searchParams.set('prompt', 'select_account');
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('state', state);

  // Clear stale popup relay state
  try { localStorage.removeItem(MS_POPUP_RESULT_KEY); } catch { /* ignore */ }

  const width = 520;
  const height = 650;
  const left = Math.max(0, Math.round(window.screenX + (window.outerWidth - width) / 2));
  const top = Math.max(0, Math.round(window.screenY + (window.outerHeight - height) / 2));
  const popup = window.open(
    authUrl.toString(),
    'hainbuch-ms-oauth',
    `popup=yes,width=${width},height=${height},left=${left},top=${top},noopener=no`
  );

  // Mobile / popup-blocked fallback: full-page redirect preserving inviteCode & form context
  if (!popup || popup.closed) {
    const pending: MicrosoftPendingRedirect = {
      ...redirectContext,
      state,
      codeVerifier,
      redirectUri,
    };
    try {
      sessionStorage.setItem(MS_PENDING_KEY, JSON.stringify(pending));
    } catch { /* ignore */ }
    window.location.assign(authUrl.toString());
    return new Promise(() => { /* navigating away */ });
  }

  return new Promise((resolve, reject) => {
    let settled = false;

    const cleanup = () => {
      window.removeEventListener('message', onMessage);
      window.removeEventListener('storage', onStorage);
      window.clearInterval(pollTimer);
      window.clearTimeout(timeoutTimer);
      try { localStorage.removeItem(MS_POPUP_RESULT_KEY); } catch { /* ignore */ }
    };

    const finish = (payload: MicrosoftCallbackPayload) => {
      if (settled) return;
      if (payload.state && payload.state !== state) return;
      settled = true;
      cleanup();
      try { popup.close(); } catch { /* ignore */ }
      if (payload.error || !payload.code) {
        const err = new Error(payload.errorDescription || payload.error || 'microsoft-cancelled') as Error & { code?: string };
        err.code = payload.error === 'access_denied' ? 'ms/cancelled' : (payload.error || 'ms/failed');
        reject(err);
        return;
      }
      resolve({ code: payload.code, codeVerifier, redirectUri });
    };

    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== window.location.origin) return;
      if (!ev.data || ev.data.type !== MS_MSG_TYPE || !ev.data.payload) return;
      finish(ev.data.payload as MicrosoftCallbackPayload);
    };

    const onStorage = (ev: StorageEvent) => {
      if (ev.key !== MS_POPUP_RESULT_KEY || !ev.newValue) return;
      try {
        const parsed = JSON.parse(ev.newValue) as { payload?: MicrosoftCallbackPayload };
        if (parsed.payload) finish(parsed.payload);
      } catch { /* ignore */ }
    };

    const pollTimer = window.setInterval(() => {
      if (popup.closed && !settled) {
        // Give postMessage / storage event 250ms to flush before marking cancelled
        window.setTimeout(() => {
          if (settled) return;
          settled = true;
          cleanup();
          const err = new Error('popup-closed') as Error & { code?: string };
          err.code = 'ms/cancelled';
          reject(err);
        }, 250);
      }
    }, 350);

    const timeoutTimer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      try { popup.close(); } catch { /* ignore */ }
      const err = new Error('timeout') as Error & { code?: string };
      err.code = 'ms/timeout';
      reject(err);
    }, 180_000);

    window.addEventListener('message', onMessage);
    window.addEventListener('storage', onStorage);
  });
}

/** Exchange verified Microsoft OAuth code on our backend and receive our session token. */
export async function syncWithMicrosoft(body: {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  loginOnly?: boolean;
  displayName?: string;
  country?: string;
  uiLang?: string;
  consentTerms?: boolean;
  consentMarketing?: boolean;
  inviteCode?: string;
}): Promise<{
  token: string;
  user: { id: string; email: string; displayName: string; country: string; uiLang: string; hasPassword?: boolean };
}> {
  return apiJson('/api/auth/microsoft', {
    method: 'POST',
    body: JSON.stringify(body),
  });
}
