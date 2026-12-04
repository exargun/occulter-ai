import { describe, it, expect } from 'vitest';
import { Registry } from '../src/core/registry.ts';
import {
  exportFavoritesClear,
  exportFavoritesEncrypted,
  parseFavoritesExport,
  importFavorites,
  openEncryptedExport,
} from '../src/core/portability.ts';
import { createVault } from '../src/core/crypto-vault.ts';
import type { RegistryEntry } from '../src/core/types.ts';

function entry(partial: Partial<RegistryEntry>): RegistryEntry {
  return {
    id: 'x',
    value: 'valeur',
    category: 'PRENOM',
    index: 1,
    scope: 'favorite',
    active: true,
    caseInsensitive: true,
    accentInsensitive: false,
    createdAt: 1,
    ...partial,
  };
}

function makeRegistry(): Registry {
  let n = 0;
  let t = 0;
  return new Registry({ newId: () => `local${String(++n)}`, now: () => ++t });
}

const FIXED_DATE = (): Date => new Date('2026-11-26T10:00:00.000Z');

describe('export', () => {
  it('produit un JSON versionne et date', () => {
    const json = exportFavoritesClear([entry({ id: 'a', value: 'Charles' })], FIXED_DATE);
    const parsed: unknown = JSON.parse(json);
    expect(parsed).toMatchObject({
      format: 'occulter.favorites.export',
      version: 1,
      exportedAt: '2026-11-26T10:00:00.000Z',
      encrypted: false,
    });
  });

  it('transporte l’enveloppe chiffree sans jamais l’ouvrir', async () => {
    const { envelope } = await createVault('[{"v":"Charles"}]', 'phrase', 1_000);
    const json = exportFavoritesEncrypted(envelope, FIXED_DATE);

    expect(json).not.toContain('Charles');
    const parsed = parseFavoritesExport(json);
    expect(parsed.kind).toBe('encrypted');
  });
});

describe('analyse d’un fichier importe', () => {
  it('refuse un JSON invalide sans jeter', () => {
    const parsed = parseFavoritesExport('pas du json');
    expect(parsed.kind).toBe('invalid');
  });

  it('refuse un fichier d’une autre application', () => {
    expect(parseFavoritesExport(JSON.stringify({ format: 'autre' })).kind).toBe('invalid');
  });

  it('refuse une version future, en le disant', () => {
    const parsed = parseFavoritesExport(
      JSON.stringify({ format: 'occulter.favorites.export', version: 99 }),
    );
    expect(parsed.kind).toBe('invalid');
    if (parsed.kind !== 'invalid') throw new Error('attendu invalid');
    expect(parsed.reason).toContain('99');
  });

  it('ecarte les entrees malformees et garde les bonnes', () => {
    const json = JSON.stringify({
      format: 'fastainonym.favorites.export',
      version: 1,
      exportedAt: '2026-11-26T10:00:00.000Z',
      encrypted: false,
      entries: [entry({ id: 'bon', value: 'Charles' }), { id: 'casse' }, null],
    });
    const parsed = parseFavoritesExport(json);
    if (parsed.kind !== 'clear') throw new Error('attendu clear');
    expect(parsed.entries.map((e) => e.id)).toStrictEqual(['bon']);
  });
});

