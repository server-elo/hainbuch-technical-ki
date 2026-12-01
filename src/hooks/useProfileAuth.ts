import { useState, useRef, useEffect } from 'react';
import { T, type UiLang } from '../i18n';
import { fetchStatus, refreshApiBase, onSessionExpired, onApiBaseChange } from '../lib/apiClient';
import { loadProfile, saveProfile, clearProfile, suggestedLangFor, type Profile } from '../lib/profile';
import { logoutSession, deleteAccount } from '../lib/historyApi';

/** Country (via Cloudflare CF-IPCountry) → UI language */
export const COUNTRY_LANG: Record<string, UiLang> = {
  DE: 'de', AT: 'de', CH: 'de', LI: 'de', LU: 'de',
  CN: 'zh', TW: 'zh', HK: 'zh', MO: 'zh', SG: 'zh',
  ES: 'es', MX: 'es', AR: 'es', CO: 'es', CL: 'es', PE: 'es',
  FR: 'fr', MC: 'fr',
  IT: 'it', SM: 'it',
  TR: 'tr',
};

export function useProfileAuth(
  onResetChat?: () => void,
  onNotify?: (msg: string) => void
) {
  const [profile, setProfile] = useState<Profile>(() => loadProfile());
  const [uiLang, setUiLang] = useState<UiLang>(() => profile.uiLangOverride || 'de');
  const [geoCountry, setGeoCountry] = useState('');
  const [llmOnline, setLlmOnline] = useState<boolean | null>(null);
  const [apiBaseVersion, setApiBaseVersion] = useState(0);
  const [showAuth, setShowAuth] = useState(false);
  const [showCountry, setShowCountry] = useState(false);

  const t = T[uiLang];
  const profileRef = useRef(profile);
  const uiLangRef = useRef(uiLang);
  const onResetChatRef = useRef(onResetChat);
  const onNotifyRef = useRef(onNotify);
  useEffect(() => { profileRef.current = profile; }, [profile]);
  useEffect(() => { uiLangRef.current = uiLang; }, [uiLang]);
  useEffect(() => { onResetChatRef.current = onResetChat; }, [onResetChat]);
  useEffect(() => { onNotifyRef.current = onNotify; }, [onNotify]);

  const isAuth = () => Boolean(profileRef.current.email || profileRef.current.token);

  // React to rotated Cloudflare tunnel URLs so already-open tabs refresh dynamic image URLs
  useEffect(() => onApiBaseChange(() => setApiBaseVersion((v) => v + 1)), []);

  // Auto-logout cleanly when a stored Bearer token is rejected with 401 'login required'
  useEffect(() => {
    return onSessionExpired(() => {
      if (!profileRef.current.token && !profileRef.current.email) return;
      clearProfile();
      const empty = loadProfile();
      profileRef.current = empty;
      setProfile(empty);
      setShowAuth(true);
      onResetChatRef.current?.();
      const isDe = uiLangRef.current === 'de';
      onNotifyRef.current?.(
        isDe
          ? 'Ihre Sitzung ist abgelaufen — bitte melden Sie sich erneut an.'
          : 'Your session has expired — please sign in again.'
      );
    });
  }, []);

  // Deduplicated /api/status poll + instant online/offline & foreground tab recovery
  useEffect(() => {
    let first = true;
    const load = async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        setLlmOnline(false);
        return;
      }
      try {
        await refreshApiBase();
        const s = await fetchStatus();
        setLlmOnline(!!s.llmOnline);
        if (!first) return;
        first = false;
        const cc = typeof s.country === 'string' ? s.country : '';
        if (cc) setGeoCountry(cc);
        let override = '';
        try { override = loadProfile().uiLangOverride || ''; } catch { /* ignore */ }
        if (override || !cc) return;
        if (COUNTRY_LANG[cc]) setUiLang(COUNTRY_LANG[cc]);
        else setUiLang('en');
      } catch {
        setLlmOnline(false);
      }
    };
    void load();
    const id = setInterval(() => {
      if (document.visibilityState === 'visible') void load();
    }, 60_000);
    const onVis = () => { if (document.visibilityState === 'visible') void load(); };
    const onOnline = () => { void load(); };
    const onOffline = () => { setLlmOnline(false); };
    document.addEventListener('visibilitychange', onVis);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Sync uiLang with localStorage for apiHeaders
  useEffect(() => {
    try { localStorage.setItem('ui-lang', uiLang); } catch { /* ignore */ }
  }, [uiLang]);

  const handleAuthSaved = (r: { email: string; displayName: string; country: string; token: string }) => {
    const next: Profile = {
      ...profile,
      email: r.email,
      displayName: r.displayName,
      country: r.country || profile.country || geoCountry,
      token: r.token,
    };
    profileRef.current = next;
    if (!next.uiLangOverride) {
      const s = (next.country && suggestedLangFor(next.country))
        || (geoCountry && COUNTRY_LANG[geoCountry]) || null;
      if (s) setUiLang(s);
    }
    setProfile(next);
    saveProfile(next);
    setShowAuth(false);
  };

  const handleLogout = () => {
    void logoutSession();
    clearProfile();
    setProfile(loadProfile());
    if (onResetChat) onResetChat();
  };

  const handleDeleteAccount = async (): Promise<boolean> => {
    const ok = await deleteAccount();
    if (ok) {
      clearProfile();
      setProfile(loadProfile());
      if (onResetChat) onResetChat();
    }
    return ok;
  };

  const handleCountryPick = (country: string, lang: UiLang) => {
    setUiLang(lang);
    const next: Profile = { ...profile, country, uiLangOverride: lang };
    setProfile(next);
    saveProfile(next);
  };

  return {
    profile,
    setProfile,
    uiLang,
    setUiLang,
    geoCountry,
    llmOnline,
    apiBaseVersion,
    t,
    showAuth,
    setShowAuth,
    showCountry,
    setShowCountry,
    isAuth,
    handleAuthSaved,
    handleLogout,
    handleDeleteAccount,
    handleCountryPick,
  };
}

export default useProfileAuth;
