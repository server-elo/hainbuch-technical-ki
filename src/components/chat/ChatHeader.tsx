import React, { useState, useEffect, useRef } from 'react';
import {
  User,
  History,
  Globe,
  LogIn,
  LogOut,
  PenLine,
  Sparkles,
  X,
  Clock,
  BookOpen,
  Zap,
  Trash2,
  LayoutGrid,
  Ruler,
} from 'lucide-react';
import { T, type UiLang } from '../../i18n';
import type { Profile } from '../../lib/profile';
import MachineSelector, { MachineProfile } from '../MachineSelector';
import ColletMark from './ColletMark';

export function StatusDot({
  online,
  onlineLabel,
  limitedLabel,
}: {
  online: boolean | null;
  onlineLabel: string;
  limitedLabel: string;
}) {
  if (online === null) return null;
  return (
    <span
      className="flex items-center gap-1.5 text-[11px] font-medium text-neutral-500 mr-0.5 sm:mr-1"
      title={online ? onlineLabel : limitedLabel}
    >
      <span className={`status-dot ${online ? 'online' : 'limited'}`} />
      <span className="hidden md:inline">{online ? onlineLabel : limitedLabel}</span>
    </span>
  );
}

export interface ChatHeaderProps {
  t: (typeof T)[keyof typeof T];
  uiLang: UiLang;
  profile: Profile;
  llmOnline: boolean | null;
  isEmpty: boolean;
  isLoading: boolean;
  catalogMode: boolean;
  onToggleCatalogMode: () => void;
  selectedMachine: MachineProfile;
  onSelectMachine: (m: MachineProfile) => void;
  machineHint: { preset: MachineProfile; auto: boolean } | null;
  onApplyMachineHint: () => void;
  onUndoMachineHint: () => void;
  onDismissMachineHint: () => void;
  onOpenHistory: () => void;
  onOpenCountry: () => void;
  onOpenAuth: () => void;
  onLogout: () => void;
  onDeleteAccount: () => Promise<boolean>;
  onResetChat: () => void;
  onOpenRoiModal: () => void;
  onOpenCatalog: () => void;
  onOpenFitCalc: () => void;
}

const GHOST_BTN =
  'flex items-center justify-center gap-1.5 text-xs text-neutral-600 hover:text-neutral-950 hover:bg-neutral-100/90 active:bg-neutral-200/70 transition-colors rounded-xl px-2 sm:px-2.5 h-9 cursor-pointer';

