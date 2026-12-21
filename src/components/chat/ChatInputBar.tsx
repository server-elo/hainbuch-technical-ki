import React, { useRef, useEffect, useState } from 'react';
import {
  Send,
  Mic,
  FileText,
  Image as ImageIcon,
  Paperclip,
  X,
  Square,
  ListPlus,
  ShieldCheck,
  ArrowDown,
  ZoomIn,
  Lock,
  LogIn,
} from 'lucide-react';
import { T, type UiLang } from '../../i18n';
import { SantaHatIcon } from '../ChristmasSnow';

export interface ChatInputBarProps {
  t: (typeof T)[keyof typeof T];
  uiLang: UiLang;
  isLoggedIn?: boolean;
  uploadsDisabled?: boolean;
  onRequireLogin?: () => void;
  isLoading: boolean;
  atBottom: boolean;
  onScrollToBottom: () => void;
  queuedMessages: { text: string; file: File | null }[];
  onRemoveQueuedMessage: (idx: number) => void;
  attachedFile: File | null;
  onRemoveAttachedFile: () => void;
  onPreviewAttached?: (url: string, name: string) => void;
  inputValue: string;
  onInputChange: (val: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onStopGeneration: () => void;
  onAttachClick: () => void;
  onOpenVoice?: () => void;
  onPasteFile?: (file: File) => void;
  dragging: boolean;
  setDragging: (d: boolean) => void;
  christmasMode?: boolean;
}

export function ChatInputBar({
  t,
  uiLang,
  isLoggedIn = true,
  uploadsDisabled = false,
  onRequireLogin,
  isLoading,
  atBottom,
  onScrollToBottom,
  queuedMessages,
  onRemoveQueuedMessage,
  attachedFile,
  onRemoveAttachedFile,
  onPreviewAttached,
  inputValue,
  onInputChange,
  onSubmit,
  onStopGeneration,
  onAttachClick,
  onOpenVoice,
  onPasteFile,
  dragging,
  setDragging,
  christmasMode = true,
}: ChatInputBarProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [thumbUrl, setThumbUrl] = useState<string | null>(null);
  const [snowBurstId, setSnowBurstId] = useState(0);

  const handleFormSubmit = (e: React.FormEvent) => {
    if (christmasMode && (inputValue.trim() || (!uploadsDisabled && attachedFile))) {
      setSnowBurstId((n) => n + 1);
    }
    onSubmit(e);
  };

  // Auto-grow textarea up to CSS max-height
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [inputValue]);

  // Create and revoke thumbnail preview URL for attached image files
  useEffect(() => {
    if (!attachedFile || !attachedFile.type.startsWith('image/')) {
      setThumbUrl(null);
      return;
    }
    const url = URL.createObjectURL(attachedFile);
    setThumbUrl(url);
    return () => {
      try {
        URL.revokeObjectURL(url);
      } catch {
        /* ignore */
      }
    };
  }, [attachedFile]);

