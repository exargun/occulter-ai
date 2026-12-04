import { describe, expect, it } from 'vitest';
import {
  REFERENCE_ENVELOPE_FORMAT,
  ReferenceUnlockError,
  formatKey,
  isReferenceEnvelope,
  openReference,
  parseKey,
  sealReference,
} from '../src/core/reference-envelope.ts';
import { PBKDF2_ITERATIONS } from '../src/core/crypto-vault.ts';

/**
 * Enveloppe chiffrée du référentiel RSSI — spécification § 5.
 *
 * Distincte du coffre Favoris, et ce n'est pas une duplication : la clé du
 * référentiel est indépendante de la phrase du coffre personnel, pour qu'une
 * rotation d'entreprise ne touche jamais au dictionnaire de l'usager. Deux
 * formats distincts empêchent aussi d'importer un coffre de favoris comme
 * référentiel.
 *
 * Ce qu'elle fait de plus que `crypto-vault` : **l'en-tête est lié en AAD**.
 * Sans cela il est modifiable sans invalider le déchiffrement — on pourrait
 * abaisser le nombre d'itérations annoncé, ou changer le mode de clé, et le
 * texte sortirait quand même.
 */
const CLAIR = '{"format":"occulter.reference","regles":[]}';

describe('aller-retour, dans les deux modes', () => {
  it('mode aléatoire : la clé est rendue, et elle rouvre', async () => {
    const { envelope, key } = await sealReference(CLAIR, { mode: 'aleatoire' });
    expect(key).not.toBeNull();
    expect(envelope.format).toBe(REFERENCE_ENVELOPE_FORMAT);
    expect(envelope.kdf).toBeUndefined();
    expect(await openReference(envelope, key ?? '')).toBe(CLAIR);
  });

  it('mode phrase : PBKDF2 au plancher du coffre Favoris', async () => {
    const { envelope, key } = await sealReference(CLAIR, {
      mode: 'phrase',
      passphrase: 'phrase de passe de recette',
    });
    // Aucune clé à transmettre : c'est la phrase qui circule, par un autre
    // canal et sous la responsabilité du RSSI.
    expect(key).toBeNull();
    expect(envelope.kdf?.iterations).toBe(PBKDF2_ITERATIONS);
    expect(await openReference(envelope, 'phrase de passe de recette')).toBe(CLAIR);
  });

  it('refuse une clé fausse', async () => {
    const { envelope } = await sealReference(CLAIR, {
      mode: 'phrase',
      passphrase: 'la bonne',
    });
    await expect(openReference(envelope, 'la mauvaise')).rejects.toBeInstanceOf(
      ReferenceUnlockError,
    );
  });

  it('ne laisse aucune règle en clair dans l’enveloppe', async () => {
    const { envelope } = await sealReference('{"organisation":"Boréal Outillage"}', {
      mode: 'aleatoire',
    });
    expect(JSON.stringify(envelope)).not.toContain('Boréal');
    expect(JSON.stringify(envelope)).not.toContain('organisation');
  });
});

describe('l’en-tête est authentifié', () => {
  it('changer le MODE annoncé fait échouer le déchiffrement', async () => {
    /*
     * Le cœur de l'AAD. Sans lien, l'en-tête se modifie sans invalider le
     * texte chiffré : on pourrait faire passer une enveloppe à clé aléatoire
     * pour une enveloppe à phrase de passe, ou l'inverse.
     */
    const { envelope, key } = await sealReference(CLAIR, { mode: 'aleatoire' });
    const falsifiee = { ...envelope, mode: 'phrase' as const };
    await expect(openReference(falsifiee, key ?? '')).rejects.toBeInstanceOf(
      ReferenceUnlockError,
    );
  });

  it('changer le nombre d’itérations annoncé fait échouer', async () => {
    const { envelope } = await sealReference(CLAIR, {
      mode: 'phrase',
      passphrase: 'phrase de passe de recette',
    });
    const abaissee = {
      ...envelope,
      kdf: { ...envelope.kdf, iterations: PBKDF2_ITERATIONS + 1 },
    } as typeof envelope;
    await expect(openReference(abaissee, 'phrase de passe de recette')).rejects.toBeInstanceOf(
      ReferenceUnlockError,
    );
  });
});

describe('forme de l’enveloppe', () => {
  it('refuse un nombre d’itérations hors bornes', async () => {
    const { envelope } = await sealReference(CLAIR, {
      mode: 'phrase',
      passphrase: 'phrase de passe de recette',
    });
    expect(isReferenceEnvelope(envelope)).toBe(true);
    // Plancher : une enveloppe annonçant 1 000 itérations affaiblirait la
    // dérivation sans que personne le voie.
    expect(
      isReferenceEnvelope({ ...envelope, kdf: { ...envelope.kdf, iterations: 1_000 } }),
    ).toBe(false);
    // Plafond : même défaut que celui trouvé dans le coffre Favoris le
    // 27 novembre — un fichier fourni ne doit pas faire tourner le
    // navigateur indéfiniment.
    expect(
      isReferenceEnvelope({ ...envelope, kdf: { ...envelope.kdf, iterations: 1e12 } }),
    ).toBe(false);
  });

  it('refuse un coffre de favoris présenté comme référentiel', () => {
    expect(isReferenceEnvelope({ format: 'occulter.vault', version: 1 })).toBe(false);
  });
});

describe('la clé se recopie à la main', () => {
  it('se rend en blocs de quatre et se relit', () => {
    const brut = Uint8Array.from({ length: 32 }, (_, i) => i * 7);
    const rendue = formatKey(brut);
    expect(rendue).toMatch(/^[0-9A-Z]{4}(-[0-9A-Z]{1,4})+$/u);
    expect(parseKey(rendue)).toStrictEqual(brut);
  });

  it('tolère la présentation, pas le contenu', () => {
    const rendue = formatKey(Uint8Array.from({ length: 32 }, () => 9));
    expect(parseKey(rendue.toLowerCase().replace(/-/gu, ' '))).not.toBeNull();
    /*
     * Un caractère hors alphabet fait ÉCHOUER plutôt que d'être ignoré :
     * sinon une clé mal recopiée donnerait une clé valide mais fausse, et
     * l'erreur n'apparaîtrait qu'au déchiffrement, sans dire pourquoi.
     * `I`, `L`, `O` et `U` sont hors alphabet exprès.
     */
    expect(parseKey(`${rendue}I`)).toBeNull();
    expect(parseKey('')).toBeNull();
    expect(parseKey('TROP-COURT')).toBeNull();
  });
});
