/**
 * Enveloppe chiffree du referentiel RSSI.
 *
 * Specification § 5. Distincte du coffre Favoris, et ce n'est pas une
 * duplication : la cle du referentiel est INDEPENDANTE de la phrase du
 * coffre personnel, pour qu'une rotation d'entreprise ne touche jamais au
 * dictionnaire de l'usager. Deux formats distincts empechent aussi
 * d'importer un coffre de favoris comme referentiel, et l'inverse.
 *
 * ## Ce que cette enveloppe fait de plus que `crypto-vault.ts`
 *
 * **L'en-tete est lie en AAD.** Sans cela, il est modifiable sans invalider
 * le dechiffrement : on pourrait abaisser le nombre d'iterations annonce,
 * ou changer le mode de cle, et le texte sortirait quand meme. `crypto-vault`
 * ne le fait pas -- son en-tete n'a rien d'autre a proteger que lui-meme --
 * mais celui-ci porte le MODE, donc il doit etre authentifie.
 *
 * **Deux modes de cle**, et le defaut n'est pas la phrase de passe :
 *
 *  - `aleatoire` : 256 bits tires au sort, rendus en blocs lisibles. Aucun
 *    mot de passe faible possible, dechiffrement instantane, adapte a un
 *    coffre d'equipe ou la cle se transmet par un canal deja sur.
 *  - `phrase` : PBKDF2-SHA-256, plancher de 600 000 iterations, le meme que
 *    le coffre Favoris. Propose quand la cle doit se retenir de tete.
 *
 * ## Ce qu'il protege, et ce qu'il ne protege pas
 *
 * Au repos et en transit : partage de fichier, stockage navigateur, vol de
 * poste, extension indiscrete. PAS contre un utilisateur autorise qui,
 * disposant de la cle, inspecterait la memoire par F12 -- c'est necessaire au
 * fonctionnement meme de l'anonymisation. L'interface doit le dire.
 */

import {
  MAX_PBKDF2_ITERATIONS,
  PBKDF2_ITERATIONS,
  base64ToBytes,
  bytesToBase64,
  deriveKey,
} from './crypto-vault.ts';

export const REFERENCE_ENVELOPE_FORMAT = 'occulter.reference.vault';
export const REFERENCE_ENVELOPE_VERSION = 1;

const IV_BYTES = 12;
const KEY_BYTES = 32;
const SALT_BYTES = 16;

/**
 * Alphabet de rendu de la cle aleatoire.
 *
 * Base 32 sans `I`, `L`, `O` ni `U` : les trois premieres se confondent a
 * l'oeil avec `1` et `0` quand la cle est recopiee d'un courriel ou d'un
 * post-it, la derniere evite de former des mots. Une cle se transmet entre
 * humains ; la rendre en base64 garantirait des erreurs de saisie.
 */
const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export type ReferenceKeyMode = 'aleatoire' | 'phrase';

export interface ReferenceEnvelope {
  readonly format: typeof REFERENCE_ENVELOPE_FORMAT;
  readonly version: typeof REFERENCE_ENVELOPE_VERSION;
  readonly mode: ReferenceKeyMode;
  /** Present seulement en mode `phrase`. */
  readonly kdf?: {
    readonly name: 'PBKDF2';
    readonly hash: 'SHA-256';
    readonly iterations: number;
    readonly salt: string;
  };
  readonly cipher: { readonly name: 'AES-GCM'; readonly iv: string };
  readonly ciphertext: string;
  /**
   * Emplacement reserve, IGNORE en V1.
   *
   * Une signature prouve l'origine parmi les detenteurs de la cle, et
   * seulement si la cle publique est epinglee la ou l'usager ne peut pas la
   * remplacer -- ce qui, dans une page statique qu'il sert lui-meme,
   * n'existe pas. Le champ existe pour que l'ajouter plus tard ne change pas
   * de version de format.
   */
  readonly signature?: string;
}

export class ReferenceUnlockError extends Error {
  constructor(message = 'Clé incorrecte, ou référentiel altéré.') {
    super(message);
    this.name = 'ReferenceUnlockError';
  }
}

