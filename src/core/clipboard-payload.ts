/**
 * Construction du payload copie vers l'IA.
 *
 * Un seul constructeur sert A LA FOIS le bouton « Copier pour IA » et
 * l'apercu en mode Brut « tel que copie ». Deux chemins distincts
 * divergeraient tot ou tard, et l'apercu mentirait sur ce qui part
 * reellement dans le presse-papiers.
 */

import type { Locale } from './types.ts';

/**
 * Consigne prefixee au payload quand l'utilisateur coche l'option.
 *
 * Formulee en imperatif et sans ambiguite : les modeles reecrivent volontiers
 * `[PRENOM_1]` en `[Prenom 1]` ou traduisent le libelle, ce qui rend la
 * re-identification partielle.
 */
export const AI_INSTRUCTION =
  'Conserve strictement les balises entre crochets [TYPE_N] sans les modifier, les traduire ni les échapper.';

export const AI_INSTRUCTION_EN =
  'Strictly preserve all bracketed placeholders [TYPE_N] without modifying, translating, or escaping them.';

export function aiInstructionForLocale(locale: Locale = 'fr'): string {
  return locale === 'en' ? AI_INSTRUCTION_EN : AI_INSTRUCTION;
}

export interface ClipboardPayloadOptions {
  /** Prefixer la consigne de preservation des balises. */
  readonly withInstruction: boolean;
  /** Langue de la consigne prefixee (par defaut `'fr'`). */
  readonly locale?: Locale;
}

/**
 * Assemble le texte exact envoye au presse-papiers.
 *
 * La consigne est separee du corps par une ligne vide : colle seule au texte,
 * elle se retrouve parfois absorbee dans la premiere phrase du prompt.
 */
export function buildClipboardPayload(
  anonymizedText: string,
  options: ClipboardPayloadOptions,
): string {
  if (!options.withInstruction) return anonymizedText;
  const instruction = aiInstructionForLocale(options.locale ?? 'fr');
  if (anonymizedText === '') return instruction;
  return `${instruction}\n\n${anonymizedText}`;
}

/** Resultat d'une tentative de copie, pour l'annonce `aria-live`. */
export type CopyOutcome =
  | { readonly ok: true; readonly characters: number }
  | { readonly ok: false; readonly reason: string };

/**
 * Copie dans le presse-papiers en degradant proprement.
 *
 * L'API Clipboard echoue de plusieurs facons legitimes : permission refusee,
 * document sans focus, contexte non securise. Aucune n'est un bug de
 * l'application, toutes doivent etre annoncees a l'utilisateur plutot
 * qu'avalees.
 */
export async function copyToClipboard(text: string, locale: Locale = 'fr'): Promise<CopyOutcome> {
  // Le type DOM declare `navigator.clipboard` comme toujours present ; il ne
  // l'est pas hors contexte securise. On interroge donc l'objet, pas le type.
  if (typeof navigator === 'undefined' || !('clipboard' in navigator)) {
    return {
      ok: false,
      reason:
        locale === 'en'
          ? 'The Clipboard API is not available in this browser.'
          : "L'API Presse-papiers n'est pas disponible dans ce navigateur.",
    };
  }
  try {
    await navigator.clipboard.writeText(text);
    return { ok: true, characters: text.length };
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      reason:
        locale === 'en'
          ? `Copy denied by the browser: ${detail}`
          : `Copie refusée par le navigateur : ${detail}`,
    };
  }
}

/**
 * Ecrase le presse-papiers par une chaine vide (purge d'urgence).
 *
 * Certains navigateurs refusent `writeText('')`. On retombe alors sur un
 * caractere espace, qui atteint le meme but : la valeur sensible n'est plus
 * la.
 */
export async function overwriteClipboard(locale: Locale = 'fr'): Promise<CopyOutcome> {
  const first = await copyToClipboard('', locale);
  if (first.ok) return first;
  return copyToClipboard(' ', locale);
}
