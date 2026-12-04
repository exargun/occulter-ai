import { describe, expect, it } from 'vitest';
import {
  LEGACY_STORAGE_KEYS,
  Persistence,
  STORAGE_KEYS,
  type StorageLike,
} from '../src/core/storage.ts';
import { parseFavoritesExport } from '../src/core/portability.ts';

/**
 * Identifiants persistes : les neufs sont figes, les anciens restent LISIBLES.
 *
 * ## L'histoire, parce qu'elle explique la forme de ce fichier
 *
 * Le produit a ete renomme `Occulter` le 27 novembre 2026. J'avais d'abord
 * GELE les prefixes `fastainonym.` en argumentant qu'un prefixe de donnees est
 * un contrat avec les postes installes. L'argument est juste -- mais il n'y
 * avait aucun poste installe : jamais deploye, depot prive, porte de sortie
 * encore rouge. Le proprietaire a vu le resultat dans la modale « Mentions
 * legales » : quatre cles `fastainonym.*` sous un produit nomme Occulter, dans
 * l'ecran meme qui sert d'argument d'auditabilite. Decision revisee, et
 * renommage fait pendant que c'etait encore gratuit.
 *
 * Ce qui reste vrai de l'argument d'origine : un renommage se fait par
 * recherche-remplacement globale, et c'est la que les donnees se perdent. D'ou
 * ce fichier, qui tient les deux bouts :
 *
 *  - les cles et etiquettes NEUVES sont figees, en clair. Les ecrire en clair
 *    et non les lire depuis la constante est deliberé : un test qui lit la
 *    meme constante que le code ne prouve rien.
 *  - les ANCIENNES doivent rester lisibles. Ce poste de developpement porte des
 *    donnees sous l'ancien prefixe ; les ignorer ferait disparaitre des favoris
 *    et, plus grave, le plancher de compteurs -- donc `[PRENOM_1]` reattribue a
 *    une autre valeur, l'invariant 7 par terre.
 *
 * Aucune migration automatique : copier l'ancienne cle vers la neuve au
 * chargement serait une ecriture au chargement, donc la fin de l'exemption de
 * bandeau cookies (invariant 3).
 */

