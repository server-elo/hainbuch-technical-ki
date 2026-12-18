import React, { useEffect, useState } from 'react';
import { Download, Monitor, Smartphone, X } from 'lucide-react';
import type { UiLang } from '../i18n';

type PlatformKind = 'windows' | 'linux' | 'android' | 'ios' | 'mac' | 'other';

const DISMISS_KEY = 'hb_app_banner_dismissed_at_v1';
const DISMISS_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const DOWNLOAD_BASE = 'https://34-141-114-133.sslip.io/downloads';

function detectPlatform(): PlatformKind {
  if (typeof navigator === 'undefined') return 'other';
  const ua = navigator.userAgent || '';
  const plat = ((navigator as any).userAgentData?.platform || navigator.platform || '').toLowerCase();
  if (/android/i.test(ua)) return 'android';
  if (/iPhone|iPad|iPod/i.test(ua) || (plat === 'macintel' && navigator.maxTouchPoints > 1)) return 'ios';
  if (/windows|win32|win64/i.test(ua) || plat.includes('win')) return 'windows';
  if (/linux|x11/i.test(ua) || plat.includes('linux')) return 'linux';
  if (/macintosh|mac os/i.test(ua) || plat.includes('mac')) return 'mac';
  return 'other';
}

function isRunningAsApp(): boolean {
  if (typeof window === 'undefined') return true;
  if ((window as any).__TAURI_INTERNALS__) return true;
  if ((window as any).hainbuchDesktop?.isDesktop) return true;
  if ((window as any).Capacitor?.isNativePlatform?.()) return true;
  if (window.matchMedia?.('(display-mode: standalone)')?.matches) return true;
  if ((window.navigator as any)?.standalone === true) return true;
  return false;
}

