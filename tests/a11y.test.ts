// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import axe from 'axe-core';
import { AppController } from '../src/ui/app-controller.ts';
import { AppView } from '../src/ui/app-view.ts';
import { NetworkAudit } from '../src/ui/net-audit.ts';
import { chooseFeedbackAnchor } from '../src/ui/a11y.ts';
import { Persistence, type StorageLike } from '../src/core/storage.ts';

/**
 * axe-core sous jsdom ne peut pas evaluer ce qui depend d'un rendu : le
 * contraste, la taille des cibles, le reflow et l'ordre de focus visuel.
 * Ces criteres sont couverts ailleurs :
 *  - contraste : `tests/contrast.test.ts`, qui parse les jetons CSS ;
 *  - cibles, zoom 200 %, reflow 320 px, piege de focus reel : verification
 *    manuelle dans le navigateur, consignee dans le journal de recette.
 *
 * Ce que ce fichier couvre : la semantique, les etiquettes, les roles, les
 * relations ARIA et la structure des titres, sur l'application montee et sur
 * chacune de ses modales.
 */

class FakeStorage implements StorageLike {
  readonly map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
}

/** Charge la coquille statique d'`index.html` dans le document du test. */
function loadShell(): void {
  const html = readFileSync('index.html', 'utf8');
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  document.replaceChild(document.importNode(parsed.documentElement, true), document.documentElement);
}

/** Regles WCAG 2.2 AA, lues depuis axe plutot que supposees. */
function wcagAaTags(): string[] {
  const available = new Set<string>();
  for (const rule of axe.getRules()) {
    for (const tag of rule.tags) available.add(tag);
  }
  return ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'].filter((tag) =>
    available.has(tag),
  );
}

async function analyze(context: axe.ElementContext = document): Promise<axe.Result[]> {
  const results = await axe.run(context, {
    runOnly: { type: 'tag', values: wcagAaTags() },
    rules: {
      // Sans rendu, jsdom rend toutes les couleurs calculees identiques :
      // axe produirait soit des faux positifs, soit des « incomplete ».
      'color-contrast': { enabled: false },
      'color-contrast-enhanced': { enabled: false },
      // Depend de la geometrie, absente de jsdom.
      'target-size': { enabled: false },
    },
  });
  return results.violations;
}

function describeViolations(violations: readonly axe.Result[]): string {
  return violations
    .map((v) => `${v.id} (${v.impact ?? 'n/a'}) : ${v.help} -> ${String(v.nodes.length)} noeud(s)`)
    .join('\n');
}

let app: AppController;

beforeEach(() => {
  loadShell();
  const persistence = new Persistence({ session: new FakeStorage(), local: new FakeStorage() });
  app = new AppController({ persistence, pbkdf2Iterations: 1_000 });
  new AppView({ app, persistence, network: new NetworkAudit(), root: document });
  app.hydrate();
});

afterEach(() => {
  document.body.replaceChildren();
});

