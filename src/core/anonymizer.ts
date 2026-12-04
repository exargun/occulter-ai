/**
 * Moteur d'anonymisation : une seule passe, jamais de reecriture successive.
 *
 * L'ecriture du resultat se fait par concatenation des segments non remplaces
 * du texte d'origine et des jetons : le texte conserve n'est jamais retouche,
 * et un jeton emis n'est jamais re-analyse.
 */

import type { AnonymizationResult, MatchSpan, RegistryEntry } from './types.ts';
import { findMatches } from './matcher.ts';

/** Applique une liste de correspondances deja resolues, en une passe. */
export function applySpans(text: string, spans: readonly MatchSpan[]): string {
  if (spans.length === 0) return text;

  const parts: string[] = [];
  let cursor = 0;
  for (const span of spans) {
    if (span.start > cursor) parts.push(text.slice(cursor, span.start));
    parts.push(span.token);
    cursor = span.end;
  }
  if (cursor < text.length) parts.push(text.slice(cursor));
  return parts.join('');
}

/**
 * Anonymise un texte a partir des entrees actives du registre.
 *
 * Les entrees inactives sont ignorees ici meme si elles sont presentes dans
 * la liste : c'est `findMatches` qui filtre, pour que l'appelant puisse
 * passer le registre entier sans precaution.
 */
export function anonymizeText(
  input: string,
  entries: readonly RegistryEntry[],
): AnonymizationResult {
  const spans = findMatches(input, entries);
  const counts = new Map<string, number>();
  for (const span of spans) {
    counts.set(span.entryId, (counts.get(span.entryId) ?? 0) + 1);
  }
  return { text: applySpans(input, spans), spans, countsByEntryId: counts };
}
