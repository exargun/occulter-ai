/**
 * Re-identification : restitue les valeurs d'origine dans un texte produit par
 * un LLM tiers.
 *
 * Les LLM derivent de maniere previsible. Sont tolerees :
 *  - la casse            `[prenom_1]`
 *  - les espaces internes `[ PRENOM_1 ]`
 *  - les echappements Markdown `\[PRENOM\_1\]`
 *  - le formatage englobant `**[PRENOM_1]**`, qui doit rester en place :
 *    seul le jeton est remplace, les deux paires d'asterisques survivent.
 *
 * Une balise de forme valide mais absente du registre est signalee comme
 * orpheline, jamais remplacee silencieusement.
 */

import type { RegistryEntry } from './types.ts';
import { findTokenOccurrences } from './tokens.ts';

/** Valeur restituee, reperee dans le TEXTE DE SORTIE (pour l'apercu annote). */
export interface RestoredSpan {
  readonly start: number;
  readonly end: number;
  readonly value: string;
  readonly token: string;
  readonly entryId: string;
}

/** Balise de forme valide mais inconnue du registre, dans le texte de sortie. */
export interface OrphanSpan {
  readonly start: number;
  readonly end: number;
  readonly token: string;
}

/**
 * Correction manuelle d'une balise que le registre ne reconnait pas.
 *
 * Les modeles abiment les jetons de trois facons qu'on ne peut pas deviner :
 * ils en traduisent le prefixe (`[COMPANY_1]` pour `[ENTREPRISE_3]`), ils en
 * inventent l'indice (`[PERSONNE_99]`), ou ils fusionnent deux balises. Seul
 * l'utilisateur sait ce qui etait vise.
 *
 * La correction vit UNIQUEMENT dans la Zone 2 : elle ne touche pas au
 * registre, donc elle ne pollue ni les favoris ni les jetons deja attribues.
 * Une seule correction resout toutes les occurrences du meme jeton.
 */
export type OrphanOverride =
  /** Associer a une entree existante du registre. */
  | { readonly kind: 'entry'; readonly entryId: string }
  /** Remplacer par un texte libre, pour cette copie seulement. */
  | { readonly kind: 'text'; readonly value: string }
  /** Retirer la balise : le modele a invente un marqueur inutile. */
  | { readonly kind: 'remove' };

/** Valeur issue d'une correction manuelle, reperee dans le texte de sortie. */
export interface CorrectedSpan {
  readonly start: number;
  readonly end: number;
  readonly token: string;
  readonly value: string;
  readonly kind: OrphanOverride['kind'];
}

export interface ReidentificationResult {
  readonly text: string;
  /** Nombre d'occurrences effectivement remplacees. */
  readonly restoredCount: number;
  /** Nombre d'occurrences resolues par une correction manuelle. */
  readonly correctedCount: number;
  /** Nombre d'occurrences ni reconnues ni corrigees. */
  readonly unknownCount: number;
  /** Balises orphelines distinctes, sous forme canonique, triees. */
  readonly unknownTokens: readonly string[];
  readonly restored: readonly RestoredSpan[];
  readonly corrected: readonly CorrectedSpan[];
  readonly orphans: readonly OrphanSpan[];
}

/**
 * Restitue les valeurs en une seule passe.
 *
 * Les entrees inactives sont exclues de l'index : leur jeton devient donc une
 * balise orpheline, ce qui est le comportement attendu (l'utilisateur voit
 * explicitement qu'une correspondance desactivee n'a pas ete restituee).
 */
export function reidentifyText(
  input: string,
  entries: readonly RegistryEntry[],
  overrides: ReadonlyMap<string, OrphanOverride> = new Map(),
): ReidentificationResult {
  const empty: ReidentificationResult = {
    text: input,
    restoredCount: 0,
    correctedCount: 0,
    unknownCount: 0,
    unknownTokens: [],
    restored: [],
    corrected: [],
    orphans: [],
  };
  if (input === '') return empty;

  const index = new Map<string, RegistryEntry>();
  for (const entry of entries) {
    if (!entry.active) continue;
    index.set(`[${entry.category}_${String(entry.index)}]`, entry);
  }

  const occurrences = findTokenOccurrences(input);
  if (occurrences.length === 0) return empty;

  const byId = new Map(entries.map((entry) => [entry.id, entry]));

  const parts: string[] = [];
  const restored: RestoredSpan[] = [];
  const corrected: CorrectedSpan[] = [];
  const orphans: OrphanSpan[] = [];
  const unknown = new Set<string>();
  let unknownCount = 0;
  let correctedCount = 0;
  let cursor = 0;
  let outputLength = 0;

  /** Texte de remplacement d'une correction, ou `null` si elle est caduque. */
  const resolveOverride = (override: OrphanOverride): string | null => {
    switch (override.kind) {
      case 'entry': {
        // L'entree visee a pu etre supprimee du registre depuis la correction.
        const target = byId.get(override.entryId);
        return target === undefined ? null : target.value;
      }
      case 'text':
        return override.value;
      case 'remove':
        return '';
    }
  };

  for (const occurrence of occurrences) {
    if (occurrence.start > cursor) {
      const chunk = input.slice(cursor, occurrence.start);
      parts.push(chunk);
      outputLength += chunk.length;
    }

    const entry = index.get(occurrence.canonical);
    const override = entry === undefined ? overrides.get(occurrence.canonical) : undefined;
    const replacement = override === undefined ? null : resolveOverride(override);

    if (entry === undefined && override !== undefined && replacement !== null) {
      parts.push(replacement);
      corrected.push({
        start: outputLength,
        end: outputLength + replacement.length,
        token: occurrence.canonical,
        value: replacement,
        kind: override.kind,
      });
      outputLength += replacement.length;
      correctedCount += 1;
    } else if (entry === undefined) {
      parts.push(occurrence.raw);
      orphans.push({
        start: outputLength,
        end: outputLength + occurrence.raw.length,
        token: occurrence.canonical,
      });
      outputLength += occurrence.raw.length;
      unknown.add(occurrence.canonical);
      unknownCount += 1;
    } else {
      parts.push(entry.value);
      restored.push({
        start: outputLength,
        end: outputLength + entry.value.length,
        value: entry.value,
        token: occurrence.canonical,
        entryId: entry.id,
      });
      outputLength += entry.value.length;
    }
    cursor = occurrence.end;
  }

  if (cursor < input.length) parts.push(input.slice(cursor));

  return {
    text: parts.join(''),
    restoredCount: restored.length,
    correctedCount,
    unknownTokens: [...unknown].sort((a, b) => a.localeCompare(b)),
    unknownCount,
    restored,
    corrected,
    orphans,
  };
}
