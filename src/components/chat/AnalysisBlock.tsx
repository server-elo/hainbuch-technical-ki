import React, { useState } from 'react';
import { ChevronDown, Ruler, ExternalLink, ShoppingCart, Copy, Check, FileText, ShieldCheck, AlertTriangle, Info } from 'lucide-react';
import type { ChatMessage } from '../../types';
import { T, type UiLang } from '../../i18n';
import FitDiagram from '../FitDiagram';
import { copyTextSafe } from '../../lib/clipboard';

function safeHainbuchShopUrl(rawUrl: string | undefined, fallbackQuery: string): string {
  if (typeof rawUrl === 'string' && /^https:\/\/(shop|www)\.hainbuch\.com\//i.test(rawUrl.trim())) {
    return rawUrl.trim();
  }
  return `https://shop.hainbuch.com/search?q=${encodeURIComponent(fallbackQuery)}`;
}

/**
 * Clean non-redundant structured panel below a model answer:
 * 1) Verified deterministic engineering checks (sizing, thin-wall, speed, ROI, verified SKUs)
 * 2) Detected drawing / DXF dimensions (verifiable by the machinist)
 * 3) Interactive ISO 286 tolerance diagrams (FitDiagram)
 * 4) Verified HAINBUCH BOM quick-bar with direct Shop links & datasheet trigger
 */
