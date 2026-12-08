/**
 * Persistance locale — et surtout, absence de persistance non sollicitee.
 *
 * ## Exemption de bandeau cookies (CNIL art. 82 / ePrivacy)
 *
 * L'exemption tient a une propriete verifiable : **aucune ecriture dans
 * `localStorage` ni `sessionStorage` au chargement de la page**. Ce module
 * n'ecrit que depuis une methode `save*` ou `set*`, toutes appelees en
 * reaction a une action explicite de l'utilisateur. Les methodes de lecture
 * ne reparent rien, ne migrent rien et n'initialisent rien : une cle absente
 * reste absente. Un test le verifie en comptant les ecritures apres un cycle
 * de lecture complet.
 *
 * ## Deux niveaux strictement separes
 *
 * - Temporaire : `sessionStorage`, purge par le navigateur a la fermeture de
 *   l'onglet, restaurable nativement par Ctrl+Maj+T.
 * - Favoris : `localStorage`, en clair ou dans une enveloppe AES-GCM.
 *
 * Le compteur de plus haute eau des favoris est stocke A PART et EN CLAIR :
 * il doit rester lisible coffre verrouille, sinon un nouveau `[PRENOM_1]`
 * temporaire entrerait en collision avec un favori `[PRENOM_1]` existant. Un
 * entier par categorie n'est pas une donnee personnelle.
 */

import type { Category, EntryScope, Locale, RegistryEntry } from './types.ts';
import { isValidCategory } from './tokens.ts';
import type { CounterFloor } from './registry.ts';
import { isVaultEnvelope, type VaultEnvelope } from './crypto-vault.ts';
import {
  isAiInstructionPresetId,
  type AiInstructionPresetId,
} from './clipboard-payload.ts';

/**
 * Jeton attribue par CE POSTE a une regle du referentiel.
 *
 * Ni la valeur ni le libelle de la regle n'y figurent : seulement la
 * categorie et le numero. Voir le commentaire de `STORAGE_KEYS`.
 */
export interface ReferenceTokenAssignment {
  readonly categorie: string;
  readonly index: number;
}

/** Table indexee par `id` de regle. */
export type ReferenceTokenTable = Readonly<Record<string, ReferenceTokenAssignment>>;

/** Lecture defensive : un fichier de stockage peut avoir ete edite a la main. */
function parseReferenceTokens(raw: unknown): ReferenceTokenTable {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const table: Record<string, ReferenceTokenAssignment> = {};
  for (const [id, value] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof value !== 'object' || value === null) continue;
    const { categorie, index } = value as Record<string, unknown>;
    if (typeof categorie !== 'string' || !isValidCategory(categorie)) continue;
    if (typeof index !== 'number' || !Number.isInteger(index) || index < 1) continue;
    table[id] = { categorie, index };
  }
  return table;
}

