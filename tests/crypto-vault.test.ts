import { describe, it, expect } from 'vitest';
import {
  createVault,
  openVault,
  encryptWithKey,
  isVaultEnvelope,
  VaultUnlockError,
  PBKDF2_ITERATIONS,
  MAX_PBKDF2_ITERATIONS,
  bytesToBase64,
  base64ToBytes,
} from '../src/core/crypto-vault.ts';

/**
 * Les tests utilisent un nombre d'iterations reduit : derivier 250 000 fois a
 * chaque cas couterait plusieurs secondes sans rien prouver de plus. La valeur
 * de production est verifiee separement, sur la constante.
 */
const FAST = 1_000;

describe('parametres de production', () => {
  it('derive avec au moins 250 000 iterations PBKDF2', () => {
    expect(PBKDF2_ITERATIONS).toBeGreaterThanOrEqual(250_000);
  });

  it('inscrit les parametres reellement utilises dans l’enveloppe', async () => {
    const { envelope } = await createVault('secret', 'phrase de passe', FAST);
    expect(envelope.kdf.iterations).toBe(FAST);
    expect(envelope.kdf.hash).toBe('SHA-256');
    expect(envelope.cipher.name).toBe('AES-GCM');
    // Sel 16 octets, IV 12 octets.
    expect(base64ToBytes(envelope.kdf.salt)).toHaveLength(16);
    expect(base64ToBytes(envelope.cipher.iv)).toHaveLength(12);
  });
});

describe('cycle chiffrement / dechiffrement', () => {
  it('restitue exactement le texte clair, accents et emojis compris', async () => {
    const clear = JSON.stringify([{ v: 'Jean-Charles Débussy', n: '€1 234,56' }]);
    const { envelope } = await createVault(clear, 'ma phrase', FAST);
    const opened = await openVault(envelope, 'ma phrase');
    expect(opened.plaintext).toBe(clear);
  });

  it('rejette une phrase de passe fausse', async () => {
    const { envelope } = await createVault('secret', 'bonne phrase', FAST);
    await expect(openVault(envelope, 'mauvaise phrase')).rejects.toBeInstanceOf(VaultUnlockError);
  });

  it('detecte une alteration d’un seul octet du chiffre (AES-GCM authentifie)', async () => {
    const { envelope } = await createVault('secret', 'phrase', FAST);
    const bytes = base64ToBytes(envelope.ciphertext);
    bytes[0] = (bytes[0]! ^ 0xff) & 0xff;
    const altered = { ...envelope, ciphertext: bytesToBase64(bytes) };

    await expect(openVault(altered, 'phrase')).rejects.toBeInstanceOf(VaultUnlockError);
  });

  it('tire un IV neuf a chaque chiffrement', async () => {
    const { envelope, key, salt } = await createVault('secret', 'phrase', FAST);
    const second = await encryptWithKey('secret', key, salt, FAST);

    expect(second.cipher.iv).not.toBe(envelope.cipher.iv);
    // Meme texte clair, meme cle, mais chiffres differents : pas de fuite par
    // comparaison de deux sauvegardes successives.
    expect(second.ciphertext).not.toBe(envelope.ciphertext);
  });

  it('tire un sel neuf a chaque creation de coffre', async () => {
    const a = await createVault('secret', 'phrase', FAST);
    const b = await createVault('secret', 'phrase', FAST);
    expect(a.envelope.kdf.salt).not.toBe(b.envelope.kdf.salt);
  });

  it('rechiffre sans redemander la phrase quand le coffre est deverrouille', async () => {
    const { envelope } = await createVault('v1', 'phrase', FAST);
    const opened = await openVault(envelope, 'phrase');

    const updated = await encryptWithKey('v2', opened.key, opened.salt, opened.iterations);
    const reopened = await openVault(updated, 'phrase');
    expect(reopened.plaintext).toBe('v2');
  });
});

describe('cle non extractible', () => {
  it('refuse l’export de la cle derivee', async () => {
    const { key } = await createVault('secret', 'phrase', FAST);
    expect(key.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('raw', key)).rejects.toThrow();
  });
});

describe('validation d’enveloppe', () => {
  it('accepte une enveloppe bien formee', async () => {
    const { envelope } = await createVault('secret', 'phrase', FAST);
    expect(isVaultEnvelope(envelope)).toBe(true);
  });

  it('refuse tout ce qui n’en est pas une', async () => {
    const { envelope } = await createVault('secret', 'phrase', FAST);
    expect(isVaultEnvelope(null)).toBe(false);
    expect(isVaultEnvelope('texte')).toBe(false);
    expect(isVaultEnvelope({ ...envelope, format: 'autre' })).toBe(false);
    expect(isVaultEnvelope({ ...envelope, version: 99 })).toBe(false);
    expect(isVaultEnvelope({ ...envelope, ciphertext: '' })).toBe(false);
    expect(isVaultEnvelope({ ...envelope, kdf: { ...envelope.kdf, hash: 'SHA-1' } })).toBe(false);
  });

  it('refuse d’ouvrir une enveloppe non reconnue, sans exception technique', async () => {
    await expect(
      openVault({ format: 'autre' } as never, 'phrase'),
    ).rejects.toBeInstanceOf(VaultUnlockError);
  });
});

