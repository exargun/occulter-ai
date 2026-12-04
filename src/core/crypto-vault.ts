/**
 * Coffre chiffre des Favoris — Web Crypto API native, zero dependance.
 *
 * PBKDF2-SHA-256 (600 000 iterations, sel aleatoire de 16 octets) derive une
 * cle AES-GCM 256 bits. Chaque chiffrement tire un IV de 12 octets neuf : avec
 * AES-GCM, reutiliser un IV avec la meme cle casse la confidentialite ET
 * l'authenticite, ce n'est pas une precaution de style.
 *
 * La cle derivee est creee NON EXTRACTIBLE (`extractable: false`) : meme du
 * code s'executant dans la page ne peut pas la relire. Elle ne vit qu'en RAM,
 * le temps de la session.
 *
 * L'enveloppe est versionnee et porte ses propres parametres KDF : un coffre
 * exporte reste dechiffrable apres un durcissement futur du nombre
 * d'iterations.
 */

/** Nombre d'iterations PBKDF2 en production. */
/**
 * 600 000 iterations PBKDF2-HMAC-SHA256.
 *
 * Source primaire, lue le 27 novembre 2026 sur la fiche OWASP « Password
 * Storage » : « If FIPS-140 compliance is required, use PBKDF2 with a work
 * factor of 600,000 or more and set with an internal hash function of
 * HMAC-SHA-256. »
 *
 * ## Pourquoi PBKDF2 et pas Argon2id, qu'OWASP recommande d'abord
 *
 * Parce que le navigateur ne le propose pas. Mesure faite dans le navigateur
 * sur cette version : `crypto.subtle.importKey` ACCEPTE `PBKDF2` et `HKDF`,
 * et REFUSE `Argon2id` et `scrypt`. Les prendre supposerait une dependance npm
 * dans `src/core/`, ce que l'invariant 2 interdit -- et une implementation
 * WASM d'Argon2 dans le coeur d'un outil dont l'argument est l'auditabilite
 * serait un mauvais echange.
 *
 * ## Pourquoi le passage de 250 000 a 600 000 ne coute rien
 *
 * Derivation mesuree dans le navigateur, mediane de cinq tirages :
 * 250 000 -> 39 ms, 600 000 -> 91 ms, 1 000 000 -> 151 ms. Le surcout est de
 * 52 ms sur un deverrouillage, soit imperceptible. Il n'y avait aucun argument
 * d'ergonomie a opposer a la recommandation.
 */
export const PBKDF2_ITERATIONS = 600_000;

/**
 * Plafond accepte a la LECTURE d'une enveloppe.
 *
 * Une enveloppe vient parfois d'un fichier fourni par un tiers (import d'un
 * export chiffre). Sans plafond, un fichier hostile annoncant
 * `iterations: 2_000_000_000` fait deriver le navigateur pendant des minutes,
 * onglet fige, avant meme toute saisie de phrase de passe : un deni de service
 * en un fichier. Le validateur ne bornait que le bas (`>= 1`).
 *
 * 10 000 000 laisse largement la place a un durcissement futur -- environ 1,5 s
 * sur ce poste, par extrapolation des mesures ci-dessus -- tout en fermant
 * l'abus.
 */
export const MAX_PBKDF2_ITERATIONS = 10_000_000;

const SALT_BYTES = 16;
const IV_BYTES = 12;
const KEY_BITS = 256;
const ENVELOPE_FORMAT = 'occulter.vault';
/** Etiquette d'avant le renommage, acceptee en LECTURE : un coffre deja sur le
 * disque de l'utilisateur doit continuer de s'ouvrir. */
const LEGACY_ENVELOPE_FORMAT = 'fastainonym.vault';
const ENVELOPE_VERSION = 1;

/** Enveloppe serialisable d'un coffre chiffre. */
export interface VaultEnvelope {
  /**
   * `occulter.vault`, ou l'etiquette d'avant le renommage pour une enveloppe
   * LUE sur le disque. Tout ce qui est ECRIT porte la nouvelle.
   */
  readonly format: typeof ENVELOPE_FORMAT | typeof LEGACY_ENVELOPE_FORMAT;
  readonly version: typeof ENVELOPE_VERSION;
  readonly kdf: {
    readonly name: 'PBKDF2';
    readonly hash: 'SHA-256';
    readonly iterations: number;
    /** Sel, encode en base64. */
    readonly salt: string;
  };
  readonly cipher: {
    readonly name: 'AES-GCM';
    /** Vecteur d'initialisation, encode en base64. */
    readonly iv: string;
  };
  /** Texte chiffre + tag d'authentification, encode en base64. */
  readonly ciphertext: string;
}

/** Coffre ouvert : le texte clair et la cle gardee en RAM pour la session. */
export interface OpenedVault {
  readonly plaintext: string;
  readonly key: CryptoKey;
  /** Sel de ce coffre, reutilise pour rechiffrer sans redemander la phrase. */
  readonly salt: Uint8Array;
  readonly iterations: number;
}

/** Levee quand la phrase de passe est fausse ou le coffre altere. */
export class VaultUnlockError extends Error {
  constructor(message = 'Phrase de passe incorrecte ou coffre altéré.') {
    super(message);
    this.name = 'VaultUnlockError';
  }
}

// -- Encodage ---------------------------------------------------------------

const encoder = new TextEncoder();
const decoder = new TextDecoder();

/** Octets -> base64, par tranches pour ne pas saturer la pile d'appels. */
export function bytesToBase64(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    binary += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(binary);
}

/** base64 -> octets. Leve si l'entree n'est pas du base64 valide. */
export function base64ToBytes(value: string): Uint8Array {
  const binary = atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function randomBytes(length: number): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(length));
}