export const STORAGE_KEYS = {
  session: 'occulter.session.v1',
  favorites: 'occulter.favorites.v1',
  favoriteCounters: 'occulter.favorites.counters.v1',
  prefs: 'occulter.prefs.v1',

  /*
   * Referentiel RSSI. Deux cles, et leur SEPARATION est le point important.
   *
   * `referenceTokens` est la table de correspondance « id de regle -> jeton
   * attribue sur ce poste ». Elle reste EN CLAIR parce qu'elle ne contient
   * aucune valeur : un identifiant aleatoire et un numero. C'est exactement
   * pour cela que le format interdit de deriver l'`id` de la valeur -- un
   * `id` qui serait un hachage de « Boreal Outillage » se retrouverait par
   * dictionnaire, et cette table deviendrait la liste en clair qu'on voulait
   * chiffrer.
   *
   * `referenceCounters` est le plancher de compteurs du referentiel. Il ne
   * peut PAS vivre dans `favoriteCounters`, et ce n'est pas une preference
   * de rangement : `clearFavorites()` efface les favoris ET leur plancher.
   * Si le plancher du referentiel y vivait, effacer ses favoris -- action
   * parfaitement banale -- ferait redescendre le plancher, et le jeton
   * suivant reattribuerait un numero deja porte par une regle RSSI. C'est
   * l'invariant 7 par terre.
   *
   * Et effacer la TABLE ne fait jamais redescendre le PLANCHER. Les deux
   * sont separes pour cette raison, pas par symetrie.
   */
  /*
   * L'enveloppe CHIFFREE du referentiel, telle qu'elle a ete importee.
   *
   * Specification § 5 : « au repos, seul le bloc chiffre est stocke ». Aucune
   * regle en clair ne touche `localStorage`, et la cle vit en RAM -- la
   * fermeture de l'onglet la detruit.
   *
   * C'est ce qui donne son sens a l'etat VERROUILLE : sans enveloppe
   * persistee, un rechargement ne laisserait pas un referentiel verrouille,
   * il n'en laisserait aucun, et l'usager devrait rouvrir son fichier a
   * chaque fois. Avec, il ne ressaisit que la cle.
   */
  referenceVault: 'occulter.reference.vault.v1',
  referenceTokens: 'occulter.reference.tokens.v1',
  referenceCounters: 'occulter.reference.counters.v1',
} as const;

/**
 * Cles de l'epoque ou le produit s'appelait `fastainonym`.
 *
 * ## Pourquoi elles existent encore, et ce qu'on en fait
 *
 * Elles sont lues EN SECOURS, jamais ecrites. Un poste qui a servi la version
 * precedente garde ses favoris et -- c'est le point important -- son plancher
 * de compteurs : sans ce secours, `[PRENOM_1]` serait reattribue a une autre
 * valeur, ce qui casse l'invariant 7.
 *
 * Aucune migration AUTOMATIQUE : copier l'ancienne cle vers la nouvelle au
 * chargement serait une ecriture au chargement, donc une violation de
 * l'invariant 3 et la fin de l'exemption de bandeau cookies. La bascule se
 * fait a la premiere action de l'utilisateur, par l'ecriture normale.
 *
 * Elles sont donc EFFACEES par les purges, sinon des favoris effaces
 * reviendraient au rechargement suivant, lus depuis l'ancienne cle.
 */
export const LEGACY_STORAGE_KEYS = {
  session: 'fastainonym.session.v1',
  favorites: 'fastainonym.favorites.v1',
  favoriteCounters: 'fastainonym.favorites.counters.v1',
  prefs: 'fastainonym.prefs.v1',
} as const;

export type StorageKey = (typeof STORAGE_KEYS)[keyof typeof STORAGE_KEYS];

/** Sous-ensemble de l'API Storage reellement utilise. Injectable en test. */
export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  readonly length: number;
  key(index: number): string | null;
}

/** Etat du coffre Favoris, tel qu'affiche dans l'interface. */
export type VaultState = 'clear' | 'unlocked' | 'locked';

// -- Formats serialises -----------------------------------------------------

const FAVORITES_FORMAT = 'occulter.favorites';
const SESSION_FORMAT = 'occulter.session';
const FORMAT_VERSION = 1;

/** Etiquettes d'avant le renommage, acceptees en LECTURE seule. */
const LEGACY_FAVORITES_FORMAT = 'fastainonym.favorites';
const LEGACY_SESSION_FORMAT = 'fastainonym.session';

/** Accepte l'etiquette neuve et celle d'avant le renommage. */
function isFavoritesFormat(value: unknown): boolean {
  return value === FAVORITES_FORMAT || value === LEGACY_FAVORITES_FORMAT;
}

function isSessionFormat(value: unknown): boolean {
  return value === SESSION_FORMAT || value === LEGACY_SESSION_FORMAT;
}

