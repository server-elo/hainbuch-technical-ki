import React, { useRef, useEffect } from 'react';
import {
  Send, FileText, Image as ImageIcon, Paperclip, X,
  Square, ListPlus, ShieldCheck, LogIn, ArrowDown
} from 'lucide-react';
import { T, type UiLang } from '../../i18n';

export interface ChatInputBarProps {
  t: (typeof T)[keyof typeof T];
  uiLang: UiLang;
  isAuth: boolean;
  isLoading: boolean;
  atBottom: boolean;
  onScrollToBottom: () => void;
  queuedMessages: { text: string; file: File | null }[];
  onRemoveQueuedMessage: (idx: number) => void;
  attachedFile: File | null;
  onRemoveAttachedFile: () => void;
  inputValue: string;
  onInputChange: (val: string) => void;
  onSubmit: (e: React.FormEvent) => void;
  onStopGeneration: () => void;
  onAttachClick: () => void;
  onPasteFile?: (file: File) => void;
  onOpenAuth: () => void;
  dragging: boolean;
  setDragging: (d: boolean) => void;
}

export function ChatInputBar({
  t,
  isAuth,
  isLoading,
  atBottom,
  onScrollToBottom,
  queuedMessages,
  onRemoveQueuedMessage,
  attachedFile,
  onRemoveAttachedFile,
  inputValue,
  onInputChange,
  onSubmit,
  onStopGeneration,
  onAttachClick,
  onPasteFile,
  onOpenAuth,
  dragging,
  setDragging,
}: ChatInputBarProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null);

  // Auto-grow textarea up to CSS max-height
  useEffect(() => {
    const el = inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [inputValue]);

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

      {attachedFile && (
        <div className="measure mb-2 flex">
          <div className="flex items-center gap-2 px-3 py-1.5 bg-neutral-50 border border-neutral-200 rounded-lg text-xs text-neutral-600 w-fit max-w-full shadow-xs">
            {/\.pdf$/i.test(attachedFile.name) || attachedFile.type === 'application/pdf' || /\.dxf$/i.test(attachedFile.name) ? (
              <FileText size={14} className="text-red-600 shrink-0" />
            ) : (
              <ImageIcon size={14} className="text-red-600 shrink-0" />
            )}
            <span className="truncate font-medium text-neutral-800">{attachedFile.name}</span>
            <span className="text-[10px] text-neutral-400 font-mono">
              ({(attachedFile.size / 1024).toFixed(0)} KB)
            </span>
            <button
              type="button"
              onClick={onRemoveAttachedFile}
              className="text-neutral-400 hover:text-red-600 transition-colors shrink-0 cursor-pointer p-0.5"
              title={t.remove}
            >
              <X size={13} />
            </button>
          </div>
        </div>
      )}

      {!isAuth && (
        <div
          onClick={onOpenAuth}
          className="measure no-print mb-2 px-3.5 py-1.5 bg-neutral-50 hover:bg-neutral-100 border border-neutral-200 rounded-xl flex items-center justify-between gap-3 cursor-pointer transition-all group"
        >
          <span className="text-[11px] text-neutral-500 truncate">
            {t.loginTip}
          </span>
          <span className="text-[11px] font-semibold text-red-600 group-hover:underline shrink-0 flex items-center gap-1">
            <LogIn size={11} /> {t.login}
          </span>
        </div>
      )}

      <form
        onSubmit={onSubmit}
        onDragOver={(e) => {
          e.preventDefault();
          if (!dragging) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        className={`composer measure no-print relative flex items-end gap-1 px-2 py-1.5 ${dragging ? 'dragging' : ''}`}
      >
        <button
          type="button"
          onClick={onAttachClick}
          title={t.uploadCta}
          aria-label={t.uploadCta}
          className={`flex items-center justify-center w-9 h-9 rounded-full transition-colors shrink-0 mb-0.5 cursor-pointer ${
            attachedFile ? 'text-red-600 bg-red-50' : 'text-neutral-400 hover:text-red-600 hover:bg-neutral-100'
          }`}
        >
          <Paperclip size={16} />
        </button>
        <textarea
          ref={inputRef}
          rows={1}
          value={inputValue}
          onChange={(e) => onInputChange(e.target.value)}
          onPaste={handlePaste}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              void onSubmit(e);
            }
          }}
          placeholder={
            dragging
              ? t.dropHint
              : isLoading
                ? t.queuePlaceholder
                : t.inputPlaceholder
          }
          className="composer-input flex-1 bg-transparent text-sm placeholder:text-neutral-400 focus:outline-none px-2 py-2 mobile-input overflow-y-auto scroll-thin"
        />
        {isLoading && (
          <button
            type="button"
            onClick={onStopGeneration}
            title={t.stopGen}
            aria-label={t.stopGen}
            className="flex items-center justify-center w-9 h-9 rounded-full bg-neutral-100 text-neutral-600 hover:bg-red-50 hover:text-red-600 transition-colors shrink-0 mb-0.5 cursor-pointer"
          >
            <Square size={13} className="fill-current" />
          </button>
        )}
        <button
          type="submit"
          disabled={!inputValue.trim() && !attachedFile}
          aria-label={isLoading ? t.enqueue : t.send}
          title={isLoading ? t.enqueue : t.send}
          className="send-btn flex items-center justify-center w-9 h-9 rounded-full bg-red-600 text-white hover:bg-red-700 disabled:opacity-30 transition-colors shrink-0 mb-0.5 cursor-pointer"
        >
          {isLoading ? <ListPlus size={16} /> : <Send size={16} className="ml-0.5" />}
        </button>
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