class FakeStorage implements StorageLike {
  readonly map = new Map<string, string>();
  writes = 0;
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.writes += 1;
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

const ENTREE = {
  id: 'e1',
  value: 'Camille Roy',
  category: 'PRENOM',
  index: 1,
  scope: 'favorite',
  active: true,
  caseInsensitive: true,
  accentInsensitive: true,
};

describe('identifiants persistes', () => {
  it('fige les quatre cles de stockage', () => {
    expect(STORAGE_KEYS.session).toBe('occulter.session.v1');
    expect(STORAGE_KEYS.favorites).toBe('occulter.favorites.v1');
    expect(STORAGE_KEYS.favoriteCounters).toBe('occulter.favorites.counters.v1');
    expect(STORAGE_KEYS.prefs).toBe('occulter.prefs.v1');
    // Referentiel RSSI, nees apres le renommage : aucune generation
    // precedente, donc aucune cle de secours a prevoir.
    expect(STORAGE_KEYS.referenceVault).toBe('occulter.reference.vault.v1');
    expect(STORAGE_KEYS.referenceTokens).toBe('occulter.reference.tokens.v1');
    expect(STORAGE_KEYS.referenceCounters).toBe('occulter.reference.counters.v1');
  });

  it('fige les quatre cles de l’epoque precedente, pour la lecture', () => {
    expect(LEGACY_STORAGE_KEYS.session).toBe('fastainonym.session.v1');
    expect(LEGACY_STORAGE_KEYS.favorites).toBe('fastainonym.favorites.v1');
    expect(LEGACY_STORAGE_KEYS.favoriteCounters).toBe('fastainonym.favorites.counters.v1');
    expect(LEGACY_STORAGE_KEYS.prefs).toBe('fastainonym.prefs.v1');
  });

  it('relit un stockage ecrit avant le renommage, SANS rien ecrire', () => {
    const local = new FakeStorage();
    const session = new FakeStorage();
    local.setItem(
      'fastainonym.favorites.v1',
      JSON.stringify({
        format: 'fastainonym.favorites',
        version: 1,
        encrypted: false,
        entries: [ENTREE],
      }),
    );
    local.setItem('fastainonym.favorites.counters.v1', JSON.stringify({ PRENOM: 7 }));
    session.setItem(
      'fastainonym.session.v1',
      JSON.stringify({
        format: 'fastainonym.session',
        version: 1,
        entries: [],
        counters: { PRENOM: 3 },
      }),
    );
    local.writes = 0;
    session.writes = 0;

    const persistence = new Persistence({ session, local });

    expect(persistence.readFavorites().state).toBe('clear');
    expect(persistence.readFavoriteCounters()['PRENOM']).toBe(7);
    expect(persistence.readSession().counters['PRENOM']).toBe(3);
    // Le plancher de compteurs est ce qui tient l'invariant 7 : le perdre
    // reattribuerait [PRENOM_1] a une autre valeur.
    expect(local.writes).toBe(0);
    expect(session.writes).toBe(0);
  });

  it('la cle neuve gagne sur l’ancienne quand les deux existent', () => {
    /*
     * Sinon un poste qui a commence a ecrire sous le nouveau nom verrait
     * resurgir l'ancien etat, qui peut etre plus complet.
     */
    const local = new FakeStorage();
    const session = new FakeStorage();
    const payload = (valeur: string) =>
      JSON.stringify({
        format: 'occulter.favorites',
        version: 1,
        encrypted: false,
        entries: [{ ...ENTREE, value: valeur }],
      });
    local.setItem('fastainonym.favorites.v1', payload('ancienne'));
    local.setItem('occulter.favorites.v1', payload('neuve'));

    const lu = new Persistence({ session, local }).readFavorites();

    expect(lu.state).toBe('clear');
    expect(lu.state === 'clear' ? lu.entries[0]?.value : null).toBe('neuve');
  });

  it('les purges effacent les DEUX generations', () => {
    /*
     * Sans cela, des favoris effaces reviendraient au rechargement suivant,
     * relus depuis l'ancienne cle. C'est le piege propre a une periode de
     * double lecture.
     */
    const local = new FakeStorage();
    const session = new FakeStorage();
    for (const cle of Object.values(LEGACY_STORAGE_KEYS)) local.setItem(cle, '{}');
    for (const cle of Object.values(STORAGE_KEYS)) local.setItem(cle, '{}');
    for (const cle of [LEGACY_STORAGE_KEYS.session, STORAGE_KEYS.session]) {
      session.setItem(cle, '{}');
    }

    const persistence = new Persistence({ session, local });
    persistence.clearFavorites();
    persistence.clearPreferences();
    persistence.clearSession();

    expect(local.getItem(LEGACY_STORAGE_KEYS.favorites)).toBeNull();
    expect(local.getItem(LEGACY_STORAGE_KEYS.favoriteCounters)).toBeNull();
    expect(local.getItem(LEGACY_STORAGE_KEYS.prefs)).toBeNull();
    expect(session.getItem(LEGACY_STORAGE_KEYS.session)).toBeNull();
    expect(local.getItem(STORAGE_KEYS.favorites)).toBeNull();
    expect(session.getItem(STORAGE_KEYS.session)).toBeNull();
  });

  it('l’inventaire d’audit reconnait une ancienne cle comme etant la notre', () => {
    // L'etiqueter « autre » ferait mentir le tiroir Audit F12 sur ce qui est
    // de notre fait -- l'inverse exact de sa raison d'etre.
    const local = new FakeStorage();
    local.setItem(LEGACY_STORAGE_KEYS.favorites, '{}');
    local.setItem('extension-tierce.quelque-chose', '{}');

    const inventaire = new Persistence({ session: new FakeStorage(), local }).inventory();

    const notre = inventaire.local.find((e) => e.key === LEGACY_STORAGE_KEYS.favorites);
    const tierce = inventaire.local.find((e) => e.key === 'extension-tierce.quelque-chose');
    expect(notre?.owned).toBe(true);
    expect(tierce?.owned).toBe(false);
  });

  it('importe encore un export portant l’etiquette d’avant le renommage', () => {
    const ancien = JSON.stringify({
      format: 'fastainonym.favorites.export',
      version: 1,
      encrypted: false,
      entries: [ENTREE],
    });

    expect(parseFavoritesExport(ancien).kind).toBe('clear');
  });

  it('importe encore une enveloppe chiffree d’avant le renommage', () => {
    const ancien = JSON.stringify({
      format: 'fastainonym.favorites.export',
      version: 1,
      encrypted: true,
      vault: {
        format: 'fastainonym.vault',
        version: 1,
        kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations: 250_000, salt: 'AAAAAAAAAAAAAAAA' },
        cipher: { name: 'AES-GCM', iv: 'BBBBBBBBBBBB' },
        ciphertext: 'CCCCCCCCCCCC',
      },
    });

    expect(parseFavoritesExport(ancien).kind).toBe('encrypted');
  });

  it('ce que la modale legale affiche est ce que le code ecrit', async () => {
    /*
     * Le defaut signale par le proprietaire : la table des finalites de
     * `src/config/legal.ts` recopiait les cles a la main, et la copie est
     * restee sur l'ancien prefixe apres le renommage. Une promesse
     * d'auditabilite affichee depuis une seconde source de verite ne vaut
     * rien.
     */
    const { STORAGE_PURPOSES } = await import('../src/config/legal.ts');
    const affichees = STORAGE_PURPOSES.map((p) => p.key).sort();
    const reelles = Object.values(STORAGE_KEYS).slice().sort();

    expect(affichees).toStrictEqual(reelles);
  });
});
