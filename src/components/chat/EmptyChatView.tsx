import React, { useState } from 'react';
import {
  Upload,
  ArrowRight,
  Check,
  SlidersHorizontal,
  Sparkles,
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

export interface EmptyChatViewProps {
  t: (typeof T)[keyof typeof T];
  uiLang: UiLang;
  onUploadClick: () => void;
  /** Immediately submit a generated prompt (Quick Configurator). */
  onQuickSubmit?: (prompt: string) => void;
}

const QUICK_DIAMETERS = ['12', '32', '50', '80', '120'];

const MATERIALS = [
  { id: 'C45', labelDe: 'C45 (1.0503 Vergütungsstahl)', labelEn: 'C45 (1.0503 Carbon Steel)' },
  { id: '42CrMo4', labelDe: '42CrMo4 (1.7225 Hochfest)', labelEn: '42CrMo4 (4140 Alloy Steel)' },
  { id: '16MnCr5', labelDe: '16MnCr5 (1.7131 Einsatzstahl)', labelEn: '16MnCr5 (Case-Hardening)' },
  { id: '1.4301', labelDe: '1.4301 / 304 Edelstahl (V2A)', labelEn: '304 / 1.4301 Stainless' },
  { id: 'AlMgSi1', labelDe: 'AlMgSi1 / 6082 Aluminium', labelEn: '6082 / AlMgSi1 Aluminum' },
  { id: 'TiAl6V4', labelDe: 'TiAl6V4 (3.7165 Titan)', labelEn: 'Ti-6Al-4V Titanium' },
  { id: 'GJL-250', labelDe: 'EN-GJL-250 / GGG-50 Guss', labelEn: 'Cast Iron (GJL-250 / GGG)' },
  { id: 'CuZn39Pb3', labelDe: 'CuZn39Pb3 Messing', labelEn: 'CuZn39Pb3 Brass' },
];

const CLAMP_MODES = [
  { id: 'od', labelDe: 'Außen spannen', labelEn: 'OD Clamping' },
  { id: 'id', labelDe: 'Innen spannen', labelEn: 'ID Clamping' },
  { id: 'mill', labelDe: 'Fräsen / 5-Achs', labelEn: 'Milling / 5-Axis' },
  { id: 'auto', labelDe: 'Automation / Nullpunkt', labelEn: 'Automation / Zero-Point' },
] as const;

const BATCH_SIZES = ['1–20', '50–250', '500–2000', '5000+'];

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
  onUploadClick,
  onQuickSubmit,
}: EmptyChatViewProps) {
  const [activeTab, setActiveTab] = useState<'drawing' | 'config'>('drawing');
  const [clampMode, setClampMode] = useState<(typeof CLAMP_MODES)[number]['id']>('od');
  const [diameter, setDiameter] = useState<string>('50');
  const [material, setMaterial] = useState<string>('42CrMo4');
  const [batchSize, setBatchSize] = useState<string>('50–250');

  const isDe = uiLang === 'de';
  const features = (t.features || []).slice(0, 4);

  const handleQuickConfigSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!onQuickSubmit) return;
    const dClean = diameter.trim() || '50';
    const modeLabel = CLAMP_MODES.find((m) => m.id === clampMode);
    const matLabel = MATERIALS.find((m) => m.id === material);
    const prompt = isDe
      ? `Spannmittel-Auslegung per Schnell-Konfigurator: Spannart "${modeLabel?.labelDe}", Spanndurchmesser Ø ${dClean} mm, Werkstoff ${matLabel?.labelDe || material}, Losgröße ${batchSize} Stück. Bitte empfiehl die optimale HAINBUCH-Spannlösung (Futter/Dorn/Stationär + konkretes Spannelement mit Baugröße, Rundlauf, Spannkraft, Schnittdaten-Empfehlung und ggf. Schnellwechsel-Option).`
      : `Quick Configurator workholding request: Clamping mode "${modeLabel?.labelEn}", clamping diameter Ø ${dClean} mm, material ${matLabel?.labelEn || material}, batch size ${batchSize} pcs. Please recommend the optimal HAINBUCH workholding solution (chuck/mandrel/stationary + exact clamping element & size, runout, clamping force, cutting data and quick-change option if applicable).`;
    onQuickSubmit(prompt);
  };

  return (
    <div className="animate-slide-up my-auto w-full max-w-3xl mx-auto py-4 sm:py-6 flex flex-col items-center text-center px-1 sm:px-4">
      {/* Hero */}
      <div className="hero-grid w-full flex flex-col items-center">
        <span className="hero-badge mb-2 sm:mb-2.5">
          <span className="w-4 h-4 sm:w-5 sm:h-5 rounded-full bg-red-600 text-white flex items-center justify-center">
            <ColletMark size={11} />
          </span>
          {t.heroBadge}
        </span>
        <h1 className="text-[1.45rem] leading-[1.14] sm:text-[2.1rem] font-black tracking-tight text-neutral-900 text-balance">
          {t.heroTitle1}
          <span className="block text-red-600">{t.heroTitle2}</span>
        </h1>
        <p className="text-xs sm:text-[0.9rem] text-neutral-500 leading-relaxed mt-2 max-w-xl text-pretty">
          {t.heroText}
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

      {/* Mode Switcher: Drawing Upload vs. Quick Configurator */}
      <div className="w-full max-w-2xl mt-4 sm:mt-5">
        <div className="inline-flex p-1 rounded-xl bg-neutral-100 border border-neutral-200/80 mb-3">
          <button
            type="button"
            onClick={() => setActiveTab('drawing')}
            className={`flex items-center gap-1.5 px-3 sm:px-4 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              activeTab === 'drawing'
                ? 'bg-white text-neutral-900 shadow-xs'
                : 'text-neutral-500 hover:text-neutral-800'
            }`}
          >
            <Upload size={13} className={activeTab === 'drawing' ? 'text-red-600' : ''} />
            <span>{isDe ? 'Zeichnung & CAD' : 'Drawing & CAD'}</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('config')}
            className={`flex items-center gap-1.5 px-3 sm:px-4 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer ${
              activeTab === 'config'
                ? 'bg-white text-neutral-900 shadow-xs'
                : 'text-neutral-500 hover:text-neutral-800'
            }`}
          >
            <SlidersHorizontal size={13} className={activeTab === 'config' ? 'text-red-600' : ''} />
            <span>{isDe ? 'Schnell-Konfigurator' : 'Quick Configurator'}</span>
          </button>
        </div>

        {activeTab === 'drawing' ? (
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
        ) : (
          <form
            onSubmit={handleQuickConfigSubmit}
            className="animate-fade-in text-left bg-white border border-neutral-200 rounded-2xl p-3.5 sm:p-4 shadow-sm space-y-3"
          >
            {/* Clamping mode pills */}
            <div>
              <label className="block text-[10px] font-bold uppercase tracking-wider text-neutral-400 mb-1.5">
                {isDe ? '1. Spannart wählen' : '1. Clamping Mode'}
              </label>
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                {CLAMP_MODES.map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setClampMode(m.id)}
                    className={`px-2.5 py-2 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                      clampMode === m.id
                        ? 'bg-red-600 border-red-600 text-white shadow-xs'
                        : 'bg-neutral-50 border-neutral-200 text-neutral-700 hover:border-red-300'
                    }`}
                  >
                    {isDe ? m.labelDe : m.labelEn}
                  </button>
                ))}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              {/* Diameter */}
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-neutral-400 mb-1">
                  {isDe ? '2. Spanndurchmesser Ø (mm)' : '2. Clamping Ø (mm)'}
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={diameter}
                  onChange={(e) => setDiameter(e.target.value)}
                  placeholder="50"
                  className="w-full h-9 px-3 rounded-xl border border-neutral-200 bg-neutral-50 focus:bg-white focus:border-red-500 text-xs font-mono font-bold text-neutral-900 outline-none"
                />
                <div className="flex flex-wrap gap-1 mt-1.5">
                  {QUICK_DIAMETERS.map((d) => (
                    <button
                      key={d}
                      type="button"
                      onClick={() => setDiameter(d)}
                      className={`px-1.5 py-0.5 rounded text-[10px] font-mono font-semibold cursor-pointer transition-colors ${
                        diameter === d
                          ? 'bg-neutral-900 text-white'
                          : 'bg-neutral-100 text-neutral-500 hover:text-neutral-900'
                      }`}
                    >
                      Ø{d}
                    </button>
                  ))}
                </div>
              </div>

              {/* Material */}
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-neutral-400 mb-1">
                  {isDe ? '3. Werkstoff' : '3. Material'}
                </label>
                <select
                  value={material}
                  onChange={(e) => setMaterial(e.target.value)}
                  className="w-full h-9 px-2.5 rounded-xl border border-neutral-200 bg-neutral-50 focus:bg-white focus:border-red-500 text-xs font-semibold text-neutral-800 outline-none cursor-pointer"
                >
                  {MATERIALS.map((mat) => (
                    <option key={mat.id} value={mat.id}>
                      {isDe ? mat.labelDe : mat.labelEn}
                    </option>
                  ))}
                </select>
              </div>

              {/* Batch size */}
              <div>
                <label className="block text-[10px] font-bold uppercase tracking-wider text-neutral-400 mb-1">
                  {isDe ? '4. Losgröße (Stk.)' : '4. Batch Size (pcs)'}
                </label>
                <div className="grid grid-cols-2 gap-1">
                  {BATCH_SIZES.map((b) => (
                    <button
                      key={b}
                      type="button"
                      onClick={() => setBatchSize(b)}
                      className={`h-9 rounded-lg border text-[11px] font-mono font-semibold transition-all cursor-pointer ${
                        batchSize === b
                          ? 'bg-neutral-900 border-neutral-900 text-white'
                          : 'bg-neutral-50 border-neutral-200 text-neutral-600 hover:border-neutral-400'
                      }`}
                    >
                      {b}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between pt-1">
              <span className="text-[11px] text-neutral-400 hidden sm:inline">
                {isDe ? 'Berechnet Futter, Spannelement, Rundlauf & Schnittwerte' : 'Calculates chuck, element, runout & cutting data'}
              </span>
              <button
                type="submit"
                className="w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold shadow-sm transition-colors cursor-pointer"
              >
                <Sparkles size={13} />
                <span>{isDe ? 'Auslegung berechnen' : 'Calculate Setup'}</span>
                <ArrowRight size={13} />
              </button>
            </div>
          </form>
        )}
      </div>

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
