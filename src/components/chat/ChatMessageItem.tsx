import React, { useMemo } from 'react';
import { User, FileText, Image as ImageIcon, Sparkles, Cpu, Ruler, Layers } from 'lucide-react';
import type { ChatMessage, ClampingDossier } from '../../types';
import { T, type UiLang } from '../../i18n';
import { resolveSetupSheet } from '../../utils';
import type { SetupSheetData } from '../SetupSheetModal';
import MessageText from './MessageText';
import AnalysisBlock from './AnalysisBlock';
import ErrorBubble from './ErrorBubble';
import FredAvatar from '../FredAvatar';
import { FeedbackButtons, PdfButton, CopyButton, messageToText } from './MessageActions';

export interface ChatMessageItemProps {
  msg: ChatMessage;
  index: number;
  isLastModel?: boolean;
  isLoading?: boolean;
  userTyping?: boolean;
  justFinished?: boolean;
  t: (typeof T)[keyof typeof T];
  uiLang: UiLang;
  conversationId?: string | null;
  onRetryLast: () => void;
  onPreviewDoc: (doc: { url: string; type: 'image' | 'pdf'; name?: string; revoke?: boolean }) => void;
  onOpenSetupSheet: (sheet: SetupSheetData) => void;
  onQuickFollowup?: (prompt: string) => void;
}

/** Auto-extract 1–4 high-signal KPI badges (OP 10, system, material, ISO fit) from backend dossier or Markdown text. */
function extractKpiBadges(
  text: string,
  dossier?: ClampingDossier | null
): { icon: 'op' | 'sys' | 'mat' | 'fit'; label: string }[] {
  if (dossier) {
    const out: { icon: 'op' | 'sys' | 'mat' | 'fit'; label: string }[] = [];
    if (!dossier.setupMode || /OP\s*10/i.test(dossier.setupMode)) {
      out.push({ icon: 'op', label: 'OP 10' });
    }
    if (dossier.clamping?.system && dossier.clamping.system !== '—') {
      const sz = dossier.clamping.size ? ` (${dossier.clamping.size})` : '';
      out.push({ icon: 'sys', label: `${dossier.clamping.system}${sz}` });
    }
    if (dossier.material) out.push({ icon: 'mat', label: dossier.material });
    if (dossier.isoFit) out.push({ icon: 'fit', label: dossier.isoFit });
    if (out.length) return out.slice(0, 4);
  }
  if (!text || text.length < 350) return [];
  const badges: { icon: 'op' | 'sys' | 'mat' | 'fit'; label: string }[] = [];

  if (/\bOP\s*10\b/i.test(text)) badges.push({ icon: 'op', label: 'OP 10' });

  const sysMatch = text.match(/\b(TOPlus\s+(?:premium|IQ|AC|mini|Kombi)|SPANNTOP\s+(?:nova|mini)|MAXXOS\s+T21[12]|Microspanndorn|MANDO\s+(?:Adapt|G211|T21[12]|IQ)|InoFlex\s*(?:VD|VF|VT-S)?|B-teX|B-Top3?|MANOK\s*plus|HYDROK|TOROK|DockLock(?:\s+AC)?|centroteX(?:\s+(?:S4|S|M|AC))?)\b/i);
  if (sysMatch) badges.push({ icon: 'sys', label: sysMatch[1] });

  const matMatch = text.match(/\b(16MnCr5|42CrMo4|1\.4301|1\.4404|1\.4571|3\.7165|Ti6Al4V|C45|S355|AlMgSi1|EN AW-\d{4}|GG25|GGG50|4140|316L|304)\b/i);
  if (matMatch) badges.push({ icon: 'mat', label: matMatch[1] });

  const fitMatch = text.match(/[Øø]\s*(\d{1,3}(?:[.,]\d+)?\s*(?:H[5-9]|h[5-9]|g[5-7]|f[6-8]|k[4-7]|js[5-8])(?:\/[a-zA-Z]+\d)?)/);
  if (fitMatch) badges.push({ icon: 'fit', label: `Ø ${fitMatch[1].trim()}` });

  return badges.slice(0, 4);
}

