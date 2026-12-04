import { describe, it, expect } from 'vitest';
import {
  Persistence,
  STORAGE_KEYS,
  DEFAULT_PREFERENCES,
  parseEntry,
  type StorageLike,
} from '../src/core/storage.ts';
import { Registry } from '../src/core/registry.ts';
import type { RegistryEntry } from '../src/core/types.ts';

/** Stockage instrumente : compte chaque ecriture et chaque suppression. */
class FakeStorage implements StorageLike {
  readonly map = new Map<string, string>();
  writes = 0;
  removals = 0;

  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.writes += 1;
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.removals += 1;
    this.map.delete(key);
  }
  get length(): number {
    return this.map.size;
  }
  key(index: number): string | null {
    return [...this.map.keys()][index] ?? null;
  }
}

function makePersistence(): {
  persistence: Persistence;
  session: FakeStorage;
  local: FakeStorage;
} {
  const session = new FakeStorage();
  const local = new FakeStorage();
  return { persistence: new Persistence({ session, local }), session, local };
}

function entry(partial: Partial<RegistryEntry> = {}): RegistryEntry {
  return {
    id: 'e1',
    value: 'Charles',
    category: 'PRENOM',
    index: 1,
    scope: 'temporary',
    active: true,
    caseInsensitive: true,
    accentInsensitive: false,
    createdAt: 1,
    ...partial,
  };
}

describe('CNIL art. 82 : aucune ecriture au chargement', () => {
  it('un cycle de lecture complet n’ecrit rien, meme sur un stockage vide', () => {
    const { persistence, session, local } = makePersistence();

    persistence.readSession();
    persistence.readFavorites();
    persistence.readFavoriteCounters();
    persistence.readPreferences();
    persistence.hasPreferences();
    persistence.inventory();

    expect(session.writes).toBe(0);
    expect(local.writes).toBe(0);
    expect(session.removals).toBe(0);
    expect(local.removals).toBe(0);
    expect(session.length).toBe(0);
    expect(local.length).toBe(0);
  });

  it('une lecture ne repare pas une valeur corrompue', () => {
    const { persistence, local } = makePersistence();
    local.map.set(STORAGE_KEYS.favorites, '{ ceci n est pas du json');

    expect(persistence.readFavorites()).toStrictEqual({ state: 'absent' });
    expect(local.writes).toBe(0);
    expect(local.getItem(STORAGE_KEYS.favorites)).toBe('{ ceci n est pas du json');
  });

  it('les preferences par defaut ne sont pas persistees tant qu’on n’y touche pas', () => {
    const { persistence, local } = makePersistence();
    expect(persistence.readPreferences()).toStrictEqual(DEFAULT_PREFERENCES);
    expect(persistence.hasPreferences()).toBe(false);
    expect(local.writes).toBe(0);

    persistence.savePreferences({ ...DEFAULT_PREFERENCES, previewOn: false });
    expect(local.writes).toBe(1);
    expect(persistence.hasPreferences()).toBe(true);
  });
});

describe('cycle temporaire / favoris', () => {
  it('enregistre puis relit les entrees temporaires avec leur portee', () => {
    const { persistence } = makePersistence();
    persistence.saveSession([entry()], { PRENOM: 1 });

    const read = persistence.readSession();
    expect(read.entries).toHaveLength(1);
    expect(read.entries[0]!.scope).toBe('temporary');
    expect(read.entries[0]!.value).toBe('Charles');
    expect(read.counters).toStrictEqual({ PRENOM: 1 });
  });

  it('force la portee favorite a la relecture des favoris', () => {
    const { persistence } = makePersistence();
    // On enregistre volontairement une entree marquee « temporary ».
    persistence.saveFavoritesClear([entry({ scope: 'temporary' })]);
    const read = persistence.readFavorites();
    expect(read.state).toBe('clear');
    if (read.state !== 'clear') throw new Error('etat inattendu');
    expect(read.entries[0]!.scope).toBe('favorite');
  });

  it('la purge de session ne touche pas aux favoris', () => {
    const { persistence, local } = makePersistence();
    persistence.saveSession([entry()], {});
    persistence.saveFavoritesClear([entry({ id: 'f1', scope: 'favorite' })]);

    persistence.clearSession();

    expect(persistence.readSession().entries).toHaveLength(0);
    expect(local.getItem(STORAGE_KEYS.favorites)).not.toBeNull();
  });
});

