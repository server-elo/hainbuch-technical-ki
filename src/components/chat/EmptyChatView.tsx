import React from 'react';
import {
  Upload,
  ArrowRight,
  Check,
  ClipboardPaste,
  Cpu,
  Wrench,
  ArrowLeftRight,
  BookOpen,
  Target,
  Layers,
} from 'lucide-react';
import { T, type UiLang } from '../../i18n';
import ColletMark from './ColletMark';
import { SantaHatIcon } from '../ChristmasSnow';
import FredAvatar from '../FredAvatar';

export interface EmptyChatViewProps {
  t: (typeof T)[keyof typeof T];
  uiLang: UiLang;
  uploadsDisabled?: boolean;
  christmasMode?: boolean;
  userTyping?: boolean;
  onUploadClick: () => void;
  /** Immediately submit a selected example prompt. */
  onQuickSubmit?: (prompt: string) => void;
}

interface KnowledgeExample {
  id: string;
  icon: React.ComponentType<{ size?: number; strokeWidth?: number }>;
  tagDe: string;
  tagEn: string;
  titleDe: string;
  titleEn: string;
  subDe: string;
  subEn: string;
  promptDe: string;
  promptEn: string;
}

const NEW_KNOWLEDGE_EXAMPLES: KnowledgeExample[] = [
  {
    id: 'cnc-machines',
    icon: Cpu,
    tagDe: 'CNC-Maschinen · 47 Modelle',
    tagEn: 'CNC Machines · 47 Models',
    titleDe: 'DMG MORI NLX 2000 — Spindel & Futter',
    titleEn: 'DMG MORI NLX 2000 — Spindle & Chuck',
    subDe: 'KK6/A2-6 Haupt- & KK5 Gegenspindel: TOPlus Baugröße + centroteX S4',
    subEn: 'A2-6 main & A2-5 sub-spindle: TOPlus size + centroteX S4 quick-change',
    promptDe:
      'Welche HAINBUCH-Spannmittel passen direkt auf eine DMG MORI NLX 2000 (Hauptspindel KK6/A2-6, Gegenspindel KK5/A2-5)? Bitte mit empfohlener TOPlus / SPANNTOP Baugröße, centroteX S4 Schnellwechsel und Hinweisen zum Zugrohr.',
    promptEn:
      'Which HAINBUCH clamping devices fit a DMG MORI NLX 2000 (A2-6 main spindle, A2-5 sub-spindle)? Please include recommended TOPlus / SPANNTOP size, centroteX S4 quick-change and drawtube notes.',
  },
  {
    id: 'maintenance-testit',
    icon: Wrench,
    tagDe: 'Wartung & DIN EN 1550',
    tagEn: 'Maintenance & DIN EN 1550',
    titleDe: 'Spannkraftverlust & Wartungsplan',
    titleEn: 'Clamping Force Loss & Service Plan',
    subDe: 'Schmierintervalle, TESTit-Prüfung, Spezialfett & Materialnummern',
    subEn: 'Grease intervals, TESTit check, HAINBUCH lubricants & part numbers',
    promptDe:
      'Unser TOPlus Spannfutter verliert Spannkraft und klemmt nach KSS-Betrieb. Wie sieht der genaue HAINBUCH Wartungsplan (täglich bis halbjährlich) aus, welches Fett/Anti-Haft-Spray (mit Materialnummern) brauchen wir und wie prüfen wir die Spannkraft nach DIN EN 1550 mit TESTit?',
    promptEn:
      'Our TOPlus chuck is losing clamping force and sticking after coolant operation. What is the exact HAINBUCH maintenance schedule (shift to semi-annual), which grease/anti-stick spray (with part numbers) should we use, and how do we verify clamping force per DIN EN 1550 with TESTit?',
  },
  {
    id: 'competitor-roi',
    icon: ArrowLeftRight,
    tagDe: 'Wettbewerb & ROI',
    tagEn: 'System Compare & ROI',
    titleDe: '3-Backenfutter auf TOPlus umrüsten',
    titleEn: 'Upgrade 3-Jaw Chuck to TOPlus',
    subDe: 'Rüstzeit, Rundlauf, Fliehkraft & Vergleich zu InoFlex / DIN 6343',
    subEn: 'Setup time, runout, centrifugal loss & vs. InoFlex / DIN 6343',
    promptDe:
      'Wann lohnt sich die Umrüstung von einem klassischen 3-Backenfutter auf ein HAINBUCH TOPlus / SPANNTOP Spannkopffutter (und wann ist InoFlex besser)? Bitte konkreter Vergleich zu Rüstzeit, Rundlauf, Fliehkraft und Amortisation.',
    promptEn:
      'When does upgrading from a standard 3-jaw chuck to a HAINBUCH TOPlus / SPANNTOP collet chuck pay off (and when is InoFlex better)? Please compare setup time, runout, centrifugal force loss and ROI.',
  },
  {
    id: 'manuals-hsw',
    icon: BookOpen,
    tagDe: '244 PDFs · 12.061 Seiten',
    tagEn: '244 PDFs · 12,061 Pages',
    titleDe: 'Weiche Spannköpfe & Backen ausdrehen',
    titleEn: 'Boring Soft Collets & Top Jaws',
    subDe: 'Schritt-für-Schritt aus 21 HSW-Ausdreh- & 117 Betriebsanleitungen',
    subEn: 'Step-by-step from 21 HSW boring & 117 operating manuals with PDF link',
    promptDe:
      'Wie drehe ich weiche Spannköpfe bzw. Aufsatzbacken (HSW) bei HAINBUCH korrekt aus — welcher Spanndruck, Ausdrehring und welche Reihenfolge gelten laut HAINBUCH Ausdrehanleitung? Bitte mit direktem Link zur passenden Original-PDF.',
    promptEn:
      'How do I properly bore soft clamping heads or top jaws (HSW) on a HAINBUCH chuck — what clamping pressure, boring ring and sequence apply per the official HAINBUCH boring manual? Please include a direct link to the official PDF.',
  },
  {
    id: 'axfix-se-rd',
    icon: Target,
    tagDe: 'Katalog & Praxisregeln',
    tagEn: 'Catalog & Engineering Rules',
    titleDe: 'Axzug vs. Axfix & TOPlus (SE) vs. RD',
    titleEn: 'Pull-Back vs. Axfix & SE vs. RD',
    subDe: 'Kurze Spannlänge (≤ 3 mm), Ø-Toleranz & Systemreinheit Sechskant/Rund',
    subEn: 'Short clamping length (≤ 3 mm), Ø tolerance & hex vs. round system',
    promptDe:
      'Wann muss ich ein Axfix-Futter statt Axzug einsetzen (z. B. bei 3 mm kurzer Spannlänge und ±0,1 mm Ø-Toleranz) und worin unterscheidet sich das TOPlus Sechskant-System (SE) konkret vom SPANNTOP Rund-System (RD)?',
    promptEn:
      'When must I choose a dead-length Axfix chuck instead of pull-back Axzug (e.g., 3 mm short clamping length and ±0.1 mm diameter tolerance), and what is the concrete difference between the hexagonal TOPlus (SE) and round SPANNTOP (RD) systems?',
  },
  {
    id: 'new-series-5axis',
    icon: Layers,
    tagDe: 'Neue Serien & 5-Achs',
    tagEn: 'New Series & 5-Axis',
    titleDe: 'TOPlus premium, MAXXOS & DOCKLOCK',
    titleEn: 'TOPlus premium, MAXXOS & DOCKLOCK',
    subDe: 'Neue Produktserien, EMAG SPANNTOP, MANOK plus & Nullpunkt-Automation',
    subEn: 'New product lines, EMAG SPANNTOP, MANOK plus & zero-point automation',
    promptDe:
      'Welche neuen HAINBUCH-Highlights gibt es für höchste Präzision und 5-Achs-Automation — konkret TOPlus premium, MAXXOS Spanndorn, EMAG SPANNTOP und das DOCKLOCK Nullpunkt-System mit MANOK plus? Bitte mit Eckdaten und Original-Links.',
    promptEn:
      'What are the newest HAINBUCH highlights for ultra-precision and 5-axis automation — specifically TOPlus premium, MAXXOS mandrel, EMAG SPANNTOP, and the DOCKLOCK zero-point system with MANOK plus? Please include specs and official links.',
  },
];

