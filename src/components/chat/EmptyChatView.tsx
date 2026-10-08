import React from 'react';
import { motion } from 'motion/react';
import { Upload, ArrowRight, Ruler, Cog, Wrench, Timer, Check } from 'lucide-react';
import { T } from '../../i18n';
import ColletMark from './ColletMark';

export interface EmptyChatViewProps {
  t: (typeof T)[keyof typeof T];
  onUploadClick: () => void;
  /** Prefill the composer with an example request. */
  onPickExample?: (text: string) => void;
}

// One icon per example slot (thin-wall part, shaft, block, retrofit/ROI)
const EXAMPLE_ICONS = [Ruler, Cog, Wrench, Timer];

/** Split "Title: details" into a short headline + the rest for the tile. */
function splitExample(s: string): { head: string; rest: string } {
  const i = s.indexOf(':');
  if (i > 0 && i < 70) return { head: s.slice(0, i).trim(), rest: s.slice(i + 1).trim() };
  return { head: s, rest: '' };
}

export function EmptyChatView({ t, onUploadClick, onPickExample }: EmptyChatViewProps) {
  const examples = (t.examples || []).slice(0, 4);
  const features = (t.features || []).slice(0, 4);

  return (
    <motion.div
      initial={{ opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.25, ease: [0.22, 1, 0.36, 1] }}
      className="w-full max-w-2xl mx-auto pt-2 pb-6 sm:pt-4 sm:pb-8 flex flex-col items-center text-center px-1 sm:px-4"
    >
      {/* Hero */}
      <div className="hero-grid w-full flex flex-col items-center">
        <span className="hero-badge mb-3 sm:mb-4">
          <span className="w-4 h-4 sm:w-5 sm:h-5 rounded-full bg-red-600 text-white flex items-center justify-center">
            <ColletMark size={11} />
          </span>
          {t.heroBadge}
        </span>
        <h1 className="text-[1.5rem] leading-[1.15] sm:text-[2.25rem] font-black tracking-tight text-neutral-900 text-balance">
          {t.heroTitle1}{' '}
          <span className="text-red-600">{t.heroTitle2}</span>
        </h1>
        <p className="text-xs sm:text-[0.95rem] text-neutral-500 leading-relaxed mt-2.5 max-w-lg text-pretty">
          {t.heroText}
        </p>

        {/* Capabilities */}
        <ul className="mt-4 sm:mt-5 grid grid-cols-2 sm:flex sm:flex-wrap sm:justify-center gap-x-4 gap-y-1.5 text-left">
          {features.map((f) => (
            <li key={f.title} className="flex items-center gap-1.5 text-[11px] sm:text-xs font-medium text-neutral-600" title={f.text}>
              <Check size={13} strokeWidth={2.75} className="text-red-600 shrink-0" />
              <span className="truncate">{f.title}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* Primary action: drawing upload */}
      <button type="button" onClick={onUploadClick} className="dropzone group mt-5 sm:mt-6 cursor-pointer">
        <span className="dropzone-icon">
          <Upload size={18} strokeWidth={2.25} />
        </span>
        <span className="flex-1 min-w-0">
          <span className="block text-xs sm:text-sm font-bold text-neutral-900 group-hover:text-red-700 transition-colors">
            {t.uploadCta}
          </span>
          <span className="block text-[11px] sm:text-xs text-neutral-500 mt-0.5 truncate">
            {t.uploadSub}
          </span>
        </span>
        <span className="hidden sm:flex flex-col items-end gap-0.5 shrink-0">
          <span className="text-[10px] font-mono font-medium text-neutral-400 tracking-wide">PDF · PNG · JPG · DXF</span>
          <span className="text-[10px] text-neutral-400">{t.orDrop}</span>
        </span>
      </button>

      {/* Examples */}
      {examples.length > 0 && onPickExample && (
        <div className="w-full mt-6 sm:mt-7">
          <div className="flex items-center gap-3 mb-2.5">
            <span className="h-px flex-1 bg-neutral-200" />
            <span className="card-label text-neutral-400">{t.examplesLabel}</span>
            <span className="h-px flex-1 bg-neutral-200" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 sm:gap-2.5">
            {examples.map((ex, i) => {
              const Icon = EXAMPLE_ICONS[i % EXAMPLE_ICONS.length];
              const { head, rest } = splitExample(ex);
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => onPickExample(ex)}
                  aria-label={`${t.tryExample}: ${ex}`}
                  className="example-tile group cursor-pointer"
                >
                  <span className="example-icon"><Icon size={14} /></span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-xs font-semibold text-neutral-800 leading-snug line-clamp-2">{head}</span>
                    {rest && <span className="block text-[11px] text-neutral-500 leading-snug mt-0.5 line-clamp-2">{rest}</span>}
                  </span>
                  <ArrowRight size={13} className="example-arrow text-red-600 shrink-0 mt-0.5" />
                </button>
              );
            })}
          </div>
        </div>
      )}
    </motion.div>
  );
}

export default EmptyChatView;
