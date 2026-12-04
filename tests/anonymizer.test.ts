import { describe, it, expect } from 'vitest';
import { Registry } from '../src/core/registry.ts';
import { anonymizeText } from '../src/core/anonymizer.ts';
import type { NewEntryInput, RegistryEntry } from '../src/core/types.ts';

/** Registre deterministe : ids et horodatages previsibles. */
function makeRegistry(): Registry {
  let n = 0;
  let t = 0;
  return new Registry({
    newId: () => `e${String(++n)}`,
    now: () => ++t,
  });
}

function withEntries(inputs: readonly NewEntryInput[]): {
  registry: Registry;
  entries: readonly RegistryEntry[];
} {
  const registry = makeRegistry();
  for (const input of inputs) registry.add(input);
  return { registry, entries: registry.list() };
}

function anonymize(text: string, inputs: readonly NewEntryInput[]): string {
  return anonymizeText(text, withEntries(inputs).entries).text;
}

describe('bornes de mots Unicode', () => {
  it('ne remplace pas une sous-chaine : « Or » laisse « Alors » intact', () => {
    expect(anonymize('Alors Or alors, Oregon.', [{ value: 'Or', category: 'REF' }])).toBe(
      'Alors [REF_1] alors, Oregon.',
    );
  });

  it('ne remplace pas « Paul » dans « Pauline »', () => {
    expect(
      anonymize('Pauline a vu Paul et Paul-Henri.', [{ value: 'Paul', category: 'PRENOM' }]),
    ).toBe('Pauline a vu [PRENOM_1] et [PRENOM_1]-Henri.');
  });

  it("traite l'apostrophe comme une frontiere (elision francaise)", () => {
    const entries = [{ value: 'Orange', category: 'ENTREPRISE' }];
    expect(anonymize("le contrat d'Orange et d’Orange", entries)).toBe(
      'le contrat d\'[ENTREPRISE_1] et d’[ENTREPRISE_1]',
    );
  });

  it('traite « _ » comme un caractere de mot, pas comme une frontiere', () => {
    // Sans cela, une entree `REF` viendrait mordre dans n'importe quel
    // identifiant technique du texte (`mon_REF_interne`) et, surtout, dans un
    // jeton deja emis. C'est la premiere des deux protections ; le verrou sur
    // les intervalles de jetons est la seconde.
    expect(
      anonymize('mon_REF_interne puis REF seule', [{ value: 'REF', category: 'AUTRE' }]),
    ).toBe('mon_REF_interne puis [AUTRE_1] seule');
  });

  it('respecte les frontieres sur des lettres accentuees', () => {
    expect(anonymize('Rene et Renee', [{ value: 'Rene', category: 'PRENOM' }])).toBe(
      '[PRENOM_1] et Renee',
    );
  });
});

describe('casse et accents', () => {
  it('est insensible a la casse par defaut', () => {
    expect(
      anonymize('CHARLES, Charles et charles', [{ value: 'Charles', category: 'PRENOM' }]),
    ).toBe('[PRENOM_1], [PRENOM_1] et [PRENOM_1]');
  });

  it('peut etre rendu sensible a la casse', () => {
    expect(
      anonymize('CHARLES et Charles', [
        { value: 'Charles', category: 'PRENOM', caseInsensitive: false },
      ]),
    ).toBe('CHARLES et [PRENOM_1]');
  });

  it("n'ignore les accents que sur demande", () => {
    const sensible = [{ value: 'Benoit', category: 'PRENOM' }];
    expect(anonymize('Benoit et Benoît', sensible)).toBe('[PRENOM_1] et Benoît');

    const tolerant = [{ value: 'Benoit', category: 'PRENOM', accentInsensitive: true }];
    expect(anonymize('Benoit et Benoît', tolerant)).toBe('[PRENOM_1] et [PRENOM_1]');
  });

  it('gere les accents decomposes en NFD sans abimer le texte voisin', () => {
    const nfd = 'Benoît travaille ici';
    expect(
      anonymize(nfd, [{ value: 'Benoit', category: 'PRENOM', accentInsensitive: true }]),
    ).toBe('[PRENOM_1] travaille ici');
  });

  it('laisse le texte non remplace identique au caractere pres', () => {
    const source = 'Été 2026 : café — «test». Charles.';
    const out = anonymize(source, [{ value: 'Charles', category: 'PRENOM' }]);
    expect(out).toBe('Été 2026 : café — «test». [PRENOM_1].');
  });
});

