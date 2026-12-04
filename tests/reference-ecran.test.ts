// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { AppController } from '../src/ui/app-controller.ts';
import { AppView } from '../src/ui/app-view.ts';
import { NetworkAudit } from '../src/ui/net-audit.ts';
import { Persistence, type StorageLike } from '../src/core/storage.ts';

/**
 * L'écran du référentiel.
 *
 * ## Ce que ces tests gardent
 *
 * Deux défauts mesurés au navigateur pendant la mise au point, qu'aucun test
 * de cœur métier ne pouvait voir :
 *
 *  1. **Les règles s'appliquaient sans apparaître.** L'anonymisation rendait
 *     bien `[ENTREPRISE_1]`, mais le panneau n'affichait que « Temporaires »
 *     et « Favoris » : l'usager ne voyait pas ce qui agissait sur son texte.
 *  2. **Les cartes exposaient des contrôles morts.** « Mettre en favori »,
 *     « Renommer », « Supprimer » et le sélecteur de catégorie étaient
 *     offerts sur une règle du référentiel. Le contrôleur les refuse — c'est
 *     la garde qui compte — mais un bouton qui ne fait rien est pire que pas
 *     de bouton : l'usager clique, rien ne bouge, et il n'apprend pas
 *     pourquoi.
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

let app: AppController;

beforeEach(() => {
  const html = readFileSync('index.html', 'utf8');
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  document.replaceChild(
    document.importNode(parsed.documentElement, true),
    document.documentElement,
  );
  const persistence = new Persistence({ session: new FakeStorage(), local: new FakeStorage() });
  app = new AppController({ persistence, pbkdf2Iterations: 1_000 });
  new AppView({ app, persistence, network: new NetworkAudit(), root: document });
  app.hydrate();
});

/** Pose une règle de référentiel directement dans le registre. */
function poserRegle(): void {
  app.registry.restore({
    id: 'ref-r-a1',
    value: 'Boréal Outillage',
    category: 'ENTREPRISE',
    index: 1,
    scope: 'reference',
    active: true,
    caseInsensitive: true,
    accentInsensitive: false,
    createdAt: 1,
  });
  app.commitExternalRegistryChange();
}

const groupes = (): string[] =>
  [...document.querySelectorAll('#aside .registry-group__name')].map((n) => n.textContent.trim());

describe('le panneau montre la couche référentiel', () => {
  it('n’affiche pas de groupe vide quand il n’y a pas de référentiel', () => {
    // Un groupe permanent occuperait la place et suggérerait une fonction
    // absente à qui n'a pas de référentiel.
    expect(groupes()).toStrictEqual(['Temporaires', 'Favoris']);
  });

  it('affiche le groupe EN PREMIER dès qu’une règle est posée', () => {
    /*
     * L'ordre n'est pas une courtoisie : le référentiel est la couche de
     * plus haut rang, celle qui l'emporte à longueur égale. L'afficher sous
     * les entrées personnelles laisserait croire l'inverse.
     */
    poserRegle();
    expect(groupes()).toStrictEqual(['Référentiel', 'Temporaires', 'Favoris']);
    expect(document.getElementById('aside')?.textContent).toContain('Boréal Outillage');
  });
});

describe('une carte de règle n’offre que ce qui marche', () => {
  const actionsDeLaCarte = (): string[] => {
    const carte = document.querySelector('.entry');
    return [...(carte?.querySelectorAll('.entry__actions button') ?? [])].map((b) =>
      b.textContent.trim(),
    );
  };

  it('n’expose ni promotion, ni renommage, ni suppression', () => {
    poserRegle();
    const actions = actionsDeLaCarte();
    expect(actions).not.toContain('Mettre en favori');
    expect(actions).not.toContain('Renommer');
    expect(actions).not.toContain('Supprimer');
  });

  it('garde la désactivation ponctuelle', () => {
    // Exception prévue par la spécification, que le RSSI peut verrouiller
    // par `verrouillerDesactivation` dans le fichier.
    poserRegle();
    expect(actionsDeLaCarte()).toContain('Désactiver');
  });

  it('verrouille la catégorie et les deux sensibilités', () => {
    poserRegle();
    const carte = document.querySelector('.entry');
    const select = carte?.querySelector('select');
    const cases = [...(carte?.querySelectorAll('input[type="checkbox"]') ?? [])];
    expect(select?.disabled).toBe(true);
    expect(cases.every((c) => (c as HTMLInputElement).disabled)).toBe(true);
  });

  it('une entrée personnelle garde toutes ses actions', () => {
    // La restriction ne doit pas déborder sur les entrées de l'usager.
    app.addEntry({ value: 'Camille Roy', category: 'PERSONNE' });
    const actions = actionsDeLaCarte();
    for (const attendu of ['Désactiver', 'Mettre en favori', 'Renommer', 'Supprimer']) {
      expect(actions, attendu).toContain(attendu);
    }
  });
});

