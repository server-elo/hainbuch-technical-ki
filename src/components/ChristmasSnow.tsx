import React, { useEffect, useRef } from 'react';

interface Flake {
  x: number;
  y: number;
  r: number;
  speedY: number;
  driftAmp: number;
  driftFreq: number;
  phase: number;
  opacity: number;
  isCrystal: boolean;
  rot: number;
  rotSpeed: number;
}

/**
 * Lightweight 60fps canvas snowfall overlay (pointer-events: none).
 * Combines soft snow orbs with crisp 6-point crystal flakes,
 * pauses automatically when the tab is hidden, and respects reduced-motion.
 */
export function ChristmasSnow({ enabled }: { enabled: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!enabled) return;
    if (typeof window === 'undefined') return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches;
    if (reduced) return;

    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    let width = window.innerWidth;
    let height = window.innerHeight;
    let dpr = Math.min(window.devicePixelRatio || 1, 2);

    const resize = () => {
      width = window.innerWidth;
      height = window.innerHeight;
      dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();

    const flakeCount = width < 640 ? 44 : 78;
    const makeFlake = (randomY: boolean): Flake => {
      const depth = Math.random();
      const isCrystal = Math.random() < 0.28;
      return {
        x: Math.random() * width,
        y: randomY ? Math.random() * height : -12 - Math.random() * 40,
        r: isCrystal ? 3.2 + depth * 3.8 : 1.5 + depth * 3.0,
        speedY: 0.45 + depth * 1.15,
        driftAmp: 0.35 + depth * 0.9,
        driftFreq: 0.008 + Math.random() * 0.012,
        phase: Math.random() * Math.PI * 2,
        opacity: 0.42 + depth * 0.52,
        isCrystal,
        rot: Math.random() * Math.PI * 2,
        rotSpeed: (Math.random() - 0.5) * 0.018,
      };
    };

    const flakes: Flake[] = Array.from({ length: flakeCount }, () => makeFlake(true));

    const drawCrystal = (x: number, y: number, r: number, rot: number, alpha: number) => {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(rot);
      ctx.strokeStyle = `rgba(186, 220, 252, ${alpha})`;
      ctx.lineWidth = Math.max(0.85, r * 0.2);
      ctx.lineCap = 'round';
      for (let i = 0; i < 6; i++) {
        ctx.rotate(Math.PI / 3);
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(0, -r);
        ctx.moveTo(0, -r * 0.55);
        ctx.lineTo(r * 0.28, -r * 0.8);
        ctx.moveTo(0, -r * 0.55);
        ctx.lineTo(-r * 0.28, -r * 0.8);
        ctx.stroke();
      }
      ctx.restore();
    };

    let rafId = 0;
    let tick = 0;

    const frame = () => {
      if (document.hidden) {
        rafId = window.requestAnimationFrame(frame);
        return;
      }
      tick++;
      ctx.clearRect(0, 0, width, height);

      for (let i = 0; i < flakes.length; i++) {
        const f = flakes[i];
        f.y += f.speedY;
        f.x += Math.sin(tick * f.driftFreq + f.phase) * f.driftAmp + 0.18;
        f.rot += f.rotSpeed;

        if (f.y > height + 16) {
          flakes[i] = makeFlake(false);
          continue;
        }
        if (f.x > width + 16) f.x = -12;
        if (f.x < -16) f.x = width + 12;

        if (f.isCrystal) {
          drawCrystal(f.x, f.y, f.r, f.rot, f.opacity * 0.95);
        } else {
          // Subtle icy halo so flakes stay clearly visible on both white & light-gray surfaces
          const grad = ctx.createRadialGradient(f.x, f.y, 0, f.x, f.y, f.r * 1.35);
          grad.addColorStop(0, `rgba(255, 255, 255, ${f.opacity})`);
          grad.addColorStop(0.55, `rgba(191, 219, 254, ${f.opacity * 0.85})`);
          grad.addColorStop(1, 'rgba(191, 219, 254, 0)');
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(f.x, f.y, f.r * 1.35, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      rafId = window.requestAnimationFrame(frame);
    };

    rafId = window.requestAnimationFrame(frame);
    window.addEventListener('resize', resize);
    return () => {
      window.cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
    };
  }, [enabled]);

  if (!enabled) return null;

  return (
    <canvas
      ref={canvasRef}
      aria-hidden="true"
      className="no-print fixed inset-0 pointer-events-none z-[45]"
    />
  );
}

/** Crisp curved Santa Hat SVG that wraps naturally onto a head, logo, or button. */
export function SantaHatIcon({ className = '' }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 64 46"
      fill="none"
      aria-hidden="true"
      className={className}
    >
      {/* Shadow behind drooping tip */}
      <path
        d="M11 33 C14 14, 28 4, 43 9 C51 11.5, 56 17, 57 25 C50 22, 46 24, 44 33 C34 29.5, 22 29.5, 11 33 Z"
        fill="#D40511"
        stroke="#8B030B"
        strokeWidth="2"
        strokeLinejoin="round"
      />
      {/* Rich fabric shading fold */}
      <path
        d="M41 9.5 C46 13, 47 21, 44 32 C47 25, 51 22.5, 56 24.5 C55 16.5, 49.5 11.5, 41 9.5 Z"
        fill="#A8040E"
        opacity="0.65"
      />
      {/* Soft top highlight */}
      <path
        d="M19 23 C22.5 13.5, 31 9.5, 39.5 11.5"
        stroke="#FF7A82"
        strokeWidth="2.4"
        strokeLinecap="round"
        opacity="0.65"
      />
      {/* Gently curved fluffy white cuff that hugs the head */}
      <path
        d="M7 33.5 C17 28, 36 27.5, 48 33.5 C50 34.5, 50.5 38, 48 39.5 C36 35, 18 35, 7.5 39.5 C4.8 38.2, 5 34.6, 7 33.5 Z"
        fill="#FFFFFF"
        stroke="#CBD5E1"
        strokeWidth="1.6"
        strokeLinejoin="round"
      />
      {/* Fluffy white pom-pom */}
      <circle cx="56.5" cy="26.5" r="5.5" fill="#FFFFFF" stroke="#CBD5E1" strokeWidth="1.6" />
    </svg>
  );
}

export default ChristmasSnow;
