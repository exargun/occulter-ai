import { describe, expect, it } from 'vitest';
import { Registry } from '../src/core/registry.ts';
import { anonymizeText } from '../src/core/anonymizer.ts';
import { Persistence, type StorageLike } from '../src/core/storage.ts';
import { forgetReference, installReference } from '../src/core/reference-install.ts';
import { parseReference, type Reference } from '../src/core/reference.ts';

/**
 * Installation d'un référentiel et allocation de ses jetons.
 *
 * Spécification § 7. C'est ici que l'invariant 7 — compteurs strictement
 * monotones — se joue pour de bon.
 *
 * **Le fichier ne porte aucun numéro.** Il ne transporte qu'un `id`
 * technique aléatoire par règle ; le numéro est attribué par ce poste et
 * mémorisé. Deux bénéfices de nature différente :
 *
 *  - on ne fuite pas la taille du référentiel vers le modèle tiers — pas de
 *    `[CLIENT_348]` révélateur dans un prompt ;
 *  - **mardi, `[SOCIETE_1]` désigne la même règle que lundi**. L'allocation
 *    par session ne le garantit pas : coller mardi une réponse d'IA datant de
 *    lundi y restituerait un autre nom, en silence.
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

function referentiel(regles: { id: string; valeur: string; categorie: string }[]): Reference {
  const issue = parseReference(
    JSON.stringify({
      format: 'occulter.reference',
      version: 1,
      organisation: 'Boréal Outillage',
      emisLe: '2026-11-29',
      valideJusquau: '2027-11-29',
      regles: regles.map((r) => ({ ...r, kind: 'literal' })),
    }),
  );
  if (!issue.ok) throw new Error(issue.reasons.join(' | '));
  return issue.reference;
}

/** Un poste : registre neuf, stockage local PARTAGÉ entre les sessions. */
function poste(local: FakeStorage): { registre: Registry; persistence: Persistence } {
  return {
    registre: new Registry(),
    persistence: new Persistence({ session: new FakeStorage(), local }),
  };
}

describe('le jeton d’une règle ne bouge plus', () => {
  it('le même `id` retrouve le même numéro à la session suivante', () => {
    /*
     * Le scénario qui justifie la table. Lundi on installe, on anonymise, le
     * texte part chez l'IA. Mardi, onglet neuf : la réponse revient et doit
     * se relire. Si le numéro avait changé, elle restituerait un autre nom.
     */
    const local = new FakeStorage();
    const lundi = poste(local);
    installReference(lundi.registre, lundi.persistence, referentiel([
      { id: 'r-a', valeur: 'Boréal Outillage', categorie: 'ENTREPRISE' },
      { id: 'r-b', valeur: 'Cartier Frères', categorie: 'ENTREPRISE' },
    ]));
    const sortieLundi = anonymizeText(
      'Dossier Boréal Outillage et Cartier Frères.',
      lundi.registre.activeEntries(),
    ).text;

    const mardi = poste(local);
    const issue = installReference(mardi.registre, mardi.persistence, referentiel([
      { id: 'r-a', valeur: 'Boréal Outillage', categorie: 'ENTREPRISE' },
      { id: 'r-b', valeur: 'Cartier Frères', categorie: 'ENTREPRISE' },
    ]));

    expect(issue).toStrictEqual({ installed: 2, reused: 2, allocated: 0 });
    expect(
      anonymizeText('Dossier Boréal Outillage et Cartier Frères.', mardi.registre.activeEntries())
        .text,
    ).toBe(sortieLundi);
  });

  it('une règle ajoutée au fichier prend un numéro NEUF', () => {
    const local = new FakeStorage();
    const p1 = poste(local);
    installReference(p1.registre, p1.persistence, referentiel([
      { id: 'r-a', valeur: 'Alpha', categorie: 'ENTREPRISE' },
    ]));

    const p2 = poste(local);
    const issue = installReference(p2.registre, p2.persistence, referentiel([
      { id: 'r-a', valeur: 'Alpha', categorie: 'ENTREPRISE' },
      { id: 'r-c', valeur: 'Gamma', categorie: 'ENTREPRISE' },
    ]));

    expect(issue).toStrictEqual({ installed: 2, reused: 1, allocated: 1 });
    const sortie = anonymizeText('Alpha puis Gamma.', p2.registre.activeEntries()).text;
    expect(sortie).toBe('[ENTREPRISE_1] puis [ENTREPRISE_2].');
  });

  it('une règle RETIRÉE du fichier ne libère pas son numéro', () => {
    /*
     * Le cas qui casserait l'invariant 7 le plus discrètement. `Alpha` part
     * du référentiel ; si `[ENTREPRISE_1]` redevenait libre, la règle
     * suivante le reprendrait et un texte anonymisé la semaine dernière
     * restituerait la mauvaise société.
     */
    const local = new FakeStorage();
    const p1 = poste(local);
    installReference(p1.registre, p1.persistence, referentiel([
      { id: 'r-a', valeur: 'Alpha', categorie: 'ENTREPRISE' },
    ]));

    const p2 = poste(local);
    installReference(p2.registre, p2.persistence, referentiel([
      { id: 'r-z', valeur: 'Zeta', categorie: 'ENTREPRISE' },
    ]));

    expect(anonymizeText('Zeta seule.', p2.registre.activeEntries()).text).toBe(
      '[ENTREPRISE_2] seule.',
    );
  });

  it('reclasser une règle sans changer son `id` donne un numéro neuf', () => {
    // Le jeton mémorisé ne vaut que si la CATÉGORIE n'a pas changé.
    const local = new FakeStorage();
    const p1 = poste(local);
    installReference(p1.registre, p1.persistence, referentiel([
      { id: 'r-a', valeur: 'Alpha', categorie: 'CLIENT' },
    ]));

    const p2 = poste(local);
    const issue = installReference(p2.registre, p2.persistence, referentiel([
      { id: 'r-a', valeur: 'Alpha', categorie: 'ENTREPRISE' },
    ]));
    expect(issue.allocated).toBe(1);
    expect(anonymizeText('Alpha.', p2.registre.activeEntries()).text).toBe('[ENTREPRISE_1].');
  });
});

