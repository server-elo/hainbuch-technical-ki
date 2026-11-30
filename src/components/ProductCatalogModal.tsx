import React, { useState, useEffect, useMemo, useRef } from 'react';
import { X, Search, Sparkles, ExternalLink, ShoppingCart, Check } from 'lucide-react';
import { T, type UiLang } from '../i18n';
import { HAINBUCH_PRODUCTS, PRODUCT_CATEGORIES, type HainbuchProduct, type ProductCategory } from '../data/hainbuchCatalog';

export default function ProductCatalogModal({
  isOpen,
  initialCategory = 'all',
  focusProductId = null,
  onClose,
  onAskProduct,
  uiLang,
  t,
}: {
  isOpen: boolean;
  initialCategory?: 'all' | 'new' | ProductCategory;
  focusProductId?: string | null;
  onClose: () => void;
  onAskProduct: (prompt: string) => void;
  uiLang: UiLang;
  t: (typeof T)[keyof typeof T];
}) {
  const [cat, setCat] = useState<'all' | 'new' | ProductCategory>(initialCategory);
  const [query, setQuery] = useState('');
  const cardRefs = useRef<Record<string, HTMLElement | null>>({});

  useEffect(() => {
    if (!isOpen) return;
    if (focusProductId) {
      setCat('all');
      setQuery('');
      const tid = window.setTimeout(() => {
        cardRefs.current[focusProductId]?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 80);
      return () => window.clearTimeout(tid);
    }
    setCat(initialCategory);
  }, [isOpen, initialCategory, focusProductId]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return HAINBUCH_PRODUCTS.filter((p) => {
      if (cat === 'new' && !p.isNew) return false;
      if (cat !== 'all' && cat !== 'new' && p.category !== cat) return false;
      if (!q) return true;
      return (
        p.name.toLowerCase().includes(q) ||
        p.tagline.toLowerCase().includes(q) ||
        p.highlights.some((h) => h.toLowerCase().includes(q)) ||
        (p.specs.range || '').toLowerCase().includes(q)
      );
    });
  }, [cat, query]);

  if (!isOpen) return null;

  const isDe = uiLang === 'de';

  const handleSelectForAi = (p: HainbuchProduct) => {
    onClose();
    onAskProduct(p.aiPrompt);
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="HAINBUCH Produktwelt"
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-sm p-2 sm:p-5 overflow-y-auto animate-fade-in"
    >
      <div className="bg-white text-neutral-900 w-full max-w-6xl rounded-2xl shadow-2xl border border-neutral-200 overflow-hidden flex flex-col my-auto h-[90dvh]">
        {/* Header */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 bg-neutral-50 border-b border-neutral-200 shrink-0 gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-black tracking-tight text-red-600">HAINBUCH</span>
              <span className="h-4 w-px bg-neutral-300" />
              <h2 className="text-sm sm:text-base font-bold text-neutral-950 truncate">
                {isDe ? 'Komplette Produktwelt' : 'Complete Product Portfolio'}
              </h2>
              <span className="hidden sm:inline-flex px-2 py-0.5 rounded-full bg-neutral-200/80 text-neutral-700 font-mono text-[10px] font-bold">
                {HAINBUCH_PRODUCTS.length} {isDe ? 'Serien' : 'Series'}
              </span>
            </div>
            <p className="text-[11px] text-neutral-500 mt-0.5 truncate">
              {isDe
                ? 'Alle aktuellen Systeme von hainbuch.com — direkt vergleichen & mit KI auslegen'
                : 'All current systems from hainbuch.com — compare & engineer directly with AI'}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t.close}
            className="p-1.5 text-neutral-400 hover:text-neutral-700 rounded-lg hover:bg-neutral-200 transition-colors shrink-0 cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Search + Category Pills */}
        <div className="px-4 sm:px-6 py-3 border-b border-neutral-200 bg-white space-y-2.5 shrink-0">
          <div className="relative">
            <Search size={14} className="absolute left-3.5 top-1/2 -translate-y-1/2 text-neutral-400" />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={isDe ? 'Produkt, Baureihe oder Einsatz suchen (z. B. TOPlus, B-teX, Microspanndorn, DockLock, Ø 10 mm)…' : 'Search product, series or application (e.g. TOPlus, B-teX, Microspanndorn, DockLock)…'}
              className="w-full rounded-xl border border-neutral-300 pl-9 pr-3 py-2 text-xs sm:text-sm outline-none focus:border-red-600 focus:ring-1 focus:ring-red-600/20"
            />
          </div>
          <div className="flex gap-1.5 overflow-x-auto scroll-thin pb-0.5">
            {PRODUCT_CATEGORIES.map((c) => {
              const active = cat === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => setCat(c.id)}
                  className={`px-3 py-1.5 rounded-full text-[11px] font-semibold whitespace-nowrap border transition-all cursor-pointer ${
                    active
                      ? 'bg-neutral-900 text-white border-neutral-900 shadow-xs'
                      : c.id === 'new'
                        ? 'bg-red-50 text-red-700 border-red-200 hover:bg-red-100'
                        : 'bg-white text-neutral-600 border-neutral-200 hover:border-neutral-400 hover:text-neutral-900'
                  }`}
                >
                  {isDe ? c.labelDe : c.labelEn}
                </button>
              );
            })}
          </div>
        </div>

        {/* Product Grid */}
        <div className="flex-1 overflow-y-auto scroll-thin p-4 sm:p-6 bg-neutral-50/70">
          {filtered.length === 0 ? (
            <p className="text-center text-sm text-neutral-400 py-12">
              {isDe ? 'Keine passenden HAINBUCH-Produkte gefunden.' : 'No matching HAINBUCH products found.'}
            </p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {filtered.map((p) => (
                <article
                  key={p.id}
                  ref={(el) => { cardRefs.current[p.id] = el; }}
                  className={`bg-white rounded-2xl border transition-all flex flex-col overflow-hidden group ${
                    focusProductId === p.id
                      ? 'border-red-500 ring-2 ring-red-500/25 shadow-md'
                      : 'border-neutral-200/90 hover:border-red-300 shadow-xs hover:shadow-md'
                  }`}
                >
                  {/* Visual Photo Stage */}
                  <div className="relative h-36 bg-gradient-to-b from-neutral-50 to-white border-b border-neutral-100 flex items-center justify-center p-3 overflow-hidden">
                    {p.isNew && (
                      <span className="absolute top-2.5 left-2.5 px-2 py-0.5 rounded-full bg-red-600 text-white text-[9px] font-black uppercase tracking-wider shadow-xs">
                        NEU
                      </span>
                    )}
                    {p.specs.accuracy && (
                      <span className="absolute top-2.5 right-2.5 px-2 py-0.5 rounded-md bg-white/90 border border-neutral-200 text-neutral-700 font-mono text-[10px] font-semibold">
                        {p.specs.accuracy}
                      </span>
                    )}
                    <img
                      src={p.image}
                      alt={p.name}
                      loading="lazy"
                      onError={(e) => { (e.currentTarget as HTMLImageElement).src = '/favicon.svg'; }}
                      className="max-h-28 max-w-full object-contain group-hover:scale-105 transition-transform duration-300"
                    />
                  </div>

                  {/* Body */}
                  <div className="p-4 flex-1 flex flex-col">
                    <h3 className="text-sm font-bold text-neutral-950 leading-snug">{p.name}</h3>
                    <p className="text-xs text-neutral-500 mt-0.5 leading-relaxed">{p.tagline}</p>

                    {(p.specs.range || p.specs.actuation) && (
                      <div className="mt-2.5 flex flex-wrap gap-1.5">
                        {p.specs.range && (
                          <span className="px-2 py-0.5 rounded bg-neutral-100 text-neutral-700 font-mono text-[10px] font-medium">
                            {p.specs.range}
                          </span>
                        )}
                        {p.specs.actuation && (
                          <span className="px-2 py-0.5 rounded bg-neutral-100 text-neutral-600 text-[10px]">
                            {p.specs.actuation}
                          </span>
                        )}
                      </div>
                    )}

                    <ul className="mt-3 space-y-1 flex-1">
                      {p.highlights.map((h, i) => (
                        <li key={i} className="flex items-start gap-1.5 text-[11px] text-neutral-600 leading-snug">
                          <Check size={12} className="text-red-600 shrink-0 mt-0.5" />
                          <span>{h}</span>
                        </li>
                      ))}
                    </ul>

                    {/* Actions */}
                    <div className="mt-4 pt-3 border-t border-neutral-100 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => handleSelectForAi(p)}
                        className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold shadow-xs transition-colors cursor-pointer"
                      >
                        <Sparkles size={12} />
                        <span>{isDe ? 'Mit KI auslegen' : 'Ask AI'}</span>
                      </button>
                      <a
                        href={`https://shop.hainbuch.com/search?q=${encodeURIComponent(p.shopQuery)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="HAINBUCH Shop"
                        className="p-2 rounded-xl border border-neutral-200 hover:border-red-300 text-neutral-600 hover:text-red-600 transition-colors"
                      >
                        <ShoppingCart size={14} />
                      </a>
                      <a
                        href={p.url}
                        target="_blank"
                        rel="noopener noreferrer"
                        title="hainbuch.com"
                        className="p-2 rounded-xl border border-neutral-200 hover:border-red-300 text-neutral-600 hover:text-red-600 transition-colors"
                      >
                        <ExternalLink size={14} />
                      </a>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
