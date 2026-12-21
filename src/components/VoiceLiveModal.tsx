import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Mic,
  MicOff,
  PhoneOff,
  Keyboard,
  RefreshCw,
  AlertCircle,
  ShieldCheck,
  Maximize2,
  Minimize2,
} from 'lucide-react';
import type { UiLang } from '../i18n';
import type { MachineProfile } from './MachineSelector';
import FredAvatar, { type FredMood } from './FredAvatar';
import {
  requestVoiceSession,
  buildVoiceWsUrl,
  VOICE_OPTIONS,
  type VoiceName,
} from '../lib/voiceApi';

interface Props {
  uiLang: UiLang;
  selectedMachine: MachineProfile;
  recentChatContext?: string;
  onClose: () => void;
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

/**
 * Inline docked HAINBUCH Live Voice Bar — stays directly inside the running normal chat!
 * No separate chat window, no fullscreen overlay blocking your chat messages or product photos.
 */
export default function VoiceLiveModal({
  uiLang,
  selectedMachine,
  recentChatContext,
  onClose,
  onDispatchToChat,
}: Props) {
  const isDe = uiLang === 'de';
  const [status, setStatus] = useState<CallStatus>('connecting');
  const [voice, setVoice] = useState<VoiceName>('Charon');
  const [muted, setMuted] = useState(false);
  const [pressed, setPressed] = useState(false);
  const [ripplePulse, setRipplePulse] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const [liveCaption, setLiveCaption] = useState('');
  const [liveCaptionRole, setLiveCaptionRole] = useState<'user' | 'model' | null>(null);
  const [verifiedBadge, setVerifiedBadge] = useState<string | null>(null);
  const [expandedAvatar, setExpandedAvatar] = useState(false);
  const [analyserNode, setAnalyserNode] = useState<AnalyserNode | null>(null);

  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const captureCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const playCtxRef = useRef<AudioContext | null>(null);
  const playAnalyserRef = useRef<AnalyserNode | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const sessionGenRef = useRef<number>(0);
  const mountedRef = useRef<boolean>(true);
  const mutedRef = useRef(false);
  const pendingHangupRef = useRef(false);
  const hangupAudioStartedRef = useRef(false);
  const hangupTimerRef = useRef<number | null>(null);
  const onDispatchRef = useRef(onDispatchToChat);
  const onCloseRef = useRef(onClose);
  const recentCtxRef = useRef(recentChatContext || '');

  useEffect(() => {
    mountedRef.current = true;
    const t = window.setTimeout(() => setRipplePulse(false), 650);
    return () => {
      mountedRef.current = false;
      window.clearTimeout(t);
    };
  }, []);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

  const selectedMachineRef = useRef(selectedMachine);
  const liveCaptionRoleRef = useRef<'user' | 'model' | null>(null);
  const dropAudioUntilNextTurnRef = useRef(false);

  useEffect(() => {
    selectedMachineRef.current = selectedMachine;
  }, [selectedMachine]);

  useEffect(() => {
    onDispatchRef.current = onDispatchToChat;
    onCloseRef.current = onClose;
    recentCtxRef.current = recentChatContext || '';
  }, [onDispatchToChat, onClose, recentChatContext]);

  const createSafeAudioContext = useCallback((preferredRate?: number): AudioContext => {
    const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
    if (preferredRate) {
      try {
        return new AudioCtx({ sampleRate: preferredRate });
      } catch {
        // Browser / OS audio backend rejected non-native sample rate; fall back to default
      }
    }
    return new AudioCtx();
  }, []);

  const stopPlaybackQueue = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.onended = null;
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
    // Bump generation so any in-flight async startSession() aborts cleanly on resume
    sessionGenRef.current += 1;
    if (hangupTimerRef.current) {
      window.clearTimeout(hangupTimerRef.current);
      hangupTimerRef.current = null;
    }
    pendingHangupRef.current = false;
    hangupAudioStartedRef.current = false;
    stopPlaybackQueue();
    if (wsRef.current) {
      try {
        wsRef.current.onclose = null;
        wsRef.current.onerror = null;
        wsRef.current.onmessage = null;
        wsRef.current.close(1000, 'client_teardown');
      } catch {
        /* ignore */
      }
      wsRef.current = null;
    }
    if (processorRef.current) {
      try {
        processorRef.current.onaudioprocess = null;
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
    if (playAnalyserRef.current) {
      try {
        playAnalyserRef.current.disconnect();
      } catch {
        /* ignore */
      }
      playAnalyserRef.current = null;
    }
    setAnalyserNode(null);
    if (playCtxRef.current) {
      try {
        void playCtxRef.current.close();
      } catch {
        /* ignore */
      }
      playCtxRef.current = null;
    }
    setLevel(0);
  }, [stopPlaybackQueue]);

  const scheduleGracefulClose = useCallback((delayMs = 700) => {
    if (hangupTimerRef.current) window.clearTimeout(hangupTimerRef.current);
    hangupTimerRef.current = window.setTimeout(() => {
      teardownSession();
      onCloseRef.current();
    }, delayMs);
  }, [teardownSession]);

  const ensurePlayAnalyser = useCallback((ctx: AudioContext): AnalyserNode => {
    if (playAnalyserRef.current && playAnalyserRef.current.context === ctx) {
      return playAnalyserRef.current;
    }
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.12;
    analyser.connect(ctx.destination);
    playAnalyserRef.current = analyser;
    setAnalyserNode(analyser);
    return analyser;
  }, []);

  const enqueueAudioChunk = useCallback((b64: string, mimeType?: string) => {
    if (dropAudioUntilNextTurnRef.current) return;
    if (!playCtxRef.current) {
      playCtxRef.current = createSafeAudioContext(24000);
      nextPlayTimeRef.current = playCtxRef.current.currentTime;
    }
    const ctx = playCtxRef.current;
    const analyser = ensurePlayAnalyser(ctx);
    if (ctx.state === 'suspended') {
      void ctx.resume();
    }

    const pcmFloat = base64Pcm16ToFloat32(b64);
    if (!pcmFloat.length) return;

    let sumSq = 0;
    for (let i = 0; i < pcmFloat.length; i += 4) sumSq += pcmFloat[i] * pcmFloat[i];
    const rms = Math.sqrt(sumSq / Math.max(1, pcmFloat.length / 4));
    setLevel(Math.min(1, rms * 4.4));
    setStatus(pendingHangupRef.current ? 'ending' : 'speaking');

    const rate = parseSampleRate(mimeType);
    const buffer = ctx.createBuffer(1, pcmFloat.length, rate);
    buffer.getChannelData(0).set(pcmFloat);

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(analyser);

    const now = ctx.currentTime;
    const startAt = Math.max(now + 0.015, nextPlayTimeRef.current);
    nextPlayTimeRef.current = startAt + buffer.duration;

    if (pendingHangupRef.current) {
      hangupAudioStartedRef.current = true;
      const remainingMs = Math.max(0, Math.ceil((nextPlayTimeRef.current - now) * 1000));
      scheduleGracefulClose(remainingMs + 3500);
    }

    activeSourcesRef.current.add(src);
    src.onended = () => {
      activeSourcesRef.current.delete(src);
      if (activeSourcesRef.current.size === 0) {
        setLevel(0);
        if (pendingHangupRef.current) {
          scheduleGracefulClose(700);
        } else {
          setStatus((prev) => (prev === 'speaking' ? (mutedRef.current ? 'muted' : 'listening') : prev));
        }
      }
    };
    src.start(startAt);
  }, [scheduleGracefulClose, ensurePlayAnalyser, createSafeAudioContext]);

  const startSession = useCallback(async (selectedVoice: VoiceName) => {
    teardownSession();
    const gen = ++sessionGenRef.current;
    const isStale = () => !mountedRef.current || sessionGenRef.current !== gen;

    setStatus('connecting');
    setErrorMsg(null);
    setLiveCaption('');
    liveCaptionRoleRef.current = null;
    setLiveCaptionRole(null);
    dropAudioUntilNextTurnRef.current = false;

    try {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        throw new Error(isDe ? 'Mikrofon wird von diesem Browser nicht unterstützt.' : 'Microphone is not supported in this browser.');
      }

      // Use allSettled so a rejected requestVoiceSession() NEVER leaks an open hardware MediaStream
      const [micRes, sessRes] = await Promise.allSettled([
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

      const stream = micRes.status === 'fulfilled' ? micRes.value : null;
      if (micRes.status === 'rejected') {
        throw micRes.reason;
      }
      if (sessRes.status === 'rejected') {
        if (stream) {
          for (const track of stream.getTracks()) {
            try { track.stop(); } catch {}
          }
        }
        throw sessRes.reason;
      }
      const session = sessRes.value;

      // Critical guard: if teardown/remount/voice-switch happened while awaiting mic/ticket,
      // stop the newly acquired stream immediately and NEVER open an orphaned WebSocket!
      if (!stream || isStale()) {
        if (stream) {
          for (const track of stream.getTracks()) {
            try { track.stop(); } catch { /* ignore */ }
          }
        }
        return;
      }

      micStreamRef.current = stream;

      if (!session?.ok || !session.voiceToken) {
        throw new Error(isDe ? 'Live-Sprachsession konnte nicht autorisiert werden.' : 'Could not authorize live voice session.');
      }

      const playCtx = createSafeAudioContext(24000);
      if (playCtx.state === 'suspended') await playCtx.resume();
      if (isStale()) {
        try { void playCtx.close(); } catch { /* ignore */ }
        for (const track of stream.getTracks()) {
          try { track.stop(); } catch { /* ignore */ }
        }
        return;
      }
      playCtxRef.current = playCtx;
      nextPlayTimeRef.current = playCtx.currentTime;
      ensurePlayAnalyser(playCtx);

      const curMachine = selectedMachineRef.current;
      const isGenericUniversal =
        !curMachine ||
        curMachine.id === 'univ-all' ||
        curMachine.category === 'universal' ||
        /^universal\b/i.test(curMachine.name || '');

      const wsUrl = await buildVoiceWsUrl({
        token: session.voiceToken,
        lang: uiLang,
        voice: selectedVoice,
        machine: !isGenericUniversal
          ? `${curMachine.name} (${curMachine.spindle})`
          : '',
      });

      if (isStale()) {
        try { void playCtx.close(); } catch { /* ignore */ }
        for (const track of stream.getTracks()) {
          try { track.stop(); } catch { /* ignore */ }
        }
        return;
      }

      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onmessage = (ev) => {
        if (isStale() || wsRef.current !== ws) {
          try { ws.close(1000, 'stale_socket'); } catch { /* ignore */ }
          return;
        }
        let msg: any;
        try {
          msg = JSON.parse(String(ev.data || ''));
        } catch {
          return;
        }
        if (msg.type === 'replaced') {
          teardownSession();
          setStatus('closed');
          return;
        }
        if (msg.type === 'ready') {
          setStatus(mutedRef.current ? 'muted' : 'listening');

          // Silently share the running normal chat context so this continues the SAME conversation
          if (recentCtxRef.current.trim()) {
            ws.send(JSON.stringify({ type: 'chat_context', summary: recentCtxRef.current }));
          }

          // Clean up any prior capture nodes if a duplicate 'ready' event arrives
          if (processorRef.current) {
            try { processorRef.current.onaudioprocess = null; processorRef.current.disconnect(); } catch {}
            processorRef.current = null;
          }
          if (captureCtxRef.current) {
            try { void captureCtxRef.current.close(); } catch {}
            captureCtxRef.current = null;
          }

          const capCtx = createSafeAudioContext();
          captureCtxRef.current = capCtx;
          if (capCtx.state === 'suspended') {
            void capCtx.resume().catch(() => {});
          }
          const source = capCtx.createMediaStreamSource(stream);
          const processor = capCtx.createScriptProcessor(2048, 1, 1);
          processorRef.current = processor;

          const silentGain = capCtx.createGain();
          silentGain.gain.value = 0;

          processor.onaudioprocess = (audioEv) => {
            if (isStale() || wsRef.current !== ws || mutedRef.current || pendingHangupRef.current || ws.readyState !== WebSocket.OPEN) return;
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
          // Enter the spoken question directly into the running normal chat right above this bar!
          setStatus('dispatching');
          setVerifiedBadge(isDe ? 'Eingabe im Chat läuft…' : 'Sending to chat…');
          void (async () => {
            try {
              const reply = await onDispatchRef.current(String(msg.prompt));
              if (isStale() || wsRef.current !== ws) return;
              if (reply) {
                setVerifiedBadge(isDe ? 'Antwort im Chat bereit' : 'Answer live in chat');
              }
              if (ws.readyState === WebSocket.OPEN) {
                ws.send(
                  JSON.stringify({
                    type: 'chat_dispatch_result',
                    callId: msg.callId,
                    ok: Boolean(reply),
                    summary: (reply || '').slice(0, 11500),
                  })
                );
              }
            } catch {
              if (!isStale() && wsRef.current === ws && ws.readyState === WebSocket.OPEN) {
                ws.send(
                  JSON.stringify({
                    type: 'chat_dispatch_result',
                    callId: msg.callId,
                    ok: false,
                    summary: '',
                  })
                );
              }
            }
          })();
        } else if (msg.type === 'hangup') {
          pendingHangupRef.current = true;
          hangupAudioStartedRef.current = false;
          setStatus('ending');
          scheduleGracefulClose(activeSourcesRef.current.size === 0 ? 7000 : 9000);
        } else if (msg.type === 'tool') {
          if (msg.status === 'running') {
            setStatus((cur) => (cur === 'dispatching' ? cur : 'checking'));
          } else {
            if (Array.isArray(msg.sources) && msg.sources.length) {
              setVerifiedBadge(msg.sources[0]);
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
          const role = msg.role === 'user' ? 'user' : 'model';
          if (role === 'user') dropAudioUntilNextTurnRef.current = false;
          if (liveCaptionRoleRef.current !== role) {
            liveCaptionRoleRef.current = role;
            setLiveCaptionRole(role);
            setLiveCaption(String(msg.text).trimStart());
          } else {
            setLiveCaption((prev) => (prev + String(msg.text)).slice(-180));
          }
        } else if (msg.type === 'interrupted') {
          dropAudioUntilNextTurnRef.current = false;
          stopPlaybackQueue();
          if (!pendingHangupRef.current) {
            setStatus(mutedRef.current ? 'muted' : 'listening');
          }
          setLevel(0);
        } else if (msg.type === 'turnComplete') {
          dropAudioUntilNextTurnRef.current = false;
          if (pendingHangupRef.current && activeSourcesRef.current.size === 0) {
            scheduleGracefulClose(hangupAudioStartedRef.current ? 650 : 1800);
          }
        } else if (msg.type === 'error') {
          setErrorMsg(msg.error || (isDe ? 'Verbindungsfehler' : 'Connection error'));
          setStatus('error');
        } else if (msg.type === 'closed') {
          setStatus('closed');
        }
      };

      ws.onerror = () => {
        if (isStale() || wsRef.current !== ws) return;
        setErrorMsg(isDe ? 'Live-Sprachverbindung fehlgeschlagen.' : 'Live voice connection failed.');
        setStatus('error');
      };

      ws.onclose = (ev) => {
        if (isStale() || wsRef.current !== ws) return;
        if (ev.code !== 1000) {
          setStatus((cur) => (cur === 'error' ? cur : 'closed'));
        }
      };
    } catch (err: any) {
      if (isStale()) return;
      const msg = err?.name === 'NotAllowedError'
        ? (isDe ? 'Mikrofonzugriff verweigert — bitte im Browser erlauben.' : 'Microphone permission denied.')
        : (err?.message || (isDe ? 'Sprachmodus konnte nicht gestartet werden.' : 'Could not start voice mode.'));
      setErrorMsg(msg);
      setStatus('error');
    }
  }, [uiLang, isDe, teardownSession, enqueueAudioChunk, stopPlaybackQueue, scheduleGracefulClose, createSafeAudioContext, ensurePlayAnalyser]);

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
    const onUnload = () => teardownSession();
    window.addEventListener('keydown', onKey);
    window.addEventListener('beforeunload', onUnload);
    window.addEventListener('pagehide', onUnload);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('beforeunload', onUnload);
      window.removeEventListener('pagehide', onUnload);
    };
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

  const handleOrbClick = () => {
    setPressed(true);
    setRipplePulse(true);
    window.setTimeout(() => setPressed(false), 180);
    window.setTimeout(() => setRipplePulse(false), 550);
    if (status === 'speaking') {
      dropAudioUntilNextTurnRef.current = true;
      stopPlaybackQueue();
      if (wsRef.current?.readyState === WebSocket.OPEN) {
        wsRef.current.send(JSON.stringify({ type: 'interrupt' }));
      }
      if (!pendingHangupRef.current) setStatus(mutedRef.current ? 'muted' : 'listening');
    } else if (status === 'listening' || status === 'muted') {
      toggleMute();
    }
  };

  const handleEndAndClose = () => {
    teardownSession();
    onClose();
  };

  const statusLabel =
    status === 'connecting'
      ? (isDe ? 'Verbinde mit Fred…' : 'Connecting to Fred…')
      : status === 'dispatching'
        ? (isDe ? 'Fred trägt Frage in den Chat ein…' : 'Fred is posting to your chat…')
        : status === 'checking'
          ? (isDe ? 'Fred prüft HAINBUCH-Daten…' : 'Fred is checking HAINBUCH data…')
          : status === 'ending'
            ? (isDe ? 'Gespräch wird beendet…' : 'Ending call…')
            : status === 'speaking'
              ? (isDe ? 'Fred spricht…' : 'Fred is speaking…')
              : status === 'muted'
                ? (isDe ? 'Mikrofon stumm' : 'Mic muted')
                : status === 'error'
                  ? (isDe ? 'Verbindung unterbrochen' : 'Disconnected')
                  : status === 'closed'
                    ? (isDe ? 'Beendet' : 'Ended')
                    : (isDe ? 'Fred hört zu — einfach sprechen' : 'Fred is listening — speak naturally');

  const isBusy = status === 'connecting' || status === 'checking' || status === 'dispatching';
  const fredMood: FredMood =
    status === 'speaking' || status === 'ending'
      ? 'speaking'
      : isBusy
        ? 'thinking'
        : status === 'muted'
          ? 'muted'
          : status === 'listening'
            ? 'listening'
            : 'idle';
  const eqBars = [0.45, 0.85, 1.0, 0.78, 0.5];

  return (
    <div
      className="no-print shrink-0 bg-white border-t-2 border-t-red-600 shadow-[0_-8px_28px_-10px_rgba(0,0,0,0.12)] px-3 sm:px-6 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:py-3 animate-fade-in"
      role="region"
      aria-label="Fred · HAINBUCH Live Voice Bar"
    >
      {/* Optional Expanded Video-Call Portrait Stage */}
      {expandedAvatar && (
        <div className="measure mb-3 flex flex-col items-center justify-center relative py-2 bg-gradient-to-b from-neutral-50 to-white rounded-2xl border border-neutral-200/80">
          <button
            type="button"
            onClick={() => setExpandedAvatar(false)}
            title={isDe ? 'Verkleinern' : 'Minimize'}
            className="absolute top-2 right-2 w-7 h-7 rounded-lg bg-white border border-neutral-200 hover:border-red-300 text-neutral-600 hover:text-red-600 flex items-center justify-center cursor-pointer transition-colors"
          >
            <Minimize2 size={13} />
          </button>
          <FredAvatar
            mood={fredMood}
            analyser={analyserNode}
            speakLevel={status === 'speaking' || status === 'ending' ? level : 0}
            userLevel={status === 'listening' ? level : 0}
            size={320}
            shape="rounded"
            onClick={handleOrbClick}
            title={
              status === 'speaking'
                ? (isDe ? 'Tippen zum Unterbrechen' : 'Tap to interrupt')
                : (muted ? (isDe ? 'Mikrofon einschalten' : 'Unmute') : (isDe ? 'Stummschalten' : 'Mute'))
            }
          />
          <div className="mt-2 flex items-center gap-2 text-xs font-bold text-neutral-900">
            <span
              className={`w-2 h-2 rounded-full ${
                fredMood === 'speaking'
                  ? 'bg-red-600 animate-pulse'
                  : fredMood === 'listening'
                    ? 'bg-emerald-500 animate-pulse'
                    : fredMood === 'thinking'
                      ? 'bg-amber-500 animate-pulse'
                      : 'bg-neutral-400'
              }`}
            />
            <span>Fred · HAINBUCH Technical Advisor</span>
          </div>
        </div>
      )}

      <div className="measure flex items-center gap-3 sm:gap-4">
        {/* Living Human-Like Lip-Syncing Fred Avatar */}
        {!expandedAvatar && (
          <div className="relative shrink-0 select-none">
            {ripplePulse && (
              <span className="absolute -inset-1 rounded-2xl bg-red-600/20 animate-ping pointer-events-none" />
            )}
            <div className={pressed ? 'scale-95 transition-transform' : 'transition-transform'}>
              <FredAvatar
                mood={fredMood}
                analyser={analyserNode}
                speakLevel={status === 'speaking' || status === 'ending' ? level : 0}
                userLevel={status === 'listening' ? level : 0}
                size={148}
                shape="rounded"
                onClick={handleOrbClick}
                title={
                  status === 'speaking'
                    ? (isDe ? 'Tippen zum Unterbrechen' : 'Tap to interrupt')
                    : (muted ? (isDe ? 'Mikrofon einschalten' : 'Unmute') : (isDe ? 'Stummschalten' : 'Mute'))
                }
              />
            </div>
            {muted && (
              <span className="absolute -bottom-1 -right-1 w-5 h-5 rounded-full bg-amber-500 text-white border-2 border-white flex items-center justify-center shadow-xs pointer-events-none">
                <MicOff size={10} />
              </span>
            )}
            <button
              type="button"
              onClick={() => setExpandedAvatar(true)}
              title={isDe ? 'Fred größer anzeigen' : 'Enlarge Fred'}
              aria-label={isDe ? 'Fred vergrößern' : 'Enlarge Fred'}
              className="absolute -top-1.5 -right-1.5 w-6 h-6 rounded-full bg-white/95 border border-neutral-200 hover:border-red-400 text-neutral-600 hover:text-red-600 shadow-xs flex items-center justify-center cursor-pointer transition-colors"
            >
              <Maximize2 size={10} />
            </button>
          </div>
        )}

        {/* Status, Live 1-line Caption & Reactive Equalizer */}
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <span className="text-xs font-bold text-neutral-900 truncate">{statusLabel}</span>
            <div className="flex items-center gap-0.5 h-3.5" aria-hidden="true">
              {eqBars.map((weight, i) => {
                const barH =
                  status === 'muted' || status === 'error' || status === 'closed'
                    ? 3
                    : isBusy
                      ? 4 + ((i % 2) * 4)
                      : Math.max(3, Math.min(13, Math.round(3 + level * 14 * weight)));
                return (
                  <span
                    key={i}
                    className={`w-0.5 rounded-full transition-all duration-75 ${
                      status === 'speaking' || status === 'ending' || isBusy
                        ? 'bg-red-600'
                        : status === 'listening'
                          ? 'bg-neutral-700'
                          : 'bg-neutral-300'
                    }`}
                    style={{ height: `${barH}px` }}
                  />
                );
              })}
            </div>
            {verifiedBadge && (
              <span className="hidden sm:inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200/80 text-[10px] font-semibold text-emerald-800 truncate max-w-[170px]">
                <ShieldCheck size={10} className="text-emerald-600 shrink-0" />
                <span className="truncate">{verifiedBadge}</span>
              </span>
            )}
          </div>

          {errorMsg ? (
            <p className="mt-0.5 text-[11px] text-red-600 flex items-center gap-1 truncate">
              <AlertCircle size={11} className="shrink-0" />
              <span className="truncate">{errorMsg}</span>
            </p>
          ) : (
            <p className="mt-0.5 text-[11px] text-neutral-500 truncate">
              {liveCaption
                ? `${liveCaptionRole === 'user' ? (isDe ? 'Sie: ' : 'You: ') : ''}${liveCaption}`
                : (isDe
                    ? 'Antworten erscheinen direkt oben im Chat · „Tschüss“ legt automatisch auf'
                    : 'Answers appear live in your chat above · Say goodbye to hang up')}
            </p>
          )}
        </div>

        {/* Compact Controls */}
        <div className="flex items-center gap-1.5 shrink-0">
          <select
            value={voice}
            onChange={(e) => setVoice(e.target.value as VoiceName)}
            aria-label={isDe ? 'Stimme wählen' : 'Select voice'}
            className="hidden md:block text-[11px] font-medium text-neutral-600 bg-neutral-50 border border-neutral-200 rounded-lg px-2 py-1.5 focus:outline-none focus:border-red-600 cursor-pointer"
          >
            {VOICE_OPTIONS.map((v) => (
              <option key={v.id} value={v.id}>
                {isDe ? v.labelDe : v.labelEn}
              </option>
            ))}
          </select>

          {(status === 'error' || status === 'closed') ? (
            <button
              type="button"
              onClick={() => void startSession(voice)}
              title={isDe ? 'Neu verbinden' : 'Reconnect'}
              className="flex items-center justify-center w-9 h-9 rounded-full bg-neutral-100 hover:bg-neutral-200 text-neutral-700 transition-colors cursor-pointer"
            >
              <RefreshCw size={15} />
            </button>
          ) : (
            <button
              type="button"
              onClick={toggleMute}
              disabled={status === 'connecting' || status === 'ending'}
              title={muted ? (isDe ? 'Mikrofon aktivieren' : 'Unmute') : (isDe ? 'Stummschalten' : 'Mute')}
              aria-label={muted ? 'Unmute' : 'Mute'}
              className={`flex items-center justify-center w-9 h-9 rounded-full border transition-colors cursor-pointer disabled:opacity-40 ${
                muted
                  ? 'bg-amber-50 border-amber-300 text-amber-800'
                  : 'bg-neutral-50 border-neutral-200 text-neutral-700 hover:border-neutral-400'
              }`}
            >
              {muted ? <MicOff size={15} /> : <Mic size={15} />}
            </button>
          )}

          <button
            type="button"
            onClick={handleEndAndClose}
            title={isDe ? 'Auflegen & zurück zur Tastatur' : 'Hang up & back to keyboard'}
            aria-label={isDe ? 'Auflegen' : 'Hang up'}
            className="flex items-center justify-center gap-1.5 h-9 px-3 rounded-full bg-red-600 hover:bg-red-700 text-white text-xs font-bold transition-colors cursor-pointer shadow-xs"
          >
            <PhoneOff size={14} />
            <span className="hidden sm:inline">{isDe ? 'Auflegen' : 'End'}</span>
            <Keyboard size={13} className="sm:hidden opacity-85" />
          </button>
        </div>
      </div>
    </div>
  );
}