export function EmptyChatView({
  t,
  uiLang,
  uploadsDisabled = false,
  christmasMode = true,
  userTyping = false,
  onUploadClick,
  onQuickSubmit,
}: EmptyChatViewProps) {
  const isDe = uiLang === 'de';
  const features = (t.features || []).slice(0, 4);

  return (
    <div className="animate-slide-up my-auto w-full max-w-3xl mx-auto py-4 sm:py-6 flex flex-col items-center text-center px-1 sm:px-4">
      {/* Hero */}
      <div className="hero-grid w-full flex flex-col items-center">
        {christmasMode && (
          <span className="xmas-hero-pill inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-semibold text-red-700 mb-2">
            <span aria-hidden="true">🎄</span>
            <span>
              {isDe ? 'Frohe Weihnachten' : 'Merry Christmas'}
            </span>
            <span aria-hidden="true">❄️</span>
          </span>
        )}
        <div className="relative mt-5 mb-3">
          <FredAvatar mood={userTyping ? 'typing' : 'idle'} size={144} shape="circle" />
          {christmasMode && (
            <SantaHatIcon className="w-[108px] h-[76px] absolute -top-[34px] left-1/2 -translate-x-[44%] rotate-[4deg] pointer-events-none drop-shadow-[0_4px_7px_rgba(0,0,0,0.25)] z-10" />
          )}
          {userTyping && (
            <span className="animate-fade-in absolute -bottom-1 left-1/2 -translate-x-1/2 whitespace-nowrap px-2 py-0.5 rounded-full bg-emerald-600 text-white text-[10px] font-bold shadow-xs">
              {isDe ? 'Ich höre zu…' : 'Listening…'}
            </span>
          )}
        </div>
        <span className="hero-badge mb-2 sm:mb-2.5">
          <span className="relative w-4 h-4 sm:w-5 sm:h-5 rounded-full bg-red-600 text-white flex items-center justify-center">
            <ColletMark size={11} />
          </span>
          {t.heroBadge}
        </span>
        <h1 className="text-[1.45rem] leading-[1.14] sm:text-[2.1rem] font-black tracking-tight text-neutral-900 text-balance">
          {t.heroTitle1}
          <span className="block text-red-600">{t.heroTitle2}</span>
        </h1>
        <p className="text-xs sm:text-[0.9rem] text-neutral-500 leading-relaxed mt-2 max-w-xl text-pretty">
          {uploadsDisabled
            ? (isDe
                ? 'Werkstückmaße, Maschine oder Fachfrage eingeben — Fred liefert sofort die passende HAINBUCH-Spannlösung mit Stückliste und ROI-Argumenten.'
                : 'Enter part dimensions, CNC machine, or your question — Fred delivers the right HAINBUCH workholding solution with BOM and ROI arguments.')
            : t.heroText}
        </p>

        {/* Capabilities */}
        <ul className="mt-3 grid grid-cols-2 sm:flex sm:flex-wrap sm:justify-center gap-x-4 gap-y-1 text-left">
          {features.map((f) => (
            <li
              key={f.title}
              className="flex items-center gap-1.5 text-[11px] sm:text-xs font-medium text-neutral-600"
              title={f.text}
            >
              <Check size={13} strokeWidth={2.75} className="text-red-600 shrink-0" />
              <span className="truncate">{f.title}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* Drawing Upload (hidden while image & PDF uploads are locked) */}
      {!uploadsDisabled && (
        <div className="w-full max-w-2xl mt-4 sm:mt-5">
          <button type="button" onClick={onUploadClick} className="dropzone group cursor-pointer">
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
            <span className="hidden sm:flex flex-col items-end gap-1 shrink-0">
              <span className="text-[10px] font-mono font-semibold text-neutral-500 tracking-wide">
                PDF · PNG · JPG · DXF
              </span>
              <span className="inline-flex items-center gap-1 text-[10px] text-neutral-400">
                <ClipboardPaste size={10} />
                {isDe ? 'oder Strg+V Screenshot' : 'or Ctrl+V screenshot'}
              </span>
            </span>
          </button>
        </div>
      )}

      {/* New Knowledge Base Showcase — Clickable Shop-Floor Examples */}
      {onQuickSubmit && (
        <section
          aria-label={isDe ? 'Neue Wissensbereiche als Beispiele' : 'New knowledge areas as examples'}
          className="w-full max-w-2xl mt-5 sm:mt-6 text-left"
        >
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 mb-2.5 px-0.5">
            <div className="flex items-center gap-1.5">
              <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-red-50 border border-red-200/80 text-[10px] font-bold uppercase tracking-wider text-red-700">
                {isDe ? 'Neu' : 'New'}
              </span>
              <h2 className="text-xs font-bold text-neutral-700">
                {isDe ? 'Neue Wissensbereiche · Praxis-Beispiele' : 'New Knowledge Areas · Shop-Floor Examples'}
              </h2>
            </div>
            <span className="text-[10px] font-mono text-neutral-400">
              {isDe
                ? '244 PDFs · 12.061 Seiten · 47 CNC-Maschinen · 4.703 Artikel'
                : '244 PDFs · 12,061 Pages · 47 CNC Machines · 4,703 SKUs'}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {NEW_KNOWLEDGE_EXAMPLES.map((ex) => {
              const Icon = ex.icon;
              const prompt = isDe ? ex.promptDe : ex.promptEn;
              return (
                <button
                  key={ex.id}
                  type="button"
                  onClick={() => onQuickSubmit(prompt)}
                  title={prompt}
                  className="example-tile group cursor-pointer w-full"
                >
                  <span className="example-icon mt-0.5">
                    <Icon size={15} strokeWidth={2.2} />
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-[10px] font-bold uppercase tracking-wider text-red-600/90 truncate">
                      {isDe ? ex.tagDe : ex.tagEn}
                    </span>
                    <span className="block text-xs font-bold text-neutral-900 group-hover:text-red-700 transition-colors leading-snug mt-0.5">
                      {isDe ? ex.titleDe : ex.titleEn}
                    </span>
                    <span className="block text-[11px] text-neutral-500 leading-snug mt-0.5 line-clamp-2">
                      {isDe ? ex.subDe : ex.subEn}
                    </span>
                  </span>
                  <ArrowRight
                    size={13}
                    className="example-arrow text-red-600 shrink-0 mt-1"
                  />
                </button>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}

export default EmptyChatView;
