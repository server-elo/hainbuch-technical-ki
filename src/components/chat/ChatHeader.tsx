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
  Trash2,
  KeyRound,
  Download,
  Bell,
  BellRing,
  ShieldCheck,
  Snowflake,
  Pin,
} from 'lucide-react';
import { SantaHatIcon } from '../ChristmasSnow';
import { enableNotifications, getNotificationPermission, getNotificationPermissionAsync, type NotifState } from '../../lib/notifications';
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
  selectedMachine: MachineProfile;
  onSelectMachine: (m: MachineProfile) => void;
  machineHint: { preset: MachineProfile; auto: boolean } | null;
  onApplyMachineHint: () => void;
  onUndoMachineHint: () => void;
  onDismissMachineHint: () => void;
  onOpenHistory: () => void;
  onOpenCountry: () => void;
  onOpenAuth: () => void;
  onOpenChangePassword: () => void;
  onLogout: () => void;
  onDeleteAccount: () => Promise<boolean>;
  onResetChat: () => void;
  onOpenRoiModal: () => void;
  isAdmin?: boolean;
  onOpenAdmin?: () => void;
  christmasMode?: boolean;
  onToggleChristmas?: () => void;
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
  selectedMachine,
  onSelectMachine,
  machineHint,
  onApplyMachineHint,
  onUndoMachineHint,
  onDismissMachineHint,
  onOpenHistory,
  onOpenCountry,
  onOpenAuth,
  onOpenChangePassword,
  onLogout,
  onDeleteAccount,
  onResetChat,
  onOpenRoiModal,
  isAdmin,
  onOpenAdmin,
  christmasMode = true,
  onToggleChristmas,
}: ChatHeaderProps) {
  const [showAccount, setShowAccount] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [installPrompt, setInstallPrompt] = useState<any>(null);
  const [isInstalled, setIsInstalled] = useState(false);
  const [showIosInstallTip, setShowIosInstallTip] = useState(false);
  const accountRef = useRef<HTMLDivElement>(null);
  const isDe = uiLang === 'de';
  const isIosSafari =
    typeof navigator !== 'undefined' &&
    /iPad|iPhone|iPod/i.test(navigator.userAgent) &&
    !/CriOS|FxiOS|EdgiOS/i.test(navigator.userAgent);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const standalone =
      window.matchMedia?.('(display-mode: standalone)')?.matches ||
      (window.navigator as any)?.standalone === true;
    if (standalone) {
      setIsInstalled(true);
      return;
    }
    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e);
    };
    const onInstalled = () => {
      setIsInstalled(true);
      setInstallPrompt(null);
      setShowIosInstallTip(false);
    };
    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onInstalled);
    };
  }, []);

  const handleInstallClick = async () => {
    if (installPrompt) {
      try {
        installPrompt.prompt();
        const choice = await installPrompt.userChoice;
        if (choice?.outcome === 'accepted') {
          setIsInstalled(true);
          setInstallPrompt(null);
        }
      } catch {}
    } else if (isIosSafari) {
      setShowIosInstallTip((v) => !v);
    }
  };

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

  const [notifState, setNotifState] = useState<NotifState>(() => getNotificationPermission());
  const [pinnedOnTop, setPinnedOnTop] = useState(false);
  const isTauriApp = typeof window !== 'undefined' && Boolean((window as any).__TAURI_INTERNALS__);
  const isNativeWrapper =
    typeof window !== 'undefined' &&
    (isTauriApp || Boolean((window as any).hainbuchDesktop?.isDesktop) || Boolean((window as any).Capacitor?.isNativePlatform?.()));

  const handleTogglePin = async () => {
    if (!isTauriApp) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const next = await invoke<boolean>('set_always_on_top', { onTop: !pinnedOnTop });
      setPinnedOnTop(Boolean(next));
    } catch {}
  };

  useEffect(() => {
    let alive = true;
    void getNotificationPermissionAsync().then((st) => {
      if (alive) setNotifState(st);
    });
    return () => { alive = false; };
  }, []);

  const handleToggleNotif = async () => {
    const next = await enableNotifications(Boolean(profile.token), { sendTest: true, lang: uiLang });
    setNotifState(next);
  };

  return (
    <>
      {christmasMode && (
        <div className="xmas-lights-strip no-print shrink-0" aria-hidden="true">
          <div className="xmas-lights-wire">
            {Array.from({ length: 18 }).map((_, i) => {
              const cls =
                i % 4 === 0
                  ? 'xmas-bulb-red'
                  : i % 4 === 1
                    ? 'xmas-bulb-gold'
                    : i % 4 === 2
                      ? 'xmas-bulb-green'
                      : 'xmas-bulb-ice';
              return <span key={i} className={`xmas-bulb ${cls}`} />;
            })}
          </div>
        </div>
      )}
      <header className="app-header header-compact border-t-2 border-t-red-600 px-2.5 sm:px-6 py-2 sm:py-2.5 flex items-center justify-between z-40 shrink-0 sticky top-0">
        <button
          type="button"
          onClick={() => { if (!isEmpty && !isLoading) onResetChat(); }}
          title={isEmpty ? 'Fred · HAINBUCH Technical Advisor' : t.newChat}
          className={`flex items-center gap-2 sm:gap-2.5 min-w-0 text-left ${!isEmpty && !isLoading ? 'cursor-pointer hover:opacity-85 transition-opacity' : 'cursor-default'}`}
        >
          <span className="relative shrink-0 inline-flex items-center justify-center">
            <ColletMark size={22} className="text-red-600 shrink-0" />
            {christmasMode && (
              <SantaHatIcon className="w-5 h-3.5 absolute -top-2.5 -right-1.5 rotate-12 pointer-events-none drop-shadow-2xs" />
            )}
          </span>
          <span className="flex flex-col sm:flex-row sm:items-center sm:gap-2.5 min-w-0 leading-none">
            <span className="flex items-center gap-1.5 shrink-0">
              <span className="hainbuch-brand text-[17px] sm:text-xl font-black tracking-tight text-red-600 leading-none whitespace-nowrap">HAINBUCH</span>
              {llmOnline !== null && (
                <span
                  className={`sm:hidden status-dot ${llmOnline ? 'online' : 'limited'}`}
                  title={llmOnline ? t.online : t.limited}
                />
              )}
            </span>
            <span className="hidden sm:inline h-4 sm:h-5 w-px bg-neutral-200 shrink-0" />
            <span className="subtitle text-[10px] sm:text-sm font-medium text-neutral-500 truncate mt-0.5 sm:mt-0">{t.subtitle}</span>
          </span>
        </button>

        <div className="flex items-center gap-1 shrink-0">
          <div className="hidden sm:flex items-center">
            <StatusDot online={llmOnline} onlineLabel={t.online} limitedLabel={t.limited} />
          </div>
          {isAdmin && onOpenAdmin && (
            <button
              type="button"
              onClick={onOpenAdmin}
              title="Admin Live-Monitor & Tagesberichte"
              aria-label="Admin Live-Monitor"
              className={`${GHOST_BTN} text-neutral-900 bg-neutral-100 hover:bg-neutral-200/90 font-semibold border border-neutral-200/80`}
            >
              <ShieldCheck size={15} className="text-red-600 shrink-0" />
              <span className="hidden sm:inline">Admin</span>
            </button>
          )}
          {!isNativeWrapper && (
            <div className="hidden sm:block relative">
              <a
                href="/downloads/"
                title={isDe ? 'App herunterladen (Windows .exe & Android .apk)' : 'Download App (Windows .exe & Android .apk)'}
                aria-label={isDe ? 'App Downloads' : 'App Downloads'}
                className={`${GHOST_BTN} text-red-600 hover:text-red-700 hover:bg-red-50/90 no-underline`}
              >
                <Download size={15} className="shrink-0" />
                <span className="hidden sm:inline font-semibold">App</span>
              </a>
            </div>
          )}
          {isTauriApp && (
            <button
              type="button"
              onClick={handleTogglePin}
              title={
                pinnedOnTop
                  ? (isDe ? 'Immer im Vordergrund deaktivieren' : 'Unpin window')
                  : (isDe ? 'Fenster über CAD/CAM anheften (Immer im Vordergrund)' : 'Pin window above CAD/CAM (Always on top)')
              }
              aria-label={isDe ? 'Immer im Vordergrund' : 'Always on top'}
              className={`${GHOST_BTN} ${pinnedOnTop ? 'text-red-600 bg-red-50 border border-red-200/80' : ''}`}
            >
              <Pin size={14} className={`shrink-0 ${pinnedOnTop ? 'fill-current' : ''}`} />
            </button>
          )}
          {onToggleChristmas && (
            <button
              type="button"
              onClick={onToggleChristmas}
              title={
                christmasMode
                  ? (isDe ? 'Weihnachts-Schnee ausschalten' : 'Turn off Christmas snow')
                  : (isDe ? 'Weihnachts-Schnee einschalten' : 'Turn on Christmas snow')
              }
              aria-label={isDe ? 'Weihnachtsthema umschalten' : 'Toggle Christmas theme'}
              className={`hidden sm:flex ${GHOST_BTN} ${christmasMode ? 'text-sky-600 bg-sky-50/90 hover:bg-sky-100/90 hover:text-sky-700' : ''}`}
            >
              <Snowflake size={15} className={`shrink-0 ${christmasMode ? 'animate-spin [animation-duration:12s]' : ''}`} />
            </button>
          )}
          {notifState !== 'unsupported' && (
            <button
              type="button"
              onClick={handleToggleNotif}
              title={
                notifState === 'granted'
                  ? (isDe ? 'Benachrichtigungen aktiv (auch im Hintergrund)' : 'Notifications active (including background)')
                  : notifState === 'denied'
                    ? (isDe ? 'Benachrichtigungen im Browser blockiert' : 'Notifications blocked in browser settings')
                    : (isDe ? 'Benachrichtigung aktivieren, wenn Fred fertig ist' : 'Notify me when Fred finishes')
              }
              aria-label={isDe ? 'Benachrichtigungen' : 'Notifications'}
              className={`hidden sm:flex ${GHOST_BTN} relative ${notifState === 'granted' ? 'text-emerald-700 hover:text-emerald-800' : ''}`}
            >
              {notifState === 'granted' ? (
                <BellRing size={15} className="shrink-0" />
              ) : (
                <Bell size={15} className="shrink-0" />
              )}
              {notifState === 'granted' && (
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 absolute top-1.5 right-1.5" />
              )}
            </button>
          )}
          <button
            onClick={onOpenHistory}
            title={t.history}
            aria-label={t.history}
            className={`${GHOST_BTN} w-9 px-0 sm:w-auto sm:px-2.5 border border-neutral-200/70 sm:border-transparent bg-white sm:bg-transparent`}
          >
            <History size={15} className="shrink-0" />
          </button>
          <button
            onClick={onOpenCountry}
            title={`${t.country} / ${t.language}`}
            aria-label={`${t.country} / ${t.language}`}
            className={`hidden sm:flex ${GHOST_BTN}`}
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
                  <button
                    role="menuitem"
                    onClick={() => { setShowAccount(false); setConfirmLogout(false); setConfirmDelete(false); onOpenChangePassword(); }}
                    className="w-full flex items-center gap-2 px-2.5 py-2 text-xs font-semibold text-neutral-700 hover:bg-neutral-100 rounded-lg transition-colors cursor-pointer"
                  >
                    <KeyRound size={14} className="text-neutral-400" /> {isDe ? 'Passwort ändern' : 'Change password'}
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

      {/* Context Engineering Toolbar: overflow-visible keeps MachineSelector popover unclipped while utility pills scroll horizontally on narrow phones */}
      <div className="no-print shrink-0 border-b border-neutral-200/80 bg-neutral-50/70 backdrop-blur relative z-30 overflow-visible">
        <div className="measure flex items-center gap-1.5 sm:gap-2 px-2.5 sm:px-6 py-1.5 relative overflow-visible">
          <div className="shrink-0 relative overflow-visible">
            <MachineSelector selected={selectedMachine} onSelect={onSelectMachine} t={t} authToken={profile.token} />
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 overflow-x-auto scroll-thin flex-1 min-w-0 py-0.5">
            {machineHint && (
              <div className="flex items-center gap-1.5 px-2.5 h-8 rounded-xl bg-red-50 border border-red-200 text-xs shrink-0">
                <Sparkles size={12} className="text-red-600 shrink-0" />
                <span className="font-semibold text-neutral-700 whitespace-nowrap">
                  {machineHint.preset.name}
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
                  <X size={12} />
                </button>
              </div>
            )}

            {/* ROI Setup Time Calculator */}
            <button
              type="button"
              onClick={onOpenRoiModal}
              className="flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-white hover:bg-neutral-50 border border-neutral-200/90 hover:border-red-300 shadow-2xs text-[11px] sm:text-xs font-semibold text-neutral-800 hover:text-red-700 transition-all group h-8 sm:h-9 shrink-0 whitespace-nowrap cursor-pointer"
              title={t.timeCalcHint}
            >
              <Clock size={13} className="text-red-600 group-hover:rotate-45 transition-transform shrink-0" />
              <span>{t.timeCalc}</span>
            </button>

            {/* Mobile-only clean pill buttons (keeps top header uncluttered so HAINBUCH never clips) */}
            <button
              type="button"
              onClick={onOpenCountry}
              title={`${t.country} / ${t.language}`}
              aria-label={`${t.country} / ${t.language}`}
              className="sm:hidden flex items-center gap-1 px-2.5 rounded-xl bg-white border border-neutral-200/90 shadow-2xs text-[11px] font-bold text-neutral-700 h-8 shrink-0 whitespace-nowrap cursor-pointer"
            >
              <Globe size={13} className="text-neutral-600 shrink-0" />
              <span className="font-mono">{profile.country || uiLang.toUpperCase()}</span>
            </button>

            {notifState !== 'unsupported' && (
              <button
                type="button"
                onClick={handleToggleNotif}
                aria-label={isDe ? 'Benachrichtigungen' : 'Notifications'}
                className={`sm:hidden relative flex items-center justify-center w-8 h-8 rounded-xl border shadow-2xs shrink-0 cursor-pointer ${
                  notifState === 'granted'
                    ? 'bg-emerald-50 border-emerald-200 text-emerald-700'
                    : 'bg-white border-neutral-200/90 text-neutral-600'
                }`}
              >
                {notifState === 'granted' ? <BellRing size={13} /> : <Bell size={13} />}
              </button>
            )}

            {isTauriApp && (
            <button
              type="button"
              onClick={handleTogglePin}
              title={
                pinnedOnTop
                  ? (isDe ? 'Immer im Vordergrund deaktivieren' : 'Unpin window')
                  : (isDe ? 'Fenster über CAD/CAM anheften (Immer im Vordergrund)' : 'Pin window above CAD/CAM (Always on top)')
              }
              aria-label={isDe ? 'Immer im Vordergrund' : 'Always on top'}
              className={`${GHOST_BTN} ${pinnedOnTop ? 'text-red-600 bg-red-50 border border-red-200/80' : ''}`}
            >
              <Pin size={14} className={`shrink-0 ${pinnedOnTop ? 'fill-current' : ''}`} />
            </button>
          )}
          {onToggleChristmas && (
              <button
                type="button"
                onClick={onToggleChristmas}
                aria-label={isDe ? 'Weihnachtsthema umschalten' : 'Toggle Christmas theme'}
                className={`sm:hidden flex items-center justify-center w-8 h-8 rounded-xl border shadow-2xs shrink-0 cursor-pointer ${
                  christmasMode
                    ? 'bg-sky-50 border-sky-200 text-sky-600'
                    : 'bg-white border-neutral-200/90 text-neutral-500'
                }`}
              >
                <Snowflake size={13} className={christmasMode ? 'animate-spin [animation-duration:12s]' : ''} />
              </button>
            )}

            {!isNativeWrapper && (
              <a
                href="/downloads/"
                aria-label={isDe ? 'App Downloads' : 'App Downloads'}
                className="sm:hidden flex items-center gap-1 px-2.5 rounded-xl bg-red-50 border border-red-200/80 shadow-2xs text-[11px] font-bold text-red-700 h-8 shrink-0 whitespace-nowrap no-underline"
              >
                <Download size={12} className="shrink-0" />
                <span>App</span>
              </a>
            )}
          </div>
        </div>
      </div>
    </>
  );
}

export default ChatHeader;
