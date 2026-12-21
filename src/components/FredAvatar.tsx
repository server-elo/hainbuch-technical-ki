import React, { useEffect, useRef, useState } from 'react';

export type FredMood =
  | 'idle'
  | 'typing'
  | 'listening'
  | 'thinking'
  | 'explaining'
  | 'happy'
  | 'speaking'
  | 'muted';

type MouthFrame = 'idle' | 'closed' | 'mid' | 'open' | 'round';
type EyeOverlay = 'none' | 'blink' | 'think';

const MOUTH_URLS: Record<MouthFrame, string> = {
  idle: '/avatar/fred_idle.webp',
  closed: '/avatar/fred_closed.webp',
  mid: '/avatar/fred_mid.webp',
  open: '/avatar/fred_open.webp',
  round: '/avatar/fred_round.webp',
};

const EYE_URLS: Record<Exclude<EyeOverlay, 'none'>, string> = {
  blink: '/avatar/fred_eyes_blink.webp',
  think: '/avatar/fred_eyes_think.webp',
};

const MOUTH_KEYS: MouthFrame[] = ['idle', 'closed', 'mid', 'open', 'round'];

export interface FredAvatarProps {
  mood: FredMood;
  /** Real-time Web Audio AnalyserNode connected to Fred's live voice output */
  analyser?: AnalyserNode | null;
  /** Fallback voice RMS level (0..1) if a browser/WebView restricts AnalyserNode */
  speakLevel?: number;
  /** Live streaming answer text so Fred naturally talks/mouths his reply in text chat */
  streamText?: string;
  /** Mic level (0..1) used for attentive nods while user speaks */
  userLevel?: number;
  /** Pixel size of the square portrait (default 140) */
  size?: number;
  /** Rounded portrait card vs circle */
  shape?: 'circle' | 'rounded';
  /** Optional click handler */
  onClick?: () => void;
  title?: string;
  className?: string;
}

/**
 * Living human-like Fred Avatar with decoupled Mouth + Eye layers:
 *  - Voice Live ('speaking'): adaptive auto-gain (AGC) + zero-crossing + true F1/F2 vowel formant
 *    tracking (skipping <280 Hz male voice fundamental) with 18ms crisp frame response and syllable dips.
 *  - Independent transparent Eye Layer ('blink' / 'think'): blinking NEVER glitches the mouth!
 *  - Rich Text-Chat personalities (no voice needed): 'idle' (curious glances), 'typing' (attentive lean-in),
 *    'thinking' (glancing up-right + pondering sway), 'explaining' (warm lively nods), 'happy' (proud nod).
 */
