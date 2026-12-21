import React, { useState, useEffect, useCallback, useRef } from 'react';
import {
  X,
  ShieldCheck,
  RefreshCw,
  Users,
  MessageSquare,
  Mic,
  FileBarChart2,
  Clock,
  AlertTriangle,
  CheckCircle2,
  ArrowLeft,
  Bell,
  Search,
  Server,
  Sparkles,
} from 'lucide-react';
import { apiJson } from '../lib/apiClient';

interface DailyTotals {
  usersTotal: number;
  newUsersToday: number;
  activeUsersToday: number;
  activeColleaguesToday: number;
  questionsToday: number;
  colleagueQuestionsToday: number;
  voiceSessionsToday: number;
  avgDurationMs: number;
  maxDurationMs: number;
  errorsToday: number;
}

interface DailySummary {
  date: string;
  timezone: string;
  generatedAt: string;
  totals: DailyTotals;
  newUsers: { email: string; displayName: string; createdAt: string }[];
  activeUsers: { email: string; displayName: string; isAdmin: boolean; questions: number; conversations: number }[];
  intents: Record<string, number>;
  models: Record<string, number>;
  voiceSessions: { startedAt: string; durationMs: number; turns: number }[];
  highlights: {
    conversationId: string;
    email: string;
    displayName: string;
    isAdmin: boolean;
    question: string;
    answerPreview: string;
    model: string;
    durationMs: number;
    createdAt: string;
  }[];
}

interface AdminUserRow {
  id: string;
  email: string;
  display_name: string;
  country_code: string;
  ui_lang: string;
  created_at: string;
  last_seen: string;
  conversation_count: number;
  question_count: number;
  isAdmin: boolean;
}

interface AdminConvRow {
  id: string;
  user_id: string;
  email: string;
  display_name: string;
  title: string;
  ui_lang: string;
  country_code: string;
  message_count: number;
  created_at: string;
  updated_at: string;
  isAdmin: boolean;
}

interface AdminOverview {
  generatedAt: string;
  adminEmail: string;
  today: DailySummary;
  users: AdminUserRow[];
  conversations: AdminConvRow[];
  voiceRecent: { startedAt: string; durationMs: number; turns: number }[];
  system: {
    modelId: string;
    reasoningEffort: string;
    uptimeSec: number;
    rssMb: number;
    push: { users: number; devices: number };
    db: { users: number; conversations: number; messages: number; activeSessions: number; dbBytes: number } | null;
  };
}

interface ConvDetail {
  conversation: AdminConvRow;
  messages: {
    id: string;
    role: string;
    content: string;
    model: string;
    duration_ms: number;
    created_at: string;
  }[];
}

interface ReportsPayload {
  todayDate: string;
  liveToday: DailySummary;
  saved: DailySummary[];
}

type TabKey = 'chats' | 'reports' | 'users' | 'system';