describe('import d’un export chiffre', () => {
  const favorites = [
    entry({ id: 'f1', value: 'Sophie Martin', category: 'NOM', index: 1 }),
    entry({ id: 'f2', value: 'Globex', category: 'ENTREPRISE', index: 1 }),
  ];

  it('restitue les entrees avec la bonne phrase de passe', async () => {
    const { envelope } = await createVault(JSON.stringify(favorites), 'phrase-export', 1_000);
    const opened = await openEncryptedExport(envelope, 'phrase-export');

    expect(opened.ok).toBe(true);
    if (!opened.ok) throw new Error(opened.reason);
    expect(opened.entries.map((e) => e.value)).toStrictEqual(['Sophie Martin', 'Globex']);
    expect(opened.entries.every((e) => e.scope === 'favorite')).toBe(true);
  });

  it('refuse une phrase de passe fausse sans jeter', async () => {
    const { envelope } = await createVault(JSON.stringify(favorites), 'phrase-export', 1_000);
    const opened = await openEncryptedExport(envelope, 'mauvaise');

    expect(opened.ok).toBe(false);
    if (opened.ok) throw new Error('attendu un echec');
    expect(opened.reason).toContain('Phrase de passe');
  });

  it('accepte une phrase differente de celle du coffre local', async () => {
    // Deux postes, deux phrases : c'est tout l'interet d'un export portable.
    const { envelope } = await createVault(JSON.stringify(favorites), 'phrase-du-poste-A', 1_000);
    const opened = await openEncryptedExport(envelope, 'phrase-du-poste-A');
    expect(opened.ok).toBe(true);
  });

  it('reste lisible meme si le nombre d’iterations a change depuis', async () => {
    // L'enveloppe porte ses propres parametres de derivation.
    const { envelope } = await createVault(JSON.stringify(favorites), 'phrase', 500);
    expect(envelope.kdf.iterations).toBe(500);
    const opened = await openEncryptedExport(envelope, 'phrase');
    expect(opened.ok).toBe(true);
  });

  it('refuse un contenu dechiffre qui n’est pas une liste', async () => {
    const { envelope } = await createVault('{"pas":"une liste"}', 'phrase', 1_000);
    const opened = await openEncryptedExport(envelope, 'phrase');
    expect(opened.ok).toBe(false);
    if (opened.ok) throw new Error('attendu un echec');
    expect(opened.reason).toContain('illisible');
  });

  it('ecarte les entrees malformees du coffre sans perdre les bonnes', async () => {
    const mixed = JSON.stringify([favorites[0], { id: 'casse' }, null]);
    const { envelope } = await createVault(mixed, 'phrase', 1_000);
    const opened = await openEncryptedExport(envelope, 'phrase');
    if (!opened.ok) throw new Error(opened.reason);
    expect(opened.entries).toHaveLength(1);
  });

  it('boucle complete : export chiffre, relecture, import avec collision', async () => {
    const { envelope } = await createVault(JSON.stringify(favorites), 'phrase', 1_000);
    const json = exportFavoritesEncrypted(envelope, FIXED_DATE);
    expect(json).not.toContain('Sophie');

    const parsed = parseFavoritesExport(json);
    if (parsed.kind !== 'encrypted') throw new Error('attendu encrypted');

    const opened = await openEncryptedExport(parsed.vault, 'phrase');
    if (!opened.ok) throw new Error(opened.reason);

    const registry = makeRegistry();
    registry.add({ value: 'Quelqu’un d’autre', category: 'NOM' }); // occupe [NOM_1]

    const report = importFavorites(registry, opened.entries);
    expect(report.reindexed).toBe(1);
    expect(report.added).toBe(1);

    const tokens = registry.list().map((e) => `${e.category}_${String(e.index)}`);
    expect(new Set(tokens).size).toBe(tokens.length);
  });
});

describe('politique de collision a l’import', () => {
  it('reprend telle quelle une entree sans conflit', () => {
    const registry = makeRegistry();
    const report = importFavorites(registry, [
      entry({ id: 'distant', value: 'Alice', category: 'PRENOM', index: 1 }),
    ]);

    expect(report).toStrictEqual({ added: 1, merged: 0, reindexed: 0, rejected: 0 });
    expect(registry.get('distant')?.scope).toBe('favorite');
  });

  it('fusionne une valeur deja connue en gardant le jeton LOCAL', () => {
    const registry = makeRegistry();
    const local = registry.add({ value: 'Charles', category: 'PRENOM' });

    const report = importFavorites(registry, [
      entry({ id: 'distant', value: 'Charles', category: 'NOM', index: 7 }),
    ]);

    expect(report.merged).toBe(1);
    expect(registry.size()).toBe(1);
    const kept = registry.get(local.id);
    // Le jeton local survit : un texte deja anonymise ici reste restituable.
    expect(kept?.category).toBe('PRENOM');
    expect(kept?.index).toBe(1);
    expect(kept?.scope).toBe('favorite');
  });

  it('reindexe une entree dont le jeton est deja pris par une AUTRE valeur', () => {
    const registry = makeRegistry();
    registry.add({ value: 'Charles', category: 'PRENOM' }); // occupe [PRENOM_1]

    const report = importFavorites(registry, [
      entry({ id: 'distant', value: 'Alice', category: 'PRENOM', index: 1 }),
    ]);

    expect(report.reindexed).toBe(1);
    const alice = registry.list().find((e) => e.value === 'Alice');
    expect(alice?.index).toBe(2);
    // L'entree locale n'a pas bouge.
    expect(registry.list().find((e) => e.value === 'Charles')?.index).toBe(1);
  });

  it('ne produit jamais deux entrees avec le meme jeton', () => {
    const registry = makeRegistry();
    registry.add({ value: 'Charles', category: 'PRENOM' });

    importFavorites(registry, [
      entry({ id: 'd1', value: 'Alice', category: 'PRENOM', index: 1 }),
      entry({ id: 'd2', value: 'Bob', category: 'PRENOM', index: 1 }),
      entry({ id: 'd3', value: 'Clara', category: 'PRENOM', index: 2 }),
    ]);

    const tokens = registry.list().map((e) => `${e.category}_${String(e.index)}`);
    expect(new Set(tokens).size).toBe(tokens.length);
    expect(registry.size()).toBe(4);
  });

  it('rejette une entree de valeur vide', () => {
    const registry = makeRegistry();
    const report = importFavorites(registry, [entry({ id: 'vide', value: '' })]);
    expect(report.rejected).toBe(1);
    expect(registry.size()).toBe(0);
  });
});