/**
 * Copie les octets dans un ArrayBuffer autonome.
 *
 * `Uint8Array` peut etre une vue partielle d'un buffer plus grand ; passer
 * `.buffer` directement a Web Crypto enverrait alors des octets voisins.
 */
function toBuffer(bytes: Uint8Array): ArrayBuffer {
  const copy = new ArrayBuffer(bytes.length);
  new Uint8Array(copy).set(bytes);
  return copy;
}

// -- Derivation -------------------------------------------------------------

/**
 * Derive la cle AES-GCM a partir de la phrase de passe.
 *
 * `iterations` est parametrable uniquement pour que les tests ne paient pas
 * 250 000 iterations a chaque cas ; la production utilise la constante.
 */
export async function deriveKey(
  passphrase: string,
  salt: Uint8Array,
  iterations: number = PBKDF2_ITERATIONS,
): Promise<CryptoKey> {
  const material = await crypto.subtle.importKey(
    'raw',
    toBuffer(encoder.encode(passphrase)),
    'PBKDF2',
    false,
    ['deriveKey'],
  );

  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: toBuffer(salt), iterations, hash: 'SHA-256' },
    material,
    { name: 'AES-GCM', length: KEY_BITS },
    // Non extractible : la cle ne peut pas etre relue, meme depuis la page.
    false,
    ['encrypt', 'decrypt'],
  );
}

// -- Chiffrement / dechiffrement -------------------------------------------

/** Chiffre avec une cle deja derivee (coffre deverrouille : pas de re-saisie). */
export async function encryptWithKey(
  plaintext: string,
  key: CryptoKey,
  salt: Uint8Array,
  iterations: number,
): Promise<VaultEnvelope> {
  const iv = randomBytes(IV_BYTES);
  const ciphertext = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: toBuffer(iv) },
    key,
    toBuffer(encoder.encode(plaintext)),
  );

  return {
    format: ENVELOPE_FORMAT,
    version: ENVELOPE_VERSION,
    kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: bytesToBase64(salt) },
    cipher: { name: 'AES-GCM', iv: bytesToBase64(iv) },
    ciphertext: bytesToBase64(new Uint8Array(ciphertext)),
  };
}

/** Cree un coffre neuf : nouveau sel, nouvelle cle, nouvel IV. */
export async function createVault(
  plaintext: string,
  passphrase: string,
  iterations: number = PBKDF2_ITERATIONS,
): Promise<{ envelope: VaultEnvelope; key: CryptoKey; salt: Uint8Array }> {
  const salt = randomBytes(SALT_BYTES);
  const key = await deriveKey(passphrase, salt, iterations);
  const envelope = await encryptWithKey(plaintext, key, salt, iterations);
  return { envelope, key, salt };
}

/**
 * Ouvre un coffre.
 *
 * AES-GCM echoue a l'authentification si la phrase est fausse OU si un seul
 * octet du chiffre a ete modifie : les deux cas remontent la meme erreur, et
 * c'est voulu — distinguer les deux renseignerait un attaquant.
 */
export async function openVault(
  envelope: VaultEnvelope,
  passphrase: string,
): Promise<OpenedVault> {
  assertEnvelope(envelope);

  let salt: Uint8Array;
  let iv: Uint8Array;
  let data: Uint8Array;
  try {
    salt = base64ToBytes(envelope.kdf.salt);
    iv = base64ToBytes(envelope.cipher.iv);
    data = base64ToBytes(envelope.ciphertext);
  } catch {
    throw new VaultUnlockError();
  }
  if (salt.length === 0 || iv.length !== IV_BYTES || data.length === 0) {
    throw new VaultUnlockError();
  }

  const iterations = envelope.kdf.iterations;
  const key = await deriveKey(passphrase, salt, iterations);

  let plainBuffer: ArrayBuffer;
  try {
    plainBuffer = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv: toBuffer(iv) },
      key,
      toBuffer(data),
    );
  } catch {
    throw new VaultUnlockError();
  }

  return { plaintext: decoder.decode(plainBuffer), key, salt, iterations };
}

// -- Validation -------------------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Vrai si la valeur a la forme d'une enveloppe de coffre lisible. */
export function isVaultEnvelope(value: unknown): value is VaultEnvelope {
  if (!isRecord(value)) return false;
  if (value['format'] !== ENVELOPE_FORMAT && value['format'] !== LEGACY_ENVELOPE_FORMAT) {
    return false;
  }
  if (value['version'] !== ENVELOPE_VERSION) return false;

  const kdf: unknown = value['kdf'];
  const cipher: unknown = value['cipher'];
  if (!isRecord(kdf) || !isRecord(cipher)) return false;
  if (kdf['name'] !== 'PBKDF2' || kdf['hash'] !== 'SHA-256') return false;
  const iterations: unknown = kdf['iterations'];
  if (typeof iterations !== 'number' || !Number.isInteger(iterations)) return false;
  if (iterations < 1 || iterations > MAX_PBKDF2_ITERATIONS) return false;
  if (typeof kdf['salt'] !== 'string' || kdf['salt'] === '') return false;
  if (cipher['name'] !== 'AES-GCM') return false;
  if (typeof cipher['iv'] !== 'string' || cipher['iv'] === '') return false;
  if (typeof value['ciphertext'] !== 'string' || value['ciphertext'] === '') return false;

  return true;
}

function assertEnvelope(value: unknown): asserts value is VaultEnvelope {
  if (!isVaultEnvelope(value)) {
    throw new VaultUnlockError('Format de coffre non reconnu.');
  }
}
