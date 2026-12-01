import type { UiLang } from '../i18n';
import { STORAGE_KEYS, safeGetItem, safeSetItem, safeRemoveItem } from './storage';

export interface Profile {
  email: string;
  displayName: string;
  country: string; // ISO-3166-1 alpha-2, e.g. 'DE'
  uiLangOverride: UiLang | ''; // '' = automatic (geo suggestion)
  lastLang?: UiLang | ''; // effective UI language cached in single profile key (replaces legacy 'ui-lang')
  token: string; // session token from /api/auth/sync
  consentMarketing: boolean;
}

const VALID_LANGS = new Set<UiLang>(['de', 'en', 'zh', 'es', 'fr', 'it', 'tr']);

/** HAINBUCH markets: country → suggested UI language (user can always override). */
export const COUNTRIES: { code: string; name: string; lang: UiLang }[] = [
  { code: 'DE', name: 'Deutschland', lang: 'de' },
  { code: 'AT', name: 'Österreich', lang: 'de' },
  { code: 'CH', name: 'Schweiz / Suisse', lang: 'de' },
  { code: 'LI', name: 'Liechtenstein', lang: 'de' },
  { code: 'LU', name: 'Luxembourg', lang: 'de' },
  { code: 'FR', name: 'France', lang: 'fr' },
  { code: 'BE', name: 'België / Belgique', lang: 'fr' },
  { code: 'IT', name: 'Italia', lang: 'it' },
  { code: 'ES', name: 'España', lang: 'es' },
  { code: 'MX', name: 'México', lang: 'es' },
  { code: 'AR', name: 'Argentina', lang: 'es' },
  { code: 'CO', name: 'Colombia', lang: 'es' },
  { code: 'CL', name: 'Chile', lang: 'es' },
  { code: 'PE', name: 'Perú', lang: 'es' },
  { code: 'CN', name: '中国', lang: 'zh' },
  { code: 'TW', name: '台灣', lang: 'zh' },
  { code: 'HK', name: '香港', lang: 'zh' },
  { code: 'TR', name: 'Türkiye', lang: 'tr' },
  { code: 'US', name: 'United States', lang: 'en' },
  { code: 'GB', name: 'United Kingdom', lang: 'en' },
  { code: 'IE', name: 'Ireland', lang: 'en' },
  { code: 'CA', name: 'Canada', lang: 'en' },
  { code: 'AU', name: 'Australia', lang: 'en' },
  { code: 'IN', name: 'India', lang: 'en' },
  { code: 'NL', name: 'Nederland', lang: 'en' },
  { code: 'SE', name: 'Sverige', lang: 'en' },
  { code: 'PL', name: 'Polska', lang: 'en' },
  { code: 'CZ', name: 'Česko', lang: 'en' },
  { code: 'BR', name: 'Brasil', lang: 'en' },
  { code: 'PT', name: 'Portugal', lang: 'en' },
  { code: 'JP', name: '日本', lang: 'en' },
  { code: 'KR', name: '한국', lang: 'en' },
  { code: 'AE', name: 'UAE', lang: 'en' },
  { code: 'ZA', name: 'South Africa', lang: 'en' },
];

export const LANG_NAMES: Record<UiLang, string> = {
  de: 'Deutsch', en: 'English', zh: '中文', es: 'Español',
  fr: 'Français', it: 'Italiano', tr: 'Türkçe',
};

const EMPTY: Profile = {
  email: '', displayName: '', country: '', uiLangOverride: '', lastLang: '', token: '', consentMarketing: false,
};

function sanitizeLang(v: unknown): UiLang | '' {
  return typeof v === 'string' && VALID_LANGS.has(v as UiLang) ? (v as UiLang) : '';
}

export function loadProfile(): Profile {
  try {
    const raw = safeGetItem(STORAGE_KEYS.PROFILE);
    const legacyLang = sanitizeLang(safeGetItem(STORAGE_KEYS.LEGACY_UI_LANG));
    if (!raw) {
      if (legacyLang) {
        const migrated: Profile = { ...EMPTY, lastLang: legacyLang };
        safeSetItem(STORAGE_KEYS.PROFILE, JSON.stringify(migrated));
        safeRemoveItem(STORAGE_KEYS.LEGACY_UI_LANG);
        return migrated;
      }
      return { ...EMPTY };
    }
    const p = JSON.parse(raw);
    const token = typeof p.token === 'string' ? p.token : '';
    // Email without a session token = legacy/unverified → treat as logged out
    const email = token && typeof p.email === 'string' ? p.email : '';
    const uiLangOverride = sanitizeLang(p.uiLangOverride);
    const lastLang = sanitizeLang(p.lastLang) || uiLangOverride || legacyLang;
    if (legacyLang) safeRemoveItem(STORAGE_KEYS.LEGACY_UI_LANG);
    return {
      email,
      displayName: token && typeof p.displayName === 'string' ? p.displayName : '',
      country: typeof p.country === 'string' ? p.country : '',
      uiLangOverride,
      lastLang,
      token,
      consentMarketing: !!p.consentMarketing,
    };
  } catch {
    return { ...EMPTY };
  }
}

export function saveProfile(p: Profile) {
  const normalized: Profile = {
    ...p,
    lastLang: sanitizeLang(p.lastLang) || sanitizeLang(p.uiLangOverride) || '',
  };
  safeSetItem(STORAGE_KEYS.PROFILE, JSON.stringify(normalized));
  safeRemoveItem(STORAGE_KEYS.LEGACY_UI_LANG);
}

export function saveEffectiveLang(lang: UiLang) {
  const cur = loadProfile();
  if (cur.lastLang === lang) return;
  safeSetItem(STORAGE_KEYS.PROFILE, JSON.stringify({ ...cur, lastLang: lang }));
  safeRemoveItem(STORAGE_KEYS.LEGACY_UI_LANG);
}

export function clearProfile() {
  safeRemoveItem(STORAGE_KEYS.PROFILE);
  safeRemoveItem(STORAGE_KEYS.GUEST_DRAFT);
  safeRemoveItem(STORAGE_KEYS.LEGACY_UI_LANG);
}

export function suggestedLangFor(countryCode: string): UiLang | null {
  const c = COUNTRIES.find((x) => x.code === countryCode);
  return c ? c.lang : null;
}
