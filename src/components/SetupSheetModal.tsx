import React, { useEffect, useState } from 'react';
import { X, Printer, Download, ShieldCheck, Layers, Gauge, ExternalLink, Copy, Check, Mail } from 'lucide-react';
import { T, type UiLang } from '../i18n';
import { resolveImgUrl } from '../utils';
import { copyTextSafe } from '../lib/clipboard';

function safeHainbuchShopUrl(rawUrl: string | undefined, fallbackQuery: string): string {
  if (typeof rawUrl === 'string' && /^https:\/\/(shop|www)\.hainbuch\.com\//i.test(rawUrl.trim())) {
    return rawUrl.trim();
  }
  return `https://shop.hainbuch.com/search?q=${encodeURIComponent(fallbackQuery)}`;
}

export interface SetupSheetData {
  title: string;
  drawingNo?: string;
  material?: string;
  quantity?: number;
  isoFit?: string;
  setupMode?: string;
  clamping: {
    system: string;
    size?: string;
    spindle?: string;
    colletOrJaw: string;
    pressureBar: string;
    forceKn: string;
    maxRpm: string;
    runout?: string;
    image?: string;
  };
  bom: {
    pos: number;
    matNr: string;
    name: string;
    category: string;
    qty: number;
    shopUrl?: string;
    image?: string;
  }[];
}

interface Props {
  isOpen: boolean;
  onClose: () => void;
  data: SetupSheetData;
  uiLang?: UiLang;
  t?: (typeof T)[keyof typeof T];
}