describe('cohabitation avec les entrées personnelles', () => {
  it('n’empiète pas sur les numéros déjà pris par les favoris', () => {
    const local = new FakeStorage();
    const { registre, persistence } = poste(local);
    persistence.saveFavoriteCounters({ ENTREPRISE: 4 });

    installReference(registre, persistence, referentiel([
      { id: 'r-a', valeur: 'Alpha', categorie: 'ENTREPRISE' },
    ]));

    expect(anonymizeText('Alpha.', registre.activeEntries()).text).toBe('[ENTREPRISE_5].');
  });

  it('un import succède au précédent, il ne s’y ajoute pas', () => {
    const local = new FakeStorage();
    const { registre, persistence } = poste(local);
    installReference(registre, persistence, referentiel([
      { id: 'r-a', valeur: 'Alpha', categorie: 'ENTREPRISE' },
    ]));
    installReference(registre, persistence, referentiel([
      { id: 'r-b', valeur: 'Beta', categorie: 'ENTREPRISE' },
    ]));

    const valeurs = registre.activeEntries().map((e) => e.value);
    expect(valeurs).toStrictEqual(['Beta']);
  });
});

describe('oublier le référentiel', () => {
  it('retire les règles et la table, JAMAIS le plancher', () => {
    const local = new FakeStorage();
    const p1 = poste(local);
    installReference(p1.registre, p1.persistence, referentiel([
      { id: 'r-a', valeur: 'Alpha', categorie: 'ENTREPRISE' },
      { id: 'r-b', valeur: 'Beta', categorie: 'ENTREPRISE' },
    ]));

    expect(forgetReference(p1.registre, p1.persistence)).toBe(2);
    expect(p1.registre.activeEntries()).toHaveLength(0);
    expect(p1.persistence.readReferenceTokens()).toStrictEqual({});
    // Le plancher reste : un texte anonymisé avant l'oubli circule toujours.
    expect(p1.persistence.readReferenceCounters()).toStrictEqual({ ENTREPRISE: 2 });

    // Et un référentiel réinstallé après l'oubli repart APRÈS ces numéros.
    const p2 = poste(local);
    installReference(p2.registre, p2.persistence, referentiel([
      { id: 'r-neuf', valeur: 'Gamma', categorie: 'ENTREPRISE' },
    ]));
    expect(anonymizeText('Gamma.', p2.registre.activeEntries()).text).toBe('[ENTREPRISE_3].');
  });
});