describe('application montee', () => {
  it('ne presente aucune violation WCAG 2.2 AA detectable sans rendu', async () => {
    const violations = await analyze();
    expect(describeViolations(violations)).toBe('');
  });

  it('reste conforme une fois peuplee de balises et de suggestions', async () => {
    app.setSourceText('Jean-Charles Dupont travaille chez Acme. Ecrire a c.dupont@acme.test.');
    app.addEntry({ value: 'Jean-Charles Dupont', category: 'NOM' });
    app.analyze();
    app.setLlmText('Bonjour [NOM_1], et [PRENOM_9] ?');

    const violations = await analyze();
    expect(describeViolations(violations)).toBe('');
  });

  it('expose la structure attendue : lang, titre unique, reperes', () => {
    expect(document.documentElement.lang).toBe('fr');
    expect(document.querySelectorAll('h1')).toHaveLength(1);
    expect(document.querySelector('main')?.id).toBe('main-content');
    expect(document.querySelector('header')).not.toBeNull();
    expect(document.querySelector('footer')).not.toBeNull();
  });

  it('place le lien d’evitement en premier element focusable', () => {
    const first = document.querySelector('a, button, input, select, textarea, [tabindex]');
    expect(first?.classList.contains('skip-link')).toBe(true);
    expect(first?.getAttribute('href')).toBe('#main-content');
  });

  it('n’introduit aucun saut dans la hierarchie des titres', () => {
    const levels = [...document.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((node) =>
      Number(node.tagName.slice(1)),
    );
    expect(levels[0]).toBe(1);
    for (let i = 1; i < levels.length; i += 1) {
      expect(levels[i]! - levels[i - 1]!).toBeLessThanOrEqual(1);
    }
  });

  it('etiquette chaque champ de saisie', () => {
    const controls = document.querySelectorAll<HTMLElement>('input, select, textarea');
    expect(controls.length).toBeGreaterThan(0);
    for (const control of controls) {
      const labelled =
        control.getAttribute('aria-label') !== null ||
        control.getAttribute('aria-labelledby') !== null ||
        (control.id !== '' && document.querySelector(`label[for="${control.id}"]`) !== null) ||
        control.closest('label') !== null;
      const description = `${control.tagName.toLowerCase()}#${control.id} .${control.className}`;
      expect(labelled, `controle sans etiquette : ${description}`).toBe(true);
    }
  });

  it('garde les trois sprites dans le DOM, un seul visible', () => {
    // Regression : les sprites etaient precharges via `new Image()`, ce qui
    // ne remplit que le cache HTTP. Serveur arrete, la revalidation echouait
    // et `Rita_masked.png` -- le sprite du mode hors connexion -- s'affichait
    // casse. Les garder dans le DOM immunise l'echange.
    const sprites = [...document.querySelectorAll<HTMLImageElement>('img.rita')];
    expect(sprites).toHaveLength(3);
    expect(sprites.map((img) => img.getAttribute('src')?.split('/').at(-1)).sort()).toStrictEqual([
      'Rita_anonimized.webp',
      'Rita_censured.webp',
      'Rita_masked.webp',
    ]);
    expect(sprites.filter((img) => !img.hidden)).toHaveLength(1);

    // Decoratifs : un libelle textuel porte l'etat (RGAA 1.2).
    for (const sprite of sprites) {
      expect(sprite.getAttribute('alt')).toBe('');
      expect(sprite.getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('porte les regions d’annonce des le chargement', () => {
    const polite = document.getElementById('live-polite');
    const assertive = document.getElementById('live-assertive');
    expect(polite?.getAttribute('aria-live')).toBe('polite');
    expect(assertive?.getAttribute('role')).toBe('alert');
  });
});

describe('modales', () => {
  const openByLabel = (label: string): void => {
    const trigger = [...document.querySelectorAll('button')].find(
      (node) => node.textContent === label,
    );
    expect(trigger, `bouton « ${label} » introuvable`).toBeDefined();
    trigger?.click();
  };

  it.each([['Audit F12'], ['Mentions légales & Confidentialité'], ['Accessibilité']])(
    '%s : aucune violation detectable',
    async (label) => {
      openByLabel(label);
      const overlay = document.getElementById('overlay');
      expect(overlay?.hidden).toBe(false);

      const violations = await analyze();
      expect(describeViolations(violations)).toBe('');
    },
  );

  it('declare role, aria-modal et un titre accessible', () => {
    openByLabel('Accessibilité');
    const dialog = document.getElementById('modal');
    expect(dialog?.getAttribute('role')).toBe('dialog');
    expect(dialog?.getAttribute('aria-modal')).toBe('true');

    const labelledBy = dialog?.getAttribute('aria-labelledby');
    expect(labelledBy).not.toBeNull();
    expect(document.getElementById(labelledBy ?? '')?.textContent).toBe('Accessibilité');
  });

  it('met l’arriere-plan hors d’atteinte, puis le restitue', () => {
    const main = document.getElementById('main-content');
    openByLabel('Accessibilité');
    expect(main?.hasAttribute('inert')).toBe(true);
    expect(main?.getAttribute('aria-hidden')).toBe('true');

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(main?.hasAttribute('inert')).toBe(false);
    expect(main?.getAttribute('aria-hidden')).toBeNull();
  });

  it('rend le focus au bouton qui l’a ouverte', () => {
    const trigger = [...document.querySelectorAll('button')].find(
      (node) => node.textContent === 'Accessibilité',
    );
    trigger?.focus();
    trigger?.click();
    expect(document.activeElement).not.toBe(trigger);

    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.activeElement).toBe(trigger);
  });

  it('piege la tabulation : Tab depuis le dernier element revient au premier', () => {
    // On ouvre une boite a PLUSIEURS elements focusables (Fermer, Annuler,
    // Confirmer) : sur une boite a bouton unique, premier et dernier se
    // confondent et le test passerait meme sans piege.
    const purge = [...document.querySelectorAll('button')].find(
      (node) => node.textContent === 'Purger la session',
    );
    purge?.click();

    const dialog = document.getElementById('modal');
    const focusable = [...(dialog?.querySelectorAll<HTMLElement>('button, a[href], input') ?? [])];
    expect(focusable.length).toBeGreaterThanOrEqual(3);

    const first = focusable[0]!;
    const last = focusable[focusable.length - 1]!;

    last.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    expect(document.activeElement).toBe(first);

    first.focus();
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true }));
    expect(document.activeElement).toBe(last);
  });

  it('une confirmation fermee par Echap vaut refus', async () => {
    const purge = [...document.querySelectorAll('button')].find(
      (node) => node.textContent === 'Purger la session',
    );
    purge?.click();
    await Promise.resolve();

    expect(document.getElementById('overlay')?.hidden).toBe(false);
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(document.getElementById('overlay')?.hidden).toBe(true);
  });
});

describe('placement du bandeau de retour (WCAG 2.2 — 2.4.11)', () => {
  /**
   * Coordonnees RELEVEES dans le navigateur le 27 novembre 2026, a
   * 1440 x 900 et scrollY = 160 : le bandeau colle en bas occupait
   * y = 846 → 884 et recouvrait quatre boutons d'action du panneau de
   * candidats, dont ceux de la ligne qu'il venait d'annoncer.
   *
   * jsdom ne calcule aucune mise en page : l'arbitrage est donc une
   * fonction PURE, testee avec les vrais nombres plutot qu'avec des
   * rectangles tous nuls.
   */
  const bottomBand = { top: 846, bottom: 884, left: 361, right: 1065 };
  const topBand = { top: 16, bottom: 54, left: 361, right: 1065 };

  const mesure = [
    { top: 826, bottom: 850, left: 700, right: 760 }, // Baliser
    { top: 826, bottom: 850, left: 770, right: 830 }, // Ignorer
    { top: 876, bottom: 900, left: 700, right: 760 }, // Baliser
    { top: 876, bottom: 900, left: 770, right: 830 }, // Ignorer
  ];

  it('bascule en haut quand le bas masque des controles', () => {
    expect(chooseFeedbackAnchor(bottomBand, topBand, mesure)).toBe('top');
  });

  it('reste en bas quand il ne masque rien', () => {
    expect(chooseFeedbackAnchor(bottomBand, topBand, [])).toBe('bottom');
    expect(
      chooseFeedbackAnchor(bottomBand, topBand, [
        { top: 100, bottom: 140, left: 361, right: 1065 },
      ]),
    ).toBe('bottom');
  });

  it('reste en bas a egalite : un bandeau qui sautille est pire', () => {
    const haut = { top: 20, bottom: 50, left: 400, right: 500 };
    const bas = { top: 850, bottom: 880, left: 400, right: 500 };
    expect(chooseFeedbackAnchor(bottomBand, topBand, [haut, bas])).toBe('bottom');
  });

  /**
   * Le decompte seul ne suffit pas : a egalite il renvoie « bas », et un
   * controle focalise masque en bas resterait masque. La norme protege le
   * controle qui a le focus, pas le plus grand nombre.
   */
  it('protege le controle focalise avant de compter les autres', () => {
    const focalise = { top: 860, bottom: 884, left: 700, right: 760 };
    const deuxEnHaut = [
      { top: 20, bottom: 44, left: 400, right: 500 },
      { top: 20, bottom: 44, left: 520, right: 620 },
      focalise,
    ];
    // Deux masques en haut contre un seul en bas : le decompte dirait « bas ».
    expect(chooseFeedbackAnchor(bottomBand, topBand, deuxEnHaut)).toBe('bottom');
    // Mais ce seul controle du bas a le focus.
    expect(chooseFeedbackAnchor(bottomBand, topBand, deuxEnHaut, focalise)).toBe('top');
  });

  it('ne bascule pas si le controle focalise serait masque des deux cotes', () => {
    const partout = { top: 0, bottom: 2000, left: 0, right: 2000 };
    expect(chooseFeedbackAnchor(bottomBand, topBand, [partout], partout)).toBe('bottom');
  });

  it('ne compte pas un controle qui touche le bandeau sans le chevaucher', () => {
    const colle = { top: 884, bottom: 920, left: 361, right: 1065 };
    expect(chooseFeedbackAnchor(bottomBand, topBand, [colle])).toBe('bottom');
  });
});
