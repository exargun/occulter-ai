/**
 * Recherche des correspondances valeur -> jeton dans un texte.
 *
 * ## Pourquoi pas une seule expression reguliere ?
 *
 * Les options d'insensibilite (casse, accents) sont definies PAR ENTREE. Une
 * alternation unique avec des drapeaux globaux les appliquerait a tout le
 * monde. On collecte donc les intervalles candidats entree par entree sur le
 * texte d'origine, puis on resout les chevauchements une seule fois, et on
 * emet en une seule passe : aucune regle ne peut corrompre le resultat d'une
 * autre, et aucun jeton deja ecrit ne peut etre re-analyse.
 *
 * ## Priorites
 *
 * 1. correspondance la plus longue (`Jean-Charles Dupont` avant `Charles`) ;
 * 2. a longueur egale, l'entree la plus ancienne ;
 * 3. a anciennete egale, la position la plus a gauche.
 */

import { SCOPE_RANK, type MatchSpan, type RegistryEntry } from './types.ts';
import { formatToken } from './tokens.ts';
import { lockedTokenRanges } from './tokens.ts';
import {
  boundaryRequirement,
  foldText,
  hasWordBoundaries,
  toSourceOffset,
  type FoldedText,
} from './text-utils.ts';

interface Candidate {
  readonly start: number;
  readonly end: number;
  readonly entry: RegistryEntry;
}

/** Cle de cache des quatre repliages possibles du texte. */
function foldKey(caseInsensitive: boolean, accentInsensitive: boolean): string {
  return `${caseInsensitive ? 'c' : '-'}${accentInsensitive ? 'a' : '-'}`;
}

/**
 * Departage deux entrees a longueur de correspondance EGALE.
 *
 * Volontairement sans critere de longueur : la priorite au plus long se joue
 * sur l'intervalle reellement couvert dans la source, pas sur la longueur
 * declaree de la valeur. Les deux coincident presque toujours, mais pas sous
 * repliage d'accents (une valeur de 4 caracteres peut couvrir 7 unites de code
 * si la source est en NFD). Dupliquer le critere ici le rendrait
 * silencieusement redondant, donc intestable.
 */
function compareEntries(a: RegistryEntry, b: RegistryEntry): number {
  // Le rang de couche passe AVANT l'anciennete : une regle du referentiel
  // l'emporte sur un favori de meme longueur, quel que soit l'ordre dans
  // lequel ils sont arrives sur le poste.
  return (
    SCOPE_RANK[a.scope] - SCOPE_RANK[b.scope] ||
    a.createdAt - b.createdAt ||
    a.index - b.index ||
    a.id.localeCompare(b.id)
  );
}

/**
 * Trouve les correspondances retenues, triees par position croissante et sans
 * chevauchement.
 */
export function findMatches(
  text: string,
  entries: readonly RegistryEntry[],
): MatchSpan[] {
  if (text === '' || entries.length === 0) return [];

  const active = entries.filter((entry) => entry.active && entry.value !== '');
  if (active.length === 0) return [];

  // Verrou : un jeton deja present dans la source est intouchable, meme si une
  // entree porte exactement la valeur de sa categorie (`REF` vs `[REF_1]`).
  const locked = lockedTokenRanges(text);

  const folds = new Map<string, FoldedText>();
  const foldOf = (caseInsensitive: boolean, accentInsensitive: boolean): FoldedText => {
    const key = foldKey(caseInsensitive, accentInsensitive);
    let folded = folds.get(key);
    if (folded === undefined) {
      folded = foldText(text, { caseInsensitive, accentInsensitive });
      folds.set(key, folded);
    }
    return folded;
  };

  const candidates: Candidate[] = [];

  for (const entry of active) {
    const folded = foldOf(entry.caseInsensitive, entry.accentInsensitive);
    const needleFold = foldText(entry.value, {
      caseInsensitive: entry.caseInsensitive,
      accentInsensitive: entry.accentInsensitive,
    });
    const needle = needleFold.folded;
    if (needle === '') continue;

    const require = boundaryRequirement(entry.value);

    let from = 0;
    for (;;) {
      const hit = folded.folded.indexOf(needle, from);
      if (hit === -1) break;
      from = hit + 1;

      const start = toSourceOffset(folded, hit);
      const end = toSourceOffset(folded, hit + needle.length);
      if (end <= start) continue;
      if (!hasWordBoundaries(text, start, end, require)) continue;
      if (locked.some((range) => start < range.end && end > range.start)) continue;

      candidates.push({ start, end, entry });
    }
  }

  if (candidates.length === 0) return [];

  candidates.sort(
    (a, b) =>
      b.end - b.start - (a.end - a.start) ||
      compareEntries(a.entry, b.entry) ||
      a.start - b.start,
  );

  // Resolution des chevauchements : le plus long gagne, le reste est ecarte.
  const taken = new Uint8Array(text.length);
  const accepted: Candidate[] = [];

  outer: for (const candidate of candidates) {
    for (let i = candidate.start; i < candidate.end; i += 1) {
      if (taken[i] === 1) continue outer;
    }
    for (let i = candidate.start; i < candidate.end; i += 1) taken[i] = 1;
    accepted.push(candidate);
  }

  accepted.sort((a, b) => a.start - b.start);

  return accepted.map(
    (candidate): MatchSpan => ({
      start: candidate.start,
      end: candidate.end,
      entryId: candidate.entry.id,
      token: formatToken(candidate.entry.category, candidate.entry.index),
      matchedText: text.slice(candidate.start, candidate.end),
      boxes: [],
    }),
  );
}
