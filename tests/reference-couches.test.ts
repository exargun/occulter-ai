// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { Registry } from '../src/core/registry.ts';
import { anonymizeText } from '../src/core/anonymizer.ts';
import { SCOPE_RANK } from '../src/core/types.ts';
import { AppController } from '../src/ui/app-controller.ts';
import { Persistence, type StorageLike } from '../src/core/storage.ts';

/**
 * Le registre à trois couches.
 *
 * Spécification § 2. Deux règles qui ne se confondent pas :
 *
 *  1. **Le rang ne remplace pas la priorité au plus long intervalle.** Si une
 *     règle du référentiel `ACME` et un favori `ACME Industries` se
 *     chevauchent, c'est le plus long qui gagne. Inverser produirait
 *     `[CLIENT_1] Industries` — une fuite présentée comme une protection.
 *  2. **À longueur égale, le rang départage** : référentiel, puis favoris,
 *     puis temporaires.
 *
 * ## Le défaut que la troisième couche a failli introduire
 *
 * Ajouter `'reference'` à `EntryScope` n'a cassé **aucune compilation**. Les
 * dix-sept endroits qui testent `scope === 'favorite'` rendent simplement
 * faux, donc une règle du référentiel y passe pour un temporaire. La bascule
 * du panneau Registre — `scope === 'favorite' ? 'temporary' : 'favorite'` —
 * en aurait fait un favori de l'usager : exportable, modifiable, détaché du
 * référentiel. Le typecheck ne pouvait pas le voir.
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

function controleur(): AppController {
  const persistence = new Persistence({ session: new FakeStorage(), local: new FakeStorage() });
  const app = new AppController({ persistence, pbkdf2Iterations: 1_000 });
  app.hydrate();
  return app;
}

describe('arbitrage entre couches', () => {
  it('le PLUS LONG gagne, même si le rang dit l’inverse', () => {
    /*
     * Le cas nommé par la spécification. La règle du référentiel est plus
     * haute en rang mais plus courte : elle doit perdre, sinon la sortie
     * contient « [CLIENT_1] Industries » et le nom complet a fuité.
     */
    const registre = new Registry();
    registre.add({ value: 'ACME', category: 'CLIENT', scope: 'reference' });
    registre.add({ value: 'ACME Industries', category: 'ENTREPRISE', scope: 'favorite' });

    const sortie = anonymizeText('Facture ACME Industries du mois.', registre.activeEntries()).text;
    expect(sortie).toContain('[ENTREPRISE_1]');
    expect(sortie).not.toContain('Industries');
  });

  it('à longueur égale, le référentiel passe devant le favori', () => {
    /*
     * HORLOGE INJECTÉE, et ce n'est pas un détail de confort.
     *
     * Première version de ce test : deux `add` successifs sans horloge. Les
     * deux entrées tombaient dans la même milliseconde et recevaient le même
     * index, si bien que le départage final se jouait sur
     * `id.localeCompare` — c'est-à-dire sur un tirage aléatoire. Le test
     * passait, et il passait AUSSI avec le rang de couche retiré : mesuré
     * par mutation. Il ne prouvait rien.
     *
     * Ici le favori est franchement plus ancien. Sans le rang, l'ancienneté
     * le ferait gagner ; c'est exactement ce que le rang doit renverser.
     */
    let horloge = 1_000;
    const registre = new Registry({ now: () => horloge });
    registre.add({ value: 'ACME', category: 'ENTREPRISE', scope: 'favorite' });
    horloge = 9_000;
    registre.add({ value: 'ACME', category: 'CLIENT', scope: 'reference' });

    const sortie = anonymizeText('Facture ACME du mois.', registre.activeEntries()).text;
    expect(sortie).toContain('[CLIENT_1]');
    expect(sortie).not.toContain('[ENTREPRISE_1]');
  });

  it('ordonne les trois couches', () => {
    expect(SCOPE_RANK.reference).toBeLessThan(SCOPE_RANK.favorite);
    expect(SCOPE_RANK.favorite).toBeLessThan(SCOPE_RANK.temporary);
  });
});

describe('doublon exact entre couches', () => {
  it('la règle et le favori COEXISTENT, chacun avec son jeton', () => {
    /*
     * Spécification § 2 : « la règle RSSI prévaut, mais le jeton du favori
     * reste restituable ». Des textes déjà anonymisés circulent avec
     * l'ancien jeton, et la ré-identification doit continuer de les lire.
     *
     * C'est ce qui a imposé de rendre la déduplication consciente de
     * l'espace. Avant, `add` renvoyait l'entrée existante et la règle du
     * référentiel n'était jamais créée : mesuré, le registre ne contenait
     * qu'une seule entrée, en portée `favorite`.
     */
    const registre = new Registry();
    const favori = registre.add({ value: 'ACME', category: 'ENTREPRISE', scope: 'favorite' });
    const regle = registre.add({ value: 'ACME', category: 'CLIENT', scope: 'reference' });

    expect(regle.id).not.toBe(favori.id);
    expect(registre.activeEntries()).toHaveLength(2);
    expect(regle.scope).toBe('reference');
    expect(favori.scope).toBe('favorite');
  });

  it('entre favoris et temporaires, la déduplication reste entière', () => {
    /*
     * Sans elle, baliser une valeur déjà en favori créerait un second jeton
     * qui ne matcherait jamais : la première entrée, plus prioritaire,
     * absorbe le texte. L'élargissement ne doit pas déborder sur ce cas.
     */
    const registre = new Registry();
    const favori = registre.add({ value: 'ACME', category: 'ENTREPRISE', scope: 'favorite' });
    const retente = registre.add({ value: 'ACME', category: 'CLIENT', scope: 'temporary' });
    expect(retente.id).toBe(favori.id);
    expect(registre.activeEntries()).toHaveLength(1);
  });
});

describe('une règle du référentiel n’appartient pas à l’usager', () => {
  const avecRegle = (): { app: AppController; id: string } => {
    const app = controleur();
    const entree = app.registry.add({
      value: 'Boréal Outillage',
      category: 'ENTREPRISE',
      scope: 'reference',
    });
    return { app, id: entree.id };
  };

  it('ne peut pas être promue en favori', () => {
    // Le défaut qu'aurait produit la bascule du panneau Registre.
    const { app, id } = avecRegle();
    expect(app.setEntryScope(id, 'favorite')).toBe(false);
    expect(app.registry.get(id)?.scope).toBe('reference');
  });

  it('ne peut pas être rendue temporaire', () => {
    const { app, id } = avecRegle();
    expect(app.setEntryScope(id, 'temporary')).toBe(false);
    expect(app.registry.get(id)?.scope).toBe('reference');
  });

  it('ne peut pas être renommée', () => {
    const { app, id } = avecRegle();
    app.updateEntry(id, { value: 'Autre chose' });
    expect(app.registry.get(id)?.value).toBe('Boréal Outillage');
  });

  it('ne peut pas être supprimée une par une', () => {
    // On oublie le référentiel en entier, jamais une règle à la main :
    // sinon l'usager croit appliquer le référentiel de son organisation
    // alors qu'il en a retiré les lignes qui le gênaient.
    const { app, id } = avecRegle();
    app.removeEntry(id);
    expect(app.registry.get(id)).toBeDefined();
  });

  it('aucune entrée personnelle ne peut entrer dans le référentiel', () => {
    const app = controleur();
    const entree = app.registry.add({ value: 'Camille Roy', category: 'PERSONNE' });
    expect(app.setEntryScope(entree.id, 'reference')).toBe(false);
    expect(app.registry.get(entree.id)?.scope).toBe('temporary');
  });
});
