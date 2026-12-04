/**
 * Import / export JSON des Favoris, pour passer d'un poste a l'autre.
 *
 * Format versionne. Deux variantes :
 *  - `encrypted: false` : les entrees en clair ;
 *  - `encrypted: true`  : l'enveloppe AES-GCM telle quelle, que l'import ne
 *    sait pas ouvrir sans la phrase de passe. On transporte l'enveloppe au
 *    lieu de dechiffrer puis rechiffrer : le fichier exporte n'est a aucun
 *    moment en clair sur le disque.
 *
 * ## Politique de collision a l'import
 *
 * Deux postes attribuent leurs indices independamment : `[PRENOM_1]` ici et
 * `[PRENOM_1]` la-bas designent presque surement deux personnes differentes.
 * A l'import :
 *  - entree dont la VALEUR existe deja  ⇒ fusionnee, le jeton local gagne ;
 *  - entree dont le JETON est deja pris par une autre valeur ⇒ reindexee
 *    au-dessus de la plus haute eau locale ;
 *  - sinon ⇒ reprise telle quelle.
 *
 * Aucun jeton local n'est jamais deplace : un texte deja anonymise sur ce
 * poste reste re-identifiable apres un import.
 */

import type { RegistryEntry } from './types.ts';
import type { Registry } from './registry.ts';
import { formatToken } from './tokens.ts';
import { parseEntry } from './storage.ts';
import {
  isVaultEnvelope,
  openVault,
  VaultUnlockError,
  type VaultEnvelope,
} from './crypto-vault.ts';

const EXPORT_FORMAT = 'occulter.favorites.export';
/** Etiquette d'avant le renommage : un fichier deja exporte reste importable. */
const LEGACY_EXPORT_FORMAT = 'fastainonym.favorites.export';
const EXPORT_VERSION = 1;

export type FavoritesExport =
  | {
      readonly format: typeof EXPORT_FORMAT;
      readonly version: typeof EXPORT_VERSION;
      readonly exportedAt: string;
      readonly encrypted: false;
      readonly entries: readonly RegistryEntry[];
    }
  | {
      readonly format: typeof EXPORT_FORMAT;
      readonly version: typeof EXPORT_VERSION;
      readonly exportedAt: string;
      readonly encrypted: true;
      readonly vault: VaultEnvelope;
    };

/** Serialise les favoris en clair. */
export function exportFavoritesClear(
  entries: readonly RegistryEntry[],
  now: () => Date = () => new Date(),
): string {
  const payload: FavoritesExport = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: now().toISOString(),
    encrypted: false,
    entries,
  };
  return JSON.stringify(payload, null, 2);
}

/** Serialise le coffre chiffre sans l'ouvrir. */
export function exportFavoritesEncrypted(
  vault: VaultEnvelope,
  now: () => Date = () => new Date(),
): string {
  const payload: FavoritesExport = {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: now().toISOString(),
    encrypted: true,
    vault,
  };
  return JSON.stringify(payload, null, 2);
}