/** Charge utile des favoris : en clair, ou enveloppe chiffree. */
export type FavoritesPayload =
  | {
      readonly format: typeof FAVORITES_FORMAT;
      readonly version: typeof FORMAT_VERSION;
      readonly encrypted: false;
      readonly entries: readonly RegistryEntry[];
    }
  | {
      readonly format: typeof FAVORITES_FORMAT;
      readonly version: typeof FORMAT_VERSION;
      readonly encrypted: true;
      readonly vault: VaultEnvelope;
    };

export interface SessionPayload {
  readonly format: typeof SESSION_FORMAT;
  readonly version: typeof FORMAT_VERSION;
  readonly entries: readonly RegistryEntry[];
  readonly counters: CounterFloor;
}

/** Preferences d'interface. Aucune n'est ecrite tant qu'elle n'est pas changee. */
export interface UiPreferences {
  readonly previewOn: boolean;
  readonly previewMode: 'annotated' | 'raw';
  readonly aiInstruction: boolean;
  /** Prereglage de consigne IA (par defaut `'standard'`). */
  readonly aiInstructionPreset: AiInstructionPresetId;
  /** Texte personnalise de consigne IA (vide = texte du prereglage). */
  readonly aiInstructionCustom: string;
  readonly maxContrast: boolean;
  readonly pasteMode: 'markdown' | 'plain';
  readonly locale: Locale;
  /** NER local WebGPU/WASM (desactive par defaut, debrayable en un clic). */
  readonly nerEnabled: boolean;
}

export const DEFAULT_PREFERENCES: UiPreferences = {
  previewOn: true,
  previewMode: 'annotated',
  aiInstruction: false,
  aiInstructionPreset: 'standard',
  aiInstructionCustom: '',
  maxContrast: false,
  pasteMode: 'markdown',
  locale: 'fr',
  nerEnabled: false,
};

// -- Validation defensive ---------------------------------------------------

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseJson(raw: string | null): unknown {
  if (raw === null || raw === '') return null;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
}

/**
 * Valide une entree relue du stockage.
 *
 * Le stockage est modifiable par l'utilisateur depuis DevTools : tout ce qui
 * en sort est traite comme une entree non fiable, jamais comme un
 * `RegistryEntry` par simple assertion de type.
 */
export function parseEntry(value: unknown, scope: EntryScope): RegistryEntry | null {
  if (!isRecord(value)) return null;

  const id = value['id'];
  const entryValue = value['value'];
  const category = value['category'];
  const index = value['index'];
  if (typeof id !== 'string' || id === '') return null;
  if (typeof entryValue !== 'string' || entryValue === '') return null;
  if (typeof category !== 'string' || !isValidCategory(category)) return null;
  if (typeof index !== 'number' || !Number.isSafeInteger(index) || index < 1) return null;

  const createdAt = value['createdAt'];

  return {
    id,
    value: entryValue,
    category,
    index,
    scope,
    active: value['active'] !== false,
    caseInsensitive: value['caseInsensitive'] !== false,
    accentInsensitive: value['accentInsensitive'] === true,
    createdAt: typeof createdAt === 'number' && Number.isFinite(createdAt) ? createdAt : 0,
  };
}

function parseEntries(value: unknown, scope: EntryScope): RegistryEntry[] {
  if (!Array.isArray(value)) return [];
  const entries: RegistryEntry[] = [];
  for (const item of value) {
    const entry = parseEntry(item, scope);
    if (entry !== null) entries.push(entry);
  }
  return entries;
}

function parseCounters(value: unknown): CounterFloor {
  if (!isRecord(value)) return {};
  const counters: Record<Category, number> = {};
  for (const [category, raw] of Object.entries(value)) {
    if (!isValidCategory(category)) continue;
    if (typeof raw === 'number' && Number.isSafeInteger(raw) && raw >= 0) {
      counters[category] = raw;
    }
  }
  return counters;
}

