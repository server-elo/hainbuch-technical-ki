import React, { useState } from 'react';
import {
  Upload,
  ArrowRight,
  Check,
  SlidersHorizontal,
  Sparkles,
  LayoutGrid,
  ClipboardPaste,
} from 'lucide-react';
import { T, type UiLang } from '../../i18n';
import { HAINBUCH_PRODUCTS, type ProductCategory } from '../../data/hainbuchCatalog';
import ColletMark from './ColletMark';

export interface EmptyChatViewProps {
  t: (typeof T)[keyof typeof T];
  uiLang: UiLang;
  onUploadClick: () => void;
  /** Prefill the composer with an example request. */
  onPickExample?: (text: string) => void;
  /** Open the interactive HAINBUCH Product Explorer modal. */
  onOpenCatalog?: (cat?: 'all' | 'new' | ProductCategory) => void;
  /** Open the interactive HAINBUCH Product Explorer focused on a specific product card. */
  onSelectProduct?: (productId: string) => void;
  /** Immediately submit a generated prompt (Quick Configurator). */
  onQuickSubmit?: (prompt: string) => void;
}

const EXAMPLE_THUMBS = [
  '/hero-img/hero_48.jpg',       // Thin-wall sleeve / TOPlus premium
  '/hero-img/hero_94.jpg',       // Shaft / SPANNTOP nova
  '/hero-img/hero_246.jpg',      // 5-axis block / MANOK plus
  '/hero-img/prod_centrotex_s4.png', // Quick-change ROI / centroteX S4
];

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

/** Split "Title: details" into a short headline + the rest for the tile. */
function splitExample(s: string): { head: string; rest: string } {
  const i = s.indexOf(':');
  if (i > 0 && i < 70) return { head: s.slice(0, i).trim(), rest: s.slice(i + 1).trim() };
  return { head: s, rest: '' };
}

