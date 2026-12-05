/**
 * Decodage BIO / IOB2 des logits de classification de jetons en suggestions
 * Occulter, et fusion sans doublon avec les heuristiques deterministes.
 *
 * Aucune anonymisation automatique : chaque entite detectee ressort comme une
 * `Suggestion` avec son score de confiance, soumise a validation humaine.
 */

import type { Locale } from '../core/types.ts';
import type { Suggestion } from '../core/detectors.ts';
import { mapNerLabelToCategory } from './catalog.ts';
import type { OffsetSpan } from './tokenizer.ts';

export interface NerDecodedEntity {
  readonly label: string;
  readonly start: number;
  readonly end: number;
  readonly score: number;
}

/** Parse la table `id2label` d'un `config.json` Hugging Face. */
export function parseId2Label(configJson: Record<string, unknown>): ReadonlyMap<number, string> {
  const map = new Map<number, string>();
  const raw = configJson['id2label'];
  if (typeof raw !== 'object' || raw === null) return map;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const id = Number(k);
    if (Number.isInteger(id) && id >= 0 && typeof v === 'string') {
      map.set(id, v);
    }
  }
  return map;
}

/** Softmax numeriquement stable sur une tranche de logits `[offset, offset + numLabels)`. */
function argmaxSoftmax(
  logits: Float32Array,
  offset: number,
  numLabels: number,
): { readonly labelId: number; readonly prob: number } {
  let maxVal = Number.NEGATIVE_INFINITY;
  let bestId = 0;
  for (let c = 0; c < numLabels; c += 1) {
    const val = logits[offset + c] ?? Number.NEGATIVE_INFINITY;
    if (val > maxVal) {
      maxVal = val;
      bestId = c;
    }
  }
  let sumExp = 0;
  for (let c = 0; c < numLabels; c += 1) {
    sumExp += Math.exp((logits[offset + c] ?? maxVal) - maxVal);
  }
  const prob = sumExp > 0 ? 1 / sumExp : 0;
  return { labelId: bestId, prob };
}

function baseEntityType(label: string): string {
  return label.replace(/^[BILUES]-/iu, '');
}

/**
 * Decode un tenseur de logits aplati `[seqLen * numLabels]` en intervalles
 * fusionnes par entite BIO.
 */
export function decodeBioLogits(params: {
  readonly logits: Float32Array;
  readonly seqLen: number;
  readonly numLabels: number;
  readonly offsets: readonly OffsetSpan[];
  readonly id2label: ReadonlyMap<number, string>;
  readonly minConfidence: number;
  readonly skipContentTokens?: number;
}): NerDecodedEntity[] {
  const { logits, seqLen, numLabels, offsets, id2label, minConfidence } = params;
  const skipContent = params.skipContentTokens ?? 0;

  const entities: NerDecodedEntity[] = [];
  let active: {
    label: string;
    start: number;
    end: number;
    scoreSum: number;
    count: number;
  } | null = null;

  const flush = (): void => {
    if (active === null) return;
    const avg = active.scoreSum / active.count;
    if (avg >= minConfidence && active.end > active.start) {
      entities.push({
        label: active.label,
        start: active.start,
        end: active.end,
        score: avg,
      });
    }
    active = null;
  };

  let seenContent = 0;
  for (let t = 0; t < seqLen; t += 1) {
    const span = offsets[t];
    if (span === undefined || (span[0] === 0 && span[1] === 0)) {
      flush();
      continue;
    }

    const inOverlap = seenContent < skipContent;
    seenContent += 1;
    if (inOverlap) continue;

    const { labelId, prob } = argmaxSoftmax(logits, t * numLabels, numLabels);
    const rawLabel = id2label.get(labelId) ?? 'O';
    if (rawLabel === 'O' || rawLabel === '0') {
      flush();
      continue;
    }

    const prefix = rawLabel.slice(0, 2).toUpperCase();
    const entityType = baseEntityType(rawLabel);

    const canContinue =
      active !== null &&
      active.label === entityType &&
      (prefix === 'I-' || prefix === 'L-' || prefix === 'E-' || (prefix !== 'B-' && span[0] <= active.end + 1));

    if (canContinue && active !== null) {
      active.end = Math.max(active.end, span[1]);
      active.scoreSum += prob;
      active.count += 1;
    } else {
      flush();
      active = {
        label: entityType,
        start: span[0],
        end: span[1],
        scoreSum: prob,
        count: 1,
      };
    }
  }
  flush();

  return entities;
}