export function parsePreferences(value: unknown): UiPreferences {
  if (!isRecord(value)) return DEFAULT_PREFERENCES;
  const previewMode = value['previewMode'];
  const pasteMode = value['pasteMode'];
  const locale = value['locale'];
  const preset = value['aiInstructionPreset'];
  const rawCustom = value['aiInstructionCustom'];
  return {
    previewOn: typeof value['previewOn'] === 'boolean' ? value['previewOn'] : DEFAULT_PREFERENCES.previewOn,
    previewMode: previewMode === 'raw' || previewMode === 'annotated' ? previewMode : DEFAULT_PREFERENCES.previewMode,
    aiInstruction: value['aiInstruction'] === true,
    aiInstructionPreset: isAiInstructionPresetId(preset)
      ? preset
      : DEFAULT_PREFERENCES.aiInstructionPreset,
    aiInstructionCustom:
      typeof rawCustom === 'string' ? rawCustom.slice(0, 600) : DEFAULT_PREFERENCES.aiInstructionCustom,
    maxContrast: value['maxContrast'] === true,
    pasteMode: pasteMode === 'plain' || pasteMode === 'markdown' ? pasteMode : DEFAULT_PREFERENCES.pasteMode,
    locale: locale === 'en' || locale === 'fr' ? locale : DEFAULT_PREFERENCES.locale,
    nerEnabled: value['nerEnabled'] === true,
  };
}

// -- Service ----------------------------------------------------------------

export interface PersistenceOptions {
  readonly session: StorageLike;
  readonly local: StorageLike;
}

/** Une cle de stockage et son poids, pour le tiroir « Audit F12 ». */
export interface StorageEntryInfo {
  readonly key: string;
  readonly bytes: number;
  readonly owned: boolean;
}

export interface StorageInventory {
  readonly session: readonly StorageEntryInfo[];
  readonly local: readonly StorageEntryInfo[];
  readonly totalBytes: number;
}

export class Persistence {
  readonly #session: StorageLike;
  readonly #local: StorageLike;

  constructor(options: PersistenceOptions) {
    this.#session = options.session;
    this.#local = options.local;
  }

  // -- Lecture (n'ecrit JAMAIS) -------------------------------------------