describe('chevauchements : la correspondance la plus longue gagne', () => {
  it('« Jean-Charles Dupont » prime sur « Charles »', () => {
    const out = anonymize('Jean-Charles Dupont a appele Charles.', [
      { value: 'Charles', category: 'PRENOM' },
      { value: 'Jean-Charles Dupont', category: 'NOM' },
    ]);
    expect(out).toBe('[NOM_1] a appele [PRENOM_1].');
  });

  it("l'ordre de saisie des entrees ne change pas le resultat", () => {
    const a = anonymize('Jean-Charles Dupont', [
      { value: 'Jean-Charles Dupont', category: 'NOM' },
      { value: 'Charles', category: 'PRENOM' },
    ]);
    const b = anonymize('Jean-Charles Dupont', [
      { value: 'Charles', category: 'PRENOM' },
      { value: 'Jean-Charles Dupont', category: 'NOM' },
    ]);
    expect(a).toBe('[NOM_1]');
    expect(b).toBe('[NOM_1]');
  });
});

describe('passe unique : aucun jeton emis ne peut etre corrompu', () => {
  it("une entree de valeur « REF » n'entame pas un jeton [REF_1] deja present", () => {
    const out = anonymize('Dossier [REF_1] cite la REF du contrat.', [
      { value: 'REF', category: 'AUTRE' },
    ]);
    expect(out).toBe('Dossier [REF_1] cite la [AUTRE_1] du contrat.');
  });

  it("une entree de valeur « PRENOM_1 » ne mord pas dans [PRENOM_1]", () => {
    const out = anonymize('ref [PRENOM_1] et PRENOM_1 brut', [
      { value: 'PRENOM_1', category: 'AUTRE' },
    ]);
    expect(out).toBe('ref [PRENOM_1] et [AUTRE_1] brut');
  });

  it("le jeton d'une entree ne peut pas etre repris par une autre entree", () => {
    // `NOM` est la valeur d'une entree ET le prefixe du jeton de l'autre.
    const out = anonymize('Monsieur NOM se nomme Dupont.', [
      { value: 'Dupont', category: 'NOM' },
      { value: 'NOM', category: 'AUTRE' },
    ]);
    expect(out).toBe('Monsieur [AUTRE_1] se nomme [NOM_1].');
  });
});

describe('comptage et spans', () => {
  it('compte les occurrences par entree', () => {
    const { entries } = withEntries([
      { value: 'Charles', category: 'PRENOM' },
      { value: 'Acme', category: 'ENTREPRISE' },
    ]);
    const result = anonymizeText('Charles chez Acme. Charles rappelle.', entries);
    expect(result.countsByEntryId.get('e1')).toBe(2);
    expect(result.countsByEntryId.get('e2')).toBe(1);
    expect(result.spans).toHaveLength(3);
  });

  it('rend des spans tries et non chevauchants', () => {
    const { entries } = withEntries([
      { value: 'Charles', category: 'PRENOM' },
      { value: 'Dupont', category: 'NOM' },
    ]);
    const { spans } = anonymizeText('Dupont, Charles', entries);
    expect(spans.map((s) => s.matchedText)).toStrictEqual(['Dupont', 'Charles']);
    expect(spans[0]!.end).toBeLessThanOrEqual(spans[1]!.start);
  });

  it('un texte vide ou un registre vide ne produit rien', () => {
    expect(anonymizeText('', withEntries([{ value: 'x', category: 'REF' }]).entries).text).toBe('');
    expect(anonymizeText('rien', []).text).toBe('rien');
  });
});

describe('valeurs non alphanumeriques aux bornes', () => {
  it('detecte un telephone commencant par +', () => {
    expect(
      anonymize('Appeler +33 6 12 34 56 78 demain.', [
        { value: '+33 6 12 34 56 78', category: 'TELEPHONE' },
      ]),
    ).toBe('Appeler [TELEPHONE_1] demain.');
  });

  it('detecte une adresse e-mail entiere', () => {
    expect(
      anonymize('ecrire a c.herbelin@acme.fr svp', [
        { value: 'c.herbelin@acme.fr', category: 'EMAIL' },
      ]),
    ).toBe('ecrire a [EMAIL_1] svp');
  });
});
