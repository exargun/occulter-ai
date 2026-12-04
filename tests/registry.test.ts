import { describe, it, expect } from 'vitest';
import { Registry } from '../src/core/registry.ts';

function makeRegistry(counterFloor: Readonly<Record<string, number>> = {}): Registry {
  let n = 0;
  let t = 0;
  return new Registry({ counterFloor, newId: () => `e${String(++n)}`, now: () => ++t });
}

describe('compteurs strictement monotones', () => {
  it('n’est jamais reattribue apres suppression', () => {
    const registry = makeRegistry();
    const first = registry.add({ value: 'Charles', category: 'PRENOM' });
    expect(first.index).toBe(1);

    registry.remove(first.id);

    const second = registry.add({ value: 'Alice', category: 'PRENOM' });
    expect(second.index).toBe(2);
  });

  it('reste monotone apres plusieurs suppressions successives', () => {
    const registry = makeRegistry();
    for (const value of ['a', 'b', 'c']) {
      const entry = registry.add({ value, category: 'PRENOM' });
      registry.remove(entry.id);
    }
    expect(registry.add({ value: 'd', category: 'PRENOM' }).index).toBe(4);
  });

  it('compte separement chaque categorie', () => {
    const registry = makeRegistry();
    expect(registry.add({ value: 'a', category: 'PRENOM' }).index).toBe(1);
    expect(registry.add({ value: 'b', category: 'NOM' }).index).toBe(1);
    expect(registry.add({ value: 'c', category: 'PRENOM' }).index).toBe(2);
  });

  it('demarre au-dessus du plancher fourni par les favoris', () => {
    const registry = makeRegistry({ PRENOM: 4 });
    expect(registry.add({ value: 'Alice', category: 'PRENOM' }).index).toBe(5);
    expect(registry.add({ value: 'Bob', category: 'NOM' }).index).toBe(1);
  });

  it('ne fait pas redescendre le plancher quand on le remonte', () => {
    const registry = makeRegistry({ PRENOM: 4 });
    registry.raiseFloor({ PRENOM: 2 });
    expect(registry.peekNextIndex('PRENOM')).toBe(5);
    registry.raiseFloor({ PRENOM: 9 });
    expect(registry.peekNextIndex('PRENOM')).toBe(10);
  });

  it('n’ecrase pas une entree quand un identifiant exterieur entre en collision', () => {
    // Cas reel : un coffre chiffre, dont les identifiants ont ete attribues
    // dans une session precedente, est relu dans une session ou le registre a
    // deja servi. Un ecrasement ferait disparaitre une balise sans trace.
    const registry = makeRegistry();
    const local = registry.add({ value: 'Alice', category: 'PRENOM' });

    const restored = registry.restore({
      id: local.id,
      value: 'Charles',
      category: 'PRENOM',
      index: 1,
      scope: 'favorite',
      active: true,
      caseInsensitive: true,
      accentInsensitive: false,
      createdAt: 1,
    });

    expect(restored.id).not.toBe(local.id);
    expect(registry.size()).toBe(2);
    expect(registry.get(local.id)?.value).toBe('Alice');
  });

  it('remonte le plancher a la restauration d’une entree existante', () => {
    const registry = makeRegistry();
    registry.restore({
      id: 'x',
      value: 'Charles',
      category: 'PRENOM',
      index: 12,
      scope: 'favorite',
      active: true,
      caseInsensitive: true,
      accentInsensitive: false,
      createdAt: 1,
    });
    expect(registry.add({ value: 'Alice', category: 'PRENOM' }).index).toBe(13);
  });
});

describe('pas de doublon pour une meme valeur', () => {
  it('reutilise le jeton existant', () => {
    const registry = makeRegistry();
    const first = registry.add({ value: 'Charles', category: 'PRENOM' });
    const second = registry.add({ value: 'Charles', category: 'PRENOM' });
    expect(second.id).toBe(first.id);
    expect(registry.size()).toBe(1);
  });

  it('reutilise aussi quand seule la casse differe, si l’entree est insensible a la casse', () => {
    const registry = makeRegistry();
    const first = registry.add({ value: 'Charles', category: 'PRENOM' });
    const second = registry.add({ value: 'charles', category: 'PRENOM' });
    expect(second.id).toBe(first.id);
  });

  it('cree bien deux entrees si la premiere est sensible a la casse', () => {
    const registry = makeRegistry();
    registry.add({ value: 'Charles', category: 'PRENOM', caseInsensitive: false });
    registry.add({ value: 'charles', category: 'PRENOM', caseInsensitive: false });
    expect(registry.size()).toBe(2);
  });
});

describe('modification d’entree', () => {
  it('reattribue un indice neuf au changement de categorie', () => {
    const registry = makeRegistry();
    const entry = registry.add({ value: 'Acme', category: 'ENTREPRISE' });
    registry.add({ value: 'Dupont', category: 'NOM' });

    const moved = registry.update(entry.id, { category: 'NOM' });
    expect(moved.category).toBe('NOM');
    expect(moved.index).toBe(2);
  });

  it('conserve le jeton lors d’une promotion en favori', () => {
    const registry = makeRegistry();
    const entry = registry.add({ value: 'Acme', category: 'ENTREPRISE' });
    const promoted = registry.setScope(entry.id, 'favorite');
    expect(promoted.index).toBe(entry.index);
    expect(promoted.scope).toBe('favorite');
  });

  it('bascule actif / inactif', () => {
    const registry = makeRegistry();
    const entry = registry.add({ value: 'Acme', category: 'ENTREPRISE' });
    expect(registry.toggleActive(entry.id).active).toBe(false);
    expect(registry.activeEntries()).toHaveLength(0);
    expect(registry.toggleActive(entry.id).active).toBe(true);
  });

  it('refuse une categorie invalide ou une valeur vide', () => {
    const registry = makeRegistry();
    expect(() => registry.add({ value: '', category: 'PRENOM' })).toThrow();
    expect(() => registry.add({ value: 'x', category: 'pre nom' })).toThrow();
    const entry = registry.add({ value: 'x', category: 'PRENOM' });
    expect(() => registry.update(entry.id, { value: '' })).toThrow();
    expect(() => registry.update('inconnu', { value: 'y' })).toThrow();
  });
});

describe('portees', () => {
  it('purge les temporaires sans toucher aux favoris', () => {
    const registry = makeRegistry();
    registry.add({ value: 'temp', category: 'REF' });
    registry.add({ value: 'fav', category: 'REF', scope: 'favorite' });

    expect(registry.removeScope('temporary')).toBe(1);
    expect(registry.byScope('favorite')).toHaveLength(1);
    // Le compteur reste a 2 : le jeton libere n'est pas recycle.
    expect(registry.peekNextIndex('REF')).toBe(3);
  });

  it('expose les compteurs restreints aux favoris, pour la persistance en clair', () => {
    const registry = makeRegistry();
    registry.add({ value: 'a', category: 'PRENOM', scope: 'favorite' });
    registry.add({ value: 'b', category: 'PRENOM' });
    registry.add({ value: 'c', category: 'PRENOM', scope: 'favorite' });

    expect(registry.countersForScope('favorite')).toStrictEqual({ PRENOM: 3 });
    expect(registry.counters()).toStrictEqual({ PRENOM: 3 });
  });
});
