/**
 * Utilitaires d'internationalisation (FR / EN) — zero dependance externe.
 *
 * La langue se resout sans jamais ecrire en stockage au chargement :
 *  1. parametre d'URL `?lang=en` ou `?lang=fr` (prioritaire, partageable) ;
 *  2. preference deja enregistree par l'utilisateur (`occulter.prefs.v1`) ;
 *  3. francais par defaut.
 */

import type { Locale } from '../core/types.ts';
import { LEGACY_STORAGE_KEYS, STORAGE_KEYS, parsePreferences } from '../core/storage.ts';

/** Selectionne la chaine correspondant a la langue courante. */
export function tr(locale: Locale, fr: string, en: string): string {
  return locale === 'en' ? en : fr;
}

/** Lit `?lang=en` ou `?lang=fr` depuis une chaine de requete URL. */
export function parseLocaleParam(search: string): Locale | null {
  const params = new URLSearchParams(search);
  const raw = params.get('lang')?.trim().toLowerCase();
  if (raw === 'en' || raw === 'fr') return raw;
  return null;
}

/**
 * Lit la langue enregistree dans `localStorage` sans jamais y ecrire.
 * Utilise par `rssi.html`, qui ne monte ni controleur ni persistance.
 */
export function readStoredLocaleReadOnly(): Locale | null {
  try {
    const raw =
      localStorage.getItem(STORAGE_KEYS.prefs) ??
      localStorage.getItem(LEGACY_STORAGE_KEYS.prefs);
    if (raw === null || raw === '') return null;
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return null;
    const candidate = (parsed as Record<string, unknown>)['locale'];
    if (candidate === 'en' || candidate === 'fr') return parsePreferences(parsed).locale;
    return null;
  } catch {
    return null;
  }
}

/** Formate un poids en octets selon la langue. */
export function formatBytes(bytes: number, locale: Locale = 'fr'): string {
  if (bytes < 1024) return `${String(bytes)} ${locale === 'en' ? 'B' : 'o'}`;
  return `${(bytes / 1024).toFixed(1)} ${locale === 'en' ? 'KB' : 'ko'}`;
}

/** Ajoute `?lang=en` aux liens internes quand l'interface est en anglais. */
export function localizedHref(baseHref: string, locale: Locale): string {
  if (locale !== 'en') return baseHref;
  const [pathPart, hashPart] = baseHref.split('#');
  const hash = hashPart === undefined ? '' : `#${hashPart}`;
  return `${pathPart ?? baseHref}?lang=en${hash}`;
}
