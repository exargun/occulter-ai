/**
 * Modele documentaire spatial — prepare le Lot 2 (OCR local WebGPU) sans
 * dupliquer le moteur.
 *
 * `anonymizeDocument` **aplatit** le document en une seule chaine, execute
 * exactement le meme matcher que `anonymizeText`, puis reprojette les
 * intervalles obtenus en `BoundingBox`. Il n'y a donc qu'un moteur a auditer
 * et a tester : le jour ou l'OCR arrive, il n'y a rien a refondre dans
 * `src/core/`, seulement un producteur de `StructuredDocument` a brancher.
 *
 * ## Pourquoi une table d'offsets plutot qu'un parcours par bloc
 *
 * Une correspondance peut traverser plusieurs spans (un nom coupe en deux par
 * la segmentation de l'OCR, ou un retour a la ligne). Anonymiser span par span
 * la manquerait. On aplatit donc, on cherche une fois, et on redistribue.
 */

import type {
  AnonymizationResult,
  AnonymizedDocumentResult,
  BoundingBox,
  DocumentMatch,
  MatchSpan,
  RegistryEntry,
  StructuredDocument,
} from './types.ts';
import { findMatches } from './matcher.ts';
import { applySpans, anonymizeText } from './anonymizer.ts';

export { anonymizeText };
export type { AnonymizationResult };

/** Separateur insere entre deux spans lors de l'aplatissement. */
const SPAN_SEPARATOR = ' ';
/** Separateur insere entre deux blocs : un bloc est une unite logique. */
const BLOCK_SEPARATOR = '\n';
/** Separateur insere entre deux pages. */
const PAGE_SEPARATOR = '\n\n';

/** Segment de texte aplati, rattache a sa geometrie d'origine. */
interface FlatSegment {
  /** Borne de debut, incluse, dans le texte aplati. */
  readonly start: number;
  /** Borne de fin, exclue. */
  readonly end: number;
  readonly box: BoundingBox;
  readonly pageIndex: number;
  readonly blockId: string;
}

/** Document aplati : une chaine + la table qui ramene aux coordonnees. */
export interface FlattenedDocument {
  readonly text: string;
  readonly segments: readonly FlatSegment[];
}

/**
 * Aplatit un document structure.
 *
 * Les separateurs occupent de vraies positions dans la chaine mais ne sont
 * rattaches a aucun segment : une correspondance qui les chevauche couvrira
 * les boites des segments de part et d'autre, ce qui est exactement le
 * comportement voulu pour un caviardage.
 */
export function flattenDocument(doc: StructuredDocument): FlattenedDocument {
  const parts: string[] = [];
  const segments: FlatSegment[] = [];
  let cursor = 0;

  doc.pages.forEach((page, pageOrder) => {
    if (pageOrder > 0) {
      parts.push(PAGE_SEPARATOR);
      cursor += PAGE_SEPARATOR.length;
    }

    page.blocks.forEach((block, blockOrder) => {
      if (blockOrder > 0) {
        parts.push(BLOCK_SEPARATOR);
        cursor += BLOCK_SEPARATOR.length;
      }

      block.spans.forEach((span, spanOrder) => {
        if (spanOrder > 0) {
          parts.push(SPAN_SEPARATOR);
          cursor += SPAN_SEPARATOR.length;
        }
        if (span.text === '') return;

        parts.push(span.text);
        segments.push({
          start: cursor,
          end: cursor + span.text.length,
          box: span.box,
          pageIndex: page.page,
          blockId: block.id,
        });
        cursor += span.text.length;
      });
    });
  });

  return { text: parts.join(''), segments };
}

/** Boites couvertes par l'intervalle `[start, end)` du texte aplati. */
function boxesForRange(
  segments: readonly FlatSegment[],
  start: number,
  end: number,
): { boxes: BoundingBox[]; pageIndex: number; blockId: string } | null {
  const touched = segments.filter((segment) => start < segment.end && end > segment.start);
  const first = touched[0];
  if (first === undefined) return null;
  return {
    boxes: touched.map((segment) => segment.box),
    pageIndex: first.pageIndex,
    blockId: first.blockId,
  };
}

/**
 * Anonymise un document structure avec le registre fourni.
 *
 * Chaque correspondance remonte les `BoundingBox` qu'elle recouvre, ce qui
 * permettra au Lot 2 de caviarder une image ou un PDF aplati sans rejouer la
 * detection.
 */
export function anonymizeDocument(
  doc: StructuredDocument,
  entries: readonly RegistryEntry[],
): AnonymizedDocumentResult {
  const flat = flattenDocument(doc);
  const rawSpans = findMatches(flat.text, entries);

  const matches: DocumentMatch[] = [];
  const spansWithBoxes: MatchSpan[] = [];
  const byPage = new Map<number, BoundingBox[]>();

  for (const span of rawSpans) {
    const located = boxesForRange(flat.segments, span.start, span.end);
    const boxes = located?.boxes ?? [];
    const withBoxes: MatchSpan = { ...span, boxes };
    spansWithBoxes.push(withBoxes);

    if (located !== null) {
      matches.push({ span: withBoxes, pageIndex: located.pageIndex, blockId: located.blockId });
      for (const box of boxes) {
        const list = byPage.get(box.page);
        if (list === undefined) byPage.set(box.page, [box]);
        else list.push(box);
      }
    }
  }

  return {
    text: applySpans(flat.text, spansWithBoxes),
    matches,
    redactionBoxesByPage: byPage,
  };
}

/**
 * Fusionne les boites d'une page en rectangles englobants par ligne.
 *
 * Utile au Lot 2 : caviarder quinze petits rectangles jointifs laisse des
 * interstices lisibles, un rectangle unique non.
 */
export function mergeBoxes(
  boxes: readonly BoundingBox[],
  verticalTolerance = 0.01,
): BoundingBox[] {
  if (boxes.length === 0) return [];

  const sorted = [...boxes].sort((a, b) => a.y - b.y || a.x - b.x);
  const merged: BoundingBox[] = [];

  for (const box of sorted) {
    const last = merged[merged.length - 1];
    if (last === undefined) {
      merged.push(box);
      continue;
    }

    const startsNewLine =
      last.page !== box.page ||
      Math.abs(last.y - box.y) > verticalTolerance ||
      box.x > last.x + last.w + verticalTolerance;

    if (startsNewLine) {
      merged.push(box);
      continue;
    }

    const left = Math.min(last.x, box.x);
    const top = Math.min(last.y, box.y);
    const right = Math.max(last.x + last.w, box.x + box.w);
    const bottom = Math.max(last.y + last.h, box.y + box.h);
    merged[merged.length - 1] = {
      page: last.page,
      x: left,
      y: top,
      w: right - left,
      h: bottom - top,
    };
  }

  return merged;
}
