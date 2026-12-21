import React, { useState, useRef, useEffect, Suspense } from 'react';
import { X, ExternalLink, AlertCircle } from 'lucide-react';
import type { ChatMessage } from './types';
import { FactCarousel } from './components/WaitingPanel';
import type { SetupSheetData } from './components/SetupSheetModal';
import { MachineProfile, PRESET_MACHINES } from './components/MachineSelector';
import { convertFileToBase64, MAX_UPLOAD_BYTES } from './utils';
import { FILE_UPLOADS_ENABLED } from './config';
import {
  configureNativeStatusBar,
  isNativeMobile,
  openInAppBrowser,
  registerAndroidBackHandler,
  triggerHaptic,
} from './lib/nativeMobile';

// Custom hooks
import { useProfileAuth } from './hooks/useProfileAuth';
import { useChatStream } from './hooks/useChatStream';
import { useHistoryManager } from './hooks/useHistoryManager';
import { useMachineHint } from './hooks/useMachineHint';

// Chat components
import ColletMark from './components/chat/ColletMark';
import ThinkingIndicator from './components/chat/ThinkingIndicator';
import ChatMessageItem from './components/chat/ChatMessageItem';
import ChatHeader from './components/chat/ChatHeader';
import AppInstallBanner from './components/AppInstallBanner';
import ChristmasSnow from './components/ChristmasSnow';
import FredAvatar from './components/FredAvatar';
import ChatInputBar from './components/chat/ChatInputBar';
import EmptyChatView from './components/chat/EmptyChatView';
import MessageText from './components/chat/MessageText';

// Below-the-fold modals: split into chunks, loaded on demand
const SetupSheetModal = React.lazy(() => import('./components/SetupSheetModal'));
const RoiTimeCalculatorModal = React.lazy(() => import('./components/RoiTimeCalculatorModal'));
const AuthModal = React.lazy(() => import('./components/AuthModal'));
const ChangePasswordModal = React.lazy(() => import('./components/ChangePasswordModal'));
const CountryLangPicker = React.lazy(() => import('./components/CountryLangPicker'));
const HistorySidebar = React.lazy(() => import('./components/HistorySidebar'));
const VoiceLiveModal = React.lazy(() => import('./components/VoiceLiveModal'));
const AdminDashboardModal = React.lazy(() => import('./components/AdminDashboardModal'));

interface PreviewDoc {
  url: string;
  type: 'image' | 'pdf';
  name?: string;
  revoke?: boolean;
}