const encoder = new TextEncoder();
const decoder = new TextDecoder();

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  crypto.getRandomValues(bytes);
  return bytes;
}

function toBuffer(bytes: Uint8Array): ArrayBuffer {
  return bytes.slice().buffer;
}

/** Rend 32 octets en blocs de quatre caracteres, separes par des tirets. */
export function formatKey(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31] ?? '';
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31] ?? '';
  return (out.match(/.{1,4}/gu) ?? []).join('-');
}

/**
 * Relit une cle saisie a la main.
 *
 * Tolerante a la presentation, stricte sur le contenu : les tirets et les
 * espaces sautent, la casse est ramenee en majuscules, mais un caractere
 * hors alphabet fait echouer plutot que d'etre ignore -- sinon une cle
 * mal recopiee donnerait une cle VALIDE mais fausse, et l'erreur
 * n'apparaitrait qu'au dechiffrement, sans dire pourquoi.
 */
export function parseKey(text: string): Uint8Array | null {
  const nettoye = text.replace(/[\s-]/gu, '').toUpperCase();
  if (nettoye.length === 0) return null;
  const bytes: number[] = [];
  let bits = 0;
  let value = 0;
  for (const char of nettoye) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) return null;
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  if (bytes.length !== KEY_BYTES) return null;
  return Uint8Array.from(bytes);
}

/**
 * Donnees authentifiees : tout l'en-tete, serialise dans un ordre fixe.
 *
 * L'ordre est impose a la main plutot que laisse a `JSON.stringify` sur un
 * objet reconstruit : deux ordres de cles differents produiraient deux AAD
 * differentes, et le dechiffrement echouerait sur une enveloppe pourtant
 * intacte. Le champ `signature` en est exclu, puisqu'il sera pose APRES le
 * chiffrement le jour ou il servira.
 */
function headerAad(envelope: ReferenceEnvelope): Uint8Array {
  const kdf =
    envelope.kdf === undefined
      ? null
      : {
          name: envelope.kdf.name,
          hash: envelope.kdf.hash,
          iterations: envelope.kdf.iterations,
          salt: envelope.kdf.salt,
        };
  return encoder.encode(
    JSON.stringify({
      format: envelope.format,
      version: envelope.version,
      mode: envelope.mode,
      kdf,
      cipher: { name: envelope.cipher.name, iv: envelope.cipher.iv },
    }),
  );
}

async function importRawKey(bytes: Uint8Array): Promise<CryptoKey> {
  return crypto.subtle.importKey('raw', toBuffer(bytes), { name: 'AES-GCM' }, false, [
    'encrypt',
    'decrypt',
  ]);
}

export interface SealedReference {
  readonly envelope: ReferenceEnvelope;
  /** Cle a transmettre, en mode `aleatoire` seulement. */
  readonly key: string | null;
}

/** Chiffre un referentiel en clair. */
export async function sealReference(
  plaintext: string,
  options: { mode: 'aleatoire' } | { mode: 'phrase'; passphrase: string },
): Promise<SealedReference> {
  const iv = randomBytes(IV_BYTES);

  let key: CryptoKey;
  let rendered: string | null = null;
  let entete: Pick<ReferenceEnvelope, 'mode' | 'kdf'>;

  if (options.mode === 'aleatoire') {
    const raw = randomBytes(KEY_BYTES);
    key = await importRawKey(raw);
    rendered = formatKey(raw);
    entete = { mode: 'aleatoire' };
  } else {
    const salt = randomBytes(SALT_BYTES);
    key = await deriveKey(options.passphrase, salt, PBKDF2_ITERATIONS);
    entete = {
      mode: 'phrase',
      kdf: {
        name: 'PBKDF2',
        hash: 'SHA-256',
        iterations: PBKDF2_ITERATIONS,
        salt: bytesToBase64(salt),
      },
    };
  }

  const squelette = {
    format: REFERENCE_ENVELOPE_FORMAT,
    version: REFERENCE_ENVELOPE_VERSION,
    ...entete,
    cipher: { name: 'AES-GCM' as const, iv: bytesToBase64(iv) },
    ciphertext: '',
  } satisfies ReferenceEnvelope;

  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toBuffer(iv), additionalData: toBuffer(headerAad(squelette)) },
    key,
    toBuffer(encoder.encode(plaintext)),
  );

  return {
    envelope: { ...squelette, ciphertext: bytesToBase64(new Uint8Array(ciphertext)) },
    key: rendered,
  };
}

