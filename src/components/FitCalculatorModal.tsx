import React, { useState, useEffect, useMemo } from 'react';
import { X, Ruler, Sparkles } from 'lucide-react';
import { T, type UiLang } from '../i18n';
import { BORE_GRADES, SHAFT_GRADES, computeIso286Fit } from '../lib/iso286';
import FitDiagram from './FitDiagram';

const PRESETS = [
  { label: 'Ø50 H7/h6', d: 50, b: 'H7', s: 'h6' },
  { label: 'Ø50 H7/f7', d: 50, b: 'H7', s: 'f7' },
  { label: 'Ø35 H7/k6', d: 35, b: 'H7', s: 'k6' },
  { label: 'Ø25 H7/p6', d: 25, b: 'H7', s: 'p6' },
  { label: 'Ø48 H7/g6', d: 48, b: 'H7', s: 'g6' },
];

export default function FitCalculatorModal({
  isOpen,
  onClose,
  onAskAdvisor,
  uiLang,
  t,
}: {
  isOpen: boolean;
  onClose: () => void;
  onAskAdvisor: (prompt: string) => void;
  uiLang: UiLang;
  t: (typeof T)[keyof typeof T];
}) {
  const [diameter, setDiameter] = useState<string>('50');
  const [bore, setBore] = useState<string>('H7');
  const [shaft, setShaft] = useState<string>('h6');

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const dNum = parseFloat(diameter.replace(',', '.'));
  const fit = useMemo(
    () => (Number.isFinite(dNum) && dNum > 0 && dNum <= 500 ? computeIso286Fit(dNum, bore, shaft) : null),
    [dNum, bore, shaft]
  );

  if (!isOpen) return null;

  const isDe = uiLang === 'de';
  const handleAsk = () => {
    if (!fit) return;
    const prompt = isDe
      ? `Ich fertige eine Passung ${fit.designation} (${fit.fitType}). Welche HAINBUCH-Spannmittel (Außen- und Innenspannung) und Fertigungsstrategie garantieren diese Toleranz prozesssicher?`
      : `I am machining an ISO 286 fit ${fit.designation} (${fit.fitType}). Which HAINBUCH workholding solution and machining strategy guarantee this tolerance reliably?`;
    onClose();
    onAskAdvisor(prompt);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="ISO 286 Passungsrechner"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-3 sm:p-4 overflow-y-auto animate-fade-in"
    >
      <div className="bg-white text-neutral-900 w-full max-w-xl rounded-2xl shadow-2xl border border-neutral-200 overflow-hidden flex flex-col my-auto max-h-[92dvh]">
        <div className="flex items-center justify-between px-4 sm:px-5 py-3.5 bg-neutral-50 border-b border-neutral-200 shrink-0">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-red-600 text-white flex items-center justify-center shadow-sm shrink-0">
              <Ruler size={16} />
            </div>
            <div>
              <h2 className="text-sm sm:text-base font-bold tracking-tight text-neutral-950">
                {isDe ? 'ISO 286 Live-Passungsrechner' : 'ISO 286 Live Fit Calculator'}
              </h2>
              <p className="text-[11px] text-neutral-500">
                {isDe ? 'Sofortige Grenzmaße, Spiel/Übermaß & Toleranzfeld (Ø 1–500 mm)' : 'Instant limits, clearance/interference & tolerance field (Ø 1–500 mm)'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.close}
            className="p-1.5 text-neutral-400 hover:text-neutral-700 rounded-lg hover:bg-neutral-200 transition-colors cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        <div className="p-4 sm:p-5 overflow-y-auto scroll-thin space-y-4">
          {/* Quick presets */}
          <div className="flex flex-wrap gap-1.5">
            {PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                onClick={() => { setDiameter(String(p.d)); setBore(p.b); setShaft(p.s); }}
                className={`px-2.5 py-1 rounded-full text-[11px] font-mono font-semibold border transition-colors cursor-pointer ${
                  dNum === p.d && bore === p.b && shaft === p.s
                    ? 'bg-red-600 text-white border-red-600'
                    : 'bg-neutral-50 text-neutral-600 border-neutral-200 hover:border-red-300 hover:text-red-700'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>

          {/* Inputs */}
          <div className="grid grid-cols-3 gap-2.5">
            <label className="block">
              <span className="text-[10px] font-bold uppercase tracking-wider text-neutral-500 block mb-1">
                {isDe ? 'Nennmaß Ø (mm)' : 'Nominal Ø (mm)'}
              </span>
              <input
                type="number"
                min={1}
                max={500}
                step="0.5"
                value={diameter}
                onChange={(e) => setDiameter(e.target.value)}
                className="w-full rounded-xl border border-neutral-300 px-3 py-2 text-sm font-mono font-bold text-neutral-900 focus:outline-none focus:border-red-600"
              />
            </label>
            <label className="block">
              <span className="text-[10px] font-bold uppercase tracking-wider text-sky-700 block mb-1">
                {isDe ? 'Bohrung' : 'Bore'}
              </span>
              <select
                value={bore}
                onChange={(e) => setBore(e.target.value)}
                className="w-full rounded-xl border border-neutral-300 px-3 py-2 text-sm font-mono font-bold bg-white text-neutral-900 focus:outline-none focus:border-red-600"
              >
                {BORE_GRADES.map((g) => <option key={g} value={g}>{g}</option>)}
              </select>
            </label>
            <label className="block">
              <span className="text-[10px] font-bold uppercase tracking-wider text-red-700 block mb-1">
                {isDe ? 'Welle' : 'Shaft'}
              </span>
              <select
                value={shaft}
                onChange={(e) => setShaft(e.target.value)}
                className="w-full rounded-xl border border-neutral-300 px-3 py-2 text-sm font-mono font-bold bg-white text-neutral-900 focus:outline-none focus:border-red-600"
              >
                {SHAFT_GRADES.map((g) => <option key={g} value={g}>{g}</option>)}
              </select>
            </label>
          </div>

          {fit ? (
            <FitDiagram fit={fit} />
          ) : (
            <div className="p-4 rounded-xl border border-dashed border-neutral-300 text-xs text-neutral-500 text-center">
              {isDe ? 'Bitte Nennmaß zwischen 1 und 500 mm eingeben.' : 'Please enter a nominal diameter between 1 and 500 mm.'}
            </div>
          )}

          {fit && (
            <button
              type="button"
              onClick={handleAsk}
              className="w-full flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs sm:text-sm font-semibold shadow-sm transition-colors cursor-pointer"
            >
              <Sparkles size={15} />
              <span>
                {isDe
                  ? `Passung ${fit.designation} mit HAINBUCH KI auslegen`
                  : `Engineer ${fit.designation} with HAINBUCH AI`}
              </span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
