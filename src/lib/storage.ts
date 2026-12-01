// Centralized, quota-safe browser storage registry & byte-budget utilities
export const STORAGE_KEYS = {
  PROFILE: 'hb-profile-v1',
  GUEST_DRAFT: 'hb-guest-draft-v1',
  CUSTOM_MACHINES: 'hainbuch_custom_machines',
  LEGACY_UI_LANG: 'ui-lang',
} as const;

export const DRAFT_MAX_BYTES = 256 * 1024; // 256 KB strict cap for guest draft storage

export function utf8ByteLength(str: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).length;
  }
  return str.length * 2;
}

export function safeGetItem(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function safeSetItem(key: string, value: string): boolean {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

export function safeRemoveItem(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    /* ignore */
  }
}