/** Vrai si la valeur a la forme d'une enveloppe de referentiel. */
export function isReferenceEnvelope(value: unknown): value is ReferenceEnvelope {
  if (typeof value !== 'object' || value === null) return false;
  const e = value as Record<string, unknown>;
  if (e['format'] !== REFERENCE_ENVELOPE_FORMAT) return false;
  if (e['version'] !== REFERENCE_ENVELOPE_VERSION) return false;
  if (e['mode'] !== 'aleatoire' && e['mode'] !== 'phrase') return false;
  if (typeof e['ciphertext'] !== 'string') return false;

  const cipher = e['cipher'];
  if (typeof cipher !== 'object' || cipher === null) return false;
  const c = cipher as Record<string, unknown>;
  if (c['name'] !== 'AES-GCM' || typeof c['iv'] !== 'string') return false;

  if (e['mode'] === 'phrase') {
    const kdf = e['kdf'];
    if (typeof kdf !== 'object' || kdf === null) return false;
    const k = kdf as Record<string, unknown>;
    if (k['name'] !== 'PBKDF2' || k['hash'] !== 'SHA-256') return false;
    if (typeof k['salt'] !== 'string') return false;
    /*
     * Plafond d'iterations, meme defaut que celui trouve dans le coffre
     * Favoris le 27 novembre : un fichier fourni par un tiers ne doit pas
     * pouvoir faire tourner le navigateur indefiniment. Et plancher, parce
     * qu'une enveloppe annoncant 1 000 iterations affaiblirait la derivation
     * sans que personne le voie -- l'AAD empeche de l'abaisser apres coup,
     * encore faut-il refuser une valeur basse a l'emission comme a la
     * lecture.
     */
    const it = k['iterations'];
    if (typeof it !== 'number' || !Number.isInteger(it)) return false;
    if (it < PBKDF2_ITERATIONS || it > MAX_PBKDF2_ITERATIONS) return false;
  }
  return true;
}

/** Dechiffre. Leve `ReferenceUnlockError` si la cle est fausse ou l'en-tete touche. */
export async function openReference(
  envelope: ReferenceEnvelope,
  secret: string,
): Promise<string> {
  let iv: Uint8Array;
  let ciphertext: Uint8Array;
  let salt: Uint8Array | null = null;
  try {
    iv = base64ToBytes(envelope.cipher.iv);
    ciphertext = base64ToBytes(envelope.ciphertext);
    if (envelope.mode === 'phrase') {
      if (envelope.kdf === undefined) throw new ReferenceUnlockError();
      salt = base64ToBytes(envelope.kdf.salt);
    }
  } catch {
    throw new ReferenceUnlockError();
  }
  if (iv.length !== IV_BYTES || ciphertext.length === 0) {
    throw new ReferenceUnlockError();
  }

  let key: CryptoKey;
  if (envelope.mode === 'aleatoire') {
    const raw = parseKey(secret);
    if (raw === null) throw new ReferenceUnlockError('Clé mal formée.');
    key = await importRawKey(raw);
  } else {
    if (envelope.kdf === undefined || salt === null || salt.length === 0) {
      throw new ReferenceUnlockError();
    }
    key = await deriveKey(secret, salt, envelope.kdf.iterations);
  }

  try {
    const clear = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: toBuffer(iv),
        additionalData: toBuffer(headerAad(envelope)),
      },
      key,
      toBuffer(ciphertext),
    );
    return decoder.decode(clear);
  } catch {
    throw new ReferenceUnlockError();
  }
}
