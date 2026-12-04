import { describe, expect, it } from 'vitest';
import { Persistence, STORAGE_KEYS, type StorageLike } from '../src/core/storage.ts';

/**
 * Allocation des jetons du référentiel : la séparation des deux planchers.
 *
 * Spécification § 7.2, « Le piège que cette décision découvre ».
 *
 * ## Le défaut que ces tests empêchent
 *
 * Les jetons du référentiel partagent l'espace de numérotation des favoris et
 * des temporaires — sinon un `[SOCIETE_3]` du référentiel entrerait en
 * collision avec un `[SOCIETE_3]` personnel.
 *
 * Mais ils **ne peuvent pas partager le même magasin de plancher**.
 * `clearFavorites()` efface les favoris *et* leur plancher. Si le plancher du
 * référentiel y vivait, effacer ses favoris — action parfaitement banale —
 * ferait redescendre le plancher, et le jeton suivant réattribuerait un
 * numéro déjà porté par une règle RSSI.
 *
 * C'est l'invariant 7 par terre, déclenché sans rien faire d'anormal. Et la
 * conséquence n'est pas cosmétique : un texte déjà anonymisé circule avec
 * `[SOCIETE_3]` ; si une entrée personnelle reprend ce numéro, la
 * restitution d'un ancien texte rend **la mauvaise valeur, en silence**.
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

function monter(): { persistence: Persistence; local: FakeStorage } {
  const local = new FakeStorage();
  return { persistence: new Persistence({ session: new FakeStorage(), local }), local };
}

describe('les deux planchers vivent dans des magasins distincts', () => {
  it('effacer les favoris ne touche pas au plancher du référentiel', () => {
    const { persistence, local } = monter();
    persistence.raiseReferenceCounters({ SOCIETE: 3 });
    persistence.saveFavoriteCounters({ SOCIETE: 7 });

    persistence.clearFavorites();

    // Le plancher des favoris part avec eux, c'est voulu et déjà testé.
    expect(local.getItem(STORAGE_KEYS.favoriteCounters)).toBeNull();
    // Celui du référentiel, non : c'est tout l'objet de la séparation.
    expect(persistence.readReferenceCounters()).toStrictEqual({ SOCIETE: 3 });
  });

  it('oublier le référentiel efface la table, jamais le plancher', () => {
    /*
     * Garder la table serait un bug ; faire redescendre le plancher en serait
     * un pire. Les numéros déjà partis dans des textes anonymisés ne doivent
     * jamais être réattribués, même si l'on ne sait plus à quoi ils
     * correspondaient.
     */
    const { persistence } = monter();
    persistence.raiseReferenceCounters({ CLIENT: 4 });
    persistence.writeReferenceTokens({ r1: { categorie: 'CLIENT', index: 4 } });

    persistence.clearReferenceTokens();

    expect(persistence.readReferenceTokens()).toStrictEqual({});
    expect(persistence.readReferenceCounters()).toStrictEqual({ CLIENT: 4 });
  });

  it('le plancher du référentiel ne redescend jamais', () => {
    const { persistence } = monter();
    persistence.raiseReferenceCounters({ SOCIETE: 5 });
    persistence.raiseReferenceCounters({ SOCIETE: 2 });
    expect(persistence.readReferenceCounters()).toStrictEqual({ SOCIETE: 5 });
  });

  it('les deux planchers se combinent par le maximum, catégorie par catégorie', () => {
    /*
     * C'est ce qui empêche la collision dans l'autre sens : une entrée
     * personnelle ne doit pas non plus reprendre un numéro du référentiel.
     */
    const { persistence } = monter();
    persistence.saveFavoriteCounters({ SOCIETE: 2, CLIENT: 9 });
    persistence.raiseReferenceCounters({ SOCIETE: 6, PERSONNE: 1 });

    const favoris = persistence.readFavoriteCounters();
    const referentiel = persistence.readReferenceCounters();
    const effectif: Record<string, number> = { ...favoris };
    for (const [categorie, valeur] of Object.entries(referentiel)) {
      effectif[categorie] = Math.max(effectif[categorie] ?? 0, valeur);
    }

    expect(effectif).toStrictEqual({ SOCIETE: 6, CLIENT: 9, PERSONNE: 1 });
  });
});

describe('la table de jetons ne porte aucune valeur', () => {
  it('n’enregistre que catégorie et numéro', () => {
    // La table reste EN CLAIR. Elle ne le peut que parce qu'elle ne contient
    // ni valeur ni libellé -- un identifiant aléatoire et un numéro.
    const { persistence, local } = monter();
    persistence.writeReferenceTokens({ r7f3a: { categorie: 'ENTREPRISE', index: 1 } });

    const brut = local.getItem(STORAGE_KEYS.referenceTokens) ?? '';
    expect(brut).toContain('r7f3a');
    expect(brut).toContain('ENTREPRISE');
    expect(brut).not.toContain('Boréal');
  });

  it('ignore une entrée abîmée plutôt que de la croire', () => {
    // Le stockage local s'edite a la main. Un index a zero ou negatif
    // reattribuerait un jeton ; une categorie invalide produirait une balise
    // que le moteur ne sait pas relire.
    const { persistence, local } = monter();
    local.setItem(
      STORAGE_KEYS.referenceTokens,
      JSON.stringify({
        bon: { categorie: 'CLIENT', index: 2 },
        indexZero: { categorie: 'CLIENT', index: 0 },
        indexTexte: { categorie: 'CLIENT', index: '3' },
        categorieVide: { categorie: '', index: 1 },
        pasUnObjet: 42,
      }),
    );

    expect(persistence.readReferenceTokens()).toStrictEqual({
      bon: { categorie: 'CLIENT', index: 2 },
    });
  });
});