describe('encodage base64', () => {
  it('fait l’aller-retour sur des octets arbitraires, y compris 0x00 et 0xff', () => {
    const bytes = new Uint8Array(512);
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = i % 256;
    expect(base64ToBytes(bytesToBase64(bytes))).toStrictEqual(bytes);
  });

  it('tient sur un volume qui saturerait un spread d’arguments', () => {
    // 200 ko : bien au-dela des 65 536 octets que `crypto.getRandomValues`
    // accepte en un appel, et surtout au-dela de la taille de pile qu'un
    // `String.fromCharCode(...bytes)` naif ferait exploser.
    const bytes = new Uint8Array(200_000);
    for (let offset = 0; offset < bytes.length; offset += 65_536) {
      crypto.getRandomValues(bytes.subarray(offset, Math.min(offset + 65_536, bytes.length)));
    }
    expect(base64ToBytes(bytesToBase64(bytes))).toStrictEqual(bytes);
  });
});

/**
 * Facteur de travail PBKDF2 — recommandation OWASP, et le plafond qui manquait.
 */
describe('facteur de travail de la derivation', () => {
  /** Enveloppe valide, dont on fait varier un seul champ. */
  const enveloppe = (iterations: unknown): unknown => ({
    format: 'occulter.vault',
    version: 1,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: 'AAAAAAAAAAAAAAAA' },
    cipher: { name: 'AES-GCM', iv: 'BBBBBBBBBBBB' },
    ciphertext: 'CCCCCCCCCCCC',
  });

  it('tient le plancher OWASP de 600 000 iterations', () => {
    /*
     * Source primaire, fiche OWASP « Password Storage », relevee le 27 novembre
     * 2026 : « use PBKDF2 with a work factor of 600,000 or more [...] with an
     * internal hash function of HMAC-SHA-256 ».
     *
     * Ce test est une CLIQUET : il interdit de redescendre. Mesure du cout
     * reel dans le navigateur, mediane de cinq tirages : 39 ms a 250 000,
     * 91 ms a 600 000. Il n'y avait pas d'argument d'ergonomie contre.
     */
    expect(PBKDF2_ITERATIONS).toBeGreaterThanOrEqual(600_000);
  });

  it('refuse une enveloppe dont le facteur de travail ferait fondre l’onglet', () => {
    /*
     * Le validateur ne bornait que le bas (`>= 1`). Une enveloppe vient
     * parfois d'un fichier fourni par un tiers : annoncer deux milliards
     * d'iterations fige l'onglet pendant des minutes AVANT toute saisie de
     * phrase de passe. Un deni de service en un fichier.
     */
    expect(isVaultEnvelope(enveloppe(2_000_000_000))).toBe(false);
    expect(isVaultEnvelope(enveloppe(MAX_PBKDF2_ITERATIONS + 1))).toBe(false);
  });

  it('accepte le plafond lui-meme, et refuse ce qui n’est pas un entier positif', () => {
    expect(isVaultEnvelope(enveloppe(MAX_PBKDF2_ITERATIONS))).toBe(true);
    expect(isVaultEnvelope(enveloppe(0))).toBe(false);
    expect(isVaultEnvelope(enveloppe(-1))).toBe(false);
    expect(isVaultEnvelope(enveloppe(600_000.5))).toBe(false);
    expect(isVaultEnvelope(enveloppe(Number.NaN))).toBe(false);
    expect(isVaultEnvelope(enveloppe(Number.POSITIVE_INFINITY))).toBe(false);
    expect(isVaultEnvelope(enveloppe('600000'))).toBe(false);
  });

  it('ouvre encore un coffre cree avec l’ancien facteur de 250 000', async () => {
    /*
     * Le relevement du plancher ne doit pas rendre inouvrable un coffre deja
     * sur le disque : l'enveloppe porte SON propre nombre d'iterations, et
     * c'est celui-la qui sert au deverrouillage.
     */
    const { envelope } = await createVault('{"secret":true}', 'phrase-de-passe', 250_000);

    expect(envelope.kdf.iterations).toBe(250_000);
    const ouvert = await openVault(envelope, 'phrase-de-passe');
    expect(ouvert.plaintext).toBe('{"secret":true}');
    expect(ouvert.iterations).toBe(250_000);
  });
});
