// Gemini 3.8 Live Speech-to-Speech API client (short-lived server WS ticket, zero PIN)
import { apiJson, getApiBase, refreshApiBase } from './apiClient';

export type VoiceName = 'Aoede' | 'Kore' | 'Puck' | 'Charon' | 'Fenrir';

export const VOICE_OPTIONS: { id: VoiceName; label: string }[] = [
  { id: 'Aoede', label: 'Aoede' },
  { id: 'Kore', label: 'Kore' },
  { id: 'Puck', label: 'Puck' },
  { id: 'Charon', label: 'Charon' },
  { id: 'Fenrir', label: 'Fenrir' },
];

export async function requestVoiceSession(): Promise<{
  ok: boolean;
  voiceToken: string;
  expiresAt: string;
  model: string;
}> {
  await refreshApiBase();
  return apiJson('/api/voice/session', {
    method: 'POST',
    timeoutMs: 10_000,
    body: JSON.stringify({}),
  });
}

export async function buildVoiceWsUrl(params: {
  token: string;
  lang: string;
  voice: VoiceName;
  machine?: string;
}): Promise<string> {
  await refreshApiBase();
  const base = (
    getApiBase() || (typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:3002')
  ).replace(/\/+$/, '');
  const wsBase = base.startsWith('https://')
    ? 'wss://' + base.slice('https://'.length)
    : base.startsWith('http://')
      ? 'ws://' + base.slice('http://'.length)
      : base;

  const qs = new URLSearchParams({
    token: params.token,
    lang: params.lang || 'de',
    voice: params.voice || 'Aoede',
  });
  if (params.machine && params.machine !== 'Universal') {
    qs.set('machine', params.machine);
  }
  return `${wsBase}/api/voice/live?${qs.toString()}`;
}
