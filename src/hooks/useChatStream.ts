import { useState, useRef, useEffect } from 'react';
import type { ChatMessage, PipelineStatus } from '../types';
import { T, type UiLang } from '../i18n';
import { apiFetch, apiHeaders } from '../config';
import type { MachineProfile } from '../components/MachineSelector';
import type { Profile } from '../lib/profile';

const DRAFT_KEY = 'hb-guest-draft-v1';

/** Pipeline stages the i18n stage list covers (same order as t.stages). */
export const STAGE_INDEX: Record<string, number> = {
  'retrieval-material': 0,
  material: 1,
  'retrieval-catalog': 2,
  plan: 3,
  calc: 4,
};

export function stageLabelFor(stage: string, t: (typeof T)[keyof typeof T]): string {
  const idx = STAGE_INDEX[stage];
  return idx !== undefined ? t.stages[idx] : t.analyzing;
}

function loadDraftMessages(): ChatMessage[] {
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return [{ role: 'model', parts: [{ text: '' }] }];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 1) return parsed;
  } catch { /* ignore */ }
  return [{ role: 'model', parts: [{ text: '' }] }];
}

function saveDraftMessages(msgs: ChatMessage[]) {
  try {
    if (msgs.length <= 1) {
      localStorage.removeItem(DRAFT_KEY);
      return;
    }
    // Strip heavy base64 payloads & transient errors so localStorage stays compact across reloads
    const compact = msgs.slice(-20).map((m) => ({
      role: m.role,
      parts: m.parts.map((p) => (p.text ? { text: p.text } : null)).filter(Boolean),
      ...(m.analysis ? { analysis: m.analysis } : {}),
    }));
    localStorage.setItem(DRAFT_KEY, JSON.stringify(compact));
  } catch { /* storage quota or private mode */ }
}

export interface UseChatStreamOptions {
  selectedMachine: MachineProfile;
  profile: Profile;
  uiLang: UiLang;
  t: (typeof T)[keyof typeof T];
  conversationId: string | null;
  setConversationId: (id: string | null) => void;
}

