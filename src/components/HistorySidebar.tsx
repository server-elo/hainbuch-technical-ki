import React, { useState, useEffect } from 'react';
import { X, Search, Pencil, Trash2, MessageSquarePlus, Loader2, History, ChevronDown } from 'lucide-react';
import { T, type UiLang } from '../i18n';
import type { HistoryItem } from '../lib/historyApi';

type Strings = (typeof T)[keyof typeof T];

export default function HistorySidebar({
  open,
  t,
  uiLang = 'de',
  items,
  loading,
  loadingMore = false,
  hasMore = false,
  query = '',
  activeId,
  onClose,
  onQueryChange,
  onLoadMore,
  onOpen,
  onRename,
  onDelete,
  onNew,
}: {
  open: boolean;
  t: Strings;
  uiLang?: UiLang;
  items: HistoryItem[];
  loading: boolean;
  loadingMore?: boolean;
  hasMore?: boolean;
  query?: string;
  activeId: string | null;
  onClose: () => void;
  onQueryChange?: (q: string) => void;
  onLoadMore?: () => void;
  onOpen: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onDelete: (id: string) => void;
  onNew: () => void;
}) {
  const [localQ, setLocalQ] = useState('');
  const [editing, setEditing] = useState<string | null>(null);
  const [editVal, setEditVal] = useState('');
  const [confirmDel, setConfirmDel] = useState<string | null>(null);

  const isServerSearch = typeof onQueryChange === 'function';
  const q = isServerSearch ? query : localQ;
  const setQ = (val: string) => {
    if (isServerSearch) onQueryChange(val);
    else setLocalQ(val);
  };

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  const isDe = uiLang === 'de';
  const list = isServerSearch
    ? items
    : items.filter((x) => !q || x.title.toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="fixed inset-0 z-40" role="dialog" aria-modal="true" aria-label={t.history}>
      <div className="absolute inset-0 bg-black/40" onClick={onClose} />
      <aside className="absolute left-0 top-0 bottom-0 w-[300px] max-w-[85vw] bg-white border-r border-neutral-200 shadow-2xl flex flex-col pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)]">
        <div className="flex items-center justify-between px-4 py-3 border-b border-neutral-200">
          <h2 className="text-sm font-bold flex items-center gap-2">
            <History size={15} className="text-red-600" /> {t.history}
          </h2>
          <div className="flex items-center gap-1">
            <button onClick={onNew} title={t.newChat} aria-label={t.newChat}
              className="p-2 text-neutral-500 hover:text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer">
              <MessageSquarePlus size={16} />
            </button>
            <button onClick={onClose} aria-label={t.cancel}
              className="p-2 text-neutral-500 hover:text-neutral-800 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer">
              <X size={16} />
            </button>
          </div>
        </div>

        <div className="px-3 pt-3">
          <div className="relative">
            <Search size={13} className="absolute left-3 top-1/2 -translate-y-1/2 text-neutral-400" />
            <input
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder={isDe ? 'Volltext: Werkstoff, Mat.-Nr., Titel …' : 'Search chats, materials, part no. …'}
              className="w-full rounded-xl border border-neutral-300 pl-8 pr-7 py-2 text-xs outline-none focus:border-red-500"
            />
            {q && (
              <button
                type="button"
                onClick={() => setQ('')}
                aria-label={t.remove}
                className="absolute right-2 top-1/2 -translate-y-1/2 p-0.5 text-neutral-400 hover:text-neutral-700 cursor-pointer"
              >
                <X size={12} />
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 overflow-y-auto scroll-thin p-3 space-y-1">
          {loading && (
            <p className="flex items-center gap-2 text-xs text-neutral-400 px-2 py-4">
              <Loader2 size={13} className="animate-spin" /> …
            </p>
          )}
          {!loading && list.length === 0 && (
            <p className="text-xs text-neutral-400 px-2 py-4 leading-relaxed">
              {q.trim()
                ? (isDe ? `Keine Treffer für „${q.trim()}“` : `No matches for "${q.trim()}"`)
                : t.historyEmpty}
            </p>
          )}
          {list.map((x) => (
            <div
              key={x.id}
              className={`group rounded-xl border px-3 py-2 transition-colors ${
                activeId === x.id ? 'border-red-300 bg-red-50/60' : 'border-transparent hover:bg-neutral-50'
              }`}
            >
              {editing === x.id ? (
                <form
                  onSubmit={(e) => { e.preventDefault(); onRename(x.id, editVal.trim() || x.title); setEditing(null); }}
                  className="flex items-center gap-1"
                >
                  <input
                    value={editVal} onChange={(e) => setEditVal(e.target.value)} autoFocus maxLength={120}
                    className="flex-1 min-w-0 rounded-lg border border-red-300 px-2 py-1 text-xs outline-none"
                  />
                  <button type="submit" className="px-2 py-1 text-xs font-semibold text-red-600 cursor-pointer">{t.save}</button>
                </form>
              ) : confirmDel === x.id ? (
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs text-neutral-600 truncate">{t.deleteSure}</span>
                  <span className="flex gap-1 shrink-0">
                    <button onClick={() => { onDelete(x.id); setConfirmDel(null); }}
                      className="px-2 py-1 text-xs font-semibold text-white bg-red-600 rounded-lg cursor-pointer">{t.delete}</button>
                    <button onClick={() => setConfirmDel(null)}
                      className="px-2 py-1 text-xs text-neutral-500 cursor-pointer">{t.cancel}</button>
                  </span>
                </div>
              ) : (
                <div className="flex items-center gap-1">
                  <button onClick={() => onOpen(x.id)} className="flex-1 min-w-0 text-left cursor-pointer">
                    <span className="block text-xs font-medium text-neutral-800 truncate">{x.title}</span>
                    <span className="block text-[10px] text-neutral-400">
                      {new Date(x.updated_at.replace(' ', 'T') + 'Z').toLocaleDateString()} · {Math.max(1, Math.round(x.message_count / 2))}
                    </span>
                  </button>
                  <button
                    onClick={() => { setEditing(x.id); setEditVal(x.title); }} title={t.rename}
                    aria-label={t.rename}
                    className="p-1.5 text-neutral-400 hover:text-neutral-700 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100 transition-all cursor-pointer">
                    <Pencil size={12} />
                  </button>
                  <button
                    onClick={() => setConfirmDel(x.id)} title={t.delete}
                    aria-label={t.delete}
                    className="p-1.5 text-neutral-400 hover:text-red-600 opacity-100 sm:opacity-0 sm:group-hover:opacity-100 sm:focus:opacity-100 transition-all cursor-pointer">
                    <Trash2 size={12} />
                  </button>
                </div>
              )}
            </div>
          ))}

          {!loading && hasMore && onLoadMore && (
            <button
              type="button"
              onClick={onLoadMore}
              disabled={loadingMore}
              className="w-full mt-2 py-2 px-3 rounded-xl border border-neutral-200 hover:border-red-300 hover:bg-red-50/40 text-xs font-semibold text-neutral-600 hover:text-red-700 flex items-center justify-center gap-1.5 transition-colors cursor-pointer disabled:opacity-50"
            >
              {loadingMore ? <Loader2 size={13} className="animate-spin" /> : <ChevronDown size={13} />}
              <span>{isDe ? 'Mehr Beratungen laden' : 'Load more chats'}</span>
            </button>
          )}
        </div>
      </aside>
    </div>
  );
}