export default function SetupSheetModal({ isOpen, onClose, data, uiLang = 'de', t }: Props) {
  const [copiedReq, setCopiedReq] = useState(false);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const isDe = uiLang === 'de';
  const notSpec = t?.notSpecified || (isDe ? 'Nicht angegeben' : 'Not specified');
  const noBom = t?.noBomParsed || (isDe
    ? 'Keine Stückliste automatisch erkannt — siehe HAINBUCH-Empfehlung im Chat.'
    : 'No BOM detected automatically — see HAINBUCH recommendations in chat.');

  const handlePrint = () => {
    window.print();
  };

  const csvCell = (v: string | number) => {
    const s = String(v ?? '');
    const q = s.replace(/"/g, '""');
    return (/^[=+\-@]/.test(s) ? `"'${q}"` : `"${q}"`);
  };

  const handleExportCsv = () => {
    const headers = isDe
      ? ['Position', 'Materialnummer', 'Bezeichnung', 'Kategorie', 'Menge']
      : ['Pos', 'Part No.', 'Description', 'Category', 'Qty'];
    const onReq = isDe ? 'Auf Anfrage' : 'On request';
    const rows = data.bom.map(b => [b.pos, csvCell(b.matNr || onReq), csvCell(b.name), csvCell(b.category), b.qty].join(';'));
    const blob = new Blob([`\uFEFF${headers.join(';')}\n${rows.join('\n')}`], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `HAINBUCH_BOM_${(data.drawingNo || 'Clamping_Datasheet').replace(/[^a-zA-Z0-9]/g, '_')}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const buildInquiryText = () => {
    const lines = [
      isDe ? `Anfrage HAINBUCH Spanntechnik — ${data.title}` : `HAINBUCH Workholding Inquiry — ${data.title}`,
      data.drawingNo ? `${isDe ? 'Zeichnungs-Nr.' : 'Drawing No.'}: ${data.drawingNo}` : null,
      data.material ? `${isDe ? 'Werkstoff' : 'Material'}: ${data.material}` : null,
      data.isoFit ? `${isDe ? 'Passung' : 'ISO Fit'}: ${data.isoFit}` : null,
      data.clamping.system ? `${isDe ? 'System' : 'System'}: ${data.clamping.system}${data.clamping.size ? ` (${data.clamping.size})` : ''}` : null,
      data.clamping.spindle ? `${isDe ? 'Spindel / Aufnahme' : 'Spindle / Interface'}: ${data.clamping.spindle}` : null,
      '',
      isDe ? 'Benötigte Positionen / Stückliste:' : 'Required Items / Bill of Materials:',
      ...data.bom.map(b => `- Pos ${b.pos}: ${b.matNr ? `${isDe ? 'Art.-Nr.' : 'Part No.'} ${b.matNr} | ` : ''}${b.name} (${b.qty}x)`),
    ].filter((x) => x !== null);
    return lines.join('\n');
  };

  const handleCopyInquiry = () => {
    void copyTextSafe(buildInquiryText()).then((ok) => {
      if (ok) {
        setCopiedReq(true);
        setTimeout(() => setCopiedReq(false), 1800);
      }
    });
  };

  const mailSubject = isDe
    ? `Anfrage HAINBUCH Spanntechnik: ${data.title.slice(0, 60)}`
    : `HAINBUCH Workholding Inquiry: ${data.title.slice(0, 60)}`;
  const mailtoHref = `mailto:info@hainbuch.de?subject=${encodeURIComponent(mailSubject)}&body=${encodeURIComponent(buildInquiryText())}`;

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t?.setupSheet || (isDe ? 'HAINBUCH Spann-Datenblatt' : 'HAINBUCH Clamping Datasheet')}
      onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-3 sm:p-4 overflow-y-auto print:p-0 print:bg-white print:static print:block animate-fade-in"
    >
      <div className="bg-white text-neutral-900 w-full max-w-4xl rounded-2xl shadow-2xl border border-neutral-200 overflow-hidden flex flex-col my-auto max-h-[92dvh] print:max-h-none print:shadow-none print:border-none print:rounded-none print:max-w-none">

        {/* Action Header (Hidden in Print) */}
        <div className="flex items-center justify-between px-4 sm:px-6 py-3 sm:py-3.5 bg-neutral-50 border-b border-neutral-200 text-neutral-900 print:hidden shrink-0 gap-2">
          <div className="flex items-center gap-2.5 sm:gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-red-600 flex items-center justify-center font-bold text-white tracking-wider text-xs shadow-sm shrink-0">
              HB
            </div>
            <div className="truncate">
              <h2 className="text-sm sm:text-base font-bold tracking-tight text-neutral-950 truncate">
                {t?.setupSheet || (isDe ? 'HAINBUCH Spann-Datenblatt' : 'HAINBUCH Clamping Datasheet')}
              </h2>
              <p className="text-[11px] sm:text-xs text-neutral-500 hidden sm:block">
                {isDe
                  ? 'DIN A4 Spannmittel-Übersicht, Stückliste (BOM) & Shop-/Einkauf-Export'
                  : 'DIN A4 Workholding Overview, Bill of Materials (BOM) & Procurement Export'}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0 flex-wrap justify-end">
            {data.bom.length > 0 && (
              <>
                <button
                  type="button"
                  onClick={handleCopyInquiry}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 bg-white hover:bg-neutral-100 text-xs font-semibold text-neutral-700 rounded-xl transition-colors border border-neutral-300 shadow-sm h-9 cursor-pointer"
                  title={isDe ? 'Stückliste & Anfrage-Text für Einkauf / HAINBUCH kopieren' : 'Copy BOM inquiry text for procurement / HAINBUCH'}
                >
                  {copiedReq ? <Check size={14} className="text-emerald-600 shrink-0" /> : <Copy size={14} className="text-neutral-600 shrink-0" />}
                  <span className="hidden md:inline">{copiedReq ? (t?.copied || (isDe ? 'Kopiert' : 'Copied')) : (isDe ? 'Anfrage kopieren' : 'Copy inquiry')}</span>
                </button>
                <a
                  href={mailtoHref}
                  className="flex items-center gap-1.5 px-2.5 py-1.5 bg-white hover:bg-neutral-100 text-xs font-semibold text-neutral-700 rounded-xl transition-colors border border-neutral-300 shadow-sm h-9"
                  title={isDe ? 'Per E-Mail bei HAINBUCH / internem Einkauf anfragen' : 'Request quote via email'}
                >
                  <Mail size={14} className="text-red-600 shrink-0" />
                  <span className="hidden lg:inline">{isDe ? 'E-Mail' : 'Email'}</span>
                </a>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 bg-white hover:bg-neutral-100 text-xs font-semibold text-neutral-700 rounded-xl transition-colors border border-neutral-300 shadow-sm h-9 cursor-pointer"
                  title={isDe ? 'Stückliste als CSV herunterladen' : 'Download BOM as CSV'}
                >
                  <Download size={14} className="text-red-600 shrink-0" />
                  <span className="hidden sm:inline">BOM CSV</span>
                  <span className="sm:hidden">CSV</span>
                </button>
              </>
            )}
            <button
              type="button"
              onClick={handlePrint}
              className="flex items-center gap-1.5 px-3 sm:px-3.5 py-1.5 bg-red-600 hover:bg-red-700 text-xs font-semibold text-white rounded-xl transition-colors shadow-sm h-9 cursor-pointer"
              title={isDe ? 'Als DIN A4 drucken oder PDF speichern' : 'Print or save as DIN A4 PDF'}
            >
              <Printer size={14} className="shrink-0" />
              <span className="hidden sm:inline">{isDe ? 'Drucken / PDF' : 'Print / PDF'}</span>
              <span className="sm:hidden">PDF</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t?.close || (isDe ? 'Schließen' : 'Close')}
              className="p-1.5 text-neutral-400 hover:text-neutral-700 rounded-lg hover:bg-neutral-200 transition-colors ml-1 cursor-pointer"
            >
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Printable Sheet Body */}
        <div className="print-keep-color p-4 sm:p-8 overflow-y-auto print:overflow-visible print:p-0 space-y-5 text-xs leading-relaxed scroll-thin">

          {/* Document Header */}
          <div className="border-b-2 border-neutral-900 pb-4 flex justify-between items-start gap-4">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2 mb-1">
                <span className="bg-red-600 text-white font-black text-sm px-2 py-0.5 rounded tracking-wider">HAINBUCH</span>
                <span className="text-neutral-500 font-semibold text-xs tracking-widest uppercase">
                  {isDe ? 'SPANN-DATENBLATT' : 'CLAMPING DATASHEET'}
                </span>
              </div>
              <h1 className="text-lg sm:text-xl font-black text-neutral-950 uppercase tracking-tight">{data.title}</h1>
              <p className="text-neutral-600 text-xs mt-1 flex flex-wrap gap-x-2.5 gap-y-0.5">
                {data.drawingNo && (
                  <>
                    <span>{isDe ? 'Zeichnungs-Nr' : 'Drawing No'}: <strong className="text-neutral-900">{data.drawingNo}</strong></span>
                    <span>·</span>
                  </>
                )}
                <span>{t?.material || (isDe ? 'Werkstoff' : 'Material')}: <strong className="text-neutral-900">{data.material || notSpec}</strong></span>
                {data.quantity && (
                  <>
                    <span>·</span>
                    <span>{isDe ? 'Losgröße' : 'Batch size'}: <strong className="text-neutral-900">{data.quantity} {isDe ? 'Stk.' : 'pcs'}</strong></span>
                  </>
                )}
                {data.isoFit && (
                  <>
                    <span>·</span>
                    <span>{isDe ? 'Passung' : 'ISO Fit'}: <strong className="text-neutral-900 font-mono">{data.isoFit}</strong></span>
                  </>
                )}
              </p>
            </div>
            <div className="text-right shrink-0 flex items-center gap-3">
              {data.clamping.image && (
                <img
                  src={resolveImgUrl(data.clamping.image, data.clamping.system)}
                  alt={data.clamping.system}
                  className="w-16 h-14 object-contain rounded-lg border border-neutral-200 bg-white p-1 hidden sm:block"
                  onError={(e) => { (e.currentTarget as HTMLImageElement).style.display = 'none'; }}
                />
              )}
              <div>
                <div className="text-[10px] font-mono uppercase text-neutral-400">
                  {isDe ? 'Datum' : 'Date'}: {new Date().toLocaleDateString(isDe ? 'de-DE' : 'en-US')}
                </div>
                <div className="text-[10px] font-mono text-emerald-700 font-bold flex items-center gap-1 justify-end mt-1">
                  <ShieldCheck size={13} /> HAINBUCH STANDARD
                </div>
              </div>
            </div>
          </div>

          {/* Clamping Setup & Technical Parameters */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="border border-neutral-300 rounded-xl p-4 bg-neutral-50/60">
              <h3 className="font-bold uppercase text-[11px] text-neutral-800 flex items-center gap-1.5 mb-3 pb-1.5 border-b border-neutral-200">
                <Layers size={13} className="text-red-600" />
                {isDe ? 'HAINBUCH Spannsystem & Baukasten' : 'HAINBUCH Workholding & Modular System'}
              </h3>
              <div className="space-y-2.5 text-[11px]">
                <div>
                  <span className="text-neutral-500 block text-[10px]">{isDe ? 'Basis-Spannmittel:' : 'Base Clamping Device:'}</span>
                  <strong className="text-neutral-950 text-xs">
                    {data.clamping.system || '—'}{data.clamping.size ? ` (${data.clamping.size})` : ''}
                  </strong>
                </div>
                <div>
                  <span className="text-neutral-500 block text-[10px]">{isDe ? 'Spannelement / Adaption:' : 'Clamping Element / Adaptation:'}</span>
                  <strong className="text-neutral-900">{data.clamping.colletOrJaw || '—'}</strong>
                </div>
                {data.clamping.spindle && (
                  <div>
                    <span className="text-neutral-500 block text-[10px]">{isDe ? 'Maschinenschnittstelle:' : 'Machine Interface:'}</span>
                    <strong className="text-neutral-800">{data.clamping.spindle}</strong>
                  </div>
                )}
                <div>
                  <span className="text-neutral-500 block text-[10px]">{isDe ? 'Aufspann-Konzept:' : 'Setup Strategy:'}</span>
                  <strong className="text-neutral-800">{data.setupMode || 'OP 10 (1-Setup Target)'}</strong>
                </div>
              </div>
            </div>

            <div className="border border-neutral-300 rounded-xl p-4 bg-neutral-50/60">
              <h3 className="font-bold uppercase text-[11px] text-neutral-800 flex items-center gap-1.5 mb-3 pb-1.5 border-b border-neutral-200">
                <Gauge size={13} className="text-red-600" />
                {isDe ? 'Spannparameter & Genauigkeit' : 'Clamping Parameters & Accuracy'}
              </h3>
              <div className="grid grid-cols-2 gap-3 text-[11px]">
                <div>
                  <span className="text-neutral-500 block text-[10px]">{isDe ? 'Spannkraft F_sp:' : 'Clamping Force F_sp:'}</span>
                  <strong className="text-neutral-900 font-mono">{data.clamping.forceKn || '—'}</strong>
                </div>
                <div>
                  <span className="text-neutral-500 block text-[10px]">{isDe ? 'Rundlauf / Genauigkeit:' : 'Runout / Accuracy:'}</span>
                  <strong className="text-neutral-900 font-mono">{data.clamping.runout || '—'}</strong>
                </div>
                <div>
                  <span className="text-neutral-500 block text-[10px]">{isDe ? 'Betriebsdruck:' : 'Operating Pressure:'}</span>
                  <strong className="text-neutral-900 font-mono">{data.clamping.pressureBar || '—'}</strong>
                </div>
                <div>
                  <span className="text-neutral-500 block text-[10px]">{isDe ? 'Max. Drehzahl:' : 'Max. Speed:'}</span>
                  <strong className="text-neutral-900 font-mono">{data.clamping.maxRpm || '—'}</strong>
                </div>
              </div>
            </div>
          </div>

          {/* HAINBUCH Bill of Materials (BOM) */}
          <div>
            <h3 className="font-bold uppercase text-[11px] text-neutral-900 mb-2 flex items-center gap-1.5">
              {isDe ? 'HAINBUCH Stückliste & Artikelnummern (BOM)' : 'HAINBUCH Bill of Materials & Part Numbers (BOM)'}
            </h3>
            {data.bom.length > 0 ? (
              <div className="overflow-x-auto rounded-xl border border-neutral-300 scroll-thin shadow-2xs">
                <table className="w-full min-w-[520px] text-left text-[11px]">
                  <thead className="bg-neutral-100 text-neutral-700 font-semibold text-[10px] uppercase border-b border-neutral-300">
                    <tr>
                      <th className="py-2 px-3 w-10">Pos</th>
                      <th className="py-2 px-3 w-28">{isDe ? 'Artikel-Nr.' : 'Part No.'}</th>
                      <th className="py-2 px-3">{isDe ? 'Bezeichnung' : 'Description'}</th>
                      <th className="py-2 px-3">{isDe ? 'Kategorie' : 'Category'}</th>
                      <th className="py-2 px-3 text-right w-12">{isDe ? 'Menge' : 'Qty'}</th>
                      <th className="py-2 px-3 text-right w-16 print:hidden">Shop</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-200">
                    {data.bom.map((b, i) => (
                      <tr key={i} className={i % 2 === 1 ? 'bg-neutral-50/50' : 'bg-white'}>
                        <td className="py-2 px-3 text-neutral-500 font-mono">{b.pos}</td>
                        <td className="py-2 px-3 font-mono font-bold text-red-700">{b.matNr || (isDe ? 'Auf Anfrage' : 'On request')}</td>
                        <td className="py-2 px-3 text-neutral-900 font-medium">{b.name}</td>
                        <td className="py-2 px-3 text-neutral-600">{b.category}</td>
                        <td className="py-2 px-3 text-right font-bold">{b.qty}x</td>
                        <td className="py-2 px-3 text-right print:hidden">
                          <a
                            href={safeHainbuchShopUrl(b.shopUrl, b.matNr || b.name)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-0.5 text-[10px] font-semibold text-red-600 hover:text-red-800 hover:underline"
                          >
                            <span>Shop</span>
                            <ExternalLink size={10} />
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <p className="text-xs text-neutral-500 border border-dashed border-neutral-300 rounded-xl p-3 bg-neutral-50/50">
                {noBom}
              </p>
            )}
          </div>

          {/* Signoff Footer */}
          <div className="border-t border-neutral-300 pt-4 grid grid-cols-3 gap-6 text-[10px] text-neutral-500">
            <div>
              <span className="block mb-4">{isDe ? 'Erstellt / AV:' : 'Prepared by:'}</span>
              <div className="border-b border-neutral-400 w-full"></div>
            </div>
            <div>
              <span className="block mb-4">{isDe ? 'Geprüft / Produktion:' : 'Approved by:'}</span>
              <div className="border-b border-neutral-400 w-full"></div>
            </div>
            <div className="text-right self-end">
              <span className="font-mono text-[9px] text-neutral-400">
                shop.hainbuch.com · +49 7144 907-0
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
