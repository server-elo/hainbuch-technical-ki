import { useState, useRef, useEffect } from 'react';
import { T, type UiLang } from '../i18n';
import { apiFetch, refreshApiBase } from '../config';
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

export function useProfileAuth(onResetChat?: () => void) {
  const [profile, setProfile] = useState<Profile>(() => loadProfile());
  const [uiLang, setUiLang] = useState<UiLang>(() => profile.uiLangOverride || 'de');
  const [geoCountry, setGeoCountry] = useState('');
  const [llmOnline, setLlmOnline] = useState<boolean | null>(null);
  const [showAuth, setShowAuth] = useState(false);
  const [showCountry, setShowCountry] = useState(false);

  const t = T[uiLang];
  const profileRef = useRef(profile);
  useEffect(() => { profileRef.current = profile; }, [profile]);

  const isAuth = () => Boolean(profileRef.current.email || profileRef.current.token);

  // Single deduplicated /api/status poll + auto-reconnect when phone tab returns to foreground
  useEffect(() => {
    let first = true;
    const load = async () => {
      try {
        await refreshApiBase();
        const r = await apiFetch('/api/status');
        const s = await r.json();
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
    const id = setInterval(() => { void load(); }, 60000);
    const onVis = () => { if (document.visibilityState === 'visible') void load(); };
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', onVis);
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
