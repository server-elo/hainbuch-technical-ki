import { useState, useRef, useEffect } from 'react';
import type { ChatMessage, PipelineStatus } from '../types';
import { T, type UiLang } from '../i18n';
import { ApiError, apiJson, generateRequestId, streamNdjson, type ApiErrorKind } from '../lib/apiClient';
import { enableNotifications, getNotificationPermission, showLocalReplyNotification, stopDesktopPushStream, syncPushSubscriptionIfGranted } from '../lib/notifications';
import { getHist } from '../lib/historyApi';
import type { MachineProfile } from '../components/MachineSelector';
import type { Profile } from '../lib/profile';

import { STORAGE_KEYS, DRAFT_MAX_BYTES, utf8ByteLength, safeGetItem, safeSetItem, safeRemoveItem } from '../lib/storage';

const PENDING_JOB_KEY = 'hb_pending_chat_job_v1';
const PENDING_JOB_MAX_AGE_MS = 15 * 60 * 1000;

interface PendingJobRecord {
  requestId: string;
  conversationId: string | null;
  userText: string;
  startedAt: number;
}

interface ServerJobSnapshot {
  requestId: string;
  status: 'running' | 'done' | 'error' | 'cancelled' | 'not_found';
  stage?: string;
  label?: string;
  infos?: string[];
  partialText?: string;
  result?: any;
  error?: string | null;
  errorCode?: string | null;
}

