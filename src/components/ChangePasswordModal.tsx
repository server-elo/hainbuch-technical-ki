import React, { useState, useEffect } from 'react';
import { X, Lock, Eye, EyeOff, Loader2, ShieldCheck } from 'lucide-react';
import { T } from '../i18n';
import { changePassword } from '../lib/historyApi';

type Strings = (typeof T)[keyof typeof T];

export default function ChangePasswordModal({
  t,
  email,
  onClose,
  onSaved,
}: {
  t: Strings;
  email: string;
  onClose: () => void;
  onSaved: (newToken: string) => void;
}) {
  const isDe = t.login === 'Anmelden';
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, busy]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError('');

    const cur = currentPassword.trim();
    const next = newPassword.trim();
    const conf = confirmPassword.trim();

    if (!next || next.length < 6) {
      setError('!PWDLEN!');
      return;
    }
    if (next !== conf) {
      setError('!MISMATCH!');
      return;
    }
    if (cur && cur === next) {
      setError('!SAME!');
      return;
    }

    setBusy(true);
    try {
      const res = await changePassword({ currentPassword: cur, newPassword: next });
      onSaved(res.token);
    } catch (err: unknown) {
      const status = (err as { status?: number }).status;
      const code = (err as { code?: string }).code;
      if (status === 401 && code === 'wrong-password') {
        setError('!WRONGPWD!');
      } else if (code === 'same-password') {
        setError('!SAME!');
      } else if (code === 'password-too-short' || status === 400) {
        setError('!PWDLEN!');
      } else {
        setError('!OFFLINE!');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={isDe ? 'Passwort ändern' : 'Change password'}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) onClose();
      }}
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-sm p-4 animate-fade-in"
    >
      <form
        onSubmit={submit}
        className="bg-white text-neutral-900 w-full max-w-sm rounded-2xl shadow-2xl border border-neutral-200 p-5 sm:p-6 max-h-[90dvh] overflow-y-auto scroll-thin"
      >
        <div className="flex items-start justify-between gap-2">
          <div>
            <h2 className="text-base font-bold tracking-tight flex items-center gap-2">
              <ShieldCheck size={17} className="text-red-600 shrink-0" />
              {isDe ? 'Passwort ändern' : 'Change password'}
            </h2>
            <p className="text-xs text-neutral-500 mt-1 truncate">{email}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            aria-label={t.cancel}
            className="p-1.5 text-neutral-400 hover:text-neutral-700 rounded-lg hover:bg-neutral-100 transition-colors cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        <label className="block mt-4 text-xs font-semibold text-neutral-600">
          <span className="flex items-center gap-1.5 mb-1">
            <Lock size={12} /> {isDe ? 'Aktuelles Passwort' : 'Current password'}
          </span>
          <div className="relative">
            <input
              type={showCurrent ? 'text' : 'password'}
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              maxLength={100}
              placeholder={isDe ? 'Aktuelles Passwort eingeben' : 'Enter current password'}
              autoComplete="current-password"
              className="w-full rounded-xl border border-neutral-300 px-3 py-2 pr-9 text-sm outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500"
            />
            <button
              type="button"
              onClick={() => setShowCurrent((v) => !v)}
              aria-label={isDe ? 'Passwort anzeigen' : 'Toggle password visibility'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-600 transition-colors cursor-pointer"
            >
              {showCurrent ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </label>

        <label className="block mt-3 text-xs font-semibold text-neutral-600">
          <span className="flex items-center gap-1.5 mb-1">
            <Lock size={12} className="text-red-600" /> {isDe ? 'Neues Passwort *' : 'New password *'}
          </span>
          <div className="relative">
            <input
              type={showNew ? 'text' : 'password'}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              maxLength={100}
              placeholder={t.passwordPlaceholderNew}
              autoComplete="new-password"
              required
              className="w-full rounded-xl border border-neutral-300 px-3 py-2 pr-9 text-sm outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500"
            />
            <button
              type="button"
              onClick={() => setShowNew((v) => !v)}
              aria-label={isDe ? 'Passwort anzeigen' : 'Toggle password visibility'}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-neutral-400 hover:text-neutral-600 transition-colors cursor-pointer"
            >
              {showNew ? <EyeOff size={15} /> : <Eye size={15} />}
            </button>
          </div>
        </label>

        <label className="block mt-3 text-xs font-semibold text-neutral-600">
          <span className="flex items-center gap-1.5 mb-1">
            <Lock size={12} /> {isDe ? 'Neues Passwort bestätigen *' : 'Confirm new password *'}
          </span>
          <input
            type={showNew ? 'text' : 'password'}
            value={confirmPassword}
            onChange={(e) => setConfirmPassword(e.target.value)}
            maxLength={100}
            placeholder={isDe ? 'Neues Passwort wiederholen' : 'Repeat new password'}
            autoComplete="new-password"
            required
            className="w-full rounded-xl border border-neutral-300 px-3 py-2 text-sm outline-none focus:border-red-500 focus:ring-1 focus:ring-red-500"
          />
        </label>

        {error && (
          <div className="mt-3 p-2.5 bg-red-50 border border-red-200 rounded-xl text-xs text-red-700 font-medium">
            {error === '!WRONGPWD!'
              ? (isDe ? 'Das aktuelle Passwort ist nicht korrekt.' : 'Your current password is incorrect.')
              : error === '!MISMATCH!'
                ? (isDe ? 'Die neuen Passwörter stimmen nicht überein.' : 'The new passwords do not match.')
                : error === '!SAME!'
                  ? (isDe ? 'Das neue Passwort muss sich vom aktuellen unterscheiden.' : 'The new password must be different from the current one.')
                  : error === '!PWDLEN!'
                    ? t.pwdShort
                    : t.errorOffline}
          </div>
        )}

        <div className="mt-4 flex gap-2">
          <button
            type="button"
            onClick={onClose}
            disabled={busy}
            className="flex-1 px-4 py-2.5 bg-neutral-100 hover:bg-neutral-200 disabled:opacity-50 text-neutral-700 text-sm font-semibold rounded-xl transition-colors cursor-pointer"
          >
            {t.cancel}
          </button>
          <button
            type="submit"
            disabled={busy}
            className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 bg-red-600 hover:bg-red-700 disabled:opacity-50 text-white text-sm font-semibold rounded-xl transition-colors shadow-sm cursor-pointer"
          >
            {busy && <Loader2 size={14} className="animate-spin" />}
            {t.save}
          </button>
        </div>
        <p className="mt-2.5 text-[10px] text-neutral-400 leading-relaxed text-center">
          {isDe
            ? 'Nach der Änderung bleiben Sie auf diesem Gerät angemeldet; ältere Sitzungen werden aus Sicherheitsgründen abgemeldet.'
            : 'You stay signed in on this device; older sessions on other devices are signed out for security.'}
        </p>
      </form>
    </div>
  );
}