describe('l’import du référentiel a son propre chemin', () => {
  it('un bouton et un champ fichier distincts de ceux des favoris', () => {
    /*
     * Un seul champ partagé obligerait à deviner, au moment du `change`,
     * lequel des deux imports l'usager voulait — donc à lire un référentiel
     * chiffré comme un coffre de favoris avant de s'apercevoir de l'erreur,
     * et le message d'échec parlerait du mauvais format.
     */
    const libelles = [...document.querySelectorAll('input[type="file"]')].map((i) =>
      i.getAttribute('aria-label'),
    );
    expect(libelles).toStrictEqual(['Importer des favoris', 'Importer un référentiel']);

    const boutons = [...document.querySelectorAll('#aside button')].map((b) =>
      b.textContent.trim(),
    );
    expect(boutons).toContain('Référentiel…');
  });
});

describe('référentiel verrouillé : la friction du § 6', () => {
  /*
   * L'état verrouillé est FRÉQUENT, pas exceptionnel : la clé vit en RAM
   * seule, donc elle se ressaisit à chaque onglet. Toute la conception en
   * découle.
   */
  const poserEnveloppeAuRepos = (): void => {
    // Une enveloppe au repos, aucune clé : exactement l'état d'un onglet neuf
    // ouvert sur un poste qui a déjà importé un référentiel.
    const local = new FakeStorage();
    local.setItem(
      'occulter.reference.vault.v1',
      JSON.stringify({
        format: 'occulter.reference.vault',
        version: 1,
        mode: 'aleatoire',
        cipher: { name: 'AES-GCM', iv: 'AAAAAAAAAAAAAAAA' },
        ciphertext: 'AAAA',
      }),
    );
    const html = readFileSync('index.html', 'utf8');
    const parsed = new DOMParser().parseFromString(html, 'text/html');
    document.replaceChild(
      document.importNode(parsed.documentElement, true),
      document.documentElement,
    );
    const persistence = new Persistence({ session: new FakeStorage(), local });
    app = new AppController({ persistence, pbkdf2Iterations: 1_000 });
    new AppView({ app, persistence, network: new NetworkAudit(), root: document });
    app.hydrate();
  };

  it('l’hydratation voit l’enveloppe et se déclare verrouillée', () => {
    poserEnveloppeAuRepos();
    expect(app.snapshot().reference).toBe('locked');
  });

  it('la barre d’état dit VERROUILLÉ, et RIEN d’autre', () => {
    /*
     * Ni organisation, ni version, ni nombre de règles : tout cela est
     * chiffré, et un référentiel verrouillé ne doit pas révéler de qui il
     * vient.
     */
    poserEnveloppeAuRepos();
    const barre = document.getElementById('statusbar')?.textContent ?? '';
    expect(barre).toContain('RSSI: VERROUILLÉ');
    expect(barre).not.toContain('Boréal');
    expect(barre).not.toContain('règles');
  });

  it('n’affiche rien du tout quand il n’y a pas de référentiel', () => {
    // Un segment permanent suggérerait une fonction absente.
    expect(document.getElementById('statusbar')?.textContent).not.toContain('RSSI');
  });

  it('propose le déverrouillage comme action principale', () => {
    poserEnveloppeAuRepos();
    const bouton = document.querySelector('[data-vault="reference-unlock"]');
    expect(bouton?.textContent).toBe('Déverrouiller le référentiel');
    expect(bouton?.className).toContain('btn--primary');
  });

  it('signale qu’une copie partirait SANS les règles', () => {
    /*
     * La condition de la friction n'est pas « le coffre est verrouillé »
     * mais l'ÉCART : un poste sans référentiel du tout n'a rien à avertir.
     */
    expect(app.copyWouldSkipReference()).toBe(false);
    poserEnveloppeAuRepos();
    expect(app.copyWouldSkipReference()).toBe(true);
  });

  it('la friction se rejoue à CHAQUE copie, pas une fois par session', () => {
    /*
     * Le point le plus important du § 6. Une confirmation une fois par
     * session aurait le même défaut que le fail-open silencieux : elle
     * disparaîtrait précisément dans le cas qu'elle vise, la longue journée
     * où l'on copie vingt fois sans y penser.
     *
     * `copyWouldSkipReference` est sans état : rien n'y mémorise un
     * consentement. Ce test garde cette absence.
     */
    poserEnveloppeAuRepos();
    for (let i = 0; i < 5; i += 1) {
      expect(app.copyWouldSkipReference(), `copie ${String(i + 1)}`).toBe(true);
    }
    const source = readFileSync('src/ui/views/zone-source.ts', 'utf8');
    const copie = source.slice(source.indexOf('async #copy()'), source.indexOf('// -- Mise a jour'));
    // Aucun drapeau « déjà confirmé » ne doit apparaître dans ce chemin.
    expect(copie).not.toMatch(/dejaConfirme|alreadyConfirmed|confirmedOnce/u);
  });
});
