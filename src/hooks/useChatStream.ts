import { useState, useRef, useEffect } from 'react';
import type { ChatMessage, PipelineStatus } from '../types';
import { T, type UiLang } from '../i18n';
import { ApiError, generateRequestId, streamNdjson, type ApiErrorKind } from '../lib/apiClient';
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

/**
 * Keep Base64 drawings/PDFs ONLY on the current (latest) user turn.
 * Prior turns replace binary inlineData with a tiny text marker because the server
 * already persisted their transcribed dimensions in `lastAnalysis.drawingSummary`.
 */
export function buildCompactApiMessages(newMessages: ChatMessage[]) {
  const filtered = newMessages.filter((msg, idx) => !(idx === 0 && msg.role === 'model') && !msg.error);
  const lastIdx = filtered.length - 1;
  return filtered.map(({ role, parts }, idx) => {
    if (idx === lastIdx) return { role, parts };
    const slimParts = parts
      .map((p) => {
        if (p.text) return { text: p.text };
        if (p.inlineData) return { text: '[Anhang aus vorheriger Nachricht wurde bereits analysiert]' };
        return null;
      })
      .filter((p): p is { text: string } => Boolean(p));
    return { role, parts: slimParts.length ? slimParts : [{ text: '' }] };
  });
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

    const reqId = generateRequestId();
    let accStream = '';
    let result: any = null;
    let streamErr: { code?: string; message: string; requestId?: string } | null = null;
    let echoedRequestId = reqId;

    try {
      const apiMessages = buildCompactApiMessages(newMessages);
      const prevAnalysis = [...newMessages].reverse().find(m => m.role === 'model' && m.analysis)?.analysis;

      const { requestId: respReqId } = await streamNdjson(
        '/api/chat',
        {
          method: 'POST',
          requestId: reqId,
          body: JSON.stringify({
            messages: apiMessages,
            machine: machineOverride || selectedMachine,
            ...(prevAnalysis ? { lastAnalysis: prevAnalysis } : {}),
            conversationId: conversationId || undefined,
            country: profile.country || undefined,
            uiLang,
          }),
          signal: controller.signal,
        },
        {
          idleTimeoutMs: 45_000,
          onEvent: (ev) => {
            if (ev.type === 'status') {
              const label = ev.label || stageLabelFor(ev.stage || '', t);
              setPipeline(p => p ? { ...p, stage: ev.stage || p.stage, label, log: p.log[p.log.length - 1] === label ? p.log : [...p.log, label] } : p);
            } else if (ev.type === 'info' && ev.label) {
              setPipeline(p => p ? { ...p, infos: [...p.infos, ev.label!], log: [...p.log, ev.label!] } : p);
            } else if (ev.type === 'delta' && typeof ev.text === 'string') {
              accStream += ev.text;
              setStreamingText(accStream);
            } else if (ev.type === 'result') {
              result = ev.data;
              if (ev.data?.requestId) echoedRequestId = ev.data.requestId;
            } else if (ev.type === 'error') {
              streamErr = {
                code: ev.code,
                message: ev.error || 'LLM error',
                requestId: ev.requestId || echoedRequestId,
              };
            }
          },
        }
      );
      echoedRequestId = respReqId || echoedRequestId;

      if (streamErr) {
        const se: { code?: string; message: string; requestId?: string } = streamErr;
        throw new ApiError(se.message, {
          kind: se.code === 'timeout' ? 'timeout' : 'server',
          code: se.code,
          requestId: se.requestId || echoedRequestId,
        });
      }
      if (!result) {
        throw new ApiError('NO_RESULT', { kind: 'server', requestId: echoedRequestId });
      }
      if (result.conversationId) setConversationId(result.conversationId);

      const hasAnalysis =
        (Array.isArray(result.fitSolutions) && result.fitSolutions.length > 0) ||
        (result.clampingDossier && typeof result.clampingDossier === 'object') ||
        (Array.isArray(result.drawingDimensions) && result.drawingDimensions.length > 0) ||
        (Array.isArray(result.engineeringChecks) && result.engineeringChecks.length > 0) ||
        (typeof result.drawingSummary === 'string' && result.drawingSummary.length > 0);

      setMessages(prev => [...prev, {
        role: 'model',
        parts: [{ text: result.message }],
        ...(hasAnalysis ? {
          analysis: {
            fitSolutions: Array.isArray(result.fitSolutions) ? result.fitSolutions : null,
            clampingDossier: result.clampingDossier ?? null,
            drawingDimensions: Array.isArray(result.drawingDimensions) ? result.drawingDimensions : null,
            engineeringChecks: Array.isArray(result.engineeringChecks) ? result.engineeringChecks : null,
            drawingSummary: typeof result.drawingSummary === 'string' ? result.drawingSummary : null,
          },
        } : {}),
      }]);
    } catch (error: unknown) {
      const errObj = error as { name?: string; status?: number; message?: string; retryAfterSec?: number; requestId?: string; kind?: ApiErrorKind } | null;
      if (errObj?.name === 'AbortError' || controller.signal.aborted) {
        return;
      }
      console.error('Chat API Error:', error);
      const kind: ApiErrorKind = error instanceof ApiError
        ? error.kind
        : errObj?.status === 429
          ? 'rate'
          : errObj?.status === 413
            ? 'payload_too_large'
            : (error instanceof TypeError || errObj?.message === 'Failed to fetch')
              ? 'offline'
              : 'server';
      const hasPartial = accStream.trim().length > 20;
      setMessages(prev => [...prev, {
        role: 'model',
        parts: [{ text: hasPartial ? accStream : '' }],
        error: {
          kind,
          retryAfterSec: errObj?.retryAfterSec,
          requestId: errObj?.requestId || echoedRequestId,
          ...(hasPartial ? { partial: true } : {}),
        },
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