export function useChatStream({
  selectedMachine,
  profile,
  uiLang,
  t,
  conversationId,
  setConversationId,
}: UseChatStreamOptions) {
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadDraftMessages());
  const [isLoading, setIsLoading] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [pipeline, setPipeline] = useState<PipelineStatus | null>(null);
  const [queuedMessages, setQueuedMessages] = useState<{ text: string; file: File | null }[]>([]);

  const abortControllerRef = useRef<AbortController | null>(null);
  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
    saveDraftMessages(messages);
  }, [messages]);
  const lastRequestRef = useRef<ChatMessage[] | null>(null);

  const stopGeneration = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort();
      abortControllerRef.current = null;
    }
    setIsLoading(false);
    setStreamingText('');
    setPipeline(null);
  };

  const sendChat = async (newMessages: ChatMessage[], machineOverride?: MachineProfile) => {
    setIsLoading(true);
    setStreamingText('');
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setPipeline({ stage: 'intent', label: '', infos: [], log: [], startedAt: Date.now() });

    try {
      const apiMessages = newMessages
        .filter((msg, idx) => !(idx === 0 && msg.role === 'model'))
        .map(({ role, parts }) => ({ role, parts }));

      const prevAnalysis = [...newMessages].reverse().find(m => m.role === 'model' && m.analysis)?.analysis;

      const response = await apiFetch('/api/chat', {
        method: 'POST',
        headers: apiHeaders(),
        body: JSON.stringify({
          messages: apiMessages,
          machine: machineOverride || selectedMachine,
          ...(prevAnalysis ? { lastAnalysis: prevAnalysis } : {}),
          conversationId: conversationId || undefined,
          country: profile.country || undefined,
          uiLang,
        }),
        signal: controller.signal,
      });

      if (!response.ok || !response.body) {
        const retryAfter = Number(response.headers.get('Retry-After') || 0);
        const err: Error & { status?: number; retryAfterSec?: number } = new Error(`HTTP ${response.status}`);
        err.status = response.status;
        err.retryAfterSec = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : undefined;
        throw err;
      }

      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buf = '';
      let result: any = null;
      let errMsg: string | null = null;
      let accStream = '';

      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        const lines = buf.split('\n');
        buf = lines.pop() || '';
        for (const line of lines) {
          if (!line.trim()) continue;
          let ev: any;
          try { ev = JSON.parse(line); } catch { continue; }
          if (ev.type === 'status') {
            const label = ev.label || stageLabelFor(ev.stage, t);
            setPipeline(p => p ? { ...p, stage: ev.stage, label, log: p.log[p.log.length - 1] === label ? p.log : [...p.log, label] } : p);
          } else if (ev.type === 'info') {
            setPipeline(p => p ? { ...p, infos: [...p.infos, ev.label], log: [...p.log, ev.label] } : p);
          } else if (ev.type === 'delta' && typeof ev.text === 'string') {
            accStream += ev.text;
            setStreamingText(accStream);
          } else if (ev.type === 'result') {
            result = ev.data;
          } else if (ev.type === 'error') {
            errMsg = ev.error;
          }
        }
      }

      if (errMsg) throw new Error(errMsg);
      if (!result) throw new Error('NO_RESULT');
      if (result.conversationId) setConversationId(result.conversationId);

      const hasAnalysis =
        (Array.isArray(result.fitSolutions) && result.fitSolutions.length > 0) ||
        (result.clampingDossier && typeof result.clampingDossier === 'object') ||
        (Array.isArray(result.drawingDimensions) && result.drawingDimensions.length > 0);

      setMessages(prev => [...prev, {
        role: 'model',
        parts: [{ text: result.message }],
        ...(hasAnalysis ? {
          analysis: {
            fitSolutions: Array.isArray(result.fitSolutions) ? result.fitSolutions : null,
            clampingDossier: result.clampingDossier ?? null,
            drawingDimensions: Array.isArray(result.drawingDimensions) ? result.drawingDimensions : null,
          },
        } : {}),
      }]);
    } catch (error: unknown) {
      const errObj = error as { name?: string; status?: number; message?: string; retryAfterSec?: number } | null;
      if (errObj?.name === 'AbortError' || controller.signal.aborted) {
        return;
      }
      console.error('Chat API Error:', error);
      const kind = errObj?.status === 429 ? 'rate'
        : (error instanceof TypeError || errObj?.message === 'Failed to fetch') ? 'offline'
        : 'server';
      setMessages(prev => [...prev, {
        role: 'model',
        parts: [{ text: '' }],
        error: { kind, retryAfterSec: errObj?.retryAfterSec },
      }]);
    } finally {
      setIsLoading(false);
      setStreamingText('');
      setPipeline(null);
      abortControllerRef.current = null;
    }
  };

  const retryLast = () => {
    if (isLoading || !lastRequestRef.current) return;
    setMessages(prev => {
      const last = prev[prev.length - 1];
      const next = last?.error ? prev.slice(0, -1) : prev;
      messagesRef.current = next;
      return next;
    });
    void sendChat(lastRequestRef.current);
  };

  const resetChat = () => {
    if (isLoading) stopGeneration();
    setQueuedMessages([]);
    setConversationId(null);
    const fresh: ChatMessage[] = [{ role: 'model', parts: [{ text: '' }] }];
    messagesRef.current = fresh;
    setMessages(fresh);
    try { localStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
  };

  return {
    messages,
    setMessages,
    messagesRef,
    isLoading,
    streamingText,
    pipeline,
    queuedMessages,
    setQueuedMessages,
    lastRequestRef,
    sendChat,
    stopGeneration,
    retryLast,
    resetChat,
  };
}

export default useChatStream;
