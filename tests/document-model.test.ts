import { describe, it, expect } from 'vitest';
import { Registry } from '../src/core/registry.ts';
import { anonymizeDocument, flattenDocument, mergeBoxes } from '../src/core/document-model.ts';
import type { BoundingBox, StructuredDocument, TextSpan } from '../src/core/types.ts';

function box(page: number, x: number, y: number, w = 0.1, h = 0.02): BoundingBox {
  return { page, x, y, w, h };
}

function span(text: string, b: BoundingBox): TextSpan {
  return { text, box: b };
}

/** Document a deux pages, dont un nom coupe en deux spans par l'OCR. */
const DOC: StructuredDocument = {
  source: 'ocr',
  pages: [
    {
      page: 0,
      widthPx: 1000,
      heightPx: 1400,
      blocks: [
        {
          id: 'b1',
          box: box(0, 0.1, 0.1, 0.6, 0.03),
          spans: [span('Jean-Charles', box(0, 0.1, 0.1)), span('Dupont', box(0, 0.22, 0.1))],
        },
        {
          id: 'b2',
          box: box(0, 0.1, 0.2, 0.6, 0.03),
          spans: [span('chez', box(0, 0.1, 0.2)), span('Acme', box(0, 0.18, 0.2))],
        },
      ],
    },
    {
      page: 1,
      widthPx: 1000,
      heightPx: 1400,
      blocks: [
        {
          id: 'b3',
          box: box(1, 0.1, 0.1, 0.6, 0.03),
          spans: [span('Contact : Acme', box(1, 0.1, 0.1))],
        },
      ],
    },
  ],
};

function registryWith(values: readonly (readonly [string, string])[]) {
  let n = 0;
  let t = 0;
  const registry = new Registry({ newId: () => `e${String(++n)}`, now: () => ++t });
  for (const [value, category] of values) registry.add({ value, category });
  return registry.list();
}

describe('aplatissement', () => {
  it('reconstitue un texte lisible et des segments alignes', () => {
    const flat = flattenDocument(DOC);
    expect(flat.text).toBe('Jean-Charles Dupont\nchez Acme\n\nContact : Acme');

    for (const segment of flat.segments) {
      expect(flat.text.slice(segment.start, segment.end)).not.toBe('');
    }
    expect(flat.segments[0]!.blockId).toBe('b1');
    expect(flat.segments.at(-1)!.pageIndex).toBe(1);
  });

  it('ignore les spans vides sans decaler les offsets', () => {
    const withEmpty: StructuredDocument = {
      pages: [
        {
          page: 0,
          widthPx: 10,
          heightPx: 10,
          blocks: [
            {
              id: 'b',
              box: box(0, 0, 0),
              spans: [span('Acme', box(0, 0, 0)), span('', box(0, 0.5, 0))],
            },
          ],
        },
      ],
    };
    const flat = flattenDocument(withEmpty);
    expect(flat.segments).toHaveLength(1);
    expect(flat.text.slice(flat.segments[0]!.start, flat.segments[0]!.end)).toBe('Acme');
  });
});

describe('anonymisation spatiale', () => {
  it('remonte les boites de toutes les pages ou la valeur apparait', () => {
    const entries = registryWith([['Acme', 'ENTREPRISE']]);
    const result = anonymizeDocument(DOC, entries);

    expect(result.text).toBe('Jean-Charles Dupont\nchez [ENTREPRISE_1]\n\nContact : [ENTREPRISE_1]');
    expect(result.matches).toHaveLength(2);
    expect([...result.redactionBoxesByPage.keys()].sort()).toStrictEqual([0, 1]);
  });

  it('couvre les DEUX spans quand une correspondance les traverse', () => {
    // « Jean-Charles Dupont » est coupe par l'OCR en deux spans distincts :
    // une anonymisation span par span le manquerait entierement.
    const entries = registryWith([['Jean-Charles Dupont', 'NOM']]);
    const result = anonymizeDocument(DOC, entries);

    expect(result.text.startsWith('[NOM_1]')).toBe(true);
    expect(result.matches).toHaveLength(1);
    expect(result.matches[0]!.span.boxes).toHaveLength(2);
    expect(result.matches[0]!.blockId).toBe('b1');
  });

  it('applique exactement les memes priorites que le moteur texte', () => {
    const entries = registryWith([
      ['Charles', 'PRENOM'],
      ['Jean-Charles Dupont', 'NOM'],
    ]);
    const result = anonymizeDocument(DOC, entries);
    expect(result.text.startsWith('[NOM_1]')).toBe(true);
    expect(result.text).not.toContain('[PRENOM_1]');
  });

  it('rend un resultat vide sans correspondance, sans planter', () => {
    const result = anonymizeDocument(DOC, registryWith([['Introuvable', 'REF']]));
    expect(result.matches).toHaveLength(0);
    expect(result.redactionBoxesByPage.size).toBe(0);
    expect(result.text).toBe(flattenDocument(DOC).text);
  });
});

describe('fusion de boites', () => {
  it('fusionne des boites jointives de la meme ligne', () => {
    const merged = mergeBoxes([box(0, 0.1, 0.1, 0.1, 0.02), box(0, 0.2, 0.1, 0.1, 0.02)]);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.x).toBeCloseTo(0.1);
    expect(merged[0]!.w).toBeCloseTo(0.2);
  });

  it('ne fusionne pas deux lignes differentes', () => {
    expect(mergeBoxes([box(0, 0.1, 0.1), box(0, 0.1, 0.5)])).toHaveLength(2);
  });

  it('ne fusionne jamais entre deux pages', () => {
    expect(mergeBoxes([box(0, 0.1, 0.1), box(1, 0.1, 0.1)])).toHaveLength(2);
  });

  it('rend un tableau vide pour une entree vide', () => {
    expect(mergeBoxes([])).toStrictEqual([]);
  });
});