  /**
   * Valeur d'une cle, avec repli sur son equivalent d'avant le renommage.
   *
   * L'ordre compte : la cle NEUVE gagne toujours. Sinon, un poste qui a
   * commence a ecrire sous le nouveau nom verrait resurgir l'ancien etat des
   * qu'il est plus complet. Aucune ecriture ici : la bascule se fait a la
   * premiere action de l'utilisateur.
   */
  #lire(magasin: StorageLike, cle: string, legacy: string): string | null {
    return magasin.getItem(cle) ?? magasin.getItem(legacy);
  }

  /** Entrees temporaires de la session. Cle absente ⇒ tableau vide, sans ecriture. */
  readSession(): { entries: RegistryEntry[]; counters: CounterFloor } {
    const raw = parseJson(
      this.#lire(this.#session, STORAGE_KEYS.session, LEGACY_STORAGE_KEYS.session),
    );
    if (!isRecord(raw) || !isSessionFormat(raw['format'])) {
      return { entries: [], counters: {} };
    }
    return {
      entries: parseEntries(raw['entries'], 'temporary'),
      counters: parseCounters(raw['counters']),
    };
  }

  /**
   * Etat brut des favoris. Ne dechiffre rien : rendre l'enveloppe telle quelle
   * laisse l'appelant decider du moment ou il demande la phrase de passe.
   */
  readFavorites():
    | { state: 'absent' }
    | { state: 'clear'; entries: RegistryEntry[] }
    | { state: 'encrypted'; vault: VaultEnvelope } {
    const raw = parseJson(
      this.#lire(this.#local, STORAGE_KEYS.favorites, LEGACY_STORAGE_KEYS.favorites),
    );
    if (!isRecord(raw) || !isFavoritesFormat(raw['format'])) return { state: 'absent' };

    if (raw['encrypted'] === true) {
      const vault: unknown = raw['vault'];
      if (!isVaultEnvelope(vault)) return { state: 'absent' };
      return { state: 'encrypted', vault };
    }
    return { state: 'clear', entries: parseEntries(raw['entries'], 'favorite') };
  }

  /** Plus haute eau des favoris. Lisible meme coffre verrouille. */
  readFavoriteCounters(): CounterFloor {
    return parseCounters(
      parseJson(
        this.#lire(
          this.#local,
          STORAGE_KEYS.favoriteCounters,
          LEGACY_STORAGE_KEYS.favoriteCounters,
        ),
      ),
    );
  }

  /**
   * Plancher de compteurs du referentiel.
   *
   * Pas de secours vers une cle `fastainonym.*` : cette brique n'existait pas
   * sous l'ancien nom, donc aucun poste n'en porte. Inventer un secours
   * laisserait croire a une compatibilite qui n'a jamais eu lieu d'etre.
   */
  readReferenceCounters(): CounterFloor {
    return parseCounters(parseJson(this.#local.getItem(STORAGE_KEYS.referenceCounters)));
  }

  /** Remonte le plancher du referentiel. Ne le fait jamais redescendre. */
  raiseReferenceCounters(floor: CounterFloor): void {
    const current = this.readReferenceCounters();
    const merged: Record<string, number> = { ...current };
    for (const [category, value] of Object.entries(floor)) {
      merged[category] = Math.max(merged[category] ?? 0, value);
    }
    this.#local.setItem(STORAGE_KEYS.referenceCounters, JSON.stringify(merged));
  }

  /** L'enveloppe chiffree au repos, ou `null` si aucun referentiel. */
  readReferenceVault(): unknown {
    return parseJson(this.#local.getItem(STORAGE_KEYS.referenceVault));
  }

  writeReferenceVault(envelope: unknown): void {
    this.#local.setItem(STORAGE_KEYS.referenceVault, JSON.stringify(envelope));
  }

  clearReferenceVault(): void {
    this.#local.removeItem(STORAGE_KEYS.referenceVault);
  }

  /** Table « id de regle -> jeton attribue sur ce poste ». */
  readReferenceTokens(): ReferenceTokenTable {
    return parseReferenceTokens(parseJson(this.#local.getItem(STORAGE_KEYS.referenceTokens)));
  }

  writeReferenceTokens(table: ReferenceTokenTable): void {
    this.#local.setItem(STORAGE_KEYS.referenceTokens, JSON.stringify(table));
  }

  /**
   * Oublie le referentiel : la table part, le PLANCHER RESTE.
   *
   * Le garder serait un bug ; le faire redescendre en serait un pire. Un
   * texte deja anonymise circule avec `[SOCIETE_3]` ; si le plancher
   * redescendait, une entree personnelle reprendrait ce numero et la
   * restitution d'un ancien texte rendrait la mauvaise valeur, en silence.
   */
  clearReferenceTokens(): void {
    this.#local.removeItem(STORAGE_KEYS.referenceTokens);
  }

  readPreferences(): UiPreferences {
    return parsePreferences(
      parseJson(this.#lire(this.#local, STORAGE_KEYS.prefs, LEGACY_STORAGE_KEYS.prefs)),
    );
  }

  /** Vrai si l'utilisateur a deja ecrit une preference (donc deja consenti). */
  hasPreferences(): boolean {
    return this.#lire(this.#local, STORAGE_KEYS.prefs, LEGACY_STORAGE_KEYS.prefs) !== null;
  }

  // -- Ecriture (toujours declenchee par une action utilisateur) -----------

  saveSession(entries: readonly RegistryEntry[], counters: CounterFloor): void {
    const payload: SessionPayload = {
      format: SESSION_FORMAT,
      version: FORMAT_VERSION,
      entries,
      counters,
    };
    this.#session.setItem(STORAGE_KEYS.session, JSON.stringify(payload));
  }

  saveFavoritesClear(entries: readonly RegistryEntry[]): void {
    const payload: FavoritesPayload = {
      format: FAVORITES_FORMAT,
      version: FORMAT_VERSION,
      encrypted: false,
      entries,
    };
    this.#local.setItem(STORAGE_KEYS.favorites, JSON.stringify(payload));
  }

  saveFavoritesEncrypted(vault: VaultEnvelope): void {
    const payload: FavoritesPayload = {
      format: FAVORITES_FORMAT,
      version: FORMAT_VERSION,
      encrypted: true,
      vault,
    };
    this.#local.setItem(STORAGE_KEYS.favorites, JSON.stringify(payload));
  }

  /**
   * Met a jour la plus haute eau des favoris sans jamais la faire redescendre.
   * Appele en meme temps que l'enregistrement d'un favori, chiffre ou non.
   */
  saveFavoriteCounters(counters: CounterFloor): void {
    const current = this.readFavoriteCounters();
    const merged: Record<Category, number> = { ...current };
    for (const [category, value] of Object.entries(counters)) {
      merged[category] = Math.max(merged[category] ?? 0, value);
    }
    this.#local.setItem(STORAGE_KEYS.favoriteCounters, JSON.stringify(merged));
  }

  savePreferences(prefs: UiPreferences): void {
    this.#local.setItem(STORAGE_KEYS.prefs, JSON.stringify(prefs));
  }

  // -- Purge ---------------------------------------------------------------

  /** Purge de session : efface le temporaire, laisse les favoris intacts. */
  clearSession(): void {
    this.#session.removeItem(STORAGE_KEYS.session);
    this.#session.removeItem(LEGACY_STORAGE_KEYS.session);
  }

  /**
   * Effacement definitif des favoris, compteurs compris.
   *
   * Les compteurs partent avec : les garder reserverait des indices pour des
   * entrees qui n'existent plus, sans aucun benefice une fois le registre vide.
   */
  clearFavorites(): void {
    this.#local.removeItem(STORAGE_KEYS.favorites);
    this.#local.removeItem(STORAGE_KEYS.favoriteCounters);
    this.#local.removeItem(LEGACY_STORAGE_KEYS.favorites);
    this.#local.removeItem(LEGACY_STORAGE_KEYS.favoriteCounters);
  }

  clearPreferences(): void {
    this.#local.removeItem(STORAGE_KEYS.prefs);
    this.#local.removeItem(LEGACY_STORAGE_KEYS.prefs);
  }

  // -- Inventaire (tiroir Audit F12) ---------------------------------------

  /**
   * Inventaire exact des cles presentes et de leur poids en octets.
   *
   * `owned` distingue les cles de l'application de celles qu'une extension ou
   * un autre outil aurait posees sur la meme origine : l'audit doit etre
   * honnete sur ce qui n'est pas de notre fait.
   */
  inventory(): StorageInventory {
    // Les deux generations sont « a nous » : etiqueter une ancienne cle
    // « autre » ferait mentir l'audit sur ce qui est de notre fait.
    const own = new Set<string>([
      ...Object.values(STORAGE_KEYS),
      ...Object.values(LEGACY_STORAGE_KEYS),
    ]);

    const read = (storage: StorageLike): StorageEntryInfo[] => {
      const items: StorageEntryInfo[] = [];
      for (let i = 0; i < storage.length; i += 1) {
        const key = storage.key(i);
        if (key === null) continue;
        const value = storage.getItem(key) ?? '';
        items.push({
          key,
          // UTF-16 cote navigateur : 2 octets par unite de code, ce qui
          // correspond a ce que le quota du navigateur comptabilise.
          bytes: (key.length + value.length) * 2,
          owned: own.has(key),
        });
      }
      return items.sort((a, b) => a.key.localeCompare(b.key));
    };

    const session = read(this.#session);
    const local = read(this.#local);
    const totalBytes = [...session, ...local].reduce((sum, item) => sum + item.bytes, 0);
    return { session, local, totalBytes };
  }
}

/** Instancie la persistance sur les stockages du navigateur. */
export function createBrowserPersistence(): Persistence {
  return new Persistence({ session: sessionStorage, local: localStorage });
}