export default function AppInstallBanner({ uiLang }: { uiLang: UiLang }) {
  const [visible, setVisible] = useState(false);
  const [platform, setPlatform] = useState<PlatformKind>('other');

  useEffect(() => {
    if (isRunningAsApp()) return;
    try {
      const raw = localStorage.getItem(DISMISS_KEY);
      if (raw && Date.now() - Number(raw) < DISMISS_TTL_MS) return;
    } catch {}
    setPlatform(detectPlatform());
    setVisible(true);
  }, []);

  if (!visible) return null;

  const isDe = uiLang === 'de';
  const dismiss = () => {
    setVisible(false);
    try {
      localStorage.setItem(DISMISS_KEY, String(Date.now()));
    } catch {}
  };

  let headline = isDe
    ? 'HAINBUCH Technical Advisor als App verfügbar'
    : 'HAINBUCH Technical Advisor App available';
  let shortHeadline = isDe ? 'HAINBUCH App' : 'HAINBUCH App';
  let sub = isDe
    ? 'Für Windows (.exe), macOS (.dmg), Linux (.AppImage/.deb), Android (.apk) und iPhone.'
    : 'Available for Windows (.exe), macOS (.dmg), Linux (.AppImage/.deb), Android (.apk), and iPhone.';
  let primaryLabel = isDe ? 'Downloads öffnen' : 'Open Downloads';
  let shortPrimaryLabel = isDe ? 'Downloads' : 'Downloads';
  let primaryHref = '/downloads/';
  let primaryDownload = false;
  let showSecondary = false;
  let Icon = Download;

  if (platform === 'windows') {
    Icon = Monitor;
    headline = isDe
      ? 'Windows-App verfügbar — HAINBUCH Technical Advisor (.exe)'
      : 'Windows App available — HAINBUCH Technical Advisor (.exe)';
    sub = isDe
      ? 'Native Desktop-Software (nur 7,5 MB, ohne Adminrechte) mit System-Tray & Strg+Shift+F.'
      : 'Native desktop software (only 7.5 MB, no admin needed) with System Tray & Ctrl+Shift+F.';
    primaryLabel = isDe ? 'Windows .exe laden' : 'Download Windows .exe';
    primaryHref = `${DOWNLOAD_BASE}/HAINBUCH-Technical-Advisor-Setup.exe`;
    primaryDownload = true;
    showSecondary = true;
  } else if (platform === 'linux') {
    Icon = Monitor;
    headline = isDe
      ? 'Linux-App verfügbar — HAINBUCH Technical Advisor (.AppImage / .deb)'
      : 'Linux App available — HAINBUCH Technical Advisor (.AppImage / .deb)';
    sub = isDe
      ? 'Natives Ubuntu/Debian .deb-Paket (8,7 MB) oder universelles AppImage herunterladen.'
      : 'Download native Ubuntu/Debian .deb package (8.7 MB) or universal AppImage.';
    primaryLabel = isDe ? 'Linux .deb laden' : 'Download Linux .deb';
    primaryHref = `${DOWNLOAD_BASE}/HAINBUCH-Technical-Advisor.deb`;
    primaryDownload = true;
    showSecondary = true;
  } else if (platform === 'android') {
    Icon = Smartphone;
    headline = isDe
      ? 'Android-App verfügbar — HAINBUCH Technical Advisor (.apk)'
      : 'Android App available — HAINBUCH Technical Advisor (.apk)';
    shortHeadline = isDe ? 'Android-App (.apk)' : 'Android App (.apk)';
    sub = isDe
      ? 'Direkt auf deinem Android-Smartphone installieren inkl. Voice Live.'
      : 'Install directly on your Android phone including Voice Live.';
    primaryLabel = isDe ? 'Android .apk laden' : 'Download Android .apk';
    shortPrimaryLabel = isDe ? 'APK laden' : 'Get APK';
    primaryHref = `${DOWNLOAD_BASE}/HAINBUCH-Technical-Advisor.apk`;
    primaryDownload = true;
    showSecondary = true;
  } else if (platform === 'ios') {
    Icon = Smartphone;
    headline = isDe
      ? 'Als iPhone-App installieren'
      : 'Install as iPhone App';
    shortHeadline = isDe ? 'Als iPhone-App nutzen' : 'Use as iPhone App';
    sub = isDe
      ? 'Tippe in Safari unten auf Teilen (↑) → „Zum Home-Bildschirm“.'
      : 'In Safari, tap Share (↑) at the bottom → “Add to Home Screen”.';
    primaryLabel = isDe ? 'Alle Downloads' : 'All Downloads';
    shortPrimaryLabel = isDe ? 'Anleitung' : 'Guide';
    primaryHref = '/downloads/';
    primaryDownload = false;
    showSecondary = false;
  } else if (platform === 'mac') {
    Icon = Monitor;
    headline = isDe
      ? 'macOS-App verfügbar — HAINBUCH Technical Advisor (.dmg)'
      : 'macOS App available — HAINBUCH Technical Advisor (.dmg)';
    sub = isDe
      ? 'Native Universal-App (nur 18 MB) für Apple Silicon (M1–M4) & Intel Macs mit ⌘+Shift+F & Voice Live.'
      : 'Native Universal Mac app (only 18 MB) for Apple Silicon (M1–M4) & Intel with ⌘+Shift+F & Voice Live.';
    primaryLabel = isDe ? 'macOS .dmg laden' : 'Download macOS .dmg';
    primaryHref = `${DOWNLOAD_BASE}/HAINBUCH-Technical-Advisor.dmg`;
    primaryDownload = true;
    showSecondary = true;
  }

  return (
    <div
      role="status"
      className="no-print bg-neutral-50 border-b border-neutral-200/90 px-3 sm:px-6 py-2 flex items-center justify-between gap-3 text-xs z-30 shrink-0"
    >
      <div className="flex items-center gap-2.5 min-w-0">
        <span className="w-7 h-7 rounded-lg bg-red-600/10 text-red-600 flex items-center justify-center shrink-0">
          <Icon size={15} />
        </span>
        <div className="min-w-0 leading-snug">
          <div className="font-semibold text-neutral-900 truncate sm:hidden">{shortHeadline}</div>
          <div className="font-semibold text-neutral-900 truncate hidden sm:block">{headline}</div>
          <div className="text-[11px] text-neutral-500 hidden sm:block truncate">{sub}</div>
        </div>
      </div>

      <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
        <a
          href={primaryHref}
          {...(primaryDownload ? { download: '' } : {})}
          className="inline-flex items-center gap-1.5 bg-red-600 hover:bg-red-700 text-white font-semibold text-xs px-3 py-1.5 rounded-xl transition-colors no-underline whitespace-nowrap shadow-xs"
        >
          <Download size={13} className="shrink-0" />
          <span className="sm:hidden">{shortPrimaryLabel}</span>
          <span className="hidden sm:inline">{primaryLabel}</span>
        </a>
        {showSecondary && (
          <a
            href="/downloads/"
            className="hidden md:inline-flex items-center text-[11px] font-medium text-neutral-600 hover:text-neutral-950 px-2 py-1.5 rounded-lg hover:bg-neutral-200/60 transition-colors no-underline whitespace-nowrap"
          >
            {isDe ? 'Alle Optionen' : 'All options'}
          </a>
        )}
        <button
          type="button"
          onClick={dismiss}
          title={isDe ? 'Schließen' : 'Dismiss'}
          aria-label={isDe ? 'Schließen' : 'Dismiss'}
          className="p-1 text-neutral-400 hover:text-neutral-700 hover:bg-neutral-200/60 rounded-lg transition-colors cursor-pointer"
        >
          <X size={14} />
        </button>
      </div>
    </div>
  );
}