export function EmptyChatView({
  t,
  uiLang,
  onUploadClick,
  onPickExample,
  onOpenCatalog,
  onSelectProduct,
  onQuickSubmit,
}: EmptyChatViewProps) {
  const [activeTab, setActiveTab] = useState<'drawing' | 'config'>('drawing');
  const [clampMode, setClampMode] = useState<(typeof CLAMP_MODES)[number]['id']>('od');
  const [diameter, setDiameter] = useState<string>('50');
  const [material, setMaterial] = useState<string>('42CrMo4');
  const [batchSize, setBatchSize] = useState<string>('50–250');

  const isDe = uiLang === 'de';
  const examples = (t.examples || []).slice(0, 4);
  const features = (t.features || []).slice(0, 4);
  const featuredProducts = HAINBUCH_PRODUCTS.filter((p) => p.featured).slice(0, 8);
  const newCount = HAINBUCH_PRODUCTS.filter((p) => p.isNew).length;

  const triggerPrompt = (prompt: string) => {
    if (onQuickSubmit) {
      onQuickSubmit(prompt);
    } else if (onPickExample) {
      onPickExample(prompt);
    }
  };

  const handleQuickConfigSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const dClean = diameter.trim() || '50';
    const modeLabel = CLAMP_MODES.find((m) => m.id === clampMode);
    const matLabel = MATERIALS.find((m) => m.id === material);
    const prompt = isDe
      ? `Spannmittel-Auslegung per Schnell-Konfigurator: Spannart "${modeLabel?.labelDe}", Spanndurchmesser Ø ${dClean} mm, Werkstoff ${matLabel?.labelDe || material}, Losgröße ${batchSize} Stück. Bitte empfiehl die optimale HAINBUCH-Spannlösung (Futter/Dorn/Stationär + konkretes Spannelement mit Baugröße, Rundlauf, Spannkraft, Schnittdaten-Empfehlung und ggf. Schnellwechsel-Option).`
      : `Quick Configurator workholding request: Clamping mode "${modeLabel?.labelEn}", clamping diameter Ø ${dClean} mm, material ${matLabel?.labelEn || material}, batch size ${batchSize} pcs. Please recommend the optimal HAINBUCH workholding solution (chuck/mandrel/stationary + exact clamping element & size, runout, clamping force, cutting data and quick-change option if applicable).`;
    triggerPrompt(prompt);
  };

  return (
    <div className="animate-slide-up w-full max-w-3xl mx-auto pt-1 pb-5 sm:pt-2 sm:pb-6 flex flex-col items-center text-center px-1 sm:px-4">
      {/* Hero */}
      <div className="hero-grid w-full flex flex-col items-center">
        <span className="hero-badge mb-2 sm:mb-2.5">
          <span className="w-4 h-4 sm:w-5 sm:h-5 rounded-full bg-red-600 text-white flex items-center justify-center">
            <ColletMark size={11} />
          </span>
          {t.heroBadge}
        </span>
        <h1 className="text-[1.45rem] leading-[1.12] sm:text-[2.1rem] font-black tracking-tight text-neutral-900 text-balance">
          {t.heroTitle1}{' '}
          <span className="text-red-600">{t.heroTitle2}</span>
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

      {/* HAINBUCH Produktwelt Showcase — compact single horizontal strip */}
      <div className="w-full mt-5 text-left">
        <div className="flex items-center justify-between gap-2 mb-2">
          <div className="flex items-center gap-2 min-w-0">
            <span className="card-label text-neutral-500 truncate">
              {isDe ? 'HAINBUCH Produktwelt' : 'HAINBUCH Product Portfolio'}
            </span>
            {onOpenCatalog && (
              <button
                type="button"
                onClick={() => onOpenCatalog('new')}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-red-50 border border-red-200 text-[10px] font-bold text-red-700 hover:bg-red-100 transition-colors cursor-pointer shrink-0"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-red-600" />
                {newCount} {isDe ? 'Neuheiten' : 'New'}
              </button>
            )}
          </div>
          {onOpenCatalog && (
            <button
              type="button"
              onClick={() => onOpenCatalog('all')}
              className="inline-flex items-center gap-1 text-[11px] font-bold text-red-600 hover:text-red-700 transition-colors cursor-pointer shrink-0"
            >
              <LayoutGrid size={12} />
              <span>{isDe ? `Alle ${HAINBUCH_PRODUCTS.length} Systeme` : `All ${HAINBUCH_PRODUCTS.length} Systems`}</span>
              <ArrowRight size={12} />
            </button>
          )}
        </div>

        <div className="flex gap-2 overflow-x-auto pb-1.5 snap-x scroll-thin -mx-1 px-1">
          {featuredProducts.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => (onSelectProduct ? onSelectProduct(p.id) : onOpenCatalog?.('all'))}
              className="group relative flex flex-col w-36 sm:w-40 shrink-0 snap-start bg-white border border-neutral-200 hover:border-red-300 rounded-xl p-2 text-left transition-all hover:shadow-md cursor-pointer"
            >
              {p.isNew && (
                <span className="absolute top-1.5 right-1.5 px-1.5 py-0.5 rounded bg-red-600 text-white text-[9px] font-black tracking-wide uppercase">
                  {isDe ? 'NEU' : 'NEW'}
                </span>
              )}
              <div className="w-full h-14 flex items-center justify-center rounded-lg bg-neutral-50/70 mb-1.5 overflow-hidden p-1">
                <img
                  src={p.image}
                  alt={p.name}
                  loading="lazy"
                  className="max-h-full max-w-full object-contain group-hover:scale-105 transition-transform duration-300"
                />
              </div>
              <span className="text-[11px] font-bold text-neutral-900 group-hover:text-red-700 leading-tight line-clamp-1">
                {p.name}
              </span>
              <span className="text-[10px] text-neutral-500 font-mono mt-0.5 line-clamp-1">
                {p.specs.accuracy || p.specs.range || p.tagline}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Shop-Floor Examples */}
      {examples.length > 0 && onPickExample && (
        <div className="w-full mt-5">
          <div className="flex items-center gap-3 mb-2.5">
            <span className="h-px flex-1 bg-neutral-200" />
            <span className="card-label text-neutral-400">{t.examplesLabel}</span>
            <span className="h-px flex-1 bg-neutral-200" />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 sm:gap-2.5">
            {examples.map((ex, i) => {
              const { head, rest } = splitExample(ex);
              const thumb = EXAMPLE_THUMBS[i % EXAMPLE_THUMBS.length];
              return (
                <button
                  key={i}
                  type="button"
                  onClick={() => onPickExample(ex)}
                  aria-label={`${t.tryExample}: ${ex}`}
                  className="example-tile group cursor-pointer"
                >
                  <span className="w-10 h-10 rounded-lg bg-white border border-neutral-200/90 flex items-center justify-center shrink-0 overflow-hidden p-0.5">
                    <img
                      src={thumb}
                      alt=""
                      loading="lazy"
                      className="max-w-full max-h-full object-contain"
                    />
                  </span>
                  <span className="flex-1 min-w-0">
                    <span className="block text-xs font-semibold text-neutral-800 leading-snug line-clamp-2">
                      {head}
                    </span>
                    {rest && (
                      <span className="block text-[11px] text-neutral-500 leading-snug mt-0.5 line-clamp-2">
                        {rest}
                      </span>
                    )}
                  </span>
                  <ArrowRight size={13} className="example-arrow text-red-600 shrink-0 mt-0.5" />
                </button>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

export default EmptyChatView;
