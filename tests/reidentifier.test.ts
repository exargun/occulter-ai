import { describe, it, expect } from 'vitest';
import { Registry } from '../src/core/registry.ts';
import { anonymizeText } from '../src/core/anonymizer.ts';
import { reidentifyText, type OrphanOverride } from '../src/core/reidentifier.ts';
import { parseTokenBody, normalizeCategory, findTokenOccurrences } from '../src/core/tokens.ts';
import type { NewEntryInput, RegistryEntry } from '../src/core/types.ts';

function build(inputs: readonly NewEntryInput[]): readonly RegistryEntry[] {
  let n = 0;
  let t = 0;
  const registry = new Registry({ newId: () => `e${String(++n)}`, now: () => ++t });
  for (const input of inputs) registry.add(input);
  return registry.list();
}

const CHARLES = build([
  { value: 'Charles', category: 'PRENOM' },
  { value: 'Acme', category: 'ENTREPRISE' },
]);

describe('derives classiques des LLM', () => {
  it('restitue un jeton canonique', () => {
    expect(reidentifyText('Bonjour [PRENOM_1].', CHARLES).text).toBe('Bonjour Charles.');
  });

  it('tolere la casse modifiee', () => {
    expect(reidentifyText('[prenom_1] et [Prenom_1]', CHARLES).text).toBe('Charles et Charles');
  });

  it('tolere les espaces internes parasites', () => {
    expect(reidentifyText('[ PRENOM_1 ] puis [PRENOM _1]', CHARLES).text).toBe(
      'Charles puis Charles',
    );
  });

  it('tolere les echappements Markdown', () => {
    expect(reidentifyText('\\[PRENOM\\_1\\]', CHARLES).text).toBe('Charles');
  });

  it('conserve le formatage englobant', () => {
    expect(reidentifyText('**[PRENOM_1]** et _[ENTREPRISE_1]_', CHARLES).text).toBe(
      '**Charles** et _Acme_',
    );
  });

  it('restitue plusieurs occurrences dans un meme paragraphe', () => {
    const result = reidentifyText('[PRENOM_1] a ecrit a [PRENOM_1] chez [ENTREPRISE_1].', CHARLES);
    expect(result.text).toBe('Charles a ecrit a Charles chez Acme.');
    expect(result.restoredCount).toBe(3);
  });
});

describe('diagnostic', () => {
  it('compte les balises restaurees et les non reconnues', () => {
    const result = reidentifyText('[PRENOM_1], [PRENOM_9] et [NOM_4]', CHARLES);
    expect(result.restoredCount).toBe(1);
    expect(result.unknownCount).toBe(2);
    expect(result.unknownTokens).toStrictEqual(['[NOM_4]', '[PRENOM_9]']);
  });

  it('ne compte qu’une fois une balise orpheline repetee, mais compte ses occurrences', () => {
    const result = reidentifyText('[PRENOM_9] [PRENOM_9] [PRENOM_9]', CHARLES);
    expect(result.unknownCount).toBe(3);
    expect(result.unknownTokens).toStrictEqual(['[PRENOM_9]']);
  });

  it('laisse les balises orphelines intactes dans le texte', () => {
    expect(reidentifyText('garde [PRENOM_9] tel quel', CHARLES).text).toBe(
      'garde [PRENOM_9] tel quel',
    );
  });

  it('traite une entree desactivee comme orpheline, sans la restaurer', () => {
    const entries = build([{ value: 'Charles', category: 'PRENOM', active: false }]);
    const result = reidentifyText('[PRENOM_1]', entries);
    expect(result.text).toBe('[PRENOM_1]');
    expect(result.unknownTokens).toStrictEqual(['[PRENOM_1]']);
  });
});

