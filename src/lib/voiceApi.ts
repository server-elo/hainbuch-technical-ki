// Gemini 3.8 Live Speech-to-Speech API client (grounded HAINBUCH voice advisor)
import { apiJson, getApiBase, refreshApiBase } from './apiClient';

export type VoiceName = 'Kore' | 'Charon' | 'Fenrir' | 'Aoede' | 'Puck';

export const VOICE_OPTIONS: { id: VoiceName; labelDe: string; labelEn: string }[] = [
  { id: 'Kore', labelDe: 'Kore · Klar & Sachlich', labelEn: 'Kore · Clear & Executive' },
  { id: 'Charon', labelDe: 'Charon · Tief & Souverän', labelEn: 'Charon · Deep & Calm' },
  { id: 'Fenrir', labelDe: 'Fenrir · Prägnant', labelEn: 'Fenrir · Direct' },
  { id: 'Aoede', labelDe: 'Aoede · Freundlich', labelEn: 'Aoede · Warm' },
  { id: 'Puck', labelDe: 'Puck · Dynamisch', labelEn: 'Puck · Dynamic' },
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
    voice: params.voice || 'Kore',
  });
  if (params.machine && params.machine !== 'Universal') {
    qs.set('machine', params.machine);
  }
  return `${wsBase}/api/voice/live?${qs.toString()}`;
}