  const handlePreviewThumb = () => {
    if (!attachedFile || !onPreviewAttached) return;
    const freshUrl = URL.createObjectURL(attachedFile);
    onPreviewAttached(freshUrl, attachedFile.name);
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!onPasteFile) return;
    const items = e.clipboardData?.items;
    if (!items) return;
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      if (it.kind === 'file') {
        const f = it.getAsFile();
        if (f) {
          e.preventDefault();
          onPasteFile(f);
          return;
        }
      }
    }
  };

  if (!isLoggedIn) {
    const isDe = uiLang === 'de';
    return (
      <div className="composer-wrap relative px-3 sm:px-6 pt-3 sm:pt-3.5 bg-white border-t border-neutral-200 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:pb-4">
        <div className="measure">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 rounded-2xl border border-neutral-200 bg-neutral-50/90 px-4 py-3 shadow-xs">
            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-red-50 border border-red-200/80 text-red-600 flex items-center justify-center shrink-0">
                <Lock size={18} />
              </div>
              <div className="min-w-0">
                <div className="text-xs sm:text-sm font-bold text-neutral-900">
                  {isDe ? 'Anmeldung erforderlich' : 'Sign in required'}
                </div>
                <p className="text-xs text-neutral-500 leading-snug mt-0.5">
                  {uploadsDisabled
                    ? (isDe
                        ? 'Chat und Live-Sprachmodus sind nur für angemeldete Nutzer freigeschaltet.'
                        : 'Chat and live voice mode are available to signed-in users only.')
                    : (isDe
                        ? 'Chat, Zeichnungsanalyse und Live-Sprachmodus sind nur für angemeldete Nutzer freigeschaltet.'
                        : 'Chat, drawing analysis, and live voice mode are available to signed-in users only.')}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={onRequireLogin}
              className="w-full sm:w-auto shrink-0 inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold shadow-xs transition-colors cursor-pointer"
            >
              <LogIn size={14} />
              <span>{isDe ? 'Anmelden / Registrieren' : 'Sign in / Register'}</span>
            </button>
          </div>
        </div>
      </div>
    );
  }

  const uploadLockedTitle = uiLang === 'de'
    ? 'Hochladen von Bildern & PDFs derzeit gesperrt'
    : 'Image & PDF uploads currently disabled';

  return (
    <div className="composer-wrap relative px-3 sm:px-6 pt-3 sm:pt-4 bg-white border-t border-neutral-200 pb-[max(0.65rem,env(safe-area-inset-bottom))] sm:pb-4">
      {!atBottom && (
        <button
          type="button"
          onClick={onScrollToBottom}
          className="animate-fade-in no-print absolute -top-11 left-1/2 -translate-x-1/2 w-9 h-9 rounded-full bg-white border border-neutral-200 shadow-md flex items-center justify-center text-neutral-500 hover:text-red-600 hover:border-red-300 transition-colors cursor-pointer"
          aria-label={t.scrollDown || '↓'}
        >
          <ArrowDown size={16} />
        </button>
      )}

      {queuedMessages.length > 0 && (
        <div className="measure mb-2 flex flex-col gap-1">
          {queuedMessages.map((qm, idx) => (
            <div
              key={idx}
              className="flex items-center justify-between px-3 py-1.5 bg-neutral-100 border border-neutral-200 rounded-lg text-xs text-neutral-600 shadow-sm"
            >
              <div className="flex items-center gap-2 truncate">
                <span className="font-semibold text-red-600 shrink-0">#{idx + 1} {t.queuedLabel}:</span>
                <span className="truncate text-neutral-800">{qm.text || qm.file?.name || t.drawingDoc}</span>
              </div>
              <button
                type="button"
                onClick={() => onRemoveQueuedMessage(idx)}
                className="text-neutral-400 hover:text-red-600 transition-colors ml-2 shrink-0 p-0.5 rounded cursor-pointer"
                title={t.remove}
              >
                <X size={13} />
              </button>
            </div>
          ))}
        </div>
      )}

      {!uploadsDisabled && attachedFile && (
        <div className="measure mb-2 flex">
          <div className="flex items-center gap-2.5 p-1.5 pr-2.5 bg-neutral-50 border border-neutral-200 rounded-xl text-xs text-neutral-600 w-fit max-w-full shadow-2xs">
            {thumbUrl ? (
              <button
                type="button"
                onClick={handlePreviewThumb}
                title={attachedFile.name}
                className="relative group w-10 h-10 rounded-lg overflow-hidden border border-neutral-200 bg-white shrink-0 cursor-pointer"
              >
                <img src={thumbUrl} alt={attachedFile.name} className="w-full h-full object-cover" />
                <span className="absolute inset-0 bg-black/35 opacity-0 group-hover:opacity-100 transition-opacity flex items-center justify-center text-white">
                  <ZoomIn size={13} />
                </span>
              </button>
            ) : (
              <div className="w-9 h-9 rounded-lg bg-red-50 border border-red-100 flex items-center justify-center shrink-0">
                {/\.pdf$/i.test(attachedFile.name) || attachedFile.type === 'application/pdf' || /\.dxf$/i.test(attachedFile.name) ? (
                  <FileText size={16} className="text-red-600" />
                ) : (
                  <ImageIcon size={16} className="text-red-600" />
                )}
              </div>
            )}
            <div className="min-w-0 flex flex-col">
              <span className="truncate font-semibold text-neutral-800 max-w-[200px] sm:max-w-[320px]">
                {attachedFile.name}
              </span>
              <span className="text-[10px] text-neutral-400 font-mono">
                {(attachedFile.size / 1024).toFixed(0)} KB
              </span>
            </div>
            <button
              type="button"
              onClick={onRemoveAttachedFile}
              className="text-neutral-400 hover:text-red-600 transition-colors shrink-0 cursor-pointer p-1 rounded-lg hover:bg-neutral-200/60"
              title={t.remove}
              aria-label={t.remove}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      <form
        onSubmit={handleFormSubmit}
        onDragOver={(e) => {
          e.preventDefault();
          if (!uploadsDisabled && !dragging) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        className={`composer measure no-print relative flex items-end gap-1.5 px-2.5 py-2 ${christmasMode ? 'xmas-composer-snow' : ''} ${!uploadsDisabled && dragging ? 'dragging' : ''}`}
      >
        {christmasMode && (
          <svg
            viewBox="0 0 600 18"
            preserveAspectRatio="none"
            aria-hidden="true"
            className="pointer-events-none absolute -top-2.5 left-4 right-4 w-[calc(100%-2rem)] h-3.5 drop-shadow-[0_1px_1px_rgba(148,163,184,0.35)]"
          >
            <path
              d="M0 14 Q28 2 62 10 T132 9 T210 11 T295 7 T385 11 T468 8 T542 10 Q575 4 600 14 L600 18 L0 18 Z"
              fill="#FFFFFF"
            />
            <path
              d="M0 14 Q28 2 62 10 T132 9 T210 11 T295 7 T385 11 T468 8 T542 10 Q575 4 600 14"
              fill="none"
              stroke="#DBEAFE"
              strokeWidth="1.6"
            />
          </svg>
        )}
        <button
          type="button"
          onClick={onAttachClick}
          aria-disabled={uploadsDisabled}
          title={uploadsDisabled ? uploadLockedTitle : t.uploadCta}
          aria-label={uploadsDisabled ? uploadLockedTitle : t.uploadCta}
          className={`relative flex items-center justify-center w-9 h-9 rounded-full transition-colors shrink-0 mb-0.5 ${
            uploadsDisabled
              ? 'text-neutral-300 bg-neutral-100/70 cursor-not-allowed'
              : attachedFile
                ? 'text-red-600 bg-red-50 cursor-pointer'
                : 'text-neutral-400 hover:text-red-600 hover:bg-neutral-100 cursor-pointer'
          }`}
        >
          <Paperclip size={16} />
          {uploadsDisabled && (
            <Lock size={9} strokeWidth={2.5} className="absolute bottom-1.5 right-1.5 text-neutral-500" />
          )}
        </button>
        <textarea
          ref={inputRef}
          rows={1}
          value={inputValue}
          onChange={(e) => onInputChange(e.target.value)}
          onPaste={handlePaste}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing && e.keyCode !== 229) {
              e.preventDefault();
              void handleFormSubmit(e);
            }
          }}
          placeholder={
            !uploadsDisabled && dragging
              ? t.dropHint
              : isLoading
                ? t.queuePlaceholder
                : t.inputPlaceholder
          }
          className="composer-input flex-1 bg-transparent text-[13.5px] sm:text-sm leading-snug placeholder:text-neutral-400 focus:outline-none px-1.5 sm:px-2 py-2 mobile-input overflow-y-auto scroll-thin"
        />
        {isLoading && (
          <button
            type="button"
            onClick={onStopGeneration}
            title={t.stopGen}
            aria-label={t.stopGen}
            className="flex items-center justify-center w-10 h-10 sm:w-9 sm:h-9 rounded-full bg-neutral-100 border border-neutral-200/90 text-neutral-700 hover:bg-red-50 hover:text-red-600 transition-colors shrink-0 mb-0.5 cursor-pointer"
          >
            <Square size={14} className="fill-current" />
          </button>
        )}
        {onOpenVoice && (
          <button
            type="button"
            onClick={onOpenVoice}
            title={uiLang === 'de' ? 'Mit Fred sprechen (Live-Sprachmodus)' : 'Talk to Fred (Live Voice Mode)'}
            aria-label={uiLang === 'de' ? 'Mit Fred sprechen' : 'Talk to Fred'}
            className="flex items-center justify-center w-10 h-10 sm:w-9 sm:h-9 rounded-full bg-neutral-100 border border-neutral-200/90 text-neutral-800 hover:bg-red-50 hover:border-red-200 hover:text-red-600 active:scale-95 transition-all shrink-0 mb-0.5 cursor-pointer shadow-2xs"
          >
            <Mic size={17} />
          </button>
        )}
        <div className="relative shrink-0 mb-0.5">
          {christmasMode && (
            <SantaHatIcon className="w-6 h-4 absolute -top-2.5 right-0 rotate-6 pointer-events-none z-10 drop-shadow-xs" />
          )}
          {christmasMode && snowBurstId > 0 && (
            <span key={snowBurstId} aria-hidden="true" className="pointer-events-none absolute inset-0 flex items-center justify-center">
              {[
                { tx: '-18px', ty: '-26px' },
                { tx: '-8px', ty: '-32px' },
                { tx: '6px', ty: '-30px' },
                { tx: '20px', ty: '-22px' },
                { tx: '-22px', ty: '-12px' },
                { tx: '18px', ty: '-10px' },
              ].map((p, idx) => (
                <span
                  key={idx}
                  className="xmas-burst-dot"
                  style={{ '--tx': p.tx, '--ty': p.ty } as React.CSSProperties}
                />
              ))}
            </span>
          )}
          <button
            type="submit"
            disabled={!inputValue.trim() && (uploadsDisabled || !attachedFile)}
            aria-label={isLoading ? t.enqueue : t.send}
            title={isLoading ? t.enqueue : t.send}
            className={`send-btn relative flex items-center justify-center w-10 h-10 sm:w-9 sm:h-9 rounded-full bg-red-600 text-white hover:bg-red-700 active:scale-95 disabled:opacity-45 transition-all cursor-pointer shadow-sm ${christmasMode ? 'xmas-send-btn' : ''}`}
          >
            {isLoading ? <ListPlus size={17} /> : <Send size={17} className="ml-0.5" />}
          </button>
        </div>
      </form>

      {/* Trust + legal footer (accessible on both mobile & desktop for DE Impressum/Datenschutz compliance) */}
      <div className="measure no-print mt-1.5 flex flex-wrap items-center justify-between gap-x-3 gap-y-0.5 text-[10px] text-neutral-400">
        <span className="hidden sm:inline-flex items-center gap-1">
          <ShieldCheck size={10} className="shrink-0" />
          {t.trustLine}
        </span>
        <span className="hidden md:inline text-neutral-400/80">
          {t.enterHint}
        </span>
        <span className="flex items-center gap-3 mx-auto sm:mx-0">
          <a href="https://shop.hainbuch.com" target="_blank" rel="noopener noreferrer" className="hover:text-red-600 transition-colors">
            Shop
          </a>
          <a href="https://www.hainbuch.com/en/legal-notice/site-notice/" target="_blank" rel="noopener noreferrer" className="hover:text-red-600 transition-colors">
            {t.imprint}
          </a>
          <a href="https://shop.hainbuch.com/privacy" target="_blank" rel="noopener noreferrer" className="hover:text-red-600 transition-colors">
            {t.privacy}
          </a>
        </span>
      </div>
    </div>
  );
}

export default ChatInputBar;