describe('faux positifs : ce qui ne doit PAS etre pris pour une balise', () => {
  it('ignore un appel de note [1] et une reference [Dupont]', () => {
    const result = reidentifyText('Voir [1] et [Dupont] ainsi que [12].', CHARLES);
    expect(result.unknownCount).toBe(0);
    expect(result.text).toBe('Voir [1] et [Dupont] ainsi que [12].');
  });

  it('ignore un lien Markdown', () => {
    const source = 'cf. [la documentation](./docs/index.md) pour la suite';
    const result = reidentifyText(source, CHARLES);
    expect(result.unknownCount).toBe(0);
    expect(result.text).toBe(source);
  });

  it('ignore une case a cocher Markdown et un index de tableau', () => {
    const source = '- [ ] a faire\n- [x] fait\ntab[0] et tab[i]';
    expect(reidentifyText(source, CHARLES).unknownCount).toBe(0);
  });

  it('ignore un identifiant sans suffixe numerique', () => {
    expect(reidentifyText('[PRENOM] et [PRENOM_]', CHARLES).unknownCount).toBe(0);
  });
});

describe('correction manuelle des balises non reconnues', () => {
  const entries = build([
    { value: 'Charles', category: 'PRENOM' },
    { value: 'Acme SA', category: 'ENTREPRISE' },
  ]);

  it('associe une balise inventée à une entrée du registre', () => {
    // Cas réel : le modèle traduit [ENTREPRISE_1] en [COMPANY_1].
    const overrides = new Map<string, OrphanOverride>([
      ['[COMPANY_1]', { kind: 'entry', entryId: 'e2' }],
    ]);
    const result = reidentifyText('Facture [COMPANY_1] pour [PRENOM_1].', entries, overrides);

    expect(result.text).toBe('Facture Acme SA pour Charles.');
    expect(result.restoredCount).toBe(1);
    expect(result.correctedCount).toBe(1);
    expect(result.unknownCount).toBe(0);
  });

  it('résout toutes les occurrences du même jeton d’un seul coup', () => {
    const overrides = new Map<string, OrphanOverride>([
      ['[PERSONNE_99]', { kind: 'text', value: 'Paul Renard' }],
    ]);
    const result = reidentifyText(
      '[PERSONNE_99] a écrit à [PERSONNE_99], puis [PERSONNE_99] a rappelé.',
      entries,
      overrides,
    );

    expect(result.text).toBe('Paul Renard a écrit à Paul Renard, puis Paul Renard a rappelé.');
    expect(result.correctedCount).toBe(3);
    expect(result.corrected).toHaveLength(3);
  });

  it('retire une balise hallucinée sans laisser de trace', () => {
    const overrides = new Map<string, OrphanOverride>([['[REF_7]', { kind: 'remove' }]]);
    const result = reidentifyText('Dossier [REF_7]clos.', entries, overrides);

    expect(result.text).toBe('Dossier clos.');
    expect(result.correctedCount).toBe(1);
    expect(result.unknownCount).toBe(0);
  });

  it('ne touche pas aux balises que le registre reconnaît déjà', () => {
    // Une correction sur un jeton valide ne doit pas pouvoir le détourner.
    const overrides = new Map<string, OrphanOverride>([
      ['[PRENOM_1]', { kind: 'text', value: 'DÉTOURNÉ' }],
    ]);
    const result = reidentifyText('[PRENOM_1]', entries, overrides);

    expect(result.text).toBe('Charles');
    expect(result.correctedCount).toBe(0);
    expect(result.restoredCount).toBe(1);
  });

  it('redevient orpheline si l’entrée associée a disparu du registre', () => {
    const overrides = new Map<string, OrphanOverride>([
      ['[COMPANY_1]', { kind: 'entry', entryId: 'entree-supprimee' }],
    ]);
    const result = reidentifyText('[COMPANY_1]', entries, overrides);

    expect(result.text).toBe('[COMPANY_1]');
    expect(result.correctedCount).toBe(0);
    expect(result.unknownCount).toBe(1);
  });

  it('repère les corrections dans le texte de sortie, pour les annoter', () => {
    const overrides = new Map<string, OrphanOverride>([
      ['[PERSONNE_99]', { kind: 'text', value: 'Paul' }],
    ]);
    const result = reidentifyText('Bonjour [PERSONNE_99] !', entries, overrides);
    const span = result.corrected[0]!;

    expect(result.text.slice(span.start, span.end)).toBe('Paul');
    expect(span.token).toBe('[PERSONNE_99]');
    expect(span.kind).toBe('text');
  });

  it('mélange restitution, correction et orpheline résiduelle', () => {
    const overrides = new Map<string, OrphanOverride>([
      ['[COMPANY_1]', { kind: 'entry', entryId: 'e2' }],
    ]);
    const result = reidentifyText(
      '[PRENOM_1] chez [COMPANY_1], voir [TELEPHONE_4].',
      entries,
      overrides,
    );

    expect(result.text).toBe('Charles chez Acme SA, voir [TELEPHONE_4].');
    expect(result.restoredCount).toBe(1);
    expect(result.correctedCount).toBe(1);
    expect(result.unknownCount).toBe(1);
    expect(result.unknownTokens).toStrictEqual(['[TELEPHONE_4]']);
  });
});