function formatBerlinDateTime(raw: string): string {
  if (!raw) return '—';
  // SQLite datetime('now') is UTC without 'Z'
  const iso = raw.includes('T') ? raw : `${raw.replace(' ', 'T')}Z`;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return raw;
  return new Intl.DateTimeFormat('de-DE', {
    timeZone: 'Europe/Berlin',
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

function formatDuration(ms: number): string {
  if (!ms || ms <= 0) return '—';
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
}

function formatUptime(sec: number): string {
  if (!sec || sec <= 0) return '—';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

export default function AdminDashboardModal({
  isOpen,
  initialTab = 'chats',
  onClose,
}: {
  isOpen: boolean;
  initialTab?: TabKey;
  onClose: () => void;
}) {
  const [tab, setTab] = useState<TabKey>(initialTab);
  const [overview, setOverview] = useState<AdminOverview | null>(null);
  const [reports, setReports] = useState<ReportsPayload | null>(null);
  const [selectedReport, setSelectedReport] = useState<DailySummary | null>(null);
  const [convDetail, setConvDetail] = useState<ConvDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [genBusy, setGenBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [onlyColleagues, setOnlyColleagues] = useState(true);
  const [search, setSearch] = useState('');
  const [autoRefresh, setAutoRefresh] = useState(true);
  const convSeqRef = useRef(0);

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const [ov, rep] = await Promise.all([
        apiJson<AdminOverview>('/api/admin/overview', { timeoutMs: 12000, retryTransient: true }),
        apiJson<ReportsPayload>('/api/admin/reports', { timeoutMs: 12000, retryTransient: true }),
      ]);
      setOverview(ov);
      setReports(rep);
    } catch (err: any) {
      setError(err?.message || 'Admin-Daten konnten nicht geladen werden.');
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!isOpen) return;
    setTab(initialTab);
    void loadData(false);
  }, [isOpen, initialTab, loadData]);

  useEffect(() => {
    if (!isOpen || !autoRefresh) return;
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      void loadData(true);
    }, 30_000);
    return () => window.clearInterval(id);
  }, [isOpen, autoRefresh, loadData]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (convDetail) setConvDetail(null);
        else onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, convDetail, onClose]);

  const openConversation = async (id: string) => {
    const seq = ++convSeqRef.current;
    setDetailLoading(true);
    setError(null);
    try {
      const detail = await apiJson<ConvDetail>(`/api/admin/conversation/${encodeURIComponent(id)}`, {
        timeoutMs: 12000,
        retryTransient: true,
      });
      if (seq === convSeqRef.current) setConvDetail(detail);
    } catch (err: any) {
      if (seq === convSeqRef.current) setError(err?.message || 'Chat konnte nicht geladen werden.');
    } finally {
      if (seq === convSeqRef.current) setDetailLoading(false);
    }
  };

  const handleGenerateReport = async (sendPush: boolean) => {
    setGenBusy(true);
    setNotice(null);
    setError(null);
    try {
      const res = await apiJson<{ ok: boolean; summary: DailySummary; pushSent: number }>('/api/admin/reports/generate', {
        method: 'POST',
        body: JSON.stringify({ sendPush }),
        timeoutMs: 15000,
        retryTransient: false,
      });
      setSelectedReport(res.summary);
      setNotice(
        sendPush
          ? `Tagesbericht ${res.summary.date} gespeichert · Push an ${res.pushSent} Gerät(e) gesendet.`
          : `Tagesbericht ${res.summary.date} gespeichert.`
      );
      await loadData(true);
    } catch (err: any) {
      setError(err?.message || 'Tagesbericht konnte nicht erstellt werden.');
    } finally {
      setGenBusy(false);
    }
  };

  if (!isOpen) return null;

  const totals = overview?.today?.totals;
  const filteredConvs = (overview?.conversations || []).filter((c) => {
    if (onlyColleagues && c.isAdmin) return false;
    if (!search.trim()) return true;
    const q = search.toLowerCase();
    return (
      String(c.email || '').toLowerCase().includes(q) ||
      String(c.title || '').toLowerCase().includes(q) ||
      String(c.display_name || '').toLowerCase().includes(q)
    );
  });

  const activeReport = selectedReport || reports?.liveToday || overview?.today || null;

  return (
    <div
      className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4 animate-fade-in"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="HAINBUCH Admin Live-Monitor"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-5xl h-[92vh] sm:h-[88vh] bg-white rounded-2xl border border-neutral-200 shadow-2xl flex flex-col overflow-hidden"
      >
        {/* Top Bar */}
        <div className="px-4 sm:px-6 py-3.5 border-b border-neutral-200 bg-neutral-950 text-white flex items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-xl bg-red-600 flex items-center justify-center shrink-0">
              <ShieldCheck size={17} />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="text-sm sm:text-base font-bold tracking-tight truncate">
                  Admin Live-Monitor
                </h2>
                {overview?.system?.modelId && (
                  <span className="hidden sm:inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-white/10 text-neutral-200">
                    <Sparkles size={10} className="text-red-400" />
                    {overview.system.modelId} ({overview.system.reasoningEffort})
                  </span>
                )}
              </div>
              <p className="text-[11px] text-neutral-400 truncate">
                {overview?.generatedAt
                  ? `Stand ${formatBerlinDateTime(overview.generatedAt)} · Täglicher Bericht um 18:00 Uhr`
                  : 'Lade Live-Daten vom Server…'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setAutoRefresh((v) => !v)}
              title="Auto-Aktualisierung alle 30 Sekunden"
              className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 h-8 rounded-lg text-[11px] font-semibold transition-colors cursor-pointer ${
                autoRefresh ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/30' : 'bg-white/10 text-neutral-300'
              }`}
            >
              <span className={`w-1.5 h-1.5 rounded-full ${autoRefresh ? 'bg-emerald-400 animate-pulse' : 'bg-neutral-500'}`} />
              Live 30s
            </button>
            <button
              type="button"
              onClick={() => { void loadData(false); }}
              disabled={loading}
              title="Jetzt aktualisieren"
              className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition-colors cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} />
            </button>
            <button
              type="button"
              onClick={onClose}
              title="Schließen"
              className="w-8 h-8 rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center text-white transition-colors cursor-pointer"
            >
              <X size={16} />
            </button>
          </div>
        </div>

        {/* KPI Strip */}
        <div className="px-4 sm:px-6 py-3 bg-neutral-50 border-b border-neutral-200 grid grid-cols-2 sm:grid-cols-4 gap-2.5 shrink-0">
          <div className="bg-white rounded-xl border border-neutral-200/90 px-3 py-2.5">
            <div className="text-[11px] font-medium text-neutral-500 flex items-center gap-1">
              <Users size={12} className="text-red-600" /> Kollegen heute
            </div>
            <div className="mt-0.5 flex items-baseline gap-1.5">
              <span className="text-xl font-black text-neutral-900">{totals?.activeColleaguesToday ?? '—'}</span>
              <span className="text-[11px] text-neutral-500">({totals?.colleagueQuestionsToday ?? 0} Fragen)</span>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-neutral-200/90 px-3 py-2.5">
            <div className="text-[11px] font-medium text-neutral-500 flex items-center gap-1">
              <MessageSquare size={12} className="text-red-600" /> Accounts gesamt
            </div>
            <div className="mt-0.5 flex items-baseline gap-1.5">
              <span className="text-xl font-black text-neutral-900">{totals?.usersTotal ?? '—'}</span>
              {totals && totals.newUsersToday > 0 && (
                <span className="text-[11px] font-semibold text-emerald-700">+{totals.newUsersToday} heute</span>
              )}
            </div>
          </div>

          <div className="bg-white rounded-xl border border-neutral-200/90 px-3 py-2.5">
            <div className="text-[11px] font-medium text-neutral-500 flex items-center gap-1">
              <Clock size={12} className="text-red-600" /> Antwortzeit Ø
            </div>
            <div className="mt-0.5 flex items-baseline gap-1.5">
              <span className="text-xl font-black text-neutral-900">
                {totals ? formatDuration(totals.avgDurationMs) : '—'}
              </span>
              <span className="text-[11px] text-neutral-500">Voice: {totals?.voiceSessionsToday ?? 0}</span>
            </div>
          </div>

          <div className="bg-white rounded-xl border border-neutral-200/90 px-3 py-2.5">
            <div className="text-[11px] font-medium text-neutral-500 flex items-center gap-1">
              <Server size={12} className="text-red-600" /> Status & Fehler
            </div>
            <div className="mt-0.5 flex items-baseline gap-1.5">
              <span className={`text-xl font-black ${(totals?.errorsToday ?? 0) === 0 ? 'text-emerald-700' : 'text-red-600'}`}>
                {totals?.errorsToday ?? 0}
              </span>
              <span className="text-[11px] text-neutral-500">
                Fehler · {overview?.system?.rssMb ?? 0} MB
              </span>
            </div>
          </div>
        </div>

        {/* Navigation Tabs */}
        <div className="px-4 sm:px-6 pt-2.5 border-b border-neutral-200 bg-white flex items-center gap-1 overflow-x-auto shrink-0">
          {(
            [
              { id: 'chats', label: 'Live-Chats', icon: MessageSquare },
              { id: 'reports', label: 'Tagesberichte (18:00)', icon: FileBarChart2 },
              { id: 'users', label: `Nutzer (${overview?.users?.length ?? 0})`, icon: Users },
              { id: 'system', label: 'Voice & System', icon: Mic },
            ] as const
          ).map((item) => {
            const Icon = item.icon;
            const active = tab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => { setTab(item.id); setConvDetail(null); }}
                className={`flex items-center gap-1.5 px-3 py-2 text-xs font-semibold border-b-2 whitespace-nowrap transition-colors cursor-pointer ${
                  active
                    ? 'border-red-600 text-red-700'
                    : 'border-transparent text-neutral-500 hover:text-neutral-900'
                }`}
              >
                <Icon size={13} />
                {item.label}
              </button>
            );
          })}
        </div>

        {/* Alerts */}
        {(error || notice) && (
          <div className="px-4 sm:px-6 pt-3 shrink-0 space-y-2">
            {error && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-red-50 border border-red-200 text-xs text-red-800">
                <AlertTriangle size={14} className="shrink-0" />
                <span>{error}</span>
              </div>
            )}
            {notice && (
              <div className="flex items-center gap-2 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
                <CheckCircle2 size={14} className="shrink-0" />
                <span>{notice}</span>
              </div>
            )}
          </div>
        )}

        {/* Main Scrollable Content */}
        <div className="flex-1 overflow-y-auto scroll-thin p-4 sm:p-6 bg-neutral-50/60">
          {/* TAB 1: LIVE CHATS */}
          {tab === 'chats' && (
            convDetail ? (
              <div className="space-y-4">
                <div className="flex items-center justify-between gap-2 pb-3 border-b border-neutral-200">
                  <button
                    type="button"
                    onClick={() => setConvDetail(null)}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-neutral-700 hover:text-red-700 cursor-pointer"
                  >
                    <ArrowLeft size={14} /> Zurück zur Übersicht
                  </button>
                  <div className="text-right min-w-0">
                    <div className="text-xs font-bold text-neutral-900 truncate">{convDetail.conversation.email || 'Unbekannt'}</div>
                    <div className="text-[11px] text-neutral-500">{formatBerlinDateTime(convDetail.conversation.updated_at)}</div>
                  </div>
                </div>

                <div className="space-y-3">
                  {convDetail.messages.map((m) => (
                    <div
                      key={m.id}
                      className={`rounded-2xl p-3.5 sm:p-4 border text-xs sm:text-[13px] leading-relaxed whitespace-pre-wrap break-words ${
                        m.role === 'user'
                          ? 'bg-neutral-900 text-white border-neutral-800 ml-4 sm:ml-10'
                          : 'bg-white text-neutral-800 border-neutral-200 mr-2 sm:mr-6'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2 mb-1.5 text-[10px] font-semibold uppercase tracking-wider opacity-70">
                        <span>{m.role === 'user' ? `Frage (${String(convDetail.conversation.email || 'Unbekannt').split('@')[0]})` : 'Fred Antwort'}</span>
                        <span>
                          {formatBerlinDateTime(m.created_at)}
                          {m.model ? ` · ${m.model}` : ''}
                          {m.duration_ms > 0 ? ` · ${formatDuration(m.duration_ms)}` : ''}
                        </span>
                      </div>
                      <div>{m.content}</div>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 bg-white border border-neutral-200 rounded-xl p-1">
                    <button
                      type="button"
                      onClick={() => setOnlyColleagues(true)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                        onlyColleagues ? 'bg-red-600 text-white' : 'text-neutral-600 hover:bg-neutral-100'
                      }`}
                    >
                      Nur Kollegen
                    </button>
                    <button
                      type="button"
                      onClick={() => setOnlyColleagues(false)}
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-colors cursor-pointer ${
                        !onlyColleagues ? 'bg-neutral-900 text-white' : 'text-neutral-600 hover:bg-neutral-100'
                      }`}
                    >
                      Alle (inkl. Admin)
                    </button>
                  </div>

                  <div className="relative flex-1 min-w-[200px] max-w-xs">
                    <Search size={13} className="text-neutral-400 absolute left-3 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={search}
                      onChange={(e) => setSearch(e.target.value)}
                      placeholder="Nach Kollege oder Frage suchen…"
                      className="w-full pl-8 pr-3 h-9 rounded-xl bg-white border border-neutral-200 text-xs focus:outline-none focus:border-red-500"
                    />
                  </div>
                </div>

                {detailLoading && (
                  <div className="text-xs text-neutral-500 py-2">Lade Gesprächsverlauf…</div>
                )}

                <div className="space-y-2">
                  {filteredConvs.length === 0 ? (
                    <div className="bg-white rounded-2xl border border-neutral-200 p-8 text-center text-xs text-neutral-500">
                      Keine passenden Chats gefunden.
                    </div>
                  ) : (
                    filteredConvs.map((c) => (
                      <button
                        key={c.id}
                        type="button"
                        onClick={() => { void openConversation(c.id); }}
                        className="w-full text-left bg-white hover:bg-red-50/40 border border-neutral-200 hover:border-red-300 rounded-xl p-3 sm:p-3.5 transition-all cursor-pointer group"
                      >
                        <div className="flex items-center justify-between gap-2 mb-1">
                          <div className="flex items-center gap-2 min-w-0">
                            <span className="text-xs font-bold text-neutral-900 truncate">{c.email || 'Unbekannt'}</span>
                            {String(c.email || '').toLowerCase().endsWith('@hainbuch.de') && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-red-50 text-red-700 border border-red-200 shrink-0">
                                HAINBUCH
                              </span>
                            )}
                            {c.isAdmin && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-neutral-100 text-neutral-600 shrink-0">
                                Admin
                              </span>
                            )}
                          </div>
                          <span className="text-[11px] text-neutral-400 shrink-0">
                            {formatBerlinDateTime(c.updated_at)}
                          </span>
                        </div>
                        <p className="text-xs text-neutral-600 line-clamp-2 group-hover:text-neutral-900">
                          {c.title || '(Ohne Titel)'}
                        </p>
                      </button>
                    ))
                  )}
                </div>
              </div>
            )
          )}

          {/* TAB 2: DAILY REPORTS (18:00) */}
          {tab === 'reports' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-neutral-200 rounded-2xl p-3.5">
                <div>
                  <div className="text-xs font-bold text-neutral-900">Automatischer Tagesbericht — täglich 18:00 Uhr</div>
                  <div className="text-[11px] text-neutral-500">
                    Wird automatisch jeden Tag um 18:00 Uhr (MEZ/MESZ) gespeichert und als Push an deine aktivierten Geräte ({overview?.system?.push?.devices ?? 0}) gesendet.
                  </div>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    disabled={genBusy}
                    onClick={() => { void handleGenerateReport(false); }}
                    className="px-3 h-8 rounded-xl bg-neutral-900 hover:bg-neutral-800 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    Jetzt speichern
                  </button>
                  <button
                    type="button"
                    disabled={genBusy}
                    onClick={() => { void handleGenerateReport(true); }}
                    className="inline-flex items-center gap-1.5 px-3 h-8 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                  >
                    <Bell size={12} /> Test-Push senden
                  </button>
                </div>
              </div>

              {/* Saved date selector pills */}
              <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
                {reports?.liveToday && (
                  <button
                    type="button"
                    onClick={() => setSelectedReport(null)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-semibold border whitespace-nowrap cursor-pointer ${
                      (!selectedReport || activeReport?.date === reports.liveToday.date)
                        ? 'bg-red-600 text-white border-red-600'
                        : 'bg-white text-neutral-700 border-neutral-200 hover:border-red-300'
                    }`}
                  >
                    Heute Live ({reports.liveToday.date})
                  </button>
                )}
                {(reports?.saved || [])
                  .filter((r) => r.date !== reports?.liveToday?.date)
                  .map((r) => (
                    <button
                      key={r.date}
                      type="button"
                      onClick={() => setSelectedReport(r)}
                      className={`px-3 py-1.5 rounded-xl text-xs font-semibold border whitespace-nowrap cursor-pointer ${
                        activeReport?.date === r.date
                          ? 'bg-neutral-900 text-white border-neutral-900'
                          : 'bg-white text-neutral-700 border-neutral-200 hover:border-neutral-400'
                      }`}
                    >
                      {r.date} ({r.totals.colleagueQuestionsToday})
                    </button>
                  ))}
              </div>

              {activeReport && (
                <div className="space-y-3">
                  <div className="bg-white rounded-2xl border border-neutral-200 p-4 space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-sm font-bold text-neutral-900">Tagesbericht {activeReport.date}</h3>
                      <span className="text-[11px] text-neutral-400">
                        Erstellt: {formatBerlinDateTime(activeReport.generatedAt)}
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
                      <div className="rounded-xl bg-neutral-50 p-2.5 border border-neutral-200/70">
                        <div className="text-[10px] text-neutral-500">Aktive Kollegen</div>
                        <div className="text-base font-black text-neutral-900">{activeReport.totals.activeColleaguesToday}</div>
                      </div>
                      <div className="rounded-xl bg-neutral-50 p-2.5 border border-neutral-200/70">
                        <div className="text-[10px] text-neutral-500">Kollegen-Fragen</div>
                        <div className="text-base font-black text-neutral-900">{activeReport.totals.colleagueQuestionsToday}</div>
                      </div>
                      <div className="rounded-xl bg-neutral-50 p-2.5 border border-neutral-200/70">
                        <div className="text-[10px] text-neutral-500">Neue Accounts</div>
                        <div className="text-base font-black text-emerald-700">{activeReport.totals.newUsersToday}</div>
                      </div>
                      <div className="rounded-xl bg-neutral-50 p-2.5 border border-neutral-200/70">
                        <div className="text-[10px] text-neutral-500">Voice / Fehler</div>
                        <div className="text-base font-black text-neutral-900">
                          {activeReport.totals.voiceSessionsToday} / {activeReport.totals.errorsToday}
                        </div>
                      </div>
                    </div>

                    {activeReport.activeUsers.length > 0 && (
                      <div>
                        <div className="text-[11px] font-bold text-neutral-500 uppercase tracking-wider mb-1.5">Aktive Nutzer</div>
                        <div className="flex flex-wrap gap-1.5">
                          {activeReport.activeUsers.map((u) => (
                            <span
                              key={u.email}
                              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-semibold border ${
                                u.isAdmin
                                  ? 'bg-neutral-100 text-neutral-600 border-neutral-200'
                                  : 'bg-red-50 text-red-800 border-red-200'
                              }`}
                            >
                              {u.email}
                              <span className="font-mono text-[11px] opacity-75">· {u.questions}</span>
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>

                  {/* Questions of the day */}
                  <div className="bg-white rounded-2xl border border-neutral-200 p-4 space-y-2.5">
                    <div className="text-xs font-bold text-neutral-900">
                      Fragen am {activeReport.date} ({activeReport.highlights.length})
                    </div>
                    {activeReport.highlights.length === 0 ? (
                      <p className="text-xs text-neutral-500">Keine Anfragen an diesem Tag.</p>
                    ) : (
                      activeReport.highlights.map((h, i) => (
                        <button
                          key={`${h.conversationId}-${i}`}
                          type="button"
                          onClick={() => {
                            setTab('chats');
                            void openConversation(h.conversationId);
                          }}
                          className="w-full text-left rounded-xl border border-neutral-200 hover:border-red-300 hover:bg-red-50/30 p-3 transition-colors cursor-pointer"
                        >
                          <div className="flex items-center justify-between gap-2 text-[11px] mb-1">
                            <span className="font-bold text-neutral-900">{h.email}</span>
                            <span className="text-neutral-400">
                              {formatBerlinDateTime(h.createdAt)}
                              {h.durationMs > 0 ? ` · ${formatDuration(h.durationMs)}` : ''}
                            </span>
                          </div>
                          <p className="text-xs font-semibold text-neutral-800">{h.question}</p>
                          {h.answerPreview && (
                            <p className="text-[11px] text-neutral-500 mt-1 line-clamp-2">{h.answerPreview}</p>
                          )}
                        </button>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB 3: USERS */}
          {tab === 'users' && (
            <div className="bg-white rounded-2xl border border-neutral-200 overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead className="bg-neutral-50 border-b border-neutral-200 text-[11px] text-neutral-500 uppercase">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">E-Mail</th>
                      <th className="px-3 py-2.5 font-semibold">Registriert</th>
                      <th className="px-3 py-2.5 font-semibold text-right">Chats</th>
                      <th className="px-4 py-2.5 font-semibold text-right">Fragen</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-neutral-100">
                    {(overview?.users || []).map((u) => (
                      <tr key={u.id} className="hover:bg-neutral-50">
                        <td className="px-4 py-2.5 font-semibold text-neutral-900">
                          <div className="flex items-center gap-1.5">
                            <span>{u.email || 'Unbekannt'}</span>
                            {String(u.email || '').toLowerCase().endsWith('@hainbuch.de') && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-red-50 text-red-700 border border-red-200">
                                HAINBUCH
                              </span>
                            )}
                            {u.isAdmin && (
                              <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-neutral-900 text-white">
                                Admin
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-3 py-2.5 text-neutral-500 whitespace-nowrap">{formatBerlinDateTime(u.created_at)}</td>
                        <td className="px-3 py-2.5 text-right font-mono">{u.conversation_count}</td>
                        <td className="px-4 py-2.5 text-right font-mono font-bold">{u.question_count}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* TAB 4: VOICE & SYSTEM */}
          {tab === 'system' && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                <div className="bg-white rounded-xl border border-neutral-200 p-3">
                  <div className="text-[11px] text-neutral-500">Primär-Modell</div>
                  <div className="text-xs font-bold text-neutral-900 mt-1">{overview?.system?.modelId || '—'}</div>
                  <div className="text-[10px] text-neutral-400">Thinking: {overview?.system?.reasoningEffort || 'low'}</div>
                </div>
                <div className="bg-white rounded-xl border border-neutral-200 p-3">
                  <div className="text-[11px] text-neutral-500">Server Uptime</div>
                  <div className="text-sm font-black text-neutral-900 mt-1">{formatUptime(overview?.system?.uptimeSec || 0)}</div>
                  <div className="text-[10px] text-neutral-400">RAM: {overview?.system?.rssMb ?? 0} MB</div>
                </div>
                <div className="bg-white rounded-xl border border-neutral-200 p-3">
                  <div className="text-[11px] text-neutral-500">SQLite Datenbank</div>
                  <div className="text-sm font-black text-neutral-900 mt-1">
                    {overview?.system?.db ? `${(overview.system.db.dbBytes / (1024 * 1024)).toFixed(1)} MB` : '—'}
                  </div>
                  <div className="text-[10px] text-neutral-400">
                    {overview?.system?.db?.messages ?? 0} Nachrichten
                  </div>
                </div>
                <div className="bg-white rounded-xl border border-neutral-200 p-3">
                  <div className="text-[11px] text-neutral-500">Push-Geräte</div>
                  <div className="text-sm font-black text-neutral-900 mt-1">{overview?.system?.push?.devices ?? 0}</div>
                  <div className="text-[10px] text-neutral-400">{overview?.system?.push?.users ?? 0} Nutzer aktiv</div>
                </div>
              </div>

              <div className="bg-white rounded-2xl border border-neutral-200 p-4 space-y-2">
                <div className="text-xs font-bold text-neutral-900">Letzte Voice-Live-Sessions</div>
                {(overview?.voiceRecent || []).length === 0 ? (
                  <p className="text-xs text-neutral-500">Noch keine Voice-Sessions protokolliert.</p>
                ) : (
                  <div className="divide-y divide-neutral-100">
                    {(overview?.voiceRecent || []).slice(0, 15).map((v, i) => (
                      <div key={i} className="py-2 flex items-center justify-between text-xs">
                        <span className="font-medium text-neutral-800">{formatBerlinDateTime(v.startedAt)}</span>
                        <span className="text-neutral-500">
                          {v.turns} Turns · <span className="font-mono font-semibold text-neutral-800">{formatDuration(v.durationMs)}</span>
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
