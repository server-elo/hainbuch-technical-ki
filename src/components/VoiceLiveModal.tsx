import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Mic,
  MicOff,
  PhoneOff,
  X,
  MessageSquarePlus,
  RefreshCw,
  AlertCircle,
  Database,
  ShieldCheck,
  ArrowUpRight,
} from 'lucide-react';
import type { UiLang } from '../i18n';
import type { EngineeringCheck } from '../types';
import type { MachineProfile } from './MachineSelector';
import ColletMark from './chat/ColletMark';
import {
  requestVoiceSession,
  buildVoiceWsUrl,
  VOICE_OPTIONS,
  type VoiceName,
} from '../lib/voiceApi';

export interface VoiceTranscriptTurn {
  role: 'user' | 'model';
  text: string;
}

interface Props {
  uiLang: UiLang;
  selectedMachine: MachineProfile;
  onClose: () => void;
  onSaveTranscript: (turns: VoiceTranscriptTurn[]) => void;
  onDispatchToChat: (prompt: string) => Promise<string | null>;
}

type CallStatus =
  | 'connecting'
  | 'listening'
  | 'checking'
  | 'dispatching'
  | 'speaking'
  | 'ending'
  | 'muted'
  | 'error'
  | 'closed';

interface GroundingState {
  kb: number;
  catalog: number;
  shop: number;
}

function downsampleTo16kPcm16(input: Float32Array, inputSampleRate: number): Int16Array {
  const targetRate = 16000;
  if (inputSampleRate === targetRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }
  const ratio = inputSampleRate / targetRate;
  const outLen = Math.max(1, Math.round(input.length / ratio));
  const out = new Int16Array(outLen);
  let offsetResult = 0;
  let offsetBuffer = 0;
  while (offsetResult < outLen) {
    const nextOffsetBuffer = Math.min(input.length, Math.round((offsetResult + 1) * ratio));
    let accum = 0;
    let count = 0;
    for (let i = offsetBuffer; i < nextOffsetBuffer; i++) {
      accum += input[i];
      count++;
    }
    const sample = count > 0 ? Math.max(-1, Math.min(1, accum / count)) : 0;
    out[offsetResult] = sample < 0 ? sample * 0x8000 : sample * 0x7fff;
    offsetResult++;
    offsetBuffer = nextOffsetBuffer;
  }
  return out;
}

function int16ToBase64(pcm: Int16Array): string {
  const bytes = new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength);
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function base64Pcm16ToFloat32(b64: string): Float32Array {
  const bin = atob(b64);
  const len = bin.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) bytes[i] = bin.charCodeAt(i);
  const view = new DataView(bytes.buffer);
  const samples = Math.floor(len / 2);
  const float32 = new Float32Array(samples);
  for (let i = 0; i < samples; i++) {
    float32[i] = view.getInt16(i * 2, true) / 32768;
  }
  return float32;
}

function parseSampleRate(mimeType?: string): number {
  const m = String(mimeType || '').match(/rate=(\d+)/i);
  return m ? Number(m[1]) || 24000 : 24000;
}