describe('aller-retour complet', () => {
  it('anonymise puis restitue le texte d’origine a l’identique', () => {
    const source =
      "Bonjour, je suis Charles Dupont, d'Acme SA.\n" +
      "Mon e-mail est c.dupont@acme.test et j'habite 12 rue des Lilas.";
    const entries = build([
      { value: 'Charles Dupont', category: 'NOM' },
      { value: 'Acme SA', category: 'ENTREPRISE' },
      { value: 'c.dupont@acme.test', category: 'EMAIL' },
      { value: '12 rue des Lilas', category: 'ADRESSE' },
    ]);

    const anonymized = anonymizeText(source, entries);
    expect(anonymized.text).not.toContain('Charles');
    expect(anonymized.text).not.toContain('acme.test');

    const restored = reidentifyText(anonymized.text, entries);
    expect(restored.text).toBe(source);
    expect(restored.unknownCount).toBe(0);
  });

  it('survit a un retour de LLM reformate et abime', () => {
    const entries = build([
      { value: 'Charles', category: 'PRENOM' },
      { value: 'Acme', category: 'ENTREPRISE' },
    ]);
    const llmOutput = [
      '## Reponse pour **\\[PRENOM\\_1\\]**',
      '',
      '1. Contacter [ prenom_1 ] chez [ENTREPRISE_1]',
      '2. Voir la note [1] et le lien [doc](./a.md)',
      '3. Balise inconnue : [TELEPHONE_7]',
    ].join('\n');

    const result = reidentifyText(llmOutput, entries);
    expect(result.text).toContain('## Reponse pour **Charles**');
    expect(result.text).toContain('Contacter Charles chez Acme');
    expect(result.text).toContain('la note [1] et le lien [doc](./a.md)');
    expect(result.restoredCount).toBe(3);
    expect(result.unknownTokens).toStrictEqual(['[TELEPHONE_7]']);
  });
});

describe('grammaire des jetons', () => {
  it('normalise un libelle libre en categorie ASCII', () => {
    expect(normalizeCategory('  Numéro de dossier ')).toBe('NUMERO_DE_DOSSIER');
    expect(normalizeCategory('réf.')).toBe('REF');
    expect(normalizeCategory('***')).toBeNull();
    expect(normalizeCategory('1er contact')).toBeNull();
    expect(normalizeCategory('')).toBeNull();
  });

  it('tronque un libelle trop long sans laisser de _ final', () => {
    const long = normalizeCategory('categorie extremement longue pour un jeton');
    expect(long).not.toBeNull();
    expect(long!.length).toBeLessThanOrEqual(24);
    expect(long!.endsWith('_')).toBe(false);
  });

  it('refuse un indice nul, negatif ou absurde', () => {
    expect(parseTokenBody('PRENOM_0')).toBeNull();
    expect(parseTokenBody('PRENOM_-1')).toBeNull();
    expect(parseTokenBody('PRENOM_1234567')).toBeNull();
    expect(parseTokenBody('PRENOM_1')).toStrictEqual({ category: 'PRENOM', index: 1 });
  });

  it('ne laisse jamais deux occurrences se chevaucher', () => {
    const occurrences = findTokenOccurrences('[A_1][B_2] [C_3]');
    expect(occurrences).toHaveLength(3);
    for (let i = 1; i < occurrences.length; i += 1) {
      expect(occurrences[i]!.start).toBeGreaterThanOrEqual(occurrences[i - 1]!.end);
    }
  });
});