export default function App() {
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [selectedMachine, setSelectedMachine] = useState<MachineProfile>(PRESET_MACHINES[0]);

  // Modals & UI state
  const [activeSetupSheet, setActiveSetupSheet] = useState<SetupSheetData | null>(null);
  const [showRoiModal, setShowRoiModal] = useState(false);
  const [showChangePwd, setShowChangePwd] = useState(false);
  const [showVoice, setShowVoice] = useState(false);
  const [isAdmin, setIsAdmin] = useState(false);
  const [showAdmin, setShowAdmin] = useState(false);
  const [adminInitialTab, setAdminInitialTab] = useState<'chats' | 'reports' | 'users' | 'system'>('chats');
  const [justFinished, setJustFinished] = useState(false);
  const wasLoadingRef = useRef(false);
  const [christmasMode, setChristmasMode] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem('hb_christmas_mode_v1') !== '0';
    } catch {
      return true;
    }
  });
  const toggleChristmasMode = () => {
    setChristmasMode((prev) => {
      const next = !prev;
      try { window.localStorage.setItem('hb_christmas_mode_v1', next ? '1' : '0'); } catch {}
      return next;
    });
  };
  const [previewDoc, setPreviewDoc] = useState<PreviewDoc | null>(null);
  const [inputValue, setInputValue] = useState('');
  const [attachedFile, setAttachedFile] = useState<File | null>(null);
  const [atBottom, setAtBottom] = useState(true);
  const [dragging, setDragging] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const toastTimerRef = useRef<number | null>(null);

  const showToast = (msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    toastTimerRef.current = window.setTimeout(() => setToastMsg(null), 4500);
  };

  const closePreviewDoc = () => {
    setPreviewDoc(prev => {
      if (prev?.revoke && prev.url.startsWith('blob:')) {
        try { URL.revokeObjectURL(prev.url); } catch { /* ignore */ }
      }
      return null;
    });
  };

  const handleTriggerFile = () => {
    if (!FILE_UPLOADS_ENABLED) {
      notifyUploadsDisabled();
      return;
    }
    if (!requireLogin()) return;
    fileInputRef.current?.click();
  };

  // Profile, Auth & shared online status
  const {
    profile,
    uiLang,
    geoCountry,
    llmOnline,
    t,
    showAuth,
    setShowAuth,
    showCountry,
    setShowCountry,
    handleAuthSaved,
    handleTokenUpdated,
    handleLogout: authLogout,
    handleDeleteAccount: authDeleteAccount,
    handleCountryPick,
  } = useProfileAuth(() => {
    setShowVoice(false);
    setShowChangePwd(false);
    setHistItems([]);
    setShowHistory(false);
    resetChat();
  }, showToast);

  const isLoggedIn = Boolean(profile.token);

  // Tauri native desktop listeners: global hotkey focus + external links via system browser
  useEffect(() => {
    if (typeof window === 'undefined' || !(window as any).__TAURI_INTERNALS__) return;
    let cancelled = false;
    let unlisten: (() => void) | null = null;
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen('fred-focus-input', () => {
          const el = document.querySelector<HTMLTextAreaElement>('textarea.composer-input');
          el?.focus();
        })
      )
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => {});

    const onExternalLinkClick = (e: MouseEvent) => {
      const target = (e.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!target) return;
      const href = target.getAttribute('href') || '';
      if (/^https?:\/\//i.test(href) || /^mailto:/i.test(href)) {
        e.preventDefault();
        void import('@tauri-apps/plugin-opener')
          .then(({ openUrl }) => openUrl(href))
          .catch(() => { window.open(href, '_blank', 'noopener,noreferrer'); });
      }
    };
    document.addEventListener('click', onExternalLinkClick);
    return () => {
      cancelled = true;
      document.removeEventListener('click', onExternalLinkClick);
      if (unlisten) unlisten();
    };
  }, []);

  // Check server-verified admin privilege (button remains hidden for all regular users)
  useEffect(() => {
    if (!profile.token) {
      setIsAdmin(false);
      setShowAdmin(false);
      return;
    }
    let alive = true;
    void import('./lib/apiClient')
      .then(({ apiJson }) => apiJson<{ isAdmin: boolean }>('/api/admin/me', { timeoutMs: 8000, retryTransient: true }))
      .then((res) => {
        if (!alive) return;
        const ok = Boolean(res?.isAdmin);
        setIsAdmin(ok);
        if (ok && typeof window !== 'undefined') {
          const p = new URLSearchParams(window.location.search);
          if (p.get('admin') === 'reports') {
            setAdminInitialTab('reports');
            setShowAdmin(true);
            p.delete('admin');
            const qs = p.toString();
            window.history.replaceState({}, '', qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
          }
        }
      })
      .catch(() => {
        if (alive) setIsAdmin(false);
      });
    return () => { alive = false; };
  }, [profile.token]);

  const notifyUploadsDisabled = () => {
    showToast(
      uiLang === 'de'
        ? 'Das Hochladen von Bildern und PDFs ist derzeit gesperrt.'
        : 'Uploading images and PDFs is currently disabled.'
    );
  };

  const requireLogin = (): boolean => {
    if (isLoggedIn) return true;
    setShowVoice(false);
    setShowAuth(true);
    showToast(
      uiLang === 'de'
        ? 'Bitte melden Sie sich an, um Chat und Sprachmodus zu nutzen.'
        : 'Please sign in to use chat and voice mode.'
    );
    return false;
  };

  // Chat Streaming
  const {
    messages,
    setMessages,
    messagesRef,
    isLoading,
    streamingText,
    pipeline,
    queuedMessages,
    setQueuedMessages,
    lastRequestRef,
    sendChat,
    stopGeneration,
    retryLast,
    resetChat: hookResetChat,
  } = useChatStream({
    selectedMachine,
    profile,
    uiLang,
    t,
    conversationId,
    setConversationId,
  });

  const isEmpty = messages.length === 1;

  // Brief celebratory proud nod on Fred's avatar right after he finishes a text reply
  useEffect(() => {
    if (wasLoadingRef.current && !isLoading && messages.length > 1) {
      setJustFinished(true);
      void triggerHaptic('success');
      const tmr = window.setTimeout(() => setJustFinished(false), 3200);
      wasLoadingRef.current = isLoading;
      return () => window.clearTimeout(tmr);
    }
    wasLoadingRef.current = isLoading;
  }, [isLoading, messages.length]);

  const resetChat = () => {
    hookResetChat();
    setInputValue('');
    setAttachedFile(null);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  };

  const handleLogout = () => {
    setShowVoice(false);
    authLogout();
    setHistItems([]);
  };

  const handleDeleteAccount = async () => {
    const ok = await authDeleteAccount();
    if (ok) {
      setShowVoice(false);
      setHistItems([]);
    }
    return ok;
  };

  // History Manager
  const {
    showHistory,
    setShowHistory,
    histItems,
    setHistItems,
    histLoading,
    histLoadingMore,
    histHasMore,
    histQuery,
    setHistQuery,
    refreshHistList,
    loadMoreHist,
    openHistoryPanel,
    openConversation,
    handleRenameHist,
    handleDeleteHist,
  } = useHistoryManager({
    profile,
    conversationId,
    setConversationId,
    setMessages,
    messagesRef,
    onRestoreMachine: setSelectedMachine,
    stopGeneration,
    resetChat,
  });

  // Machine Auto-Detect
  const {
    machineHint,
    processMachineDetection,
    applyMachineHint,
    undoMachineHint,
    dismissMachineHint,
  } = useMachineHint({
    selectedMachine,
    setSelectedMachine,
  });

  // Hotkey: Escape closes preview, clears attachment, or aborts generation
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (previewDoc) {
          closePreviewDoc();
        } else if (isLoading) {
          e.preventDefault();
          stopGeneration();
        } else if (attachedFile) {
          setAttachedFile(null);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isLoading, attachedFile, previewDoc, stopGeneration]);

  // Auto-scroll (active conversation only, never scroll start screen away)
  useEffect(() => {
    if (!isEmpty && atBottom) {
      messagesEndRef.current?.scrollIntoView({ behavior: streamingText ? 'auto' : 'smooth' });
    }
  }, [messages, isLoading, streamingText, atBottom, isEmpty]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = () => {
      setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < 80);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, []);

  // Title update
  const answerCount = messages.filter(m => m.role === 'model' && (m.analysis || m.error || (m.parts[0]?.text?.length || 0) > 10)).length;
  useEffect(() => {
    const baseTitle = t.heroBadge || 'Frag den Fred · HAINBUCH Technical Advisor';
    document.title = answerCount > 0
      ? `(${answerCount}) ${baseTitle}`
      : baseTitle;
  }, [answerCount, t.heroBadge]);

  // Keep <html lang> in sync with the UI language (screen readers, hyphenation, SEO)
  useEffect(() => {
    document.documentElement.lang = uiLang;
  }, [uiLang]);

  // Submit handler
  const handleBackRef = useRef<() => boolean>(() => false);
  handleBackRef.current = () => {
    if (previewDoc) { closePreviewDoc(); return true; }
    if (showVoice) { setShowVoice(false); return true; }
    if (showAdmin) { setShowAdmin(false); return true; }
    if (activeSetupSheet) { setActiveSetupSheet(null); return true; }
    if (showRoiModal) { setShowRoiModal(false); return true; }
    if (showChangePwd) { setShowChangePwd(false); return true; }
    if (showCountry) { setShowCountry(false); return true; }
    if (showAuth) { setShowAuth(false); return true; }
    if (showHistory) { setShowHistory(false); return true; }
    return false;
  };

  // Handle ?conv=<id> deep-links on boot & live notification taps (Web SW / Capacitor Android & iOS)
  const openConversationRef = useRef(openConversation);
  openConversationRef.current = openConversation;
  const isAdminRef = useRef(isAdmin);
  isAdminRef.current = isAdmin;

  useEffect(() => {
    if (!profile.token || typeof window === 'undefined') return;
    const p = new URLSearchParams(window.location.search);
    const convParam = p.get('conv');
    if (convParam) {
      p.delete('conv');
      const qs = p.toString();
      window.history.replaceState({}, '', qs ? `${window.location.pathname}?${qs}` : window.location.pathname);
      void openConversationRef.current(convParam);
    }
  }, [profile.token]);

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onNotifNav = (ev: Event) => {
      const detail = (ev as CustomEvent<{ url?: string; conversationId?: string | null }>).detail;
      if (!detail) return;
      let convId = detail.conversationId || '';
      if (!convId && detail.url) {
        try {
          const u = new URL(detail.url, window.location.origin);
          if (u.searchParams.get('admin') === 'reports' && isAdminRef.current) {
            setAdminInitialTab('reports');
            setShowAdmin(true);
            return;
          }
          convId = u.searchParams.get('conv') || '';
        } catch {}
      }
      if (convId) {
        void openConversationRef.current(convId);
      }
    };
    window.addEventListener('hb-open-notification-url', onNotifNav);
    return () => window.removeEventListener('hb-open-notification-url', onNotifNav);
  }, []);

  // Native mobile (Capacitor Android/iOS): status bar, hardware back button & Chrome Custom Tabs
  useEffect(() => {
    if (!isNativeMobile()) return;
    void configureNativeStatusBar();
    let cancelled = false;
    let cleanupBack: (() => void) | null = null;
    void registerAndroidBackHandler(() => handleBackRef.current()).then((fn) => {
      if (cancelled) fn();
      else cleanupBack = fn;
    });

    const onNativeLinkClick = (e: MouseEvent) => {
      const target = (e.target as HTMLElement | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!target) return;
      const href = target.getAttribute('href') || '';
      if (/^https?:\/\//i.test(href) && !target.hasAttribute('download')) {
        e.preventDefault();
        void openInAppBrowser(href).then((opened) => {
          if (!opened) window.open(href, '_blank', 'noopener,noreferrer');
        });
      }
    };
    document.addEventListener('click', onNativeLinkClick);
    return () => {
      cancelled = true;
      document.removeEventListener('click', onNativeLinkClick);
      if (cleanupBack) cleanupBack();
    };
  }, []);

  const executeSubmit = async (text: string, file: File | null): Promise<string | null> => {
    if (!requireLogin()) return null;
    if (file && !FILE_UPLOADS_ENABLED) {
      notifyUploadsDisabled();
      return null;
    }
    if (!text.trim() && !file) return null;
    const parts: ChatMessage['parts'] = [];
    if (file) {
      try {
        const { base64, mimeType } = await convertFileToBase64(file);
        parts.push({ inlineData: { data: base64, mimeType } });
        parts.push({ text: text.trim() || t.drawingDefaultPrompt });
      } catch (err: any) {
        console.error('File attach failed:', err);
        showToast(err?.message === 'FILE_TOO_LARGE' ? t.uploadTooLarge : t.uploadFailed);
        return null;
      }
    } else if (text.trim()) {
      parts.push({ text: text.trim() });
    }
    if (parts.length === 0) return null;

    const machineForRequest = processMachineDetection(text);
    void triggerHaptic('light');
    const nextMsgs = [...messagesRef.current, { role: 'user' as const, parts }];
    messagesRef.current = nextMsgs;
    setMessages(nextMsgs);
    lastRequestRef.current = nextMsgs;
    return (await sendChat(nextMsgs, machineForRequest)) ?? null;
  };

  // Queue runner (guarded against concurrent File-to-base64 double-dequeue)
  const submittingQueueRef = useRef(false);
  useEffect(() => {
    if (!isLoading && !submittingQueueRef.current && queuedMessages.length > 0) {
      const nextItem = queuedMessages[0];
      submittingQueueRef.current = true;
      setQueuedMessages(prev => prev.slice(1));
      void executeSubmit(nextItem.text, nextItem.file).finally(() => {
        submittingQueueRef.current = false;
      });
    }
  }, [isLoading, queuedMessages, setQueuedMessages]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!requireLogin()) return;
    if (!inputValue.trim() && !attachedFile) return;
    if (isLoading) {
      setQueuedMessages(prev => [...prev, { text: inputValue, file: attachedFile }]);
      setInputValue('');
      setAttachedFile(null);
      return;
    }
    const text = inputValue;
    const file = attachedFile;
    setInputValue('');
    setAttachedFile(null);
    await executeSubmit(text, file);
  };

  const handleQuickFollowup = (prompt: string) => {
    if (isLoading) return;
    void executeSubmit(prompt, null);
  };

  const onAuthSaved = (r: { email: string; displayName: string; country: string; token: string }) => {
    handleAuthSaved(r);
    void refreshHistList('', true);
  };

  const acceptDrop = (f: File | undefined) => {
    if (!f) return;
    if (!FILE_UPLOADS_ENABLED) {
      notifyUploadsDisabled();
      return;
    }
    if (!requireLogin()) return;
    if (f.size > MAX_UPLOAD_BYTES) {
      showToast(t.uploadTooLarge);
      return;
    }
    const ext = '.' + (f.name.split('.').pop() || '').toLowerCase();
    if (
      f.type.startsWith('image/') ||
      f.type === 'application/pdf' ||
      ['image/*'].includes(f.type) ||
      ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.avif', '.heic', '.heif', '.jfif', '.svg', '.dxf', '.pdf'].includes(ext)
    ) {
      if (messages.length === 1 && !isLoading) {
        void executeSubmit('', f);
      } else {
        setAttachedFile(f);
      }
    } else {
      showToast(t.uploadInvalid);
    }
  };

  // Find index of the latest model response for follow-up chips
  let lastModelIdx = -1;
  for (let i = messages.length - 1; i > 0; i--) {
    if (messages[i].role === 'model' && !messages[i].error) {
      lastModelIdx = i;
      break;
    }
  }

  return (
    <div className={`app-root h-[100dvh] bg-white text-neutral-800 flex flex-col overflow-hidden font-sans ${activeSetupSheet ? 'has-setup-sheet' : ''}`}>
      {/* Hidden file input shared between EmptyChatView and ChatInputBar */}
      {FILE_UPLOADS_ENABLED && (
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,.dxf,.pdf"
          className="hidden"
          onChange={e => {
            const file = e.target.files?.[0] ?? null;
            if (file) acceptDrop(file);
            e.target.value = '';
          }}
        />
      )}

      {/* Toast notification for upload errors / feedback */}
      {toastMsg && (
        <div
          role="alert"
          className="animate-slide-up-sm fixed bottom-24 left-1/2 -translate-x-1/2 z-50 no-print flex items-center gap-2 px-4 py-2.5 rounded-xl bg-neutral-900 text-white text-xs font-medium shadow-xl max-w-[90vw]"
        >
          <AlertCircle size={15} className="text-red-400 shrink-0" />
          <span>{toastMsg}</span>
          <button
            type="button"
            onClick={() => setToastMsg(null)}
            aria-label={t.close}
            className="text-neutral-400 hover:text-white ml-1 cursor-pointer"
          >
            <X size={13} />
          </button>
        </div>
      )}

      <ChristmasSnow enabled={christmasMode} />

      <div
        className="chat-column w-full flex flex-col flex-1 min-h-0 mobile-chat relative"
        onDragOver={e => {
          e.preventDefault();
          if (FILE_UPLOADS_ENABLED && !dragging) setDragging(true);
        }}
        onDragLeave={e => { if (e.currentTarget === e.target) setDragging(false); }}
        onDrop={e => {
          e.preventDefault();
          setDragging(false);
          acceptDrop(e.dataTransfer.files?.[0]);
        }}
      >
        {FILE_UPLOADS_ENABLED && dragging && (
          <div className="absolute inset-0 z-50 no-print flex items-center justify-center bg-red-600/10 backdrop-blur-[2px] border-4 border-dashed border-red-600 rounded-lg m-2 pointer-events-none">
            <div className="bg-white rounded-xl px-5 py-3 shadow-lg font-semibold text-red-600 text-sm">
              {t.dropOverlay}
            </div>
          </div>
        )}

        <ChatHeader
          t={t}
          uiLang={uiLang}
          profile={profile}
          llmOnline={llmOnline}
          isEmpty={isEmpty}
          isLoading={isLoading}
          selectedMachine={selectedMachine}
          onSelectMachine={setSelectedMachine}
          machineHint={machineHint}
          onApplyMachineHint={applyMachineHint}
          onUndoMachineHint={undoMachineHint}
          onDismissMachineHint={dismissMachineHint}
          onOpenHistory={() => (profile.email || profile.token ? openHistoryPanel() : setShowAuth(true))}
          onOpenCountry={() => setShowCountry(true)}
          onOpenAuth={() => setShowAuth(true)}
          onOpenChangePassword={() => setShowChangePwd(true)}
          onLogout={handleLogout}
          onDeleteAccount={handleDeleteAccount}
          onResetChat={resetChat}
          onOpenRoiModal={() => setShowRoiModal(true)}
          isAdmin={isAdmin}
          onOpenAdmin={() => { setAdminInitialTab('chats'); setShowAdmin(true); }}
          christmasMode={christmasMode}
          onToggleChristmas={toggleChristmasMode}
        />

        <AppInstallBanner uiLang={uiLang} />

        {isLoading && pipeline && (
          <div className="relative z-20 no-print bg-white border-b border-neutral-200">
            <div className="h-0.5 bg-neutral-100 overflow-hidden">
              <div
                className="h-full bg-red-600 transition-all duration-700 relative overflow-hidden progress-sheen"
                style={{
                  width: `${
                    {
                      intent: 8,
                      drawing: 18,
                      'retrieval-material': 22,
                      material: 38,
                      'retrieval-catalog': 52,
                      chat: 62,
                      plan: 76,
                      calc: 92,
                    }[pipeline.stage] ?? 12
                  }%`,
                }}
              />
            </div>
            <div className="flex items-center justify-between px-4 py-1">
              <span className="text-[10px] text-neutral-400 truncate">
                {pipeline.label || t.analyzing}
              </span>
            </div>
          </div>
        )}

        <div ref={scrollRef} className="scroll-thin flex-1 overflow-y-auto overflow-x-hidden px-3 sm:px-6 py-4 sm:py-6 bg-neutral-50 flex flex-col" style={{ minHeight: 0 }}>
          <div className={`measure space-y-5 ${isEmpty ? 'flex-1 flex flex-col' : ''}`}>
            {!isEmpty &&
              messages.map((msg, index) => (
                <ChatMessageItem
                  key={index}
                  msg={msg}
                  index={index}
                  isLastModel={index === lastModelIdx}
                  isLoading={isLoading}
                  userTyping={inputValue.trim().length > 0}
                  justFinished={justFinished}
                  t={t}
                  uiLang={uiLang}
                  conversationId={conversationId}
                  onRetryLast={retryLast}
                  onPreviewDoc={setPreviewDoc}
                  onOpenSetupSheet={setActiveSetupSheet}
                  onQuickFollowup={handleQuickFollowup}
                />
              ))}

            {isEmpty && !isLoading && (
              <EmptyChatView
                t={t}
                uiLang={uiLang}
                uploadsDisabled={!FILE_UPLOADS_ENABLED}
                christmasMode={christmasMode}
                userTyping={inputValue.trim().length > 0}
                onUploadClick={handleTriggerFile}
                onQuickSubmit={(prompt) => { void executeSubmit(prompt, null); }}
              />
            )}

            {isLoading && pipeline && (
              <div className="animate-fade-in flex gap-3 sm:gap-4 items-start">
                <div className="flex flex-col items-center gap-1.5 mt-0.5 shrink-0">
                  <FredAvatar
                    mood={streamingText ? 'explaining' : 'thinking'}
                    streamText={streamingText}
                    size={108}
                    shape="rounded"
                  />
                  <span className="text-[11px] font-bold text-neutral-500">
                    {streamingText
                      ? (uiLang === 'de' ? 'Fred spricht…' : 'Fred explaining…')
                      : (uiLang === 'de' ? 'Fred überlegt…' : 'Fred thinking…')}
                  </span>
                </div>
                {streamingText ? (
                  <div className="flex-1 min-w-0 bg-white border border-neutral-200/90 border-t-2 border-t-red-600 rounded-2xl px-4 sm:px-6 py-4 shadow-xs space-y-2.5">
                    <ThinkingIndicator pipeline={pipeline} fallback={t.waitTitle} />
                    <MessageText
                      text={streamingText}
                      onPreviewImage={(url, name) => setPreviewDoc({ url, type: 'image', name })}
                    />
                    <span className="inline-block w-1.5 h-4 bg-red-600 animate-pulse align-middle rounded-xs" />
                  </div>
                ) : (
                  <div className="pt-2 flex-1 min-w-0 max-w-md space-y-3">
                    <ThinkingIndicator pipeline={pipeline} fallback={t.waitTitle} />
                    <FactCarousel lang={uiLang} />
                  </div>
                )}
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>
        </div>

        {showVoice && isLoggedIn ? (
          <Suspense fallback={null}>
            <VoiceLiveModal
              uiLang={uiLang}
              selectedMachine={selectedMachine}
              recentChatContext={messages
                .slice(-6)
                .filter((m) => m.parts?.some((p) => p.text && p.text.trim()))
                .map((m, idx, arr) => {
                  const isLatestModel = idx === arr.length - 1 && m.role === 'model';
                  const limit = isLatestModel ? 4500 : 1000;
                  return `${m.role === 'user' ? 'Kunde' : 'Fred (HAINBUCH Advisor)'}: ${m.parts.map((p) => p.text || '').join(' ').trim().slice(0, limit)}`;
                })
                .join('\n')
                .slice(-9500)}
              onClose={() => setShowVoice(false)}
              onDispatchToChat={(prompt) => {
                if (isLoading) stopGeneration();
                return executeSubmit(prompt, null);
              }}
            />
          </Suspense>
        ) : (
          <ChatInputBar
            t={t}
            uiLang={uiLang}
            isLoggedIn={isLoggedIn}
            uploadsDisabled={!FILE_UPLOADS_ENABLED}
            onRequireLogin={() => setShowAuth(true)}
            isLoading={isLoading}
            atBottom={atBottom}
            onScrollToBottom={() => messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' })}
            queuedMessages={queuedMessages}
            onRemoveQueuedMessage={idx => setQueuedMessages(prev => prev.filter((_, i) => i !== idx))}
            attachedFile={attachedFile}
            onRemoveAttachedFile={() => setAttachedFile(null)}
            onPreviewAttached={(url, name) => setPreviewDoc({ url, type: 'image', name, revoke: true })}
            inputValue={inputValue}
            onInputChange={setInputValue}
            onSubmit={handleSubmit}
            onStopGeneration={stopGeneration}
            onAttachClick={handleTriggerFile}
            onOpenVoice={() => { if (requireLogin()) { void triggerHaptic('medium'); setShowVoice(true); } }}
            onPasteFile={acceptDrop}
            dragging={dragging}
            setDragging={setDragging}
            christmasMode={christmasMode}
          />
        )}
      </div>

      {activeSetupSheet && (
        <Suspense fallback={null}>
          <SetupSheetModal isOpen={!!activeSetupSheet} onClose={() => setActiveSetupSheet(null)} data={activeSetupSheet} uiLang={uiLang} t={t} />
        </Suspense>
      )}

      {showRoiModal && (
        <Suspense fallback={null}>
          <RoiTimeCalculatorModal isOpen={showRoiModal} onClose={() => setShowRoiModal(false)} t={t} />
        </Suspense>
      )}

      {showAdmin && isAdmin && (
        <Suspense fallback={null}>
          <AdminDashboardModal
            isOpen={showAdmin}
            initialTab={adminInitialTab}
            onClose={() => setShowAdmin(false)}
          />
        </Suspense>
      )}

      {showAuth && (
        <Suspense fallback={null}>
          <AuthModal
            t={t}
            initialCountry={profile.country || geoCountry}
            onClose={() => setShowAuth(false)}
            onSaved={onAuthSaved}
          />
        </Suspense>
      )}

      {showChangePwd && profile.email && (
        <Suspense fallback={null}>
          <ChangePasswordModal
            t={t}
            email={profile.email}
            onClose={() => setShowChangePwd(false)}
            onSaved={(newToken) => {
              handleTokenUpdated(newToken);
              setShowChangePwd(false);
              showToast(
                uiLang === 'de'
                  ? 'Passwort wurde erfolgreich geändert.'
                  : 'Password updated successfully.'
              );
            }}
          />
        </Suspense>
      )}

      {showCountry && (
        <Suspense fallback={null}>
          <CountryLangPicker t={t} country={profile.country} lang={uiLang} onClose={() => setShowCountry(false)} onPick={handleCountryPick} />
        </Suspense>
      )}

      {showHistory && (
        <Suspense fallback={null}>
          <HistorySidebar
            open={showHistory}
            t={t}
            uiLang={uiLang}
            items={histItems}
            loading={histLoading}
            loadingMore={histLoadingMore}
            hasMore={histHasMore}
            query={histQuery}
            activeId={conversationId}
            onClose={() => setShowHistory(false)}
            onQueryChange={setHistQuery}
            onLoadMore={() => { void loadMoreHist(); }}
            onOpen={id => { void openConversation(id); }}
            onRename={handleRenameHist}
            onDelete={handleDeleteHist}
            onNew={() => { resetChat(); setShowHistory(false); }}
          />
        </Suspense>
      )}

      {previewDoc && (
        <div
          className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-6 animate-fade-in"
          onClick={closePreviewDoc}
        >
          <div
            className="relative max-w-5xl w-full max-h-[90vh] flex flex-col items-center"
            role="dialog"
            aria-modal="true"
            aria-label={previewDoc.name || (previewDoc.type === 'pdf' ? t.pdfDoc : t.drawingDoc)}
            onClick={e => e.stopPropagation()}
          >
            <div className="w-full flex items-center justify-between mb-2 gap-2">
              <span className="text-xs text-white/70 font-medium truncate">
                {previewDoc.name || (previewDoc.type === 'pdf' ? t.pdfDoc : t.drawingDoc)}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                {previewDoc.type === 'pdf' && (
                  <a
                    href={previewDoc.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="px-3 py-1.5 text-xs font-semibold text-white bg-red-600 hover:bg-red-700 sm:bg-white/15 sm:hover:bg-white/25 rounded-lg transition-colors flex items-center gap-1.5"
                  >
                    <span>{t.openNewTab}</span>
                    <ExternalLink size={12} />
                  </a>
                )}
                <button
                  type="button"
                  onClick={closePreviewDoc}
                  className="text-white/80 hover:text-white bg-white/10 hover:bg-white/20 rounded-full p-1.5 transition-colors cursor-pointer"
                  title={t.close}
                  aria-label={t.close}
                >
                  <X size={18} />
                </button>
              </div>
            </div>
            {previewDoc.type === 'image' ? (
              <img
                src={previewDoc.url}
                alt={previewDoc.name || t.drawingDoc}
                className="max-h-[85vh] max-w-full rounded-xl shadow-2xl object-contain bg-white border border-neutral-800"
              />
            ) : (
              <>
                <p className="sm:hidden text-[11px] text-white/80 mb-2 text-center">{t.pdfMobileHint}</p>
                <iframe
                  src={previewDoc.url}
                  title={previewDoc.name || t.pdfDoc}
                  className="w-full h-[78vh] sm:h-[82vh] rounded-xl shadow-2xl bg-white border border-neutral-700"
                />
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