export function ChatHeader({
  t,
  uiLang,
  profile,
  llmOnline,
  isEmpty,
  isLoading,
  catalogMode,
  onToggleCatalogMode,
  selectedMachine,
  onSelectMachine,
  machineHint,
  onApplyMachineHint,
  onUndoMachineHint,
  onDismissMachineHint,
  onOpenHistory,
  onOpenCountry,
  onOpenAuth,
  onLogout,
  onDeleteAccount,
  onResetChat,
  onOpenRoiModal,
  onOpenCatalog,
  onOpenFitCalc,
}: ChatHeaderProps) {
  const [showAccount, setShowAccount] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const accountRef = useRef<HTMLDivElement>(null);

  const isDe = uiLang === 'de';

  useEffect(() => {
    if (!showAccount) return;
    const onDown = (e: MouseEvent) => {
      if (accountRef.current && !accountRef.current.contains(e.target as Node)) {
        setShowAccount(false);
        setConfirmLogout(false);
        setConfirmDelete(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setShowAccount(false);
        setConfirmLogout(false);
        setConfirmDelete(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [showAccount]);

  return (
    <>
      <header className="app-header header-compact border-t-2 border-t-red-600 px-2.5 sm:px-6 py-2 sm:py-2.5 flex items-center justify-between z-40 shrink-0 sticky top-0">
        <button
          type="button"
          onClick={() => { if (!isEmpty && !isLoading) onResetChat(); }}
          title={isEmpty ? 'HAINBUCH Technical Advisor' : t.newChat}
          className={`flex items-center gap-2 sm:gap-2.5 min-w-0 text-left ${!isEmpty && !isLoading ? 'cursor-pointer hover:opacity-85 transition-opacity' : 'cursor-default'}`}
        >
          <ColletMark size={22} className="text-red-600 shrink-0" />
          <span className="hainbuch-brand text-lg sm:text-xl font-black tracking-tight text-red-600">HAINBUCH</span>
          <span className="h-4 sm:h-5 w-px bg-neutral-200 shrink-0 hidden xs:inline" />
          <span className="subtitle text-xs sm:text-sm font-medium text-neutral-500 truncate hidden sm:inline">{t.subtitle}</span>
        </button>

        <div className="flex items-center gap-0.5 sm:gap-1 shrink-0">
          <StatusDot online={llmOnline} onlineLabel={t.online} limitedLabel={t.limited} />
          <button
            onClick={onOpenHistory}
            title={t.history}
            aria-label={t.history}
            className={GHOST_BTN}
          >
            <History size={15} className="shrink-0" />
          </button>
          <button
            onClick={onOpenCountry}
            title={`${t.country} / ${t.language}`}
            aria-label={`${t.country} / ${t.language}`}
            className={GHOST_BTN}
          >
            <Globe size={15} className="shrink-0" />
            {profile.country && <span className="font-mono text-[11px] font-bold">{profile.country}</span>}
          </button>
          {profile.email ? (
            <div ref={accountRef} className="relative">
              <button
                onClick={() => { setShowAccount((v) => !v); setConfirmLogout(false); setConfirmDelete(false); }}
                title={profile.email}
                aria-label={profile.email}
                aria-haspopup="menu"
                aria-expanded={showAccount}
                className={GHOST_BTN}
              >
                <User size={15} className="shrink-0" />
                <span className="hidden sm:inline font-semibold max-w-[110px] truncate">{profile.displayName || profile.email}</span>
              </button>
              {showAccount && (
                <div role="menu" className="animate-fade-in absolute right-0 top-full mt-1.5 w-64 rounded-xl bg-white border border-neutral-200 shadow-xl p-1.5 z-50">
                  <p className="px-2.5 py-2 text-xs text-neutral-500 truncate border-b border-neutral-100 mb-1">{profile.email}</p>
                  <button
                    role="menuitem"
                    onClick={() => { setShowAccount(false); setConfirmLogout(false); setConfirmDelete(false); onOpenHistory(); }}
                    className="w-full flex items-center gap-2 px-2.5 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer"
                  >
                    <History size={14} className="text-neutral-400" /> {t.history}
                  </button>
                  {confirmLogout ? (
                    <div className="px-2.5 py-2">
                      <p className="text-xs font-semibold text-neutral-800 mb-2">{t.logoutSure}</p>
                      <div className="flex gap-1.5">
                        <button
                          onClick={() => { setShowAccount(false); setConfirmLogout(false); onLogout(); }}
                          className="flex-1 px-2 py-1.5 bg-red-600 hover:bg-red-700 text-white text-xs font-bold rounded-lg transition-colors cursor-pointer"
                        >
                          {t.logout}
                        </button>
                        <button
                          onClick={() => setConfirmLogout(false)}
                          className="flex-1 px-2 py-1.5 bg-neutral-100 hover:bg-neutral-200 text-neutral-700 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                        >
                          {t.cancel}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      role="menuitem"
                      onClick={() => { setConfirmLogout(true); setConfirmDelete(false); }}
                      className="w-full flex items-center gap-2 px-2.5 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer"
                    >
                      <LogOut size={14} className="text-neutral-400" /> {t.logout}
                    </button>
                  )}

                  <div className="border-t border-neutral-100 mt-1 pt-1">
                    {confirmDelete ? (
                      <div className="px-2.5 py-2 bg-red-50/70 rounded-lg">
                        <p className="text-xs font-semibold text-red-800 mb-2">{t.deleteAccountSure}</p>
                        <div className="flex gap-1.5">
                          <button
                            disabled={deleting}
                            onClick={async () => {
                              setDeleting(true);
                              const ok = await onDeleteAccount();
                              setDeleting(false);
                              if (ok) {
                                setShowAccount(false);
                                setConfirmDelete(false);
                              }
                            }}
                            className="flex-1 px-2 py-1.5 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-xs font-bold rounded-lg transition-colors cursor-pointer"
                          >
                            {t.delete}
                          </button>
                          <button
                            onClick={() => setConfirmDelete(false)}
                            className="flex-1 px-2 py-1.5 bg-white border border-neutral-200 hover:bg-neutral-100 text-neutral-700 text-xs font-semibold rounded-lg transition-colors cursor-pointer"
                          >
                            {t.cancel}
                          </button>
                        </div>
                      </div>
                    ) : (
                      <button
                        role="menuitem"
                        onClick={() => { setConfirmDelete(true); setConfirmLogout(false); }}
                        className="w-full flex items-center gap-2 px-2.5 py-2 text-xs font-semibold text-red-600 hover:bg-red-50 rounded-lg transition-colors cursor-pointer"
                      >
                        <Trash2 size={14} /> {t.deleteAccount}
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          ) : (
            <button
              onClick={onOpenAuth}
              title={t.login}
              aria-label={t.login}
              className={GHOST_BTN}
            >
              <LogIn size={15} className="shrink-0" />
              <span className="hidden xs:inline font-semibold">{t.login}</span>
            </button>
          )}
          {!isEmpty && (
            <button
              onClick={onResetChat}
              disabled={isLoading}
              title={t.newChat}
              aria-label={t.newChat}
              className="flex items-center gap-1.5 text-xs font-semibold text-red-700 bg-red-50 hover:bg-red-100 disabled:opacity-30 transition-colors rounded-xl px-2.5 h-9 ml-1 cursor-pointer"
            >
              <PenLine size={14} className="shrink-0" />
              <span className="hidden sm:inline">{t.newChat}</span>
            </button>
          )}
        </div>
      </header>

      {/* Context Engineering Toolbar: overflow-visible so MachineSelector popover never clips */}
      <div className="no-print shrink-0 border-b border-neutral-200/80 bg-neutral-50/70 backdrop-blur relative z-30 overflow-visible">
        <div className="measure flex flex-wrap items-center justify-between gap-1.5 sm:gap-2 px-2.5 sm:px-6 py-1.5 relative overflow-visible">
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            <MachineSelector selected={selectedMachine} onSelect={onSelectMachine} t={t} />

            {machineHint && (
              <div className="flex items-center gap-1.5 px-2.5 h-9 rounded-xl bg-red-50 border border-red-200 text-xs shrink-0 max-w-full">
                <Sparkles size={13} className="text-red-600 shrink-0" />
                <span className="font-semibold text-neutral-700 truncate">
                  {t.machineDetected}: {machineHint.preset.name}
                </span>
                {machineHint.auto ? (
                  <button onClick={onUndoMachineHint} className="font-bold text-red-700 hover:text-red-900 shrink-0 cursor-pointer">
                    {t.undoMachine}
                  </button>
                ) : (
                  <button onClick={onApplyMachineHint} className="font-bold text-red-700 hover:text-red-900 shrink-0 cursor-pointer">
                    {t.applyMachine}
                  </button>
                )}
                <button onClick={onDismissMachineHint} aria-label={t.cancel} className="text-neutral-400 hover:text-neutral-700 shrink-0 cursor-pointer">
                  <X size={13} />
                </button>
              </div>
            )}

            {/* HAINBUCH Product Explorer */}
            <button
              type="button"
              onClick={onOpenCatalog}
              className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl bg-white hover:bg-red-50/40 border border-neutral-200/90 hover:border-red-300 shadow-2xs text-xs font-semibold text-neutral-800 hover:text-red-700 transition-all h-9 shrink-0 cursor-pointer"
              title={isDe ? 'HAINBUCH Produktwelt & Neuheiten entdecken' : 'Explore HAINBUCH Product Portfolio'}
            >
              <LayoutGrid size={14} className="text-red-600 shrink-0" />
              <span className="hidden xs:inline">{isDe ? 'Produkte' : 'Products'}</span>
              <span className="w-1.5 h-1.5 rounded-full bg-red-600 shrink-0" aria-hidden="true" />
            </button>

            {/* Live ISO 286 Fit Calculator */}
            <button
              type="button"
              onClick={onOpenFitCalc}
              className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl bg-white hover:bg-neutral-50 border border-neutral-200/90 hover:border-red-300 shadow-2xs text-xs font-semibold text-neutral-800 hover:text-red-700 transition-all h-9 shrink-0 cursor-pointer"
              title={isDe ? 'Live ISO 286 Passungsrechner (0 ms)' : 'Live ISO 286 Fit Calculator'}
            >
              <Ruler size={14} className="text-red-600 shrink-0" />
              <span className="font-mono text-[11px] font-bold hidden xs:inline">ISO 286</span>
            </button>

            {/* ROI Setup Time Calculator */}
            <button
              type="button"
              onClick={onOpenRoiModal}
              className="flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 rounded-xl bg-white hover:bg-neutral-50 border border-neutral-200/90 hover:border-red-300 shadow-2xs text-xs font-semibold text-neutral-800 hover:text-red-700 transition-all group h-9 shrink-0 cursor-pointer"
              title={t.timeCalcHint}
            >
              <Clock size={14} className="text-red-600 group-hover:rotate-45 transition-transform shrink-0" />
              <span className="hidden sm:inline">{t.timeCalc}</span>
            </button>
          </div>

          {/* Segmented Mode Switch: Catalog vs. Direct */}
          <div
            role="group"
            aria-label={isDe ? 'Antwortmodus' : 'Advisor mode'}
            className="inline-flex items-center p-0.5 rounded-xl bg-neutral-200/75 border border-neutral-200 h-9 shrink-0"
          >
            <button
              type="button"
              onClick={() => { if (!catalogMode) onToggleCatalogMode(); }}
              title={t.catalogMode}
              className={`flex items-center gap-1 px-2.5 h-8 rounded-[10px] text-[11px] font-bold transition-all cursor-pointer ${
                catalogMode
                  ? 'bg-white text-neutral-900 shadow-xs'
                  : 'text-neutral-500 hover:text-neutral-800'
              }`}
            >
              <BookOpen size={12} className={catalogMode ? 'text-red-600 shrink-0' : 'shrink-0'} />
              <span className="hidden sm:inline">{t.catalogMode}</span>
            </button>
            <button
              type="button"
              onClick={() => { if (catalogMode) onToggleCatalogMode(); }}
              title={t.directMode}
              className={`flex items-center gap-1 px-2.5 h-8 rounded-[10px] text-[11px] font-bold transition-all cursor-pointer ${
                !catalogMode
                  ? 'bg-neutral-900 text-white shadow-xs'
                  : 'text-neutral-500 hover:text-neutral-800'
              }`}
            >
              <Zap size={12} className="shrink-0" />
              <span className="hidden sm:inline">{t.directMode}</span>
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

export default ChatHeader;
