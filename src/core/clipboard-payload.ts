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

export type AiInstructionPresetId = 'standard' | 'summary' | 'proofread' | 'chronology' | 'custom';

export interface AiInstructionPreset {
  readonly id: Exclude<AiInstructionPresetId, 'custom'>;
  readonly labelFr: string;
  readonly labelEn: string;
  readonly textFr: string;
  readonly textEn: string;
}

export const AI_INSTRUCTION_PRESETS: readonly AiInstructionPreset[] = [
  {
    id: 'standard',
    labelFr: 'Standard — conserver les balises',
    labelEn: 'Standard — preserve placeholders',
    textFr: AI_INSTRUCTION,
    textEn: AI_INSTRUCTION_EN,
  },
  {
    id: 'summary',
    labelFr: 'Synthèse structurée',
    labelEn: 'Structured summary',
    textFr: `${AI_INSTRUCTION} Rédige une synthèse structurée (objet, points clés, risques et actions attendues).`,
    textEn: `${AI_INSTRUCTION_EN} Write a structured summary (purpose, key points, risks, and action items).`,
  },
  {
    id: 'proofread',
    labelFr: 'Relecture & reformulation',
    labelEn: 'Proofread & rewrite',
    textFr: `${AI_INSTRUCTION} Corrige l’orthographe, la grammaire et améliore la clarté sans altérer le sens.`,
    textEn: `${AI_INSTRUCTION_EN} Fix spelling and grammar and improve clarity without changing the meaning.`,
  },
  {
    id: 'chronology',
    labelFr: 'Chronologie & parties',
    labelEn: 'Timeline & parties',
    textFr: `${AI_INSTRUCTION} Extrais la chronologie des faits, les parties impliquées et les engagements ou montants cités.`,
    textEn: `${AI_INSTRUCTION_EN} Extract the timeline of events, involved parties, and stated commitments or amounts.`,
  },
] as const;

export function isAiInstructionPresetId(value: unknown): value is AiInstructionPresetId {
  return (
    value === 'standard' ||
    value === 'summary' ||
    value === 'proofread' ||
    value === 'chronology' ||
    value === 'custom'
  );
}

export function aiInstructionForLocale(
  locale: Locale = 'fr',
  preset: AiInstructionPresetId = 'standard',
): string {
  const found = AI_INSTRUCTION_PRESETS.find((p) => p.id === preset) ?? AI_INSTRUCTION_PRESETS[0];
  if (found === undefined) return locale === 'en' ? AI_INSTRUCTION_EN : AI_INSTRUCTION;
  return locale === 'en' ? found.textEn : found.textFr;
}

export function resolveAiInstruction(options: {
  readonly locale?: Locale;
  readonly preset?: AiInstructionPresetId;
  readonly customInstruction?: string;
}): string {
  const custom = (options.customInstruction ?? '').trim();
  if (custom !== '') return custom;
  return aiInstructionForLocale(options.locale ?? 'fr', options.preset ?? 'standard');
}

export interface ClipboardPayloadOptions {
  /** Prefixer la consigne de preservation des balises. */
  readonly withInstruction: boolean;
  /** Langue de la consigne prefixee (par defaut `'fr'`). */
  readonly locale?: Locale;
  /** Prereglage de consigne IA (par defaut `'standard'`). */
  readonly preset?: AiInstructionPresetId;
  /** Consigne personnalisee (prioritaire sur le prereglage si non vide). */
  readonly customInstruction?: string;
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
  const instruction = resolveAiInstruction({
    ...(options.locale !== undefined ? { locale: options.locale } : {}),
    ...(options.preset !== undefined ? { preset: options.preset } : {}),
    ...(options.customInstruction !== undefined
      ? { customInstruction: options.customInstruction }
      : {}),
  });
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
