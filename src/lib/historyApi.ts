import { apiJson } from './apiClient';

export interface HistoryItem {
  id: string;
  title: string;
  country_code: string;
  ui_lang: string;
  message_count: number;
  created_at: string;
  updated_at: string;
}

export interface HistoryMessage {
  role: string;
  content: string;
  images_meta: string;
  analysis: string;
  model: string;
  duration_ms: number;
  created_at: string;
}

const req = <T = any>(path: string, init?: RequestInit) => apiJson<T>(path, init);

/** Register / login with email & password (plus registration inviteCode). Returns { token, user }. */
export async function syncProfile(body: {
  email: string; password?: string; displayName?: string; country?: string; uiLang?: string;
  consentTerms?: boolean; consentMarketing?: boolean; loginOnly?: boolean; inviteCode?: string;
}): Promise<{ token: string; user: { id: string; email: string; displayName: string; country: string; uiLang: string; hasPassword?: boolean } }> {
  return req('/api/auth/sync', { method: 'POST', body: JSON.stringify(body) });
}

/** Change password for the currently signed-in user; rotates session token. */
export async function changePassword(body: {
  currentPassword: string; newPassword: string;
}): Promise<{ ok: boolean; token: string }> {
  return req('/api/auth/password', { method: 'POST', body: JSON.stringify(body) });
}

export async function listHistPage(opts?: {
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<{ conversations: HistoryItem[]; hasMore: boolean }> {
  const params = new URLSearchParams();
  if (opts?.q && opts.q.trim()) params.set('q', opts.q.trim());
  if (opts?.limit) params.set('limit', String(opts.limit));
  if (opts?.offset) params.set('offset', String(opts.offset));
  const qs = params.toString();
  const j = await req<{ conversations?: HistoryItem[]; hasMore?: boolean }>(`/api/history${qs ? `?${qs}` : ''}`);
  return {
    conversations: Array.isArray(j.conversations) ? j.conversations : [],
    hasMore: Boolean(j.hasMore),
  };
}

export async function listHist(): Promise<HistoryItem[]> {
  const page = await listHistPage({ limit: 50, offset: 0 });
  return page.conversations;
}

export async function createHist(title: string): Promise<HistoryItem | null> {
  const j = await req('/api/history', { method: 'POST', body: JSON.stringify({ title }) });
  return j.conversation || null;
}

export async function getHist(id: string): Promise<(HistoryItem & { messages: HistoryMessage[] }) | null> {
  try {
    const j = await req(`/api/history/${encodeURIComponent(id)}`);
    return j.conversation || null;
  } catch {
    return null;
  }
}

export async function renameHist(id: string, title: string): Promise<boolean> {
  try {
    await req(`/api/history/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ title }) });
    return true;
  } catch {
    return false;
  }
}

export async function deleteHist(id: string): Promise<boolean> {
  try {
    await req(`/api/history/${encodeURIComponent(id)}`, { method: 'DELETE' });
    return true;
  } catch {
    return false;
  }
}

/** Revoke current session token on the server (best-effort). */
export async function logoutSession(): Promise<void> {
  try {
    await req('/api/auth/logout', { method: 'POST' });
  } catch {
    /* ignore if already offline or expired */
  }
}

/** DSGVO Art. 17: permanently delete the authenticated user's account and history. */
export async function deleteAccount(): Promise<boolean> {
  try {
    await req('/api/auth/account', { method: 'DELETE' });
    return true;
  } catch {
    return false;
  }
}
