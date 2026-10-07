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
      initial={{ opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.3, ease: [0.22, 1, 0.36, 1] }}
      className="w-full max-w-2xl mx-auto my-auto py-8 sm:py-14 flex flex-col items-center text-center px-1 sm:px-4"
    >
      {/* Hero */}
      <div className="hero-grid w-full flex flex-col items-center">
        <span className="hero-badge mb-5">
          <span className="w-5 h-5 rounded-full bg-red-600 text-white flex items-center justify-center">
            <ColletMark size={12} />
          </span>
          {t.heroBadge}
        </span>
        <h1 className="text-[1.75rem] leading-[1.1] sm:text-[2.6rem] font-black tracking-tight text-neutral-900 text-balance">
          {t.heroTitle1}{' '}
          <span className="text-red-600">{t.heroTitle2}</span>
        </h1>
        <p className="text-sm sm:text-[0.95rem] text-neutral-500 leading-relaxed mt-3 max-w-lg text-pretty">
          {t.heroText}
        </p>

        {/* Capabilities */}
        <ul className="mt-5 grid grid-cols-2 sm:flex sm:flex-wrap sm:justify-center gap-x-4 gap-y-1.5 text-left">
          {features.map((f) => (
            <li key={f.title} className="flex items-center gap-1.5 text-[11px] sm:text-xs font-medium text-neutral-600" title={f.text}>
              <Check size={13} strokeWidth={2.75} className="text-red-600 shrink-0" />
              <span className="truncate">{f.title}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* Primary action: drawing upload */}
      <button type="button" onClick={onUploadClick} className="dropzone group mt-7 cursor-pointer">
        <span className="dropzone-icon">
          <Upload size={20} strokeWidth={2.25} />
        </span>
        <span className="flex-1 min-w-0">
          <span className="block text-sm sm:text-[0.95rem] font-bold text-neutral-900 group-hover:text-red-700 transition-colors">
            {t.uploadCta}
          </span>
          <span className="block text-xs text-neutral-500 mt-0.5 truncate">
            {t.uploadSub}
          </span>
        </span>
        <span className="hidden sm:flex flex-col items-end gap-1 shrink-0">
          <span className="text-[10px] font-mono font-medium text-neutral-400 tracking-wide">PDF · PNG · JPG · DXF</span>
          <span className="text-[10px] text-neutral-400">{t.orDrop}</span>
        </span>
      </button>

      {/* Examples */}
      {examples.length > 0 && onPickExample && (
        <div className="w-full mt-8">
          <div className="flex items-center gap-3 mb-3">
            <span className="h-px flex-1 bg-neutral-200" />
            <span className="card-label text-neutral-400">{t.examplesLabel}</span>
            <span className="h-px flex-1 bg-neutral-200" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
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
                  <span className="example-icon"><Icon size={15} /></span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[13px] font-semibold text-neutral-800 leading-snug line-clamp-2">{head}</span>
                    {rest && <span className="block text-[11.5px] text-neutral-500 leading-snug mt-0.5 line-clamp-2">{rest}</span>}
                  </span>
                  <ArrowRight size={14} className="example-arrow text-red-600 shrink-0 mt-1" />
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
