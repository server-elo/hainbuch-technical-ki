import React, { useMemo } from 'react';
import { User, FileText, Image as ImageIcon, Sparkles } from 'lucide-react';
import type { ChatMessage } from '../../types';
import { T, type UiLang } from '../../i18n';
import { parseSetupSheetFromMarkdown } from '../../utils';
import type { SetupSheetData } from '../SetupSheetModal';
import ColletMark from './ColletMark';
import MessageText from './MessageText';
import AnalysisBlock from './AnalysisBlock';
import ErrorBubble from './ErrorBubble';
import { FeedbackButtons, PdfButton, CopyButton, messageToText } from './MessageActions';

export interface ChatMessageItemProps {
  msg: ChatMessage;
  index: number;
  isLastModel?: boolean;
  isLoading?: boolean;
  t: (typeof T)[keyof typeof T];
  uiLang: UiLang;
  conversationId?: string | null;
  onRetryLast: () => void;
  onPreviewDoc: (doc: { url: string; type: 'image' | 'pdf'; name?: string; revoke?: boolean }) => void;
  onOpenSetupSheet: (sheet: SetupSheetData) => void;
  onQuickFollowup?: (prompt: string) => void;
}

export function ChatMessageItem({
  msg,
  index,
  isLastModel,
  isLoading,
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

  // Only show the Setup Sheet button when the message actually contains an engineering plan
  const parsedSheet = useMemo(
    () => (fullText ? parseSetupSheetFromMarkdown(fullText) : null),
    [fullText]
  );

  const showFollowups = Boolean(
    isLastModel && !isLoading && !msg.error && onQuickFollowup && fullText.length > 350 && t.followups?.length
  );

  return (
    <div
      className={`animate-slide-up msg-group flex gap-3 ${msg.role === 'user' ? 'flex-row-reverse' : ''}`}
    >
      <div
        className={`hidden sm:flex w-8 h-8 rounded-full items-center justify-center shrink-0 ${
          msg.role === 'user'
            ? 'bg-neutral-100 text-neutral-700 border border-neutral-200 shadow-sm'
            : 'bg-red-600 text-white shadow-sm'
        }`}
      >
        {msg.role === 'user' ? <User size={15} /> : <ColletMark size={17} />}
      </div>
      <div
        className={`message-bubble ${msg.role === 'user' ? 'user' : 'model'} ${
          msg.analysis ? 'max-w-full sm:max-w-[85%] flex-1' : 'max-w-[92%] sm:max-w-[78%]'
        } rounded-2xl px-3.5 sm:px-4 py-3 ${msg.error ? '!border-red-200 !bg-red-50/60' : ''}`}
      >
        {msg.error ? (
          <ErrorBubble
            kind={msg.error.kind}
            retryAfterSec={msg.error.retryAfterSec}
            onRetry={onRetryLast}
            t={t}
          />
        ) : (
          <>
            {msg.parts.map((part, pIdx) => (
              <div key={pIdx}>
                {(index === 0 && msg.role === 'model' ? true : !!part.text) && (
                  <MessageText
                    text={index === 0 && msg.role === 'model' ? t.welcome : (part.text || '')}
                    onPreviewImage={(url, name) => onPreviewDoc({ url, type: 'image', name })}
                  />
                )}
                {part.inlineData && (
                  part.inlineData.mimeType.startsWith('image/') ? (
                    <div className="mt-2.5 rounded-xl overflow-hidden border border-neutral-200/90 shadow-sm max-w-sm bg-white group">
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
                      className="mt-2.5 p-3 bg-white hover:bg-neutral-50 rounded-xl flex items-center justify-between gap-3 border border-neutral-200/90 hover:border-red-300 shadow-sm max-w-sm cursor-pointer transition-all group"
                    >
                      <div className="flex items-center gap-2.5 min-w-0">
                        <div className="w-8 h-8 rounded-lg bg-red-50 text-red-600 flex items-center justify-center shrink-0 group-hover:scale-105 transition-transform">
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
                    <div className="mt-2.5 p-3 bg-white rounded-xl flex items-center gap-2.5 border border-neutral-200/90 shadow-sm max-w-sm">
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
          </>
        )}
        {msg.analysis && <AnalysisBlock analysis={msg.analysis} t={t} lang={uiLang} />}
        {msg.role === 'model' && index > 0 && !msg.error && (
          <div className="msg-actions no-print mt-2.5 flex flex-wrap justify-end items-center gap-2">
            {parsedSheet && (
              <button
                type="button"
                onClick={() => onOpenSetupSheet(parsedSheet)}
                className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-lg bg-white hover:bg-red-50 text-neutral-800 hover:text-red-700 transition-all border border-neutral-300 hover:border-red-600 shadow-sm group cursor-pointer"
                title={t.setupSheetHint}
              >
                <FileText size={14} className="text-red-600 group-hover:scale-110 transition-transform shrink-0" />
                <span>{t.setupSheetBtn}</span>
              </button>
            )}
            <FeedbackButtons getText={() => messageToText(msg, t)} conversationId={conversationId} />
            {msg.analysis && <PdfButton msg={msg} t={t} />}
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