function readPendingJob(): PendingJobRecord | null {
  try {
    const raw = safeGetItem(PENDING_JOB_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as PendingJobRecord;
    if (!parsed || !parsed.requestId || !parsed.startedAt) return null;
    if (Date.now() - parsed.startedAt > PENDING_JOB_MAX_AGE_MS) {
      safeRemoveItem(PENDING_JOB_KEY);
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

function writePendingJob(rec: PendingJobRecord | null) {
  if (!rec) {
    safeRemoveItem(PENDING_JOB_KEY);
    return;
  }
  try {
    safeSetItem(PENDING_JOB_KEY, JSON.stringify(rec));
  } catch {}
}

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

function loadDraftMessages(isAuthenticated: boolean): ChatMessage[] {
  if (isAuthenticated) {
    safeRemoveItem(STORAGE_KEYS.GUEST_DRAFT);
    return [{ role: 'model', parts: [{ text: '' }] }];
  }
  try {
    const raw = safeGetItem(STORAGE_KEYS.GUEST_DRAFT);
    if (!raw || utf8ByteLength(raw) > DRAFT_MAX_BYTES) return [{ role: 'model', parts: [{ text: '' }] }];
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 1) return parsed;
  } catch { /* ignore */ }
  return [{ role: 'model', parts: [{ text: '' }] }];
}

function saveDraftMessages(msgs: ChatMessage[], isAuthenticated: boolean) {
  // Authenticated users persist history server-side in SQLite — never store their chats in localStorage
  if (isAuthenticated || msgs.length <= 1) {
    safeRemoveItem(STORAGE_KEYS.GUEST_DRAFT);
    return;
  }
  // Zero-retention for raw uploads: strip all binary inlineData and transient errors
  let compact = msgs
    .filter((m) => !m.error)
    .slice(-16)
    .map((m) => ({
      role: m.role,
      parts: m.parts.map((p) => (p.text ? { text: p.text } : null)).filter(Boolean),
      ...(m.analysis ? { analysis: m.analysis } : {}),
    }));

  // Enforce strict 256 KB UTF-8 budget by trimming oldest turns first, then dropping heavy analysis blocks
  let serialized = JSON.stringify(compact);
  while (compact.length > 2 && utf8ByteLength(serialized) > DRAFT_MAX_BYTES) {
    compact = [compact[0], ...compact.slice(2)];
    serialized = JSON.stringify(compact);
  }
  if (utf8ByteLength(serialized) > DRAFT_MAX_BYTES) {
    compact = compact.map(({ role, parts }) => ({ role, parts }));
    serialized = JSON.stringify(compact);
  }
  if (utf8ByteLength(serialized) <= DRAFT_MAX_BYTES) {
    safeSetItem(STORAGE_KEYS.GUEST_DRAFT, serialized);
  }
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
  const isAuthenticated = Boolean(profile.token);
  const [messages, setMessages] = useState<ChatMessage[]>(() => loadDraftMessages(Boolean(profile.token)));
  const [isLoading, setIsLoading] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [pipeline, setPipeline] = useState<PipelineStatus | null>(null);
  const [queuedMessages, setQueuedMessages] = useState<{ text: string; file: File | null }[]>([]);

  const abortControllerRef = useRef<AbortController | null>(null);
  const activeJobIdRef = useRef<string | null>(null);
  const manualStopRef = useRef(false);
  const messagesRef = useRef(messages);
  useEffect(() => {
    messagesRef.current = messages;
    saveDraftMessages(messages, isAuthenticated);
  }, [messages, isAuthenticated]);
  const lastRequestRef = useRef<ChatMessage[] | null>(null);

  // Sync Web Push, Native Android FCM, or Desktop Tray SSE stream whenever auth token changes
  useEffect(() => {
    void syncPushSubscriptionIfGranted(Boolean(profile.token));
    return () => {
      if (!profile.token) stopDesktopPushStream();
    };
  }, [profile.token]);

  const appendResultMessage = (result: any) => {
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

    const notifTitle = uiLang === 'de' ? 'HAINBUCH Fred — Antwort fertig' : 'HAINBUCH Fred — Answer ready';
    void showLocalReplyNotification(notifTitle, String(result.message || ''), result.conversationId || null);
  };

  const pollBackgroundJob = async (
    jobId: string,
    signal: AbortSignal
  ): Promise<{ result?: any; error?: { code?: string; message: string } } | null> => {
    const bgLabel = uiLang === 'de'
      ? 'Fred arbeitet weiter im Hintergrund…'
      : 'Fred is finishing in the background…';
    const deadline = Date.now() + 8 * 60 * 1000;

    while (!signal.aborted && Date.now() < deadline) {
      try {
        const snap = await apiJson<ServerJobSnapshot>(`/api/chat/job/${encodeURIComponent(jobId)}`, {
          timeoutMs: 10_000,
          retryTransient: true,
          signal,
        });
        if (signal.aborted) return null;
        if (snap.status === 'done' && snap.result) {
          return { result: snap.result };
        }
        if (snap.status === 'error') {
          return { error: { code: snap.errorCode || 'server', message: snap.error || 'LLM error' } };
        }
        if (snap.status === 'cancelled' || snap.status === 'not_found') {
          return null;
        }
        // Still running — update live progress & partial text
        if (snap.partialText) setStreamingText(snap.partialText);
        setPipeline(p => {
          const nextLabel = snap.label || bgLabel;
          const base = p || { stage: snap.stage || 'intent', label: nextLabel, infos: [], log: [], startedAt: Date.now() };
          return {
            ...base,
            stage: snap.stage || base.stage,
            label: nextLabel,
            infos: Array.isArray(snap.infos) && snap.infos.length ? snap.infos : base.infos,
          };
        });
      } catch {
        // Network still waking up after app resume — keep retrying silently
      }

      // Wait 2s OR wake immediately when user brings the app back to foreground
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          cleanup();
          resolve();
        }, 2000);
        const onVis = () => {
          if (typeof document !== 'undefined' && !document.hidden) {
            cleanup();
            resolve();
          }
        };
        const onAbort = () => {
          cleanup();
          resolve();
        };
        const cleanup = () => {
          clearTimeout(timer);
          if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis);
          signal.removeEventListener('abort', onAbort);
        };
        if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis);
        signal.addEventListener('abort', onAbort, { once: true });
      });
    }
    return null;
  };

  // On cold reopen (after closing the app mid-generation), automatically resume any pending job
  useEffect(() => {
    if (!isAuthenticated) return;
    const pending = readPendingJob();
    if (!pending || activeJobIdRef.current) return;

    let alive = true;
    let shouldClearPending = false;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    activeJobIdRef.current = pending.requestId;
    manualStopRef.current = false;

    const resume = async () => {
      try {
        const snap = await apiJson<ServerJobSnapshot>(`/api/chat/job/${encodeURIComponent(pending.requestId)}`, {
          timeoutMs: 10_000,
          retryTransient: true,
          signal: controller.signal,
        });
        if (!alive) return;
        if (!snap || snap.status === 'not_found' || snap.status === 'cancelled') {
          shouldClearPending = true;
          return;
        }

        // Restore full prior conversation history when reopening mid-thread so previous turns stay visible
        if (pending.conversationId && messagesRef.current.length <= 1) {
          try {
            const hist = await getHist(pending.conversationId);
            if (!alive) return;
            if (hist && Array.isArray(hist.messages) && hist.messages.length > 0) {
              const restored: ChatMessage[] = [{ role: 'model', parts: [{ text: '' }] }];
              for (const m of hist.messages) {
                if (m.role === 'user') {
                  restored.push({ role: 'user', parts: [{ text: m.content }] });
                } else {
                  let parsedAnalysis: ChatMessage['analysis'] | undefined;
                  if (m.analysis) {
                    try {
                      const a = JSON.parse(m.analysis);
                      if (a && typeof a === 'object') parsedAnalysis = a;
                    } catch {}
                  }
                  restored.push({
                    role: 'model',
                    parts: [{ text: m.content }],
                    ...(parsedAnalysis ? { analysis: parsedAnalysis } : {}),
                  });
                }
              }
              setConversationId(pending.conversationId);
              messagesRef.current = restored;
              setMessages(restored);
            }
          } catch {}
        }

        // Ensure the user's question is visible if app reopened to a fresh screen
        setMessages(prev => {
          const alreadyHasQ = pending.userText && prev.some(m => m.role === 'user' && m.parts.some(p => p.text === pending.userText));
          if (alreadyHasQ || !pending.userText) return prev;
          return [...prev, { role: 'user', parts: [{ text: pending.userText }] }];
        });

        if (snap.status === 'done' && snap.result) {
          appendResultMessage(snap.result);
          shouldClearPending = true;
          return;
        }
        if (snap.status === 'error') {
          setMessages(prev => [...prev, {
            role: 'model',
            parts: [{ text: '' }],
            error: {
              kind: snap.errorCode === 'timeout' ? 'timeout' : 'server',
              requestId: pending.requestId,
            },
          }]);
          shouldClearPending = true;
          return;
        }

        setIsLoading(true);
        setPipeline({
          stage: snap.stage || 'intent',
          label: snap.label || (uiLang === 'de' ? 'Fred arbeitet weiter im Hintergrund…' : 'Fred is finishing in the background…'),
          infos: snap.infos || [],
          log: [],
          startedAt: pending.startedAt,
        });
        if (snap.partialText) setStreamingText(snap.partialText);

        const outcome = await pollBackgroundJob(pending.requestId, controller.signal);
        if (!alive) return;
        if (outcome?.result) {
          appendResultMessage(outcome.result);
        } else if (outcome?.error) {
          setMessages(prev => [...prev, {
            role: 'model',
            parts: [{ text: '' }],
            error: {
              kind: outcome.error?.code === 'timeout' ? 'timeout' : 'server',
              requestId: pending.requestId,
            },
          }]);
        }
        shouldClearPending = true;
      } catch {
        // Ignore transient errors / StrictMode unmount aborts without wiping pending job
      } finally {
        if (shouldClearPending) {
          writePendingJob(null);
        }
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
          activeJobIdRef.current = null;
          if (alive) {
            setIsLoading(false);
            setStreamingText('');
            setPipeline(null);
          }
        }
      }
    };

    void resume();
    return () => {
      alive = false;
      controller.abort();
      if (abortControllerRef.current === controller) {
        abortControllerRef.current = null;
        activeJobIdRef.current = null;
      }
    };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthenticated]);

  const stopGeneration = () => {
    manualStopRef.current = true;
    const activeId = activeJobIdRef.current;
    activeJobIdRef.current = null;
    writePendingJob(null);
    setQueuedMessages([]);
    if (activeId) {
      void apiJson('/api/chat/cancel', {
        method: 'POST',
        body: JSON.stringify({ requestId: activeId }),
        timeoutMs: 5000,
        retryTransient: false,
      }).catch(() => {});
    }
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
    manualStopRef.current = false;
    const controller = new AbortController();
    abortControllerRef.current = controller;
    setPipeline({ stage: 'intent', label: '', infos: [], log: [], startedAt: Date.now() });

    // Softly request notification permission synchronously within user send gesture (Safari/iOS PWA compatible)
    const askedKey = 'hb_notif_prompted_v1';
    if (!safeGetItem(askedKey) && getNotificationPermission() === 'default') {
      safeSetItem(askedKey, '1');
      void enableNotifications(isAuthenticated, { sendTest: false, lang: uiLang });
    }

    const reqId = generateRequestId();
    activeJobIdRef.current = reqId;
    const lastUserMsg = [...newMessages].reverse().find(m => m.role === 'user');
    const lastUserText = lastUserMsg?.parts?.map(p => p.text || '').join('\n').trim() || '';
    writePendingJob({
      requestId: reqId,
      conversationId: conversationId || null,
      userText: lastUserText.slice(0, 2000),
      startedAt: Date.now(),
    });

    let accStream = '';
    let result: any = null;
    let streamErr: { code?: string; message: string; requestId?: string } | null = null;
    let echoedRequestId = reqId;

    try {
      const apiMessages = buildCompactApiMessages(newMessages);
      const prevAnalysis = [...newMessages].reverse().find(m => m.role === 'model' && m.analysis)?.analysis;

      try {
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
            idleTimeoutMs: 120_000,
            onEvent: (ev) => {
              if (abortControllerRef.current !== controller) return;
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
      } catch (streamCatchErr: any) {
        // If user clicked Stop, rethrow immediately.
        if (manualStopRef.current || controller.signal.aborted) {
          throw streamCatchErr;
        }
        // On auth / rate / payload errors (4xx), don't poll — surface immediately.
        const st = streamCatchErr instanceof ApiError ? streamCatchErr.status : streamCatchErr?.status;
        if (st && st >= 400 && st < 500) {
          throw streamCatchErr;
        }
        // Connection dropped (app backgrounded / mobile sleep / network switch):
        // Server kept generating in the background! Seamlessly poll until done.
        const recovered = await pollBackgroundJob(echoedRequestId, controller.signal);
        if (recovered?.result) {
          result = recovered.result;
        } else if (recovered?.error) {
          streamErr = { ...recovered.error, requestId: echoedRequestId };
        } else {
          throw streamCatchErr;
        }
      }

      if (streamErr) {
        const se: { code?: string; message: string; requestId?: string } = streamErr;
        throw new ApiError(se.message, {
          kind: se.code === 'timeout' ? 'timeout' : 'server',
          code: se.code,
          requestId: se.requestId || echoedRequestId,
        });
      }
      if (!result) {
        // Stream ended cleanly without final result event — check if server finished it in background
        const recovered = await pollBackgroundJob(echoedRequestId, controller.signal);
        if (recovered?.result) {
          result = recovered.result;
        } else {
          throw new ApiError('NO_RESULT', { kind: 'server', requestId: echoedRequestId });
        }
      }

      if (abortControllerRef.current !== controller) return null;
      appendResultMessage(result);
      writePendingJob(null);
      return String(result.message || '');
    } catch (error: unknown) {
      const errObj = error as { name?: string; status?: number; message?: string; retryAfterSec?: number; requestId?: string; kind?: ApiErrorKind } | null;
      if (abortControllerRef.current !== controller || manualStopRef.current || errObj?.name === 'AbortError' || controller.signal.aborted) {
        if (abortControllerRef.current === controller) writePendingJob(null);
        return null;
      }
      console.error('Chat API Error:', error);
      writePendingJob(null);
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
      if (abortControllerRef.current === controller) {
        setIsLoading(false);
        setStreamingText('');
        setPipeline(null);
        abortControllerRef.current = null;
        activeJobIdRef.current = null;
      }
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
    safeRemoveItem(STORAGE_KEYS.GUEST_DRAFT);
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