export type ParsedExport =
  | { readonly kind: 'clear'; readonly entries: readonly RegistryEntry[] }
  | { readonly kind: 'encrypted'; readonly vault: VaultEnvelope }
  | { readonly kind: 'invalid'; readonly reason: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Analyse un fichier importe. Ne jette jamais : un fichier est non fiable. */
export function parseFavoritesExport(json: string): ParsedExport {
  let raw: unknown;
  try {
    raw = JSON.parse(json) as unknown;
  } catch {
    return { kind: 'invalid', reason: 'Fichier illisible : ce n’est pas du JSON valide.' };
  }

  if (!isRecord(raw) || (raw['format'] !== EXPORT_FORMAT && raw['format'] !== LEGACY_EXPORT_FORMAT)) {
    return { kind: 'invalid', reason: "Ce fichier n'est pas un export de favoris Occulter." };
  }
  if (raw['version'] !== EXPORT_VERSION) {
    return {
      kind: 'invalid',
      reason: `Version d'export non prise en charge : ${String(raw['version'])}.`,
    };
  }

  if (raw['encrypted'] === true) {
    const vault: unknown = raw['vault'];
    if (!isVaultEnvelope(vault)) {
      return { kind: 'invalid', reason: 'Coffre chiffré absent ou malformé.' };
    }
    return { kind: 'encrypted', vault };
  }

  const list: unknown = raw['entries'];
  if (!Array.isArray(list)) {
    return { kind: 'invalid', reason: 'Liste de favoris absente.' };
  }

  const entries: RegistryEntry[] = [];
  for (const item of list) {
    const entry = parseEntry(item, 'favorite');
    if (entry !== null) entries.push(entry);
  }
  return { kind: 'clear', entries };
}

/**
 * Ouvre un export chiffre.
 *
 * La phrase demandee est celle du FICHIER, pas celle du coffre local : les
 * deux postes peuvent en avoir de differentes, c'est tout l'interet d'un
 * export portable. L'enveloppe porte ses propres parametres de derivation,
 * donc un fichier ancien reste lisible apres un durcissement du nombre
 * d'iterations.
 */
export async function openEncryptedExport(
  vault: VaultEnvelope,
  passphrase: string,
): Promise<
  | { readonly ok: true; readonly entries: readonly RegistryEntry[] }
  | { readonly ok: false; readonly reason: string }
> {
  let plaintext: string;
  try {
    plaintext = (await openVault(vault, passphrase)).plaintext;
  } catch (error: unknown) {
    return {
      ok: false,
      reason:
        error instanceof VaultUnlockError
          ? error.message
          : 'Fichier chiffré illisible.',
    };
  }

  let payload: unknown;
  try {
    payload = JSON.parse(plaintext) as unknown;
  } catch {
    return { ok: false, reason: 'Contenu du coffre illisible.' };
  }
  if (!Array.isArray(payload)) {
    return { ok: false, reason: 'Contenu du coffre illisible.' };
  }

  const entries: RegistryEntry[] = [];
  for (const item of payload) {
    const entry = parseEntry(item, 'favorite');
    if (entry !== null) entries.push(entry);
  }
  return { ok: true, entries };
}

/** Bilan d'un import, affiche a l'utilisateur. */
export interface ImportReport {
  readonly added: number;
  readonly merged: number;
  readonly reindexed: number;
  readonly rejected: number;
}

/**
 * Applique un import au registre, en respectant la politique de collision.
 *
 * Le registre fourni doit deja contenir l'etat local (session et favoris
 * charges), sinon la detection de collision n'a rien a comparer.
 */
export function importFavorites(
  registry: Registry,
  incoming: readonly RegistryEntry[],
): ImportReport {
  let added = 0;
  let merged = 0;
  let reindexed = 0;
  let rejected = 0;

  const takenTokens = new Set<string>();
  for (const entry of registry.list()) {
    takenTokens.add(formatToken(entry.category, entry.index));
  }

  for (const entry of incoming) {
    if (entry.value === '') {
      rejected += 1;
      continue;
    }

    // Recherche restreinte a l'espace personnel (`favorite` / `temporary`) :
    // une regle du referentiel RSSI ne doit jamais etre convertie en favori
    // personnel modifiable et exportable lors d'un import JSON.
    const existing = registry.findByValue(entry.value, 'favorite');
    if (existing !== undefined) {
      // Meme valeur : on garde le jeton local pour ne pas invalider les textes
      // deja anonymises ici. On promeut simplement l'entree en favori.
      if (existing.scope !== 'favorite') registry.setScope(existing.id, 'favorite');
      merged += 1;
      continue;
    }

    const token = formatToken(entry.category, entry.index);
    if (takenTokens.has(token)) {
      const created = registry.add({
        value: entry.value,
        category: entry.category,
        scope: 'favorite',
        active: entry.active,
        caseInsensitive: entry.caseInsensitive,
        accentInsensitive: entry.accentInsensitive,
      });
      takenTokens.add(formatToken(created.category, created.index));
      reindexed += 1;
      continue;
    }

    registry.restore({ ...entry, scope: 'favorite' });
    takenTokens.add(token);
    added += 1;
  }

  return { added, merged, reindexed, rejected };
}