export function AnalysisBlock({
  analysis,
  t,
  lang,
  onOpenSetupSheet,
}: {
  analysis: NonNullable<ChatMessage['analysis']>;
  t: (typeof T)[keyof typeof T];
  lang: UiLang;
  onOpenSetupSheet?: () => void;
}) {
  const [dimsOpen, setDimsOpen] = useState(true);
  const [bomOpen, setBomOpen] = useState(false);
  const [copiedBom, setCopiedBom] = useState(false);

  const isDe = lang === 'de';
  const checks = analysis.engineeringChecks || [];
  const dims = analysis.drawingDimensions || [];
  const fits = analysis.fitSolutions || [];
  const dossier = analysis.clampingDossier;

  // Defensive deduplication so even previously cached messages never show duplicate family cards
  const bom = (() => {
    const raw = dossier?.bom || [];
    const seen = new Set<string>();
    const out = [];
    for (const item of raw) {
      const key = String(item.name || '').toLowerCase().replace(/\s+/g, ' ').trim();
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(item);
      if (out.length >= 5) break;
    }
    return out;
  })();

  if (!checks.length && !dims.length && !fits.length && !bom.length) return null;

  const copyBom = () => {
    const heading = isDe ? 'HAINBUCH Stückliste' : 'HAINBUCH Bill of Materials';
    const lines = [
      `${heading}${dossier?.title ? ` — ${dossier.title}` : ''}`,
      ...bom.map((b, idx) => `- Pos ${idx + 1}: ${b.matNr ? `[${b.matNr}] ` : ''}${b.name} (${b.category}) ×${b.qty}`),
    ];
    void copyTextSafe(lines.join('\n')).then((ok) => {
      if (ok) {
        setCopiedBom(true);
        setTimeout(() => setCopiedBom(false), 1800);
      }
    });
  };

  return (
    <div className="mt-3.5 space-y-2.5">
      {/* 1) Verified Deterministic Engineering Checks */}
      {checks.length > 0 && (
        <div className="border border-emerald-200/80 rounded-xl bg-emerald-50/35 px-3 py-2">
          <div className="flex items-center gap-1.5 text-[10px] font-bold uppercase tracking-wider text-emerald-800 mb-1.5">
            <ShieldCheck size={12} className="text-emerald-600 shrink-0" />
            <span>{isDe ? 'Verifizierte Engineering-Checks' : 'Verified Engineering Checks'}</span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {checks.map((c, ci) => (
              <span
                key={`${c.id}-${ci}`}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] border shadow-2xs ${
                  c.status === 'warn'
                    ? 'bg-amber-50 border-amber-300/90 text-amber-900'
                    : c.status === 'ok'
                      ? 'bg-white border-emerald-200/80 text-neutral-800'
                      : 'bg-white border-neutral-200/90 text-neutral-700'
                }`}
              >
                {c.status === 'warn' ? (
                  <AlertTriangle size={11} className="text-amber-600 shrink-0" />
                ) : c.status === 'ok' ? (
                  <ShieldCheck size={11} className="text-emerald-600 shrink-0" />
                ) : (
                  <Info size={11} className="text-neutral-400 shrink-0" />
                )}
                <span className="text-neutral-500 font-medium">{c.label}:</span>
                <span className="font-mono font-semibold">{c.value}</span>
              </span>
            ))}
          </div>
        </div>
      )}

      {/* 2) Extracted Drawing / DXF Dimensions Check */}
      {dims.length > 0 && (
        <div className="border border-sky-200/80 rounded-xl bg-sky-50/40 overflow-hidden">
          <button
            type="button"
            onClick={() => setDimsOpen((o) => !o)}
            aria-expanded={dimsOpen}
            className="w-full flex items-center justify-between gap-2 px-3.5 py-2 text-left hover:bg-sky-50/80 transition-colors cursor-pointer"
          >
            <span className="flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wider text-sky-800">
              <Ruler size={13} className="text-sky-600 shrink-0" />
              <span>
                {isDe
                  ? `Erkannte Zeichnungs- / DXF-Maße (${dims.length})`
                  : `Detected Drawing / DXF Dimensions (${dims.length})`}
              </span>
            </span>
            <ChevronDown size={14} className={`text-sky-600 transition-transform shrink-0 ${dimsOpen ? 'rotate-180' : ''}`} />
          </button>
          {dimsOpen && (
            <div className="px-3.5 pb-3 pt-1 flex flex-wrap gap-1.5">
              {dims.map((d, di) => (
                <div
                  key={di}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white border border-sky-200/80 text-[11px] shadow-2xs"
                >
                  <span className="text-neutral-400 font-medium">{d.label}:</span>
                  <span className="font-mono font-semibold text-neutral-900">{d.value}</span>
                  <span className="text-[9px] uppercase font-bold px-1 py-0.2 rounded bg-sky-100 text-sky-700">
                    {d.source}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 3) Interactive ISO 286 Fit Diagrams */}
      {fits.length > 0 && fits.map((fit, i) => <FitDiagram key={i} fit={fit} />)}

      {/* 4) Compact Collapsible HAINBUCH BOM & Setup Sheet Bar (closed by default) */}
      {bom.length > 0 && (
        <div className="no-print border border-neutral-200/90 rounded-xl bg-neutral-50/80 overflow-hidden">
          <div className="flex items-center justify-between gap-2 px-3 py-2">
            <button
              type="button"
              onClick={() => setBomOpen((o) => !o)}
              aria-expanded={bomOpen}
              className="flex items-center gap-1.5 min-w-0 text-left hover:text-red-700 transition-colors cursor-pointer"
            >
              <ShoppingCart size={13} className="text-red-600 shrink-0" />
              <span className="text-[11px] font-bold uppercase tracking-wider text-neutral-800 truncate">
                {isDe ? `Stückliste (${bom.length})` : `BOM (${bom.length})`}
              </span>
              <ChevronDown
                size={14}
                className={`text-neutral-400 transition-transform shrink-0 ${bomOpen ? 'rotate-180' : ''}`}
              />
            </button>
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={copyBom}
                title={isDe ? 'BOM kopieren' : 'Copy BOM'}
                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-white border border-neutral-200 hover:border-neutral-400 text-[11px] font-semibold text-neutral-700 transition-colors cursor-pointer"
              >
                {copiedBom ? <Check size={12} className="text-emerald-600" /> : <Copy size={12} />}
                <span className="hidden sm:inline">{copiedBom ? t.copied : (isDe ? 'BOM kopieren' : 'Copy BOM')}</span>
              </button>
              {onOpenSetupSheet && (
                <button
                  type="button"
                  onClick={onOpenSetupSheet}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-semibold transition-colors cursor-pointer"
                >
                  <FileText size={12} />
                  <span>{t.setupSheetBtn}</span>
                </button>
              )}
            </div>
          </div>

          {bomOpen && (
            <div className="border-t border-neutral-200/80 bg-white divide-y divide-neutral-100">
              {bom.map((b, idx) => (
                <a
                  key={`${idx}-${b.matNr || b.name}`}
                  href={safeHainbuchShopUrl(b.shopUrl, b.matNr || b.name)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="group flex items-center justify-between gap-2 px-3 py-1.5 hover:bg-red-50/40 transition-colors"
                >
                  <div className="flex items-center gap-2 min-w-0">
                    {b.matNr && (
                      <span className="font-mono text-[10px] font-semibold px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-700 group-hover:bg-red-50 group-hover:text-red-700 shrink-0">
                        {b.matNr}
                      </span>
                    )}
                    <span className="text-xs font-medium text-neutral-800 group-hover:text-red-700 truncate">
                      {b.name}
                    </span>
                  </div>
                  <ExternalLink size={11} className="text-neutral-300 group-hover:text-red-600 shrink-0" />
                </a>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export default AnalysisBlock;