describe('compteurs de favoris, lisibles coffre verrouille', () => {
  it('ne font jamais redescendre la plus haute eau', () => {
    const { persistence } = makePersistence();
    persistence.saveFavoriteCounters({ PRENOM: 7, NOM: 2 });
    persistence.saveFavoriteCounters({ PRENOM: 3, ENTREPRISE: 1 });

    expect(persistence.readFavoriteCounters()).toStrictEqual({
      PRENOM: 7,
      NOM: 2,
      ENTREPRISE: 1,
    });
  });

  it('restent lisibles alors que les favoris sont chiffres', () => {
    const { persistence } = makePersistence();
    persistence.saveFavoriteCounters({ PRENOM: 5 });
    // Etiquette d'AVANT le renommage, volontairement : un coffre deja sur le
    // disque d'un utilisateur doit continuer de s'ouvrir.
    persistence.saveFavoritesEncrypted({
      format: 'fastainonym.vault',
      version: 1,
      kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 250_000, salt: 'c2VsLXRlc3Q=' },
      cipher: { name: 'AES-GCM', iv: 'aXYtdGVzdC0xMg==' },
      ciphertext: 'Y2hpZmZyZQ==',
    });

    expect(persistence.readFavorites().state).toBe('encrypted');
    expect(persistence.readFavoriteCounters()).toStrictEqual({ PRENOM: 5 });
  });

  it('empechent la collision entre un nouveau temporaire et un favori existant', () => {
    const { persistence } = makePersistence();
    persistence.saveFavoriteCounters({ PRENOM: 1 });

    // Session neuve : le registre ne connait pas les favoris (coffre verrouille),
    // mais il recoit leur plancher de compteur.
    const registry = new Registry({
      counterFloor: persistence.readFavoriteCounters(),
      newId: () => 'tmp1',
      now: () => 1,
    });
    const created = registry.add({ value: 'Alice', category: 'PRENOM' });

    expect(created.index).toBe(2);
  });
});

describe('robustesse face a un stockage manipule depuis DevTools', () => {
  it('rejette une entree sans valeur, sans id ou a categorie invalide', () => {
    expect(parseEntry({ id: '', value: 'x', category: 'PRENOM', index: 1 }, 'temporary')).toBeNull();
    expect(parseEntry({ id: 'a', value: '', category: 'PRENOM', index: 1 }, 'temporary')).toBeNull();
    expect(parseEntry({ id: 'a', value: 'x', category: 'pre nom', index: 1 }, 'temporary')).toBeNull();
    expect(parseEntry({ id: 'a', value: 'x', category: 'PRENOM', index: 0 }, 'temporary')).toBeNull();
    expect(parseEntry('texte', 'temporary')).toBeNull();
  });

  it('ignore les entrees invalides sans perdre les valides', () => {
    const { persistence, local } = makePersistence();
    local.map.set(
      STORAGE_KEYS.favorites,
      JSON.stringify({
        format: 'fastainonym.favorites',
        version: 1,
        encrypted: false,
        entries: [entry({ id: 'bon' }), { id: 'casse' }, null, 42],
      }),
    );

    const read = persistence.readFavorites();
    if (read.state !== 'clear') throw new Error('etat inattendu');
    expect(read.entries.map((e) => e.id)).toStrictEqual(['bon']);
  });
});

describe('inventaire pour le tiroir Audit F12', () => {
  it('liste les cles, leur poids, et distingue celles qui ne sont pas a nous', () => {
    const { persistence, session, local } = makePersistence();
    persistence.saveSession([entry()], {});
    local.map.set('une_extension_quelconque', 'xx');

    const inventory = persistence.inventory();
    expect(inventory.session).toHaveLength(1);
    expect(inventory.session[0]!.owned).toBe(true);
    expect(inventory.local.find((i) => i.key === 'une_extension_quelconque')?.owned).toBe(false);

    const stored = session.getItem(STORAGE_KEYS.session) ?? '';
    expect(inventory.session[0]!.bytes).toBe((STORAGE_KEYS.session.length + stored.length) * 2);
    expect(inventory.totalBytes).toBeGreaterThan(0);
  });
});
