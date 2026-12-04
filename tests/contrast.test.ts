import { readFileSync } from 'node:fs';
import { describe, it, expect } from 'vitest';

/**
 * axe-core ne peut pas verifier le contraste sous jsdom : il n'y a ni rendu
 * ni calcul de couleur effective. Ce test lit donc `src/styles/tokens.css`
 * directement -- recopier les valeurs ici laisserait passer une retouche de
 * palette sans que rien ne tombe.
 */

const CSS = readFileSync('src/styles/tokens.css', 'utf8');

/** Extrait la valeur d'une variable CSS dans un bloc donne. */
function token(name: string, scope: ':root' | '.contrast-max' = ':root'): string {
  const blockStart = CSS.indexOf(`${scope} {`);
  if (blockStart === -1) throw new Error(`bloc ${scope} introuvable`);
  const blockEnd = CSS.indexOf('}', blockStart);
  const block = CSS.slice(blockStart, blockEnd);
  const match = new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{3,8})`).exec(block);
  if (match?.[1] === undefined) throw new Error(`--${name} introuvable dans ${scope}`);
  return match[1];
}

function channel(value: number): number {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

function luminance(hex: string): number {
  const clean = hex.replace('#', '');
  const full =
    clean.length === 3
      ? clean
          .split('')
          .map((c) => c + c)
          .join('')
      : clean;
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
}

/** Ratio de contraste WCAG entre deux couleurs. */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const light = Math.max(la, lb);
  const dark = Math.min(la, lb);
  return (light + 0.05) / (dark + 0.05);
}

const round = (value: number): number => Math.round(value * 100) / 100;

describe('palette E-Paper : contrastes WCAG 2.2 AA', () => {
  const paper = token('paper');
  const surface = token('surface');

  it.each([
    ['encre principale sur papier', 'ink', paper, 4.5],
    ['encre principale sur panneau', 'ink', surface, 4.5],
    ['encre secondaire sur papier', 'ink-muted', paper, 4.5],
    ['encre secondaire sur panneau', 'ink-muted', surface, 4.5],
    ['rouge tampon sur papier', 'stamp', paper, 4.5],
    ['rouge tampon sur panneau', 'stamp', surface, 4.5],
  ])('texte : %s >= %s:1', (_label, name, background, threshold) => {
    const ratio = contrastRatio(token(name), background);
    expect(round(ratio)).toBeGreaterThanOrEqual(threshold);
  });

  it.each([
    ['frontiere de controle sur papier', 'border-control', paper],
    ['frontiere de controle sur panneau', 'border-control', surface],
    ['frontiere forte sur papier', 'border-strong', paper],
  ])('frontiere (WCAG 1.4.11) : %s >= 3:1', (_label, name, background) => {
    expect(round(contrastRatio(token(name), background))).toBeGreaterThanOrEqual(3);
  });

  it('surlignage de suggestion : encre lisible sur fond jaune', () => {
    expect(round(contrastRatio(token('ink'), token('highlight')))).toBeGreaterThanOrEqual(4.5);
  });

  it('jeton en encre inversee', () => {
    expect(round(contrastRatio(token('token-fg'), token('token-bg')))).toBeGreaterThanOrEqual(4.5);
  });

  it("l'anneau de focus se detache des deux fonds", () => {
    // L'anneau reprend --border-strong ; WCAG 2.4.11 / 1.4.11 demandent 3:1.
    expect(round(contrastRatio(token('border-strong'), paper))).toBeGreaterThanOrEqual(3);
    expect(round(contrastRatio(token('border-strong'), surface))).toBeGreaterThanOrEqual(3);
  });

  it('le filet decoratif N’atteint PAS 3:1, ce qui interdit de s’en servir comme frontiere', () => {
    // Test de documentation : si quelqu'un remonte --rule au-dessus de 3:1,
    // c'est qu'il a change sa nature et doit mettre a jour le commentaire.
    expect(round(contrastRatio(token('rule'), paper))).toBeLessThan(3);
  });
});

describe('mode Contraste maximal', () => {
  const paper = token('paper', '.contrast-max');

  it('pousse tous les textes au-dela de 7:1 (niveau AAA)', () => {
    for (const name of ['ink', 'ink-muted']) {
      expect(round(contrastRatio(token(name, '.contrast-max'), paper))).toBeGreaterThanOrEqual(7);
    }
  });

  it('garde le rouge tampon lisible', () => {
    expect(round(contrastRatio(token('stamp', '.contrast-max'), paper))).toBeGreaterThanOrEqual(4.5);
  });

  it('garde le surlignage lisible', () => {
    const ratio = contrastRatio(token('ink', '.contrast-max'), token('highlight', '.contrast-max'));
    expect(round(ratio)).toBeGreaterThanOrEqual(4.5);
  });

  it('supprime le grain', () => {
    expect(CSS).toMatch(/\.contrast-max\s*\{[^}]*--grain-opacity:\s*0\s*;/);
  });
});
