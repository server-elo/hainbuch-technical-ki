import React, { useState, useEffect } from 'react';
import { AlertTriangle, RotateCcw } from 'lucide-react';
import { T, type UiLang } from '../../i18n';
import type { ApiErrorKind } from '../../lib/apiClient';

/** Live countdown from Retry-After seconds ("in 42 Min" / "in 3 Std 12 Min"). */
export function RetryCountdown({ sec, t }: { sec: number; t: (typeof T)[keyof typeof T] }) {
  const [left, setLeft] = useState(sec);
  useEffect(() => {
    setLeft(sec);
    if (sec <= 0) return;
    const id = setInterval(() => setLeft(s => (s <= 1 ? 0 : s - 1)), 1000);
    return () => clearInterval(id);
  }, [sec]);
  if (left <= 0) return null;
  const h = Math.floor(left / 3600);
  const m = Math.ceil((left % 3600) / 60);
  const label = h > 0 ? `${h} ${t.hrsShort} ${m} ${t.minShort}` : `${m} ${t.minShort}`;
  return <span className="font-mono font-semibold">{t.retryIn} {label}</span>;
}

/** Failed or interrupted turn: red-tinted bubble with specific reason, countdown, retry button & subtle Request-ID. */
export function ErrorBubble({
  kind,
  retryAfterSec,
  requestId,
  partial,
  uiLang = 'de',
  onRetry,
  t,
}: {
  kind: ApiErrorKind;
  retryAfterSec?: number;
  requestId?: string;
  partial?: boolean;
  uiLang?: UiLang;
  onRetry: () => void;
  t: (typeof T)[keyof typeof T];
}) {
  const isDe = uiLang === 'de';
  const msg = (() => {
    if (partial) {
      return kind === 'timeout'
        ? (isDe ? 'Verbindung während der Antwort unterbrochen (Zeitüberschreitung) — bisheriger Teil wurde behalten.' : 'Connection stalled mid-response (timeout) — partial answer preserved above.')
        : (isDe ? 'Antwort wurde mitten im Stream unterbrochen — bisheriger Teil wurde behalten.' : 'Stream interrupted mid-response — partial answer preserved above.');
    }
    switch (kind) {
      case 'rate':
        return t.errorRate;
      case 'offline':
        return t.errorOffline;
      case 'payload_too_large':
        return t.uploadTooLarge || (isDe ? 'Anhang zu groß (max. 15 MB).' : 'Attachment too large (max. 15 MB).');
      case 'timeout':
        return isDe
          ? 'Zeitüberschreitung bei der Server-Antwort — bitte erneut versuchen.'
          : 'Server request timed out — please try again.';
      case 'unauthorized':
        return isDe
          ? 'Zugriff abgelaufen oder nicht autorisiert — bitte neu laden oder anmelden.'
          : 'Access expired or unauthorized — please reload or sign in again.';
      default:
        return `${t.errorMsg}.`;
    }
  })();

  return (
    <div className="text-sm leading-relaxed">
      <div className="flex items-start gap-2">
        <AlertTriangle size={16} className="text-red-600 shrink-0 mt-0.5" />
        <p className="text-neutral-800 font-medium">{msg}</p>
      </div>
      {kind === 'rate' && retryAfterSec !== undefined && retryAfterSec > 0 && (
        <p className="text-xs text-neutral-500 mt-1.5 ml-6">
          <RetryCountdown sec={retryAfterSec} t={t} />
        </p>
      )}
      <div className="mt-2.5 ml-6 flex flex-wrap items-center justify-between gap-2">
        <button
          onClick={onRetry}
          className="tap inline-flex items-center gap-1.5 px-3.5 py-2 bg-red-600 hover:bg-red-700 text-white text-xs font-semibold rounded-xl transition-colors shadow-sm cursor-pointer"
        >
          <RotateCcw size={13} />
          {t.retry}
        </button>
        {requestId && (
          <span className="text-[10px] font-mono text-neutral-400 select-all" title="Request-ID">
            Ref: {requestId}
          </span>
        )}
      </div>
    </div>
  );
}

export default ErrorBubble;