export default function VoiceLiveModal({
  uiLang,
  selectedMachine,
  onClose,
  onSaveTranscript,
  onDispatchToChat,
}: Props) {
  const isDe = uiLang === 'de';
  const [status, setStatus] = useState<CallStatus>('connecting');
  const [voice, setVoice] = useState<VoiceName>('Kore');
  const [muted, setMuted] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const [turns, setTurns] = useState<VoiceTranscriptTurn[]>([]);
  const [savedToChat, setSavedToChat] = useState(false);
  const [chatPlanReady, setChatPlanReady] = useState(false);
  const [grounding, setGrounding] = useState<GroundingState | null>(null);
  const [toolBusyLabel, setToolBusyLabel] = useState<string | null>(null);
  const [verifiedSources, setVerifiedSources] = useState<string[]>([]);
  const [verifiedChecks, setVerifiedChecks] = useState<EngineeringCheck[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const captureCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const playCtxRef = useRef<AudioContext | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const mutedRef = useRef(false);
  const pendingHangupRef = useRef(false);
  const hangupTimerRef = useRef<number | null>(null);
  const onDispatchRef = useRef(onDispatchToChat);
  const onCloseRef = useRef(onClose);
  const captionsEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  useEffect(() => {
    onDispatchRef.current = onDispatchToChat;
    onCloseRef.current = onClose;
  }, [onDispatchToChat, onClose]);

  useEffect(() => {
    captionsEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [turns]);

  const stopPlaybackQueue = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.stop();
        src.disconnect();
      } catch {
        /* ignore */
      }
    }
    activeSourcesRef.current.clear();
    if (playCtxRef.current) {
      nextPlayTimeRef.current = playCtxRef.current.currentTime;
    }
  }, []);

  const teardownSession = useCallback(() => {
    if (hangupTimerRef.current) {
      window.clearTimeout(hangupTimerRef.current);
      hangupTimerRef.current = null;
    }
    pendingHangupRef.current = false;
    stopPlaybackQueue();
    if (wsRef.current) {
      try {
        wsRef.current.onclose = null;
        wsRef.current.onerror = null;
        wsRef.current.onmessage = null;
        wsRef.current.close();
      } catch {
        /* ignore */
      }
      wsRef.current = null;
    }
    if (processorRef.current) {
      try {
        processorRef.current.disconnect();
      } catch {
        /* ignore */
      }
      processorRef.current = null;
    }
    if (captureCtxRef.current) {
      try {
        void captureCtxRef.current.close();
      } catch {
        /* ignore */
      }
      captureCtxRef.current = null;
    }
    if (micStreamRef.current) {
      for (const track of micStreamRef.current.getTracks()) {
        try {
          track.stop();
        } catch {
          /* ignore */
        }
      }
      micStreamRef.current = null;
    }
    if (playCtxRef.current) {
      try {
        void playCtxRef.current.close();
      } catch {
        /* ignore */
      }
      playCtxRef.current = null;
    }
    setLevel(0);
    setToolBusyLabel(null);
  }, [stopPlaybackQueue]);

  const scheduleGracefulClose = useCallback((delayMs = 700) => {
    if (hangupTimerRef.current) window.clearTimeout(hangupTimerRef.current);
    hangupTimerRef.current = window.setTimeout(() => {
      teardownSession();
      onCloseRef.current();
    }, delayMs);
  }, [teardownSession]);

  const enqueueAudioChunk = useCallback((b64: string, mimeType?: string) => {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (!playCtxRef.current) {
      playCtxRef.current = new AudioCtx({ sampleRate: 24000 });
      nextPlayTimeRef.current = playCtxRef.current.currentTime;
    }
    const ctx = playCtxRef.current;
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const pcmFloat = base64Pcm16ToFloat32(b64);
    if (!pcmFloat.length) return;

    let sumSq = 0;
    for (let i = 0; i < pcmFloat.length; i += 4) sumSq += pcmFloat[i] * pcmFloat[i];
    const rms = Math.sqrt(sumSq / Math.max(1, pcmFloat.length / 4));
    setLevel(Math.min(1, rms * 4.4));
    setToolBusyLabel(null);
    setStatus(pendingHangupRef.current ? 'ending' : 'speaking');

    const rate = parseSampleRate(mimeType);
    const buffer = ctx.createBuffer(1, pcmFloat.length, rate);
    buffer.getChannelData(0).set(pcmFloat);

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.015, nextPlayTimeRef.current);
    nextPlayTimeRef.current = startAt + buffer.duration;

    activeSourcesRef.current.add(src);
    src.onended = () => {
      activeSourcesRef.current.delete(src);
      if (activeSourcesRef.current.size === 0) {
        setLevel(0);
        if (pendingHangupRef.current) {
          scheduleGracefulClose(650);
        } else {
          setStatus((prev) => (prev === 'speaking' ? (mutedRef.current ? 'muted' : 'listening') : prev));
        }
      }
    };
    src.start(startAt);
  }, [scheduleGracefulClose]);

  const appendTranscript = useCallback((role: 'user' | 'model', chunk: string) => {
    if (!chunk) return;
    setTurns((prev) => {
      const last = prev[prev.length - 1];
      if (last && last.role === role) {
        const merged = [...prev];
        merged[merged.length - 1] = { role, text: last.text + chunk };
        return merged;
      }
      return [...prev, { role, text: chunk.trimStart() }];
    });
  }, []);

  const startSession = useCallback(async (selectedVoice: VoiceName) => {
    teardownSession();
    setStatus('connecting');
    setErrorMsg(null);
    setToolBusyLabel(null);

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error(isDe ? 'Mikrofon wird von diesem Browser nicht unterstützt.' : 'Microphone is not supported in this browser.');
      }

      const [stream, session] = await Promise.all([
        navigator.mediaDevices.getUserMedia({
          audio: {
            channelCount: 1,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
          },
        }),
        requestVoiceSession(),
      ]);
      micStreamRef.current = stream;

      if (!session?.ok || !session.voiceToken) {
        throw new Error(isDe ? 'Live-Sprachsession konnte nicht autorisiert werden.' : 'Could not authorize live voice session.');
      }

      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      const playCtx = new AudioCtx({ sampleRate: 24000 });
      if (playCtx.state === 'suspended') await playCtx.resume();
      playCtxRef.current = playCtx;
      nextPlayTimeRef.current = playCtx.currentTime;

      const wsUrl = await buildVoiceWsUrl({
        token: session.voiceToken,
        lang: uiLang,
        voice: selectedVoice,
        machine: selectedMachine?.name !== 'Universal'
          ? `${selectedMachine.name} (${selectedMachine.spindle})`
          : '',
      });

      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onmessage = (ev) => {
        let msg: any;
        try {
          msg = JSON.parse(String(ev.data || ''));
        } catch {
          return;
        }
        if (msg.type === 'ready') {
          if (msg.grounding) setGrounding(msg.grounding);
          setStatus(mutedRef.current ? 'muted' : 'listening');

          const capCtx = new AudioCtx();
          captureCtxRef.current = capCtx;
          const source = capCtx.createMediaStreamSource(stream);
          const processor = capCtx.createScriptProcessor(2048, 1, 1);
          processorRef.current = processor;

          const silentGain = capCtx.createGain();
          silentGain.gain.value = 0;

          processor.onaudioprocess = (audioEv) => {
            if (mutedRef.current || pendingHangupRef.current || ws.readyState !== WebSocket.OPEN) return;
            const input = audioEv.inputBuffer.getChannelData(0);
            if (activeSourcesRef.current.size === 0) {
              let sum = 0;
              for (let i = 0; i < input.length; i += 4) sum += input[i] * input[i];
              const rms = Math.sqrt(sum / Math.max(1, input.length / 4));
              setLevel(Math.min(1, rms * 5.2));
            }
            const pcm16 = downsampleTo16kPcm16(input, capCtx.sampleRate);
            const b64 = int16ToBase64(pcm16);
            ws.send(JSON.stringify({ type: 'audio', data: b64 }));
          };

          source.connect(processor);
          processor.connect(silentGain);
          silentGain.connect(capCtx.destination);
        } else if (msg.type === 'chat_dispatch' && msg.callId && msg.prompt) {
          // Human-at-computer handoff: run full main HAINBUCH chat so photos/BOM/SetupSheet land in chat,
          // then return the reply to Gemini 3.8 Live for a short natural spoken summary!
          setStatus('dispatching');
          setToolBusyLabel(
            isDe
              ? 'Komplette Auslegung mit Bildern & Rüstblatt wird im Chat erstellt…'
              : 'Creating full clamping plan with photos & setup sheet in chat…'
          );
          void (async () => {
            try {
              const reply = await onDispatchRef.current(String(msg.prompt));
              if (reply) setChatPlanReady(true);
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(
                  JSON.stringify({
                    type: 'chat_dispatch_result',
                    callId: msg.callId,
                    ok: Boolean(reply),
                    summary: (reply || '').slice(0, 3200),
                  })
                );
              }
            } catch {
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(
                  JSON.stringify({
                    type: 'chat_dispatch_result',
                    callId: msg.callId,
                    ok: false,
                    summary: '',
                  })
                );
              }
            } finally {
              setToolBusyLabel(null);
            }
          })();
        } else if (msg.type === 'hangup') {
          // AI detected conversation ended -> finish playing goodbye smoothly, then auto-close
          pendingHangupRef.current = true;
          setStatus('ending');
          if (activeSourcesRef.current.size === 0) {
            scheduleGracefulClose(1600);
          } else {
            // Hard fallback in case onended doesn't fire
            scheduleGracefulClose(9000);
          }
        } else if (msg.type === 'tool') {
          if (msg.status === 'running') {
            setToolBusyLabel(msg.label || (isDe ? 'HAINBUCH-Datenbank wird abgefragt…' : 'Querying HAINBUCH database…'));
            setStatus((cur) => (cur === 'dispatching' ? cur : 'checking'));
          } else {
            setToolBusyLabel(null);
            if (Array.isArray(msg.sources) && msg.sources.length) {
              setVerifiedSources(msg.sources);
            }
            if (Array.isArray(msg.checks) && msg.checks.length) {
              setVerifiedChecks(msg.checks);
            }
            setStatus((cur) =>
              cur === 'checking' || cur === 'dispatching'
                ? (mutedRef.current ? 'muted' : 'listening')
                : cur
            );
          }
        } else if (msg.type === 'audio' && msg.data) {
          enqueueAudioChunk(msg.data, msg.mimeType);
        } else if (msg.type === 'transcript' && msg.text) {
          appendTranscript(msg.role === 'user' ? 'user' : 'model', msg.text);
        } else if (msg.type === 'interrupted') {
          stopPlaybackQueue();
          setToolBusyLabel(null);
          if (!pendingHangupRef.current) {
            setStatus(mutedRef.current ? 'muted' : 'listening');
          }
          setLevel(0);
        } else if (msg.type === 'turnComplete') {
          if (pendingHangupRef.current && activeSourcesRef.current.size === 0) {
            scheduleGracefulClose(650);
          }
        } else if (msg.type === 'error') {
          setErrorMsg(msg.error || (isDe ? 'Verbindungsfehler' : 'Connection error'));
          setStatus('error');
        } else if (msg.type === 'closed') {
          setStatus('closed');
        }
      };

      ws.onerror = () => {
        setErrorMsg(isDe ? 'Live-Sprachverbindung fehlgeschlagen.' : 'Live voice connection failed.');
        setStatus('error');
      };

      ws.onclose = (ev) => {
        if (ev.code !== 1000) {
          setStatus((cur) => (cur === 'error' ? cur : 'closed'));
        }
      };
    } catch (err: any) {
      const msg = err?.name === 'NotAllowedError'
        ? (isDe ? 'Mikrofonzugriff wurde verweigert — bitte im Browser erlauben.' : 'Microphone permission denied — please allow access.')
        : (err?.message || (isDe ? 'Sprachberatung konnte nicht gestartet werden.' : 'Could not start voice advisor.'));
      setErrorMsg(msg);
      setStatus('error');
    }
  }, [uiLang, selectedMachine, isDe, teardownSession, enqueueAudioChunk, appendTranscript, stopPlaybackQueue, scheduleGracefulClose]);

  useEffect(() => {
    void startSession(voice);
    return () => {
      teardownSession();
    };
  }, [voice, startSession, teardownSession]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        teardownSession();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, teardownSession]);

  const toggleMute = () => {
    setMuted((prev) => {
      const next = !prev;
      mutedRef.current = next;
      if (next && wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'audioEnd' }));
      }
      if (activeSourcesRef.current.size === 0 && !pendingHangupRef.current) {
        setStatus(next ? 'muted' : 'listening');
      }
      return next;
    });
  };

  const handleSave = () => {
    const cleanTurns = turns
      .map((t) => ({ role: t.role, text: t.text.trim() }))
      .filter((t) => t.text.length > 0);
    if (!cleanTurns.length) return;
    onSaveTranscript(cleanTurns);
    setSavedToChat(true);
  };

  const handleEndAndClose = () => {
    teardownSession();
    onClose();
  };

  const handleOrbClick = () => {
    setPressed(true);
    window.setTimeout(() => setPressed(false), 180);
    if (status === 'speaking') {
      stopPlaybackQueue();
      if (!pendingHangupRef.current) setStatus(mutedRef.current ? 'muted' : 'listening');
    } else if (status === 'listening' || status === 'muted') {
      toggleMute();
    }
  };

  const statusLabel =
    status === 'connecting'
      ? (isDe ? 'Verbindung zur HAINBUCH-Sprachberatung wird aufgebaut…' : 'Connecting to HAINBUCH Voice Advisor…')
      : status === 'dispatching'
        ? (toolBusyLabel || (isDe ? 'Auslegung mit Fotos & Rüstblatt wird im Chat erstellt…' : 'Creating full plan in chat…'))
        : status === 'checking'
          ? (toolBusyLabel || (isDe ? 'HAINBUCH-Datenbank & Physik-Engine werden geprüft…' : 'Checking HAINBUCH database…'))
          : status === 'ending'
            ? (isDe ? 'Vielen Dank — Gespräch wird beendet…' : 'Thank you — ending call…')
            : status === 'speaking'
              ? (isDe ? 'HAINBUCH Advisor antwortet…' : 'HAINBUCH Advisor speaking…')
              : status === 'muted'
                ? (isDe ? 'Mikrofon stummgeschaltet — tippen zum Aktivieren' : 'Microphone muted — tap to unmute')
                : status === 'error'
                  ? (isDe ? 'Verbindung unterbrochen' : 'Connection interrupted')
                  : status === 'closed'
                    ? (isDe ? 'Beratung beendet' : 'Session ended')
                    : (isDe ? 'Hört zu — beschreiben Sie Werkstück, Passung oder Frage' : 'Listening — describe your workpiece or question');

  const isBusy = status === 'connecting' || status === 'checking' || status === 'dispatching';
  const isActiveVoice = status === 'speaking' || status === 'listening' || status === 'ending';
  const coreScale = pressed ? 0.92 : 1 + level * 0.14;
  const innerRingScale = 1 + level * 0.34;
  const outerRingScale = 1 + level * 0.62;
  const eqBars = [0.45, 0.85, 1.0, 0.78, 0.5];

  return (
    <div
      className="fixed inset-0 z-50 bg-neutral-950/55 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label="HAINBUCH Technical Advisor Live Voice"
    >
      <div className="w-full sm:max-w-lg bg-white sm:rounded-2xl rounded-t-2xl border border-neutral-200 border-t-2 border-t-red-600 shadow-2xl overflow-hidden flex flex-col max-h-[92dvh]">
        {/* Executive Industrial Header */}
        <div className="flex items-center justify-between gap-2 px-4 py-3 border-b border-neutral-200/80 bg-neutral-50/90">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-red-50 border border-red-200/70 flex items-center justify-center shrink-0">
              <ColletMark size={18} className="text-red-600" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <h2 className="text-xs font-extrabold tracking-tight text-neutral-900 truncate">
                  HAINBUCH Technical Advisor
                </h2>
                <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                  isActiveVoice || isBusy ? 'bg-emerald-500 animate-pulse' : 'bg-neutral-300'
                }`} />
              </div>
              <p className="text-[10px] text-neutral-500 truncate">
                {isDe ? 'Live-Sprachberatung · Verifizierte HAINBUCH-Datenbasis' : 'Live Voice Advisory · Verified HAINBUCH Knowledge Base'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <select
              value={voice}
              onChange={(e) => setVoice(e.target.value as VoiceName)}
              aria-label={isDe ? 'Stimme wählen' : 'Select voice'}
              className="text-[11px] font-medium text-neutral-700 bg-white border border-neutral-200 rounded-lg px-2 py-1 focus:outline-none focus:border-red-600 cursor-pointer max-w-[138px] sm:max-w-none"
            >
              {VOICE_OPTIONS.map((v) => (
                <option key={v.id} value={v.id}>
                  {isDe ? v.labelDe : v.labelEn}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleEndAndClose}
              aria-label="Close"
              className="w-7 h-7 rounded-lg text-neutral-400 hover:text-neutral-800 hover:bg-neutral-200/60 flex items-center justify-center cursor-pointer"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Verified Data Context Strip */}
        <div className="px-4 py-1.5 bg-white border-b border-neutral-100 flex flex-wrap items-center justify-between gap-2 text-[10px] text-neutral-500">
          <span className="inline-flex items-center gap-1.5 font-medium">
            <Database size={11} className="text-red-600 shrink-0" />
            {grounding ? (
              <span>
                {isDe
                  ? `Datenquelle: ${grounding.catalog} Katalog · ${grounding.shop.toLocaleString('de-DE')} Shop · ISO 286`
                  : `Source: ${grounding.catalog} catalog · ${grounding.shop.toLocaleString('en-US')} shop · ISO 286`}
              </span>
            ) : (
              <span>{isDe ? 'Nur hinterlegte HAINBUCH-Daten' : 'Grounded strictly in HAINBUCH data'}</span>
            )}
          </span>
          {selectedMachine?.name && selectedMachine.name !== 'Universal' && (
            <span className="font-mono text-[10px] px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-700 truncate max-w-[190px]">
              {selectedMachine.name}
            </span>
          )}
        </div>

        {/* Animated HAINBUCH Collet Logo Voice Core */}
        <div className="flex flex-col items-center justify-center py-7 px-5 bg-gradient-to-b from-neutral-50/50 to-white select-none">
          <div className="relative w-36 h-36 flex items-center justify-center">
            {/* Outer voice-reactive precision aura */}
            <div
              className={`absolute inset-2 rounded-full transition-transform duration-100 pointer-events-none ${
                status === 'speaking' || status === 'ending'
                  ? 'bg-red-600/12 ring-1 ring-red-500/25'
                  : isBusy
                    ? 'bg-red-600/8 ring-1 ring-red-400/30'
                    : status === 'listening'
                      ? 'bg-neutral-900/5 ring-1 ring-neutral-300/70'
                      : 'bg-neutral-100/80 ring-1 ring-neutral-200/70'
              }`}
              style={{ transform: `scale(${outerRingScale})` }}
            />

            {/* Precision rotating collet bezel ring (rotates smoothly when active or busy) */}
            <svg
              viewBox="0 0 120 120"
              className={`absolute inset-0 w-full h-full pointer-events-none transition-opacity duration-300 ${
                isBusy
                  ? 'animate-[spin_3s_linear_infinite] opacity-100'
                  : status === 'speaking' || status === 'ending'
                    ? 'animate-[spin_10s_linear_infinite] opacity-100'
                    : status === 'listening'
                      ? 'animate-[spin_22s_linear_infinite] opacity-70'
                      : 'opacity-25'
              }`}
              aria-hidden="true"
            >
              <circle
                cx="60"
                cy="60"
                r="54"
                fill="none"
                stroke={status === 'speaking' || isBusy || status === 'ending' ? '#dc2626' : '#a3a3a3'}
                strokeWidth="1.5"
                strokeDasharray="18 8 6 8"
                strokeLinecap="round"
              />
              <circle
                cx="60"
                cy="60"
                r="47"
                fill="none"
                stroke={status === 'speaking' || status === 'ending' ? '#fca5a5' : '#e5e5e5'}
                strokeWidth="1"
              />
            </svg>

            {/* Inner reactive pulse ring */}
            <div
              className={`absolute inset-6 rounded-full transition-transform duration-75 pointer-events-none ${
                status === 'speaking' || status === 'ending'
                  ? 'bg-red-500/15'
                  : status === 'listening'
                    ? 'bg-red-500/8'
                    : 'bg-transparent'
              }`}
              style={{ transform: `scale(${innerRingScale})` }}
            />

            {/* Tactile Interactive HAINBUCH Emblem Core */}
            <button
              type="button"
              onClick={handleOrbClick}
              className={`relative w-22 h-22 rounded-full flex flex-col items-center justify-center transition-all duration-150 cursor-pointer border-2 shadow-lg ${
                status === 'speaking' || status === 'ending'
                  ? 'bg-gradient-to-br from-red-600 to-red-700 border-red-400/70 text-white shadow-red-600/35'
                  : isBusy
                    ? 'bg-white border-red-500 text-red-600 shadow-red-500/20'
                    : status === 'muted'
                      ? 'bg-neutral-100 border-neutral-300 text-neutral-400 shadow-none'
                      : 'bg-white border-neutral-200 hover:border-red-400 text-red-600 shadow-neutral-900/10'
              }`}
              style={{ transform: `scale(${coreScale})` }}
              title={
                status === 'speaking'
                  ? (isDe ? 'Tippen zum Unterbrechen' : 'Tap to interrupt')
                  : (muted ? (isDe ? 'Mikrofon einschalten' : 'Unmute') : (isDe ? 'Stummschalten' : 'Mute'))
              }
            >
              <ColletMark
                size={38}
                className={`transition-transform duration-300 ${
                  isBusy
                    ? 'animate-[spin_4s_linear_infinite]'
                    : status === 'speaking'
                      ? 'scale-105'
                      : ''
                }`}
              />
              {muted && (
                <span className="absolute -bottom-1 -right-1 w-6 h-6 rounded-full bg-amber-500 text-white border-2 border-white flex items-center justify-center shadow-xs">
                  <MicOff size={11} />
                </span>
              )}
            </button>
          </div>

          {/* Live Reactive Audio Equalizer Bars */}
          <div className="mt-3 flex items-center justify-center gap-1 h-4" aria-hidden="true">
            {eqBars.map((weight, i) => {
              const barH =
                status === 'muted' || status === 'error' || status === 'closed'
                  ? 3
                  : isBusy
                    ? 5 + ((i % 2) * 5)
                    : Math.max(4, Math.min(16, Math.round(4 + level * 16 * weight)));
              return (
                <span
                  key={i}
                  className={`w-1 rounded-full transition-all duration-75 ${
                    status === 'speaking' || status === 'ending' || isBusy
                      ? 'bg-red-600'
                      : status === 'listening'
                        ? 'bg-neutral-800'
                        : 'bg-neutral-300'
                  } ${isBusy ? 'animate-pulse' : ''}`}
                  style={{ height: `${barH}px` }}
                />
              );
            })}
          </div>

          <p className="mt-2.5 text-xs font-semibold text-neutral-800 text-center max-w-sm">
            {statusLabel}
          </p>

          {/* Direct CTA when full answer landed in background chat */}
          {chatPlanReady && (
            <button
              type="button"
              onClick={handleEndAndClose}
              className="mt-2.5 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-red-50 hover:bg-red-100 border border-red-200 text-[11px] font-bold text-red-700 transition-colors cursor-pointer"
            >
              <span>{isDe ? 'Vollständige Auslegung im Chat ansehen' : 'View full clamping plan in chat'}</span>
              <ArrowUpRight size={13} />
            </button>
          )}

          {/* Live Verified Database / Engineering Pills */}
          {(verifiedSources.length > 0 || verifiedChecks.length > 0) && (
            <div className="mt-3 w-full flex flex-wrap items-center justify-center gap-1.5">
              {verifiedSources.map((src) => (
                <span
                  key={src}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-50 border border-emerald-200/80 text-[10px] font-semibold text-emerald-900"
                >
                  <ShieldCheck size={10} className="text-emerald-600 shrink-0" />
                  <span className="truncate max-w-[180px]">{src}</span>
                </span>
              ))}
              {verifiedChecks.map((chk, idx) => (
                <span
                  key={`${chk.id}-${idx}`}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] border ${
                    chk.status === 'warn'
                      ? 'bg-amber-50 border-amber-300 text-amber-900 font-semibold'
                      : 'bg-neutral-50 border-neutral-200 text-neutral-700 font-mono'
                  }`}
                >
                  <span>{chk.label}:</span>
                  <strong>{chk.value}</strong>
                </span>
              ))}
            </div>
          )}

          {errorMsg && (
            <div className="mt-3 flex items-center gap-1.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2 max-w-full">
              <AlertCircle size={14} className="shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {/* Live Protocol / Transcript */}
        <div className="flex-1 min-h-[110px] max-h-[200px] overflow-y-auto scroll-thin px-4 py-3 border-t border-neutral-200/80 bg-neutral-50/40 space-y-2.5">
          {turns.length === 0 ? (
            <p className="text-[11px] text-neutral-400 text-center py-5">
              {isDe
                ? 'Sprechen Sie einfach los — vollständige Auslegungen erscheinen automatisch mit Fotos & Rüstblatt im Chat.'
                : 'Just start speaking — full clamping plans automatically appear in the chat with photos & setup sheet.'}
            </p>
          ) : (
            turns.map((turn, idx) => (
              <div
                key={idx}
                className={`flex flex-col ${turn.role === 'user' ? 'items-end' : 'items-start'}`}
              >
                <span className="text-[9px] font-bold uppercase tracking-wider text-neutral-400 mb-0.5 px-1">
                  {turn.role === 'user' ? (isDe ? 'Sie' : 'You') : 'HAINBUCH Advisor'}
                </span>
                <div
                  className={`max-w-[88%] rounded-xl px-3 py-1.5 text-xs leading-relaxed border ${
                    turn.role === 'user'
                      ? 'bg-neutral-900 text-white border-neutral-900 rounded-br-xs'
                      : 'bg-white text-neutral-800 border-neutral-200/90 rounded-bl-xs shadow-2xs'
                  }`}
                >
                  {turn.text}
                </div>
              </div>
            ))
          )}
          <div ref={captionsEndRef} />
        </div>

        {/* Action Footer */}
        <div className="px-4 py-3 border-t border-neutral-200/80 bg-white flex items-center justify-between gap-2 pb-[max(0.85rem,env(safe-area-inset-bottom))]">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleMute}
              disabled={status === 'connecting' || status === 'error' || status === 'closed' || status === 'ending'}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-40 ${
                muted
                  ? 'bg-amber-50 border-amber-300 text-amber-900'
                  : 'bg-neutral-50 border-neutral-200 text-neutral-700 hover:border-neutral-400'
              }`}
            >
              {muted ? <MicOff size={14} /> : <Mic size={14} />}
              <span>{muted ? (isDe ? 'Stumm' : 'Muted') : (isDe ? 'Mikrofon aktiv' : 'Mic active')}</span>
            </button>

            {(status === 'error' || status === 'closed') && (
              <button
                type="button"
                onClick={() => void startSession(voice)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-neutral-50 border border-neutral-200 hover:border-neutral-400 text-neutral-700 cursor-pointer"
              >
                <RefreshCw size={13} />
                <span>{isDe ? 'Neu verbinden' : 'Reconnect'}</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {turns.length > 0 && !chatPlanReady && (
              <button
                type="button"
                onClick={handleSave}
                disabled={savedToChat}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-neutral-50 border border-neutral-200 hover:border-red-300 hover:text-red-700 disabled:opacity-50 text-neutral-700 transition-colors cursor-pointer"
              >
                <MessageSquarePlus size={14} />
                <span>
                  {savedToChat
                    ? (isDe ? 'Übernommen' : 'Saved')
                    : (isDe ? 'In Chat' : 'Save to chat')}
                </span>
              </button>
            )}
            <button
              type="button"
              onClick={handleEndAndClose}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-red-600 hover:bg-red-700 text-white transition-colors cursor-pointer"
            >
              <PhoneOff size={14} />
              <span>{isDe ? 'Auflegen' : 'Hang up'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
