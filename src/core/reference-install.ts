/**
 * Installation d'un referentiel dans le registre, et allocation de ses jetons.
 *
 * Specification § 7. C'est le point ou l'invariant 7 -- compteurs strictement
 * monotones -- se joue pour de bon : tout ce qui precede ne faisait que
 * preparer le terrain.
 *
 * ## Le fichier ne porte AUCUN numero
 *
 * Il ne transporte qu'un `id` technique aleatoire par regle. Le numero est
 * attribue par CE POSTE, et memorise. Deux benefices de nature differente :
 *
 *  - **On ne fuite pas la taille du referentiel** vers le modele tiers. Pas
 *    de `[CLIENT_348]` revelateur dans un prompt : les numeros suivent ce que
 *    ce poste a croise, pas ce que l'organisation possede.
 *  - **Mardi, `[SOCIETE_1]` designe la meme regle que lundi.** L'allocation
 *    par session ne le garantit pas : coller mardi une reponse d'IA datant de
 *    lundi y restituerait un autre nom, EN SILENCE.
 *
 * ## Ce que l'installation ne fait jamais
 *
 * Elle ne reattribue pas un numero deja donne, meme si la regle qui le
 * portait a disparu du fichier. Le plancher ne redescend pas, et la table
 * garde l'attribution : un texte anonymise la semaine derniere doit rester
 * lisible.
 */

import type { Persistence } from './storage.ts';
import type { Registry } from './registry.ts';
import type { Reference } from './reference.ts';

export interface InstallOutcome {
  /** Regles effectivement posees dans le registre. */
  readonly installed: number;
  /** Regles qui retrouvent le jeton deja attribue sur ce poste. */
  readonly reused: number;
  /** Regles qui recoivent un numero neuf. */
  readonly allocated: number;
}

/**
 * Pose les regles d'un referentiel dans le registre.
 *
 * Remplace integralement la couche `reference` : un import succede a un
 * import, il ne s'y ajoute pas. Les jetons, eux, survivent -- c'est toute la
 * raison d'etre de la table.
 */
export function installReference(
  registry: Registry,
  persistence: Persistence,
  reference: Reference,
  now: () => number = Date.now,
): InstallOutcome {
  const table: Record<string, { categorie: string; index: number }> = {
    ...persistence.readReferenceTokens(),
  };

  /*
   * Le plancher effectif combine les deux magasins AVANT d'allouer.
   *
   * Sans cela, un referentiel installe apres la creation de favoris
   * reprendrait des numeros deja portes par ceux-ci. Les deux planchers sont
   * ranges separement -- `clearFavorites()` efface le sien -- mais ils se
   * lisent ensemble.
   */
  const plancher: Record<string, number> = { ...persistence.readFavoriteCounters() };
  for (const [categorie, valeur] of Object.entries(persistence.readReferenceCounters())) {
    plancher[categorie] = Math.max(plancher[categorie] ?? 0, valeur);
  }
  registry.raiseFloor(plancher);

  registry.removeScope('reference');

  let reused = 0;
  let allocated = 0;
  const neufs: Record<string, number> = {};

  for (const regle of reference.regles) {
    const connu = table[regle.id];
    /*
     * Le jeton memorise ne vaut que si la CATEGORIE n'a pas change. Un RSSI
     * qui reclasse une regle de `CLIENT` vers `SOCIETE` sans changer son
     * `id` obtient un numero neuf dans la nouvelle categorie ; l'ancien
     * reste reserve dans la sienne, puisque le plancher ne redescend pas.
     */
    const reutilisable = connu?.categorie === regle.categorie ? connu : undefined;
    const index = reutilisable?.index ?? registry.peekNextIndex(regle.categorie);

    if (reutilisable !== undefined) {
      reused += 1;
    } else {
      allocated += 1;
      table[regle.id] = { categorie: regle.categorie, index };
    }

    neufs[regle.categorie] = Math.max(neufs[regle.categorie] ?? 0, index);

    registry.restore({
      id: `ref-${regle.id}`,
      value: regle.valeur,
      category: regle.categorie,
      index,
      scope: 'reference',
      active: true,
      caseInsensitive: regle.casse === 'ignorer',
      accentInsensitive: regle.accents === 'ignorer',
      createdAt: now(),
    });
  }

  persistence.writeReferenceTokens(table);
  persistence.raiseReferenceCounters(neufs);

  return { installed: reference.regles.length, reused, allocated };
}

/**
 * Oublie le referentiel : les regles quittent le registre, la table part,
 * LE PLANCHER RESTE.
 *
 * Garder la table serait un bug ; faire redescendre le plancher en serait un
 * pire. Les numeros deja partis dans des textes anonymises ne doivent jamais
 * etre reattribues, meme quand on ne sait plus a quoi ils correspondaient.
 */
export function forgetReference(registry: Registry, persistence: Persistence): number {
  const removed = registry.removeScope('reference');
  persistence.clearReferenceTokens();
  persistence.clearReferenceVault();
  return removed;
}
