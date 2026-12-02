import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  Mic,
  MicOff,
  PhoneOff,
  X,
  Volume2,
  MessageSquarePlus,
  RefreshCw,
  AlertCircle,
} from 'lucide-react';
import type { UiLang } from '../i18n';
import type { MachineProfile } from './MachineSelector';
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
}

type CallStatus = 'connecting' | 'listening' | 'speaking' | 'muted' | 'error' | 'closed';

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
}: Props) {
  const isDe = uiLang === 'de';
  const [status, setStatus] = useState<CallStatus>('connecting');
  const [activeModel, setActiveModel] = useState('gemini-3.8-live');
  const [voice, setVoice] = useState<VoiceName>('Aoede');
  const [muted, setMuted] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [level, setLevel] = useState(0);
  const [turns, setTurns] = useState<VoiceTranscriptTurn[]>([]);
  const [savedToChat, setSavedToChat] = useState(false);

  const wsRef = useRef<WebSocket | null>(null);
  const micStreamRef = useRef<MediaStream | null>(null);
  const captureCtxRef = useRef<AudioContext | null>(null);
  const processorRef = useRef<ScriptProcessorNode | null>(null);
  const playCtxRef = useRef<AudioContext | null>(null);
  const nextPlayTimeRef = useRef<number>(0);
  const activeSourcesRef = useRef<Set<AudioBufferSourceNode>>(new Set());
  const mutedRef = useRef(false);
  const captionsEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mutedRef.current = muted;
  }, [muted]);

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
  }, [stopPlaybackQueue]);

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
    setLevel(Math.min(1, rms * 4.5));
    setStatus('speaking');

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
        setStatus((prev) => (prev === 'speaking' ? (mutedRef.current ? 'muted' : 'listening') : prev));
        setLevel(0);
      }
    };
    src.start(startAt);
  }, []);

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
      if (session.model) setActiveModel(session.model);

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
          if (msg.model) setActiveModel(msg.model);
          setStatus(mutedRef.current ? 'muted' : 'listening');

          // Start streaming microphone PCM once Gemini Live reports setupComplete
          const capCtx = new AudioCtx();
          captureCtxRef.current = capCtx;
          const source = capCtx.createMediaStreamSource(stream);
          const processor = capCtx.createScriptProcessor(2048, 1, 1);
          processorRef.current = processor;

          // Silent sink node keeps ScriptProcessor ticking without audio loopback
          const silentGain = capCtx.createGain();
          silentGain.gain.value = 0;

          processor.onaudioprocess = (audioEv) => {
            if (mutedRef.current || ws.readyState !== WebSocket.OPEN) return;
            const input = audioEv.inputBuffer.getChannelData(0);
            if (activeSourcesRef.current.size === 0) {
              let sum = 0;
              for (let i = 0; i < input.length; i += 4) sum += input[i] * input[i];
              const rms = Math.sqrt(sum / Math.max(1, input.length / 4));
              setLevel(Math.min(1, rms * 5.5));
            }
            const pcm16 = downsampleTo16kPcm16(input, capCtx.sampleRate);
            const b64 = int16ToBase64(pcm16);
            ws.send(JSON.stringify({ type: 'audio', data: b64 }));
          };

          source.connect(processor);
          processor.connect(silentGain);
          silentGain.connect(capCtx.destination);
        } else if (msg.type === 'audio' && msg.data) {
          enqueueAudioChunk(msg.data, msg.mimeType);
        } else if (msg.type === 'transcript' && msg.text) {
          appendTranscript(msg.role === 'user' ? 'user' : 'model', msg.text);
        } else if (msg.type === 'interrupted') {
          stopPlaybackQueue();
          setStatus(mutedRef.current ? 'muted' : 'listening');
          setLevel(0);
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
        : (err?.message || (isDe ? 'Sprachmodus konnte nicht gestartet werden.' : 'Could not start voice session.'));
      setErrorMsg(msg);
      setStatus('error');
    }
  }, [uiLang, selectedMachine, isDe, teardownSession, enqueueAudioChunk, appendTranscript, stopPlaybackQueue]);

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
      if (activeSourcesRef.current.size === 0) {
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

  const statusLabel =
    status === 'connecting'
      ? (isDe ? 'Verbinde mit Gemini 3.8 Live…' : 'Connecting to Gemini 3.8 Live…')
      : status === 'speaking'
        ? (isDe ? 'HAINBUCH Advisor spricht…' : 'HAINBUCH Advisor speaking…')
        : status === 'muted'
          ? (isDe ? 'Mikrofon stummgeschaltet' : 'Microphone muted')
          : status === 'error'
            ? (isDe ? 'Verbindung unterbrochen' : 'Connection interrupted')
            : status === 'closed'
              ? (isDe ? 'Gespräch beendet' : 'Session ended')
              : (isDe ? 'Hört zu — einfach lossprechen' : 'Listening — speak naturally');

  const orbScale = 1 + level * 0.28;
  const ringScale = 1 + level * 0.65;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-end sm:items-center justify-center p-0 sm:p-4 animate-fade-in"
      role="dialog"
      aria-modal="true"
      aria-label="HAINBUCH Live Voice"
    >
      <div className="w-full sm:max-w-md bg-white sm:rounded-3xl rounded-t-3xl border border-neutral-200 shadow-2xl overflow-hidden flex flex-col max-h-[90dvh]">
        {/* Header */}
        <div className="flex items-center justify-between px-4 py-3 border-b border-neutral-100 bg-neutral-50/70">
          <div className="flex items-center gap-2 min-w-0">
            <span className={`w-2 h-2 rounded-full shrink-0 ${
              status === 'listening' || status === 'speaking'
                ? 'bg-emerald-500 animate-pulse'
                : status === 'connecting'
                  ? 'bg-amber-400 animate-pulse'
                  : 'bg-neutral-300'
            }`} />
            <span className="text-xs font-bold text-neutral-900 truncate">
              HAINBUCH Live Voice
            </span>
            <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-red-50 text-red-700 border border-red-200/70 shrink-0">
              {activeModel}
            </span>
          </div>
          <div className="flex items-center gap-1">
            <select
              value={voice}
              onChange={(e) => setVoice(e.target.value as VoiceName)}
              aria-label={isDe ? 'Stimme wählen' : 'Select voice'}
              className="text-[11px] font-medium text-neutral-600 bg-white border border-neutral-200 rounded-lg px-2 py-1 focus:outline-none focus:border-red-500 cursor-pointer"
            >
              {VOICE_OPTIONS.map((v) => (
                <option key={v.id} value={v.id}>{v.label}</option>
              ))}
            </select>
            <button
              type="button"
              onClick={handleEndAndClose}
              aria-label="Close"
              className="w-7 h-7 rounded-lg text-neutral-400 hover:text-neutral-700 hover:bg-neutral-100 flex items-center justify-center cursor-pointer"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        {/* Center Voice Orb */}
        <div className="flex flex-col items-center justify-center py-7 px-6 bg-gradient-to-b from-white to-neutral-50/60">
          <div className="relative w-32 h-32 flex items-center justify-center">
            {/* Outer reactive aura */}
            <div
              className={`absolute inset-0 rounded-full transition-transform duration-75 ${
                status === 'speaking'
                  ? 'bg-red-500/15'
                  : status === 'listening'
                    ? 'bg-emerald-500/12'
                    : 'bg-neutral-200/40'
              }`}
              style={{ transform: `scale(${ringScale})` }}
            />
            {/* Core orb */}
            <button
              type="button"
              onClick={() => {
                if (status === 'speaking') {
                  stopPlaybackQueue();
                  setStatus(mutedRef.current ? 'muted' : 'listening');
                } else {
                  toggleMute();
                }
              }}
              className={`relative w-24 h-24 rounded-full shadow-lg flex items-center justify-center transition-all duration-100 cursor-pointer ${
                status === 'speaking'
                  ? 'bg-gradient-to-br from-red-600 to-red-700 text-white shadow-red-600/30'
                  : status === 'listening'
                    ? 'bg-gradient-to-br from-neutral-900 to-neutral-800 text-white shadow-neutral-900/20'
                    : status === 'muted'
                      ? 'bg-neutral-200 text-neutral-500'
                      : 'bg-neutral-100 text-neutral-500'
              }`}
              style={{ transform: `scale(${orbScale})` }}
              title={status === 'speaking' ? (isDe ? 'Unterbrechen' : 'Interrupt') : (muted ? 'Unmute' : 'Mute')}
            >
              {status === 'speaking' ? (
                <Volume2 size={32} />
              ) : muted ? (
                <MicOff size={30} />
              ) : (
                <Mic size={30} />
              )}
            </button>
          </div>

          <p className="mt-4 text-xs font-semibold text-neutral-700 text-center">{statusLabel}</p>
          {selectedMachine?.name && selectedMachine.name !== 'Universal' && (
            <p className="mt-0.5 text-[10px] text-neutral-400">
              {selectedMachine.name} · {selectedMachine.spindle}
            </p>
          )}
          {errorMsg && (
            <div className="mt-3 flex items-center gap-1.5 text-xs text-red-700 bg-red-50 border border-red-200 rounded-xl px-3 py-2 max-w-full">
              <AlertCircle size={14} className="shrink-0" />
              <span>{errorMsg}</span>
            </div>
          )}
        </div>

        {/* Live Captions Feed */}
        <div className="flex-1 min-h-[120px] max-h-[210px] overflow-y-auto scroll-thin px-4 py-3 border-t border-neutral-100 bg-white space-y-2">
          {turns.length === 0 ? (
            <p className="text-xs text-neutral-400 text-center py-6">
              {isDe
                ? 'Live-Untertitel erscheinen hier, sobald Sie sprechen…'
                : 'Live captions will appear here as you speak…'}
            </p>
          ) : (
            turns.map((turn, idx) => (
              <div
                key={idx}
                className={`flex ${turn.role === 'user' ? 'justify-end' : 'justify-start'}`}
              >
                <div
                  className={`max-w-[85%] rounded-2xl px-3 py-1.5 text-xs leading-relaxed ${
                    turn.role === 'user'
                      ? 'bg-neutral-900 text-white rounded-br-sm'
                      : 'bg-neutral-100 text-neutral-800 rounded-bl-sm'
                  }`}
                >
                  {turn.text}
                </div>
              </div>
            ))
          )}
          <div ref={captionsEndRef} />
        </div>

        {/* Bottom Controls */}
        <div className="px-4 py-3.5 border-t border-neutral-100 bg-neutral-50/80 flex items-center justify-between gap-2 pb-[max(0.85rem,env(safe-area-inset-bottom))]">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={toggleMute}
              disabled={status === 'connecting' || status === 'error' || status === 'closed'}
              className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-40 ${
                muted
                  ? 'bg-amber-50 border-amber-300 text-amber-800'
                  : 'bg-white border-neutral-200 text-neutral-700 hover:border-neutral-400'
              }`}
            >
              {muted ? <MicOff size={14} /> : <Mic size={14} />}
              <span>{muted ? (isDe ? 'Stumm' : 'Muted') : (isDe ? 'Mikro an' : 'Mic on')}</span>
            </button>

            {(status === 'error' || status === 'closed') && (
              <button
                type="button"
                onClick={() => void startSession(voice)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-neutral-200 hover:border-neutral-400 text-neutral-700 cursor-pointer"
              >
                <RefreshCw size={13} />
                <span>{isDe ? 'Neu verbinden' : 'Reconnect'}</span>
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            {turns.length > 0 && (
              <button
                type="button"
                onClick={handleSave}
                disabled={savedToChat}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-neutral-200 hover:border-red-300 hover:text-red-700 disabled:opacity-50 text-neutral-700 transition-colors cursor-pointer"
              >
                <MessageSquarePlus size={14} />
                <span>
                  {savedToChat
                    ? (isDe ? 'Gespeichert' : 'Saved')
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
              <span>{isDe ? 'Beenden' : 'End'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
