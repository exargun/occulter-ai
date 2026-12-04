import { describe, expect, it } from 'vitest';
import {
  REFERENCE_FORMAT,
  REFERENCE_LIMITS,
  isExpired,
  parseReference,
  type Reference,
} from '../src/core/reference.ts';

/**
 * Référentiel RSSI : lecture du fichier.
 *
 * Spécification : `docs/2026-11-27-spec-referentiel-rssi.md`.
 *
 * ## Ce que ces tests gardent
 *
 * Un fichier de référentiel vient d'un tiers — le RSSI d'une organisation —
 * et transite par un partage réseau dont le contrôle d'accès est plus faible
 * que celui du poste. Il est donc hostile par défaut, et c'est le REFUS qui
 * fait la valeur du module, pas l'acceptation.
 *
 * Deux dangers de nature différente :
 *
 *  1. **Épuiser le poste.** Même classe de défaut que le plafond d'itérations
 *     PBKDF2 trouvé le 27 novembre : un `kdf.iterations` non borné faisait
 *     tourner le navigateur indéfiniment sur un fichier fourni.
 *  2. **Appliquer un référentiel amputé en croyant l'appliquer entier.** Un
 *     lecteur qui rencontre un type qu'il ne connaît pas et l'ignore en
 *     silence protège moins que ce que l'usager croit — et rien à l'écran ne
 *     le dit. C'est un échec ouvert.
 */

function fichier(surcharge: Record<string, unknown> = {}): string {
  return JSON.stringify({
    format: REFERENCE_FORMAT,
    version: 1,
    organisation: 'Boréal Outillage',
    emisLe: '2026-11-27',
    valideJusquau: '2027-11-27',
    regles: [
      {
        id: 'r7f3a91c',
        kind: 'literal',
        valeur: 'Boréal Outillage',
        categorie: 'ENTREPRISE',
        casse: 'ignorer',
        accents: 'ignorer',
      },
    ],
    ...surcharge,
  });
}

function refus(texte: string): readonly string[] {
  const issue = parseReference(texte);
  if (issue.ok) throw new Error('le fichier a été accepté alors qu’il devait être refusé');
  return issue.reasons;
}

function accepte(texte: string): Reference {
  const issue = parseReference(texte);
  if (!issue.ok) throw new Error(`refusé : ${issue.reasons.join(' | ')}`);
  return issue.reference;
}

describe('un référentiel bien formé est accepté', () => {
  it('rend les champs et la règle', () => {
    const reference = accepte(fichier());
    expect(reference.organisation).toBe('Boréal Outillage');
    expect(reference.regles).toHaveLength(1);
    expect(reference.regles[0]?.categorie).toBe('ENTREPRISE');
    expect(reference.regles[0]?.kind).toBe('literal');
  });

  it('applique les défauts de sensibilité par entrée', () => {
    /*
     * `casse` et `accents` sont réglés PAR RÈGLE, pas globalement : un
     * acronyme de trois lettres ne tolère pas le même laxisme qu'un
     * patronyme. `ACME` en casse ignorée mord dans « acmé ».
     *
     * Défauts retenus : casse ignorée, accents respectés — les mêmes que
     * l'arbitrage du propriétaire sur les entrées du registre.
     */
    const reference = accepte(
      fichier({
        regles: [{ id: 'a1', kind: 'literal', valeur: 'ACME', categorie: 'ENTREPRISE' }],
      }),
    );
    expect(reference.regles[0]?.casse).toBe('ignorer');
    expect(reference.regles[0]?.accents).toBe('respecter');
  });

  it('normalise la catégorie comme le reste du moteur', () => {
    const reference = accepte(
      fichier({
        regles: [{ id: 'a1', kind: 'literal', valeur: 'X', categorie: 'Société mère' }],
      }),
    );
    expect(reference.regles[0]?.categorie).toBe('SOCIETE_MERE');
  });
});