export function ChatMessageItem({
  msg,
  index,
  isLastModel,
  isLoading,
  userTyping = false,
  justFinished = false,
  t,
  uiLang,
  conversationId,
  onRetryLast,
  onPreviewDoc,
  onOpenSetupSheet,
  onQuickFollowup,
}: ChatMessageItemProps) {
  const fullText = useMemo(
    () => (msg.role === 'model' && index > 0 && !msg.error ? msg.parts.map(p => p.text || '').join('\n') : ''),
    [msg, index]
  );

  const parsedSheet = useMemo(
    () => (fullText ? resolveSetupSheet(fullText, msg.analysis?.clampingDossier) : null),
    [fullText, msg.analysis?.clampingDossier]
  );

  const kpis = useMemo(
    () => extractKpiBadges(fullText, msg.analysis?.clampingDossier),
    [fullText, msg.analysis?.clampingDossier]
  );
  const isDossier = msg.role === 'model' && index > 0 && !msg.error && fullText.length > 350;

  const showFollowups = Boolean(
    isLastModel && !isLoading && !msg.error && onQuickFollowup && fullText.length > 350 && t.followups?.length
  );

  // User messages stay right-aligned compact bubbles
  if (msg.role === 'user') {
    return (
      <div className="animate-slide-up msg-group flex gap-3 flex-row-reverse">
        <div className="hidden sm:flex w-8 h-8 rounded-full items-center justify-center shrink-0 bg-neutral-100 text-neutral-700 border border-neutral-200 shadow-2xs">
          <User size={15} />
        </div>
        <div className="message-bubble user max-w-[90%] sm:max-w-[75%] rounded-2xl px-3.5 sm:px-4 py-3">
          {msg.parts.map((part, pIdx) => (
            <div key={pIdx}>
              {!!part.text && <MessageText text={part.text} />}
              {part.inlineData && (
                part.inlineData.mimeType.startsWith('image/') ? (
                  <div className="mt-2.5 rounded-xl overflow-hidden border border-neutral-200/90 shadow-xs max-w-sm bg-white group">
                    <img
                      src={`data:${part.inlineData.mimeType};base64,${part.inlineData.data}`}
                      alt={t.drawingDoc}
                      className="w-full max-h-64 object-contain bg-neutral-50/60 cursor-pointer group-hover:scale-[1.01] transition-transform duration-200"
                      onClick={() => onPreviewDoc({ url: `data:${part.inlineData!.mimeType};base64,${part.inlineData!.data}`, type: 'image', name: t.drawingDoc })}
                    />
                    <div
                      className="px-3 py-1.5 bg-white border-t border-neutral-100 flex items-center justify-between text-xs text-neutral-600 cursor-pointer"
                      onClick={() => onPreviewDoc({ url: `data:${part.inlineData!.mimeType};base64,${part.inlineData!.data}`, type: 'image', name: t.drawingDoc })}
                    >
                      <span className="flex items-center gap-1.5 font-medium text-neutral-700">
                        <ImageIcon size={14} className="text-red-600 shrink-0" />
                        {t.drawingAttached}
                      </span>
                      <span className="text-[11px] text-neutral-400 group-hover:text-red-600 transition-colors">
                        {t.zoomLabel}
                      </span>
                    </div>
                  </div>
                ) : part.inlineData.mimeType === 'application/pdf' ? (
                  <div
                    onClick={() => {
                      try {
                        const byteCharacters = atob(part.inlineData!.data);
                        const byteNumbers = new Array(byteCharacters.length);
                        for (let i = 0; i < byteCharacters.length; i++) {
                          byteNumbers[i] = byteCharacters.charCodeAt(i);
                        }
                        const byteArray = new Uint8Array(byteNumbers);
                        const blob = new Blob([byteArray], { type: 'application/pdf' });
                        const blobUrl = URL.createObjectURL(blob);
                        onPreviewDoc({ url: blobUrl, type: 'pdf', name: t.pdfDoc, revoke: true });
                      } catch (e) {
                        console.error('Failed to open PDF:', e);
                      }
                    }}
                    className="mt-2.5 p-3 bg-white hover:bg-neutral-50 rounded-xl flex items-center justify-between gap-3 border border-neutral-200/90 hover:border-red-300 shadow-xs max-w-sm cursor-pointer transition-all group"
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-8 h-8 rounded-lg bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                        <FileText size={18} />
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-semibold text-neutral-800 truncate group-hover:text-red-600 transition-colors">
                          {t.pdfAttached}
                        </p>
                        <p className="text-[10px] text-neutral-400 font-mono uppercase">
                          {t.pdfDoc}
                        </p>
                      </div>
                    </div>
                    <span className="px-2.5 py-1 text-[11px] font-semibold text-red-600 group-hover:bg-red-100 bg-red-50 rounded-lg transition-colors shrink-0">
                      {t.previewLabel}
                    </span>
                  </div>
                ) : (
                  <div className="mt-2.5 p-3 bg-white rounded-xl flex items-center gap-2.5 border border-neutral-200/90 shadow-xs max-w-sm">
                    <div className="w-8 h-8 rounded-lg bg-red-50 text-red-600 flex items-center justify-center shrink-0">
                      <FileText size={18} />
                    </div>
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-neutral-800 truncate">{t.drawingAttached}</p>
                      <p className="text-[10px] text-neutral-400 font-mono uppercase">DXF CAD</p>
                    </div>
                  </div>
                )
              )}
            </div>
          ))}
        </div>
      </div>
    );
  }

  const hasPartialError = Boolean(msg.error?.partial && msg.parts.some(p => (p.text || '').trim().length > 0));

  // Model responses: open Engineering Dossier layout for full-width readability
  return (
    <div className="animate-slide-up msg-group flex gap-3 items-start">
      {isLastModel && !isLoading ? (
        <div className="shrink-0 mt-0.5">
          <FredAvatar
            mood={
              msg.error && !hasPartialError
                ? 'thinking'
                : justFinished
                  ? 'happy'
                  : userTyping
                    ? 'typing'
                    : 'idle'
            }
            size={88}
            shape="rounded"
          />
        </div>
      ) : (
        <div className="hidden sm:flex w-14 h-14 rounded-xl overflow-hidden shrink-0 ring-2 ring-red-600/20 shadow-sm mt-0.5 bg-neutral-900">
          <img
            src="/avatar/fred_thumb.webp"
            alt="Fred"
            className="w-full h-full object-cover object-top"
          />
        </div>
      )}
      <div
        className={`flex-1 min-w-0 rounded-2xl transition-all ${
          msg.error && !hasPartialError
            ? 'border border-red-200 bg-red-50/60 px-4 py-3.5 max-w-2xl'
            : hasPartialError
              ? 'bg-white border border-amber-300/90 shadow-xs px-4 sm:px-6 py-4'
              : isDossier
                ? 'bg-white border border-neutral-200/80 border-t-2 border-t-red-600 shadow-xs px-4 sm:px-6 py-4 sm:py-5'
                : 'bg-white border border-neutral-200/80 shadow-2xs px-4 py-3 max-w-2xl'
        }`}
      >
        {msg.error && !hasPartialError ? (
          <ErrorBubble
            kind={msg.error.kind}
            retryAfterSec={msg.error.retryAfterSec}
            requestId={msg.error.requestId}
            uiLang={uiLang}
            onRetry={onRetryLast}
            t={t}
          />
        ) : (
          <>
            {/* Quick-glance KPI bar at top of engineering dossiers */}
            {kpis.length > 0 && (
              <div className="mb-3 pb-2.5 border-b border-neutral-100 flex flex-wrap items-center gap-1.5">
                {kpis.map((k, ki) => (
                  <span
                    key={ki}
                    className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-semibold font-mono ${
                      k.icon === 'op'
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/80'
                        : k.icon === 'sys'
                          ? 'bg-red-50 text-red-700 border border-red-200/70'
                          : 'bg-neutral-100 text-neutral-700 border border-neutral-200/70'
                    }`}
                  >
                    {k.icon === 'op' && <span className="w-1.5 h-1.5 rounded-full bg-emerald-600 shrink-0" />}
                    {k.icon === 'sys' && <Layers size={10} className="shrink-0" />}
                    {k.icon === 'mat' && <Cpu size={10} className="shrink-0 text-neutral-500" />}
                    {k.icon === 'fit' && <Ruler size={10} className="shrink-0 text-sky-600" />}
                    <span>{k.label}</span>
                  </span>
                ))}
              </div>
            )}

            {msg.parts.map((part, pIdx) => (
              <div key={pIdx}>
                {(index === 0 ? true : !!part.text) && (
                  <MessageText
                    text={index === 0 ? t.welcome : (part.text || '')}
                    onPreviewImage={(url, name) => onPreviewDoc({ url, type: 'image', name })}
                  />
                )}
              </div>
            ))}

            {msg.error && hasPartialError && (
              <div className="mt-3.5 pt-3 border-t border-red-200/80 rounded-xl bg-red-50/70 px-3.5 py-3">
                <ErrorBubble
                  kind={msg.error.kind}
                  retryAfterSec={msg.error.retryAfterSec}
                  requestId={msg.error.requestId}
                  partial
                  uiLang={uiLang}
                  onRetry={onRetryLast}
                  t={t}
                />
              </div>
            )}
          </>
        )}

        {msg.analysis && (
          <AnalysisBlock
            analysis={msg.analysis}
            t={t}
            lang={uiLang}
            onOpenSetupSheet={parsedSheet ? () => onOpenSetupSheet(parsedSheet) : undefined}
          />
        )}

        {index > 0 && !msg.error && (
          <div className="msg-actions no-print mt-3.5 pt-2.5 border-t border-neutral-100 flex flex-wrap justify-end items-center gap-2">
            {parsedSheet && !(msg.analysis?.clampingDossier?.bom?.length) && (
              <button
                type="button"
                onClick={() => onOpenSetupSheet(parsedSheet)}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-white hover:bg-red-50 text-neutral-800 hover:text-red-700 transition-all border border-neutral-300 hover:border-red-600 shadow-2xs group cursor-pointer"
                title={t.setupSheetHint}
              >
                <FileText size={14} className="text-red-600 group-hover:scale-110 transition-transform shrink-0" />
                <span>{t.setupSheetBtn}</span>
              </button>
            )}
            <FeedbackButtons getText={() => messageToText(msg, t)} conversationId={conversationId} />
            {(msg.analysis || fullText.length > 250) && <PdfButton msg={msg} t={t} />}
            <CopyButton getText={() => messageToText(msg, t)} labels={{ copy: t.copy, copied: t.copied }} />
          </div>
        )}

        {showFollowups && (
          <div className="no-print mt-3 pt-2.5 border-t border-neutral-100 flex flex-wrap gap-1.5">
            {t.followups.map((fp, fi) => (
              <button
                key={fi}
                type="button"
                onClick={() => onQuickFollowup!(fp)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-full text-[11px] font-medium text-neutral-600 hover:text-red-700 bg-neutral-50 hover:bg-red-50 border border-neutral-200 hover:border-red-300 transition-colors cursor-pointer"
              >
                <Sparkles size={11} className="text-red-500 shrink-0" />
                <span>{fp}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default ChatMessageItem;