export function FredAvatar({
  mood,
  analyser = null,
  speakLevel = 0,
  streamText = '',
  userLevel = 0,
  size = 140,
  shape = 'rounded',
  onClick,
  title,
  className = '',
}: FredAvatarProps) {
  const [mouth, setMouth] = useState<MouthFrame>('idle');
  const [isBlinking, setIsBlinking] = useState(false);
  const [curiousGlance, setCuriousGlance] = useState(false);
  const [speechEnergy, setSpeechEnergy] = useState(0);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const moodRef = useRef<FredMood>(mood);
  const userLevelRef = useRef<number>(userLevel);
  const speakLevelRef = useRef<number>(speakLevel);
  const analyserRef = useRef<AnalyserNode | null>(analyser);
  const streamTextRef = useRef<string>(streamText);
  const streamLastGrowthRef = useRef<number>(streamText ? performance.now() : 0);

  useEffect(() => { moodRef.current = mood; }, [mood]);
  useEffect(() => { userLevelRef.current = userLevel; }, [userLevel]);
  useEffect(() => { speakLevelRef.current = speakLevel; }, [speakLevel]);
  useEffect(() => { analyserRef.current = analyser; }, [analyser]);
  useEffect(() => {
    if (streamText.length > 0) {
      streamLastGrowthRef.current = performance.now();
    }
    streamTextRef.current = streamText;
  }, [streamText]);

  // Preload & decode all mouth + eye overlay layers immediately into GPU memory
  useEffect(() => {
    const urls = [...Object.values(MOUTH_URLS), ...Object.values(EYE_URLS)];
    for (const src of urls) {
      const img = new Image();
      img.src = src;
      if (typeof img.decode === 'function') {
        img.decode().catch(() => {});
      }
    }
  }, []);

  // Organic human blink scheduler (2.4s–5.4s with occasional natural double-blink)
  // Because eyes are an independent transparent overlay, Fred blinks naturally even while talking!
  useEffect(() => {
    let alive = true;
    let t1: number | null = null;
    let t2: number | null = null;
    let t3: number | null = null;
    let t4: number | null = null;

    const scheduleBlink = () => {
      const waitMs = 2400 + Math.random() * 3000;
      t1 = window.setTimeout(() => {
        if (!alive) return;
        setIsBlinking(true);
        const holdMs = 110 + Math.random() * 40;
        t2 = window.setTimeout(() => {
          if (!alive) return;
          setIsBlinking(false);
          if (Math.random() < 0.22) {
            t3 = window.setTimeout(() => {
              if (!alive) return;
              setIsBlinking(true);
              t4 = window.setTimeout(() => {
                if (alive) setIsBlinking(false);
              }, 100);
            }, 145);
          }
          scheduleBlink();
        }, holdMs);
      }, waitMs);
    };

    scheduleBlink();
    return () => {
      alive = false;
      if (t1) window.clearTimeout(t1);
      if (t2) window.clearTimeout(t2);
      if (t3) window.clearTimeout(t3);
      if (t4) window.clearTimeout(t4);
    };
  }, []);

  // Subtle curious micro-glance during idle (so Fred feels human even while waiting in text chat)
  useEffect(() => {
    if (mood !== 'idle') {
      setCuriousGlance(false);
      return;
    }
    let alive = true;
    let t1: number | null = null;
    let t2: number | null = null;
    const scheduleGlance = () => {
      t1 = window.setTimeout(() => {
        if (!alive) return;
        setCuriousGlance(true);
        t2 = window.setTimeout(() => {
          if (!alive) return;
          setCuriousGlance(false);
          scheduleGlance();
        }, 900 + Math.random() * 600);
      }, 6500 + Math.random() * 5500);
    };
    scheduleGlance();
    return () => {
      alive = false;
      if (t1) window.clearTimeout(t1);
      if (t2) window.clearTimeout(t2);
    };
  }, [mood]);

  // 60fps real-time syllable-accurate lip-sync + organic breathing & conversational head motion
  // Pauses cleanly when document.hidden to save CPU/battery, and drives aura via DOM ref (zero 15Hz React re-renders).
  const auraRef = useRef<HTMLSpanElement | null>(null);
  useEffect(() => {
    let rafId = 0;
    let freqBuf: Uint8Array<ArrayBuffer> | null = null;
    let timeBuf: Uint8Array<ArrayBuffer> | null = null;

    let currentMouth: MouthFrame = 'idle';
    let lastMouthChange = 0;
    let env = 0;
    let prevRms = 0;
    let adaptivePeak = 0.09; // Adapts automatically to voice loudness
    let smoothNod = 0;
    let smoothTilt = 0;
    let happySince = 0;

    const tick = (now: number) => {
      if (typeof document !== 'undefined' && document.hidden) {
        rafId = 0;
        return;
      }
      const curMood = moodRef.current;
      const node = analyserRef.current;
      const uLevel = userLevelRef.current;

      if (curMood === 'happy' && happySince === 0) {
        happySince = now;
      } else if (curMood !== 'happy') {
        happySince = 0;
      }

      let rms = 0;
      let zcr = 0;
      let f1Low = 0;   // 300–580 Hz (O / U rounded vowels — skips <280 Hz male voice fundamental!)
      let f1Open = 0;  // 580–1150 Hz (A / Ä wide open vowels)
      let f2Bright = 0; // 1200–3400 Hz (E / I / S bright narrow vowels)

      if (curMood === 'speaking' && node) {
        const binCount = node.frequencyBinCount;
        if (!freqBuf || freqBuf.length !== binCount) {
          freqBuf = new Uint8Array(new ArrayBuffer(binCount));
        }
        if (!timeBuf || timeBuf.length !== node.fftSize) {
          timeBuf = new Uint8Array(new ArrayBuffer(node.fftSize));
        }

        node.getByteTimeDomainData(timeBuf);
        let sumSq = 0;
        let crossings = 0;
        let prevSample = (timeBuf[0] - 128) / 128;
        for (let i = 1; i < timeBuf.length; i++) {
          const v = (timeBuf[i] - 128) / 128;
          sumSq += v * v;
          if ((v >= 0 && prevSample < 0) || (v < 0 && prevSample >= 0)) crossings++;
          prevSample = v;
        }
        rms = Math.sqrt(sumSq / timeBuf.length);
        zcr = crossings / timeBuf.length;

        node.getByteFrequencyData(freqBuf);
        const nyquist = (node.context?.sampleRate || 24000) / 2;
        const hzPerBin = nyquist / binCount;

        const avgRange = (loHz: number, hiHz: number) => {
          const a = Math.max(1, Math.floor(loHz / hzPerBin));
          const b = Math.min(binCount - 1, Math.ceil(hiHz / hzPerBin));
          if (b <= a) return 0;
          let s = 0;
          for (let i = a; i <= b; i++) s += freqBuf![i];
          return s / ((b - a + 1) * 255);
        };

        f1Low = avgRange(300, 580);
        f1Open = avgRange(580, 1150);
        f2Bright = avgRange(1200, 3400);
      }

      // Rock-solid fallback if a browser/WebView returns silent AnalyserNode while audio is playing
      if (curMood === 'speaking' && rms < 0.008 && speakLevelRef.current > 0.04) {
        const fallback = speakLevelRef.current * 0.22;
        rms = fallback * (0.65 + 0.35 * Math.abs(Math.sin(now / 65)));
      }

      // Adaptive auto-gain + fast attack / crisp release so mouth tracks every real syllable
      if (curMood === 'speaking') {
        if (rms > adaptivePeak) {
          adaptivePeak = adaptivePeak * 0.65 + rms * 0.35;
        } else {
          // Gently relax peak downward during quieter phrases (floor 0.055 prevents noise amplification)
          adaptivePeak = Math.max(0.055, adaptivePeak * 0.996);
        }
        const norm = rms < 0.012 ? 0 : Math.min(1, rms / adaptivePeak);
        // Fast attack (0.76) so lips open immediately on vowels; brisk release (0.48) so they close cleanly
        env = norm > env ? env * 0.24 + norm * 0.76 : env * 0.52 + norm * 0.48;
      } else {
        env = env * 0.6;
        adaptivePeak = Math.max(0.08, adaptivePeak * 0.995);
      }

      if (auraRef.current) {
        const aScale =
          curMood === 'speaking'
            ? 1 + env * 0.09
            : curMood === 'explaining'
              ? 1.035
              : 1 + Math.min(0.06, uLevel * 0.08);
        auraRef.current.style.transform = `scale(${aScale.toFixed(3)})`;
      }

      // Decide target mouth shape
      let desired: MouthFrame = 'idle';
      if (curMood === 'speaking') {
        const sharpDip = rms < prevRms * 0.56 && env < 0.34;
        if (env < 0.14 || rms < 0.012 || sharpDip) {
          desired = 'closed';
        } else {
          const isSibilant = zcr > 0.145; // S / Z / SCH / F -> teeth/narrow, never O!
          const isTrueRoundOU =
            !isSibilant &&
            zcr < 0.085 &&
            env >= 0.26 &&
            env < 0.74 &&
            f1Low > 0.22 &&
            f1Low > f2Bright * 1.48 &&
            f1Low > f1Open * 1.18;

          if (isTrueRoundOU) {
            desired = 'round';
          } else if (env >= 0.58 || (!isSibilant && env >= 0.38 && f1Open > f1Low * 0.92 && f1Open > 0.20)) {
            desired = 'open';
          } else {
            desired = 'mid';
          }
        }
      } else if (curMood === 'thinking') {
        desired = 'closed';
      } else if (curMood === 'typing') {
        desired = 'closed';
      } else if (curMood === 'muted') {
        desired = 'closed';
      } else if (curMood === 'listening') {
        desired = uLevel > 0.10 ? 'closed' : 'idle';
      } else if (curMood === 'explaining') {
        // Speak naturally like a human while text streams out: map the latest streamed characters to real German/English visemes!
        const txt = streamTextRef.current;
        const activelyStreaming = txt.length > 0 && (now - streamLastGrowthRef.current) < 1600;
        if (!activelyStreaming) {
          desired = 'closed';
        } else {
          // Step through the live trailing text window at natural human speaking cadence (~90ms/syllable)
          const clean = txt.slice(-48).replace(/[#*_`[\]()>|]/g, ' ');
          const stepIdx = Math.floor(now / 90);
          const ch = (clean[clean.length - 1 - (stepIdx % Math.max(1, Math.min(12, clean.length)))] || ' ').toLowerCase();
          if (/[mbpfvw.,;:!?\n]/.test(ch)) {
            desired = 'closed';
          } else if (/[oöuü]/.test(ch)) {
            desired = 'round';
          } else if (/[aä]/.test(ch)) {
            desired = 'open';
          } else if (/\s/.test(ch)) {
            desired = stepIdx % 2 === 0 ? 'closed' : 'mid';
          } else {
            desired = stepIdx % 4 === 0 ? 'open' : 'mid';
          }
        }
      } else if (curMood === 'happy') {
        desired = 'idle';
      } else {
        desired = 'idle';
      }

      prevRms = rms;

      // Crisp 36ms syllable cadence while voice-speaking; natural ~82ms cadence while text-explaining
      const minHold = curMood === 'speaking' ? 36 : curMood === 'explaining' ? 82 : 140;
      if (desired !== currentMouth && now - lastMouthChange >= minHold) {
        currentMouth = desired;
        lastMouthChange = now;
        setMouth(desired);
      }

      // Organic human micro-motion (GPU transform only -> zero React re-renders)
      const el = stageRef.current;
      if (el) {
        const tSec = now / 1000;
        const breathY = Math.sin(tSec * 1.45) * 1.15;
        const breathScale = 1 + (Math.sin(tSec * 1.45) * 0.5 + 0.5) * 0.010;

        let targetTilt = Math.sin(tSec * 0.6) * 0.5;
        let targetNod = 0;
        let focusScale = 1;

        if (curMood === 'speaking') {
          targetTilt = Math.sin(tSec * 1.65) * (0.75 + env * 1.4);
          targetNod = -env * 2.2 + Math.sin(tSec * 2.9) * env * 1.1;
          focusScale = 1.010 + env * 0.014;
        } else if (curMood === 'listening') {
          targetNod = uLevel > 0.12 ? Math.sin(tSec * 4.0) * 1.7 : 0;
          targetTilt = uLevel > 0.12 ? 1.0 : Math.sin(tSec * 0.55) * 0.45;
          focusScale = uLevel > 0.12 ? 1.018 : 1.004;
        } else if (curMood === 'typing') {
          // Attentive lean-in while the user is typing their question
          targetTilt = -1.2 + Math.sin(tSec * 0.9) * 0.35;
          targetNod = 1.0;
          focusScale = 1.022;
        } else if (curMood === 'thinking') {
          // Distinct thoughtful head tilt & gentle pondering sway
          targetTilt = 2.1 + Math.sin(tSec * 1.1) * 0.85;
          targetNod = -1.1 + Math.sin(tSec * 0.8) * 0.7;
          focusScale = 1.012;
        } else if (curMood === 'explaining') {
          // Friendly natural talking cadence & subtle head emphasis while streaming text
          const talking = (now - streamLastGrowthRef.current) < 1600;
          targetTilt = Math.sin(tSec * 1.6) * (talking ? 1.65 : 0.65);
          targetNod = talking ? Math.sin(tSec * 3.4) * 1.85 : 0;
          focusScale = talking ? 1.02 : 1.008;
        } else if (curMood === 'happy') {
          // Quick cheerful proud double-nod when answer finishes!
          const elapsed = (now - happySince) / 1000;
          const decay = Math.max(0, 1 - elapsed / 2.4);
          targetNod = Math.sin(elapsed * 8.5) * 2.6 * decay;
          targetTilt = -0.8 * decay;
          focusScale = 1 + 0.022 * decay;
        }

        smoothTilt = smoothTilt * 0.86 + targetTilt * 0.14;
        smoothNod = smoothNod * 0.82 + targetNod * 0.18;

        const scale = (breathScale * focusScale).toFixed(4);
        const ty = (breathY + smoothNod).toFixed(2);
        const rot = smoothTilt.toFixed(2);
        el.style.transform = `translate3d(0, ${ty}px, 0) rotate(${rot}deg) scale(${scale})`;
      }

      rafId = window.requestAnimationFrame(tick);
    };

    const startLoop = () => {
      if (!rafId && (typeof document === 'undefined' || !document.hidden)) {
        rafId = window.requestAnimationFrame(tick);
      }
    };
    const onVis = () => {
      if (typeof document !== 'undefined' && document.hidden) {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
      } else {
        startLoop();
      }
    };
    if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis);
    startLoop();
    return () => {
      if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, []);

  // Independent Eye Overlay (never disturbs mouth!)
  const activeEyes: EyeOverlay = isBlinking
    ? 'blink'
    : (mood === 'thinking' || curiousGlance)
      ? 'think'
      : 'none';

  const radiusClass = shape === 'circle' ? 'rounded-full' : 'rounded-2xl';
  const ringColor =
    mood === 'speaking'
      ? 'ring-red-500/85 shadow-[0_0_24px_rgba(212,5,17,0.34)]'
      : mood === 'thinking'
        ? 'ring-amber-400/85 shadow-[0_0_18px_rgba(245,158,11,0.28)]'
        : mood === 'explaining'
          ? 'ring-red-500/70 shadow-[0_0_16px_rgba(212,5,17,0.22)]'
          : mood === 'listening' || mood === 'typing' || mood === 'happy'
            ? 'ring-emerald-500/70 shadow-[0_0_16px_rgba(16,185,129,0.22)]'
            : 'ring-neutral-300/80 shadow-md';

  const auraScale =
    mood === 'speaking'
      ? 1 + speechEnergy * 0.09
      : mood === 'explaining'
        ? 1.035
        : 1 + Math.min(0.06, userLevel * 0.08);

  const Tag = onClick ? 'button' : 'div';

  return (
    <Tag
      type={onClick ? 'button' : undefined}
      onClick={onClick}
      title={title}
      style={{ width: size, height: size }}
      className={`relative select-none shrink-0 ${radiusClass} ${onClick ? 'cursor-pointer active:scale-95 transition-transform' : ''} ${className}`}
    >
      {/* Reactive outer aura ring */}
      <span
        ref={auraRef}
        aria-hidden="true"
        style={{ transform: `scale(${auraScale.toFixed(3)})` }}
        className={`pointer-events-none absolute -inset-1 ${radiusClass} transition-transform duration-75 ${
          mood === 'speaking' || mood === 'explaining'
            ? 'bg-red-500/20'
            : mood === 'listening' || mood === 'typing' || mood === 'happy'
              ? 'bg-emerald-500/15'
              : mood === 'thinking'
                ? 'bg-amber-400/20 animate-pulse'
                : 'bg-transparent'
        }`}
      />

      {/* Clipped portrait frame */}
      <div className={`relative w-full h-full overflow-hidden ${radiusClass} ring-2 bg-neutral-900 ${ringColor} transition-shadow duration-200`}>
        <div
          ref={stageRef}
          className="relative w-full h-full will-change-transform"
          style={{ transformOrigin: '50% 78%' }}
        >
          {/* Base idle layer stays permanently visible so swaps never flash */}
          <img
            src={MOUTH_URLS.idle}
            alt="Fred — HAINBUCH Technical Advisor"
            draggable={false}
            className="absolute inset-0 w-full h-full object-cover object-top select-none"
          />

          {/* Mouth layers: crisp 18ms switch for tight real-time syllable sync */}
          {MOUTH_KEYS.filter((k) => k !== 'idle').map((k) => (
            <img
              key={k}
              src={MOUTH_URLS[k]}
              alt=""
              aria-hidden="true"
              draggable={false}
              className="absolute inset-0 w-full h-full object-cover object-top select-none transition-opacity duration-[18ms] ease-linear"
              style={{ opacity: mouth === k ? 1 : 0 }}
            />
          ))}

          {/* Independent transparent Eye overlays (blink / thinking glance) — zero mouth interference! */}
          <img
            src={EYE_URLS.think}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="absolute inset-0 w-full h-full object-cover object-top select-none transition-opacity duration-75 ease-out pointer-events-none"
            style={{ opacity: activeEyes === 'think' ? 1 : 0 }}
          />
          <img
            src={EYE_URLS.blink}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="absolute inset-0 w-full h-full object-cover object-top select-none transition-opacity duration-[35ms] ease-out pointer-events-none"
            style={{ opacity: activeEyes === 'blink' ? 1 : 0 }}
          />
        </div>
      </div>
    </Tag>
  );
}

export default FredAvatar;