describe('ce qui doit faire refuser le fichier', () => {
  it('un type de règle inconnu, et il est NOMMÉ', () => {
    /*
     * Le cœur du § 3.4. Ignorer `regex` en silence appliquerait un
     * référentiel amputé. Et nommer le type est ce qui permet au RSSI de
     * corriger son fichier : « non pris en charge » tout court ne le dit pas.
     */
    const raisons = refus(
      fichier({
        regles: [{ id: 'a1', kind: 'regex', valeur: '.*', categorie: 'ENTREPRISE' }],
      }),
    );
    expect(raisons.join(' ')).toContain('regex');
    expect(raisons.join(' ')).toContain('non pris en charge');
  });

  it('une étiquette de format étrangère', () => {
    expect(refus(fichier({ format: 'occulter.favorites.export' })).join(' ')).toContain(
      REFERENCE_FORMAT,
    );
  });

  it('une version de format inconnue, plutôt que de deviner', () => {
    expect(refus(fichier({ version: 2 })).join(' ')).toContain('non prise en charge');
  });

  it('un fichier plus gros que la borne, AVANT de l’analyser', () => {
    // La borne porte sur les octets transmis, pas sur l'objet construit :
    // analyser d'abord reviendrait à payer le coût qu'on veut éviter.
    const enorme = REFERENCE_LIMITS.maxBytes + 1;
    expect(refus2(fichier(), enorme).join(' ')).toContain('maximum');
  });

  it('trop de règles', () => {
    const regles = Array.from({ length: REFERENCE_LIMITS.maxRules + 1 }, (_, i) => ({
      id: `r${String(i)}`,
      kind: 'literal',
      valeur: `v${String(i)}`,
      categorie: 'REF',
    }));
    expect(refus(fichier({ regles })).join(' ')).toContain('maximum');
  });

  it('une valeur plus longue que la borne', () => {
    const valeur = 'a'.repeat(REFERENCE_LIMITS.maxValueLength + 1);
    expect(
      refus(fichier({ regles: [{ id: 'a1', kind: 'literal', valeur, categorie: 'REF' }] })).join(
        ' ',
      ),
    ).toContain('caractères');
  });

  it('un `id` en double, qui casserait la mise à jour v1 → v2', () => {
    const regle = { kind: 'literal', valeur: 'X', categorie: 'REF' };
    expect(
      refus(fichier({ regles: [{ id: 'a1', ...regle }, { id: 'a1', ...regle }] })).join(' '),
    ).toContain('double');
  });

  it('une date qui n’existe pas', () => {
    // `2026-02-31` passe une expression régulière de forme et pas le
    // calendrier. `new Date` l'accepterait en glissant au 3 mars.
    expect(refus(fichier({ emisLe: '2026-02-31' })).join(' ')).toContain('emisLe');
    expect(refus(fichier({ valideJusquau: '27/11/2027' })).join(' ')).toContain('valideJusquau');
  });

  it('du JSON invalide, sans jeter d’exception', () => {
    expect(refus('{ ceci n’est pas du JSON').join(' ')).toContain('JSON');
  });

  it('un référentiel vide : ce n’est jamais ce que le RSSI voulait', () => {
    expect(refus(fichier({ regles: [] })).join(' ')).toContain('aucune règle');
  });

  it('nomme TOUTES les règles fautives, pas seulement la première', () => {
    // Un RSSI qui corrige son fichier une erreur à la fois y passe la
    // journée. Le rang est donné pour qu'il sache où regarder.
    const raisons = refus(
      fichier({
        regles: [
          { id: 'a1', kind: 'literal', valeur: 'X', categorie: 'REF' },
          { id: 'a2', kind: 'regex', valeur: '.*', categorie: 'REF' },
          { id: 'a3', kind: 'literal', valeur: '', categorie: 'REF' },
        ],
      }),
    );
    expect(raisons).toHaveLength(2);
    expect(raisons[0]).toContain('règle 2');
    expect(raisons[1]).toContain('règle 3');
  });
});

describe('validité dans le temps', () => {
  it('expire après la fin du jour indiqué, pas avant', () => {
    const reference = accepte(fichier({ valideJusquau: '2027-11-27' }));
    expect(isExpired(reference, new Date('2027-11-27T23:59:00Z'))).toBe(false);
    expect(isExpired(reference, new Date('2027-11-28T00:00:01Z'))).toBe(true);
  });
});

/** Variante de `refus` qui impose la taille d'origine du fichier. */
function refus2(texte: string, octets: number): readonly string[] {
  const issue = parseReference(texte, octets);
  if (issue.ok) throw new Error('accepté alors qu’il devait être refusé');
  return issue.reasons;
}