/** Etend un intervalle aux bornes de mot si un sous-mot a coupe un terme en plein milieu. */
function trimEntitySpan(text: string, start: number, end: number): OffsetSpan {
  let s = Math.max(0, Math.min(text.length, start));
  let e = Math.max(s, Math.min(text.length, end));
  while (s < e && /[\s,;:.()[\]{}"'«»]/u.test(text[s] ?? '')) s += 1;
  while (e > s && /[\s,;:.()[\]{}"'«»]/u.test(text[e - 1] ?? '')) e -= 1;
  return [s, e];
}

const ADDRESS_SEPARATOR_RE = /^[\s,\-/–—]{1,4}$/u;

/**
 * Regroupe les fragments d'adresse consecutifs (numero de rue, nom de voie,
 * code postal, ville) separes uniquement par des espaces ou ponctuation courte
 * en une seule suggestion `ADRESSE` / `ADDRESS` coherente.
 *
 * Evite par exemple de proposer « 14 » isole comme candidat (qui masquerait
 * ensuite n'importe quel nombre « 14 » dans le texte).
 */
function coalesceAddressSuggestions(
  text: string,
  suggestions: readonly Suggestion[],
): Suggestion[] {
  const out: Suggestion[] = [];
  for (const item of suggestions) {
    const prev = out[out.length - 1];
    const isAddress = item.category === 'ADRESSE' || item.category === 'ADDRESS';

    if (
      prev?.kind === 'NER' &&
      item.kind === 'NER' &&
      prev.category === item.category &&
      isAddress &&
      item.start >= prev.end
    ) {
      const gap = text.slice(prev.end, item.start);
      if (gap === '' || ADDRESS_SEPARATOR_RE.test(gap)) {
        const mergedEnd = Math.max(prev.end, item.end);
        const mergedValue = text.slice(prev.start, mergedEnd);
        const mergedScore = Math.round(((prev.score + item.score) / 2) * 100) / 100;
        out[out.length - 1] = {
          kind: 'NER',
          category: prev.category,
          value: mergedValue,
          start: prev.start,
          end: mergedEnd,
          confidence: mergedScore >= 0.85 ? 'high' : 'medium',
          score: mergedScore,
          nerLabel: 'STREET_ADDRESS',
        };
        continue;
      }
    }
    out.push(item);
  }
  return out;
}

/**
 * Transforme les entites NER decodees en `Suggestion` Occulter (avec confiance)
 * et filtre les valeurs triviales (1 caractere ou deja balisees `[TAG_1]`).
 */
export function nerEntitiesToSuggestions(
  text: string,
  entities: readonly NerDecodedEntity[],
  locale: Locale,
): Suggestion[] {
  const out: Suggestion[] = [];
  const seen = new Set<string>();

  for (const entity of entities) {
    const category = mapNerLabelToCategory(entity.label, locale);
    if (category === null) continue;

    const rawSlice = text.slice(entity.start, entity.end).trim();
    if (/^\[[A-Z0-9_]+_\d+\]$/u.test(rawSlice)) continue;

    const [start, end] = trimEntitySpan(text, entity.start, entity.end);
    if (end - start < 2) continue;

    const value = text.slice(start, end);
    // Ne jamais re-suggerer une balise Occulter existante `[PRENOM_1]`, meme si
    // le tokenizer a separe les crochets `[` et `]`.
    if (
      /^\[[A-Z0-9_]+_\d+\]$/u.test(value) ||
      (start > 0 && text[start - 1] === '[' && text[end] === ']' && /^[A-Z0-9_]+_\d+$/u.test(value))
    ) {
      continue;
    }

    const dedupKey = `${String(start)}:${String(end)}:${value.toLocaleLowerCase()}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    out.push({
      kind: 'NER',
      category,
      value,
      start,
      end,
      confidence: entity.score >= 0.85 ? 'high' : 'medium',
      score: Math.round(entity.score * 100) / 100,
      nerLabel: entity.label,
    });
  }

  return coalesceAddressSuggestions(text, out);
}

/**
 * Fusionne suggestions heuristiques (deterministes, prioritaires) et
 * suggestions NER locales sans chevauchement ni doublon de valeur.
 */
export function mergeHeuristicAndNerSuggestions(
  heuristic: readonly Suggestion[],
  ner: readonly Suggestion[],
): Suggestion[] {
  const merged: Suggestion[] = [...heuristic];
  const seenValues = new Set(heuristic.map((s) => s.value.trim().toLocaleLowerCase()));

  const overlaps = (a: Suggestion, b: Suggestion): boolean =>
    a.start < b.end && b.start < a.end;

  for (const cand of ner) {
    const key = cand.value.trim().toLocaleLowerCase();
    if (seenValues.has(key)) continue;
    if (merged.some((existing) => overlaps(existing, cand))) continue;
    seenValues.add(key);
    merged.push(cand);
  }

  return merged.sort((a, b) => a.start - b.start || b.end - a.end);
}
