/**
 * Controleur applicatif — toute la logique d'etat, aucun DOM.
 *
 * Les vues de `src/ui/` ne font que rendre un instantane et appeler une
 * methode. Ce decoupage rend testable en environnement node ce qui, autrement,
 * ne serait verifiable qu'a la main dans un navigateur : la monotonie des
 * jetons apres une purge, l'absence d'ecriture de stockage au demarrage, la
 * serialisation des sauvegardes chiffrees.
 */

import type { Locale, NewEntryInput, RegistryEntry } from '../core/types.ts';
import { Registry, type CounterFloor } from '../core/registry.ts';
import { anonymizeText } from '../core/anonymizer.ts';
import {
  reidentifyText,
  type OrphanOverride,
  type ReidentificationResult,
} from '../core/reidentifier.ts';
import { detectAll, type Suggestion } from '../core/detectors.ts';
import { buildClipboardPayload } from '../core/clipboard-payload.ts';
import { formatToken } from '../core/tokens.ts';
import {
  DEFAULT_PREFERENCES,
  type Persistence,
  type UiPreferences,
  type VaultState,
} from '../core/storage.ts';
import {
  createVault,
  encryptWithKey,
  openVault,
  VaultUnlockError,
  type VaultEnvelope,
} from '../core/crypto-vault.ts';
import { missingLegalFields } from '../config/legal.ts';
import { forgetReference } from '../core/reference-install.ts';
import type { AnonymizationResult } from '../core/types.ts';

export interface AppSnapshot {
  readonly sourceText: string;
  readonly llmText: string;
  readonly entries: readonly RegistryEntry[];
  readonly anonymized: AnonymizationResult;
  /** Chaine exacte envoyee au presse-papiers, et affichee en mode Brut. */
  readonly payload: string;
  readonly reidentified: ReidentificationResult;
  /** Corrections manuelles en vigueur, par jeton canonique. */
  readonly orphanOverrides: ReadonlyMap<string, OrphanOverride>;
  readonly suggestions: readonly Suggestion[];
  readonly prefs: UiPreferences;
  readonly vault: VaultState;
  /**
   * Etat du referentiel de l'organisation.
   *
   * `absent` : aucun fichier importe sur ce poste.
   * `locked` : une enveloppe chiffree est au repos, la cle n'est pas en RAM.
   * `unlocked` : les regles sont dans le registre et s'appliquent.
   *
   * L'etat VERROUILLE est frequent, pas exceptionnel : la cle vit en RAM
   * seule, donc elle se ressaisit a chaque onglet.
   */
  readonly reference: 'absent' | 'locked' | 'unlocked';
  /** Vrai quand le referentiel actif interdit la desactivation ponctuelle. */
  readonly referenceLockDeactivation: boolean;
  /** Champs de `src/config/legal.ts` restant a renseigner. */
  readonly legalMissing: readonly string[];
}

export type Listener = (snapshot: AppSnapshot) => void;

export interface AppControllerOptions {
  readonly persistence: Persistence;
  readonly newId?: () => string;
  readonly now?: () => number;
  /** Injection pour les tests ; par defaut les heuristiques locales. */
  readonly detect?: (text: string, locale?: Locale) => Suggestion[];
  /**
   * Iterations PBKDF2. Reduit uniquement dans les tests : 250 000 iterations
   * par cas rendraient la suite inexploitable.
   */
  readonly pbkdf2Iterations?: number;
}

/** Issue d'une operation sur le coffre, destinee a l'annonce `aria-live`. */
export type VaultOutcome =
  | { readonly ok: true; readonly message: string }
  | { readonly ok: false; readonly message: string };

export class AppController {
  readonly #persistence: Persistence;
  readonly #registry: Registry;
  readonly #listeners = new Set<Listener>();
  readonly #detect: (text: string, locale?: Locale) => Suggestion[];
  readonly #iterations: number | undefined;

  #sourceText = '';
  #llmText = '';
  #suggestions: readonly Suggestion[] = [];
  /**
   * Corrections manuelles des balises que le registre ne reconnait pas.
   *
   * Portee STRICTEMENT Zone 2 : jamais persistees, jamais versees au
   * registre. Videes par « Vider le texte » et par la purge de session, pour
   * qu'une correction faite sur une reponse ne s'applique pas a la suivante.
   */
  #orphanOverrides = new Map<string, OrphanOverride>();
  #prefs: UiPreferences = DEFAULT_PREFERENCES;
  #vault: VaultState = 'clear';
  #reference: 'absent' | 'locked' | 'unlocked' = 'absent';
  #referenceLockDeactivation = false;

  /** Cle du coffre, uniquement en RAM, uniquement coffre deverrouille. */
  #vaultKey: CryptoKey | null = null;
  #vaultSalt: Uint8Array | null = null;
  #vaultIterations = 0;
  /** Enveloppe lue au demarrage, conservee tant que le coffre est verrouille. */
  #lockedEnvelope: VaultEnvelope | null = null;

  /**
   * Chaine de sauvegarde des favoris chiffres.
   *
   * Deux modifications rapprochees lancent deux chiffrements asynchrones, et
   * rien ne garantit que le plus ancien se termine en premier : sans cette
   * chaine, une sauvegarde perimee peut ecraser la plus recente.
   */
  #saveChain: Promise<void> = Promise.resolve();

  /**
   * Generation du coffre. Toute operation qui detruit ou remplace le coffre
   * l'incremente : une sauvegarde chiffree encore en vol se rend alors compte
   * qu'elle est perimee et n'ecrit pas. Sans cela, un chiffrement lance avant
   * une reinitialisation ressuscite le coffre apres coup.
   */
  #vaultGeneration = 0;

  #cacheKey = '';
  #cachedAnonymized: AnonymizationResult | null = null;

  constructor(options: AppControllerOptions) {
    this.#persistence = options.persistence;
    this.#detect = options.detect ?? ((text, locale) => detectAll(text, { locale: locale ?? 'fr' }));
    this.#iterations = options.pbkdf2Iterations;

    const registryOptions: {
      newId?: () => string;
      now?: () => number;
    } = {};
    if (options.newId !== undefined) registryOptions.newId = options.newId;
    if (options.now !== undefined) registryOptions.now = options.now;
    this.#registry = new Registry(registryOptions);
  }

  // -- Abonnement ----------------------------------------------------------

  subscribe(listener: Listener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /**
   * Regroupement des notifications d'une action composee.
   *
   * `acceptSuggestion` appelait `addEntry` puis `dismissSuggestion`, donc
   * DEUX rendus complets pour un seul clic. Le premier rendait le focus a la
   * ligne suivante de la liste, le second detruisait a nouveau le noeud et
   * le focus retombait sur `<body>` : mesure du 27 novembre 2026. Une action
   * de l'utilisateur doit produire un rendu, pas deux.
   */
  #batchDepth = 0;
  #batchPending = false;

  #batch(work: () => void): void {
    this.#batchDepth += 1;
    try {
      work();
    } finally {
      this.#batchDepth -= 1;
      if (this.#batchDepth === 0 && this.#batchPending) {
        this.#batchPending = false;
        this.#emit();
      }
    }
  }

  #emit(): void {
    if (this.#batchDepth > 0) {
      this.#batchPending = true;
      return;
    }
    const snapshot = this.snapshot();
    for (const listener of this.#listeners) listener(snapshot);
  }

  // -- Instantane ----------------------------------------------------------

  snapshot(): AppSnapshot {
    const entries = this.#registry.list();
    const key = `${String(entries.length)}|${this.#entriesSignature(entries)}|${this.#sourceText}`;

    if (this.#cachedAnonymized === null || this.#cacheKey !== key) {
      this.#cachedAnonymized = anonymizeText(this.#sourceText, entries);
      this.#cacheKey = key;
    }
    const anonymized = this.#cachedAnonymized;

    return {
      sourceText: this.#sourceText,
      llmText: this.#llmText,
      entries,
      anonymized,
      payload: buildClipboardPayload(anonymized.text, {
        withInstruction: this.#prefs.aiInstruction,
        locale: this.#prefs.locale,
        preset: this.#prefs.aiInstructionPreset,
        customInstruction: this.#prefs.aiInstructionCustom,
      }),
      reidentified: reidentifyText(this.#llmText, entries, this.#orphanOverrides),
      orphanOverrides: this.#orphanOverrides,
      suggestions: this.#suggestions,
      prefs: this.#prefs,
      vault: this.#vault,
      reference: this.#reference,
      referenceLockDeactivation: this.#referenceLockDeactivation,
      legalMissing: missingLegalFields(),
    };
  }

  #entriesSignature(entries: readonly RegistryEntry[]): string {
    return entries
      .map(
        (e) =>
          `${e.id}:${e.value}:${e.category}:${String(e.index)}:${e.active ? '1' : '0'}` +
          `:${e.caseInsensitive ? '1' : '0'}:${e.accentInsensitive ? '1' : '0'}`,
      )
      .join('|');
  }

  // -- Hydratation ---------------------------------------------------------

  /**
   * Charge l'etat persiste. N'ECRIT RIEN : c'est l'invariant qui fonde
   * l'exemption de bandeau cookies (CNIL art. 82).
   */
  hydrate(): void {
    this.#prefs = this.#persistence.readPreferences();
    this.#registry.raiseFloor(this.#persistence.readFavoriteCounters());
    // Invariant 7 : le plancher du referentiel reste applique meme quand
    // l'enveloppe est verrouillee ou apres oubli du referentiel.
    this.#registry.raiseFloor(this.#persistence.readReferenceCounters());

    const favorites = this.#persistence.readFavorites();
    if (favorites.state === 'encrypted') {
      this.#vault = 'locked';
      this.#lockedEnvelope = favorites.vault;
    } else if (favorites.state === 'clear') {
      this.#vault = 'clear';
      for (const entry of favorites.entries) this.#registry.restore(entry);
    }

    /*
     * Une enveloppe au repos sans cle en RAM : verrouille. On NE tente PAS
     * de dechiffrer ici -- il n'y a rien avec quoi le faire, et surtout
     * l'hydratation ne doit rien ecrire (invariant 3).
     */
    if (this.#persistence.readReferenceVault() !== null) this.#reference = 'locked';

    const session = this.#persistence.readSession();
    this.#registry.raiseFloor(session.counters);
    for (const entry of session.entries) this.#restoreTemporary(entry);

    this.#emit();
  }

  /**
   * Restaure une entree temporaire en evitant la collision de jeton.
   *
   * Deux onglets ouverts cote a cote peuvent avoir attribue le meme jeton a
   * deux valeurs : l'un en temporaire, l'autre promu en favori. Le favori,
   * durable, garde son jeton ; le temporaire est reindexe.
   */
  #restoreTemporary(entry: RegistryEntry): void {
    const token = formatToken(entry.category, entry.index);
    const clash = this.#registry
      .list()
      .some((other) => formatToken(other.category, other.index) === token);

    if (!clash) {
      this.#registry.restore(entry);
      return;
    }
    if (this.#registry.findByValue(entry.value) !== undefined) return;
    this.#registry.add({
      value: entry.value,
      category: entry.category,
      scope: 'temporary',
      active: entry.active,
      caseInsensitive: entry.caseInsensitive,
      accentInsensitive: entry.accentInsensitive,
    });
  }

  // -- Zones de texte ------------------------------------------------------

  setSourceText(text: string): void {
    this.#sourceText = text;
    this.#emit();
  }

  setLlmText(text: string): void {
    this.#llmText = text;
    this.#emit();
  }

  clearSourceText(): void {
    this.#sourceText = '';
    this.#suggestions = [];
    this.#emit();
  }

  clearLlmText(): void {
    this.#llmText = '';
    // Les corrections portent sur CE texte : les garder les appliquerait a
    // la reponse suivante, qui n'a aucune raison d'avoir les memes defauts.
    this.#orphanOverrides.clear();
    this.#emit();
  }

  /** Corrige une balise non reconnue, pour cette reponse seulement. */
  setOrphanOverride(token: string, override: OrphanOverride): void {
    this.#orphanOverrides.set(token, override);
    this.#emit();
  }

  /** Annule une correction : la balise redevient orpheline. */
  clearOrphanOverride(token: string): void {
    this.#orphanOverrides.delete(token);
    this.#emit();
  }

  clearAllOrphanOverrides(): void {
    this.#orphanOverrides.clear();
    this.#emit();
  }

  // -- Registre ------------------------------------------------------------

  /**
   * Ajoute une balise.
   *
   * La valeur est systematiquement rognee : un double-clic selectionne
   * l'espace final sous Windows, et `"Charles "` relache la borne de fin, si
   * bien que le jeton avalerait l'espace et produirait `[PRENOM_1]Dupont`.
   */
  addEntry(input: NewEntryInput): RegistryEntry | null {
    const value = input.value.trim();
    if (value === '') return null;
    if (input.scope === 'favorite' && !this.canWriteFavorites()) return null;

    const entry = this.#registry.add({ ...input, value });
    this.#persistAfterRegistryChange(entry.scope);
    this.#emit();
    return entry;
  }

  /**
   * Une regle du referentiel n'appartient pas a l'usager.
   *
   * ## Pourquoi cette garde est au CONTROLEUR et pas a la vue
   *
   * Le typecheck ne l'a pas vue venir, et c'est le point interessant.
   * Ajouter une troisieme valeur a `EntryScope` n'a casse aucune
   * compilation : les dix-sept endroits qui testent `scope === 'favorite'`
   * se contentent de rendre faux, donc une regle du referentiel y passe pour
   * un temporaire. La bascule du panneau Registre, `scope === 'favorite' ?
   * 'temporary' : 'favorite'`, en aurait fait un FAVORI de l'usager --
   * exportable, modifiable, et detache du referentiel.
   *
   * Griser le bouton dans la vue ne suffit pas : l'import JSON, un futur
   * raccourci clavier ou une autre vue contourneraient la garde. Elle vit
   * donc la ou passent toutes les ecritures.
   *
   * La desactivation ponctuelle reste possible, elle, sauf si le fichier
   * porte `verrouillerDesactivation` -- c'est un reglage du RSSI, traite
   * ailleurs.
   */
  #isReference(id: string): boolean {
    return this.#registry.get(id)?.scope === 'reference';
  }

  updateEntry(
    id: string,
    patch: Partial<Omit<RegistryEntry, 'id' | 'index' | 'createdAt'>>,
  ): void {
    if (this.#isReference(id)) return;
    const cleaned = patch.value === undefined ? patch : { ...patch, value: patch.value.trim() };
    if (cleaned.value === '') return;
    const entry = this.#registry.update(id, cleaned);
    this.#persistAfterRegistryChange(entry.scope);
    this.#emit();
  }

  toggleEntryActive(id: string): void {
    if (this.#isReference(id) && this.#referenceLockDeactivation) return;
    const entry = this.#registry.toggleActive(id);
    this.#persistAfterRegistryChange(entry.scope);
    this.#emit();
  }

  /**
   * Vrai si l'on peut ecrire dans les favoris.
   *
   * Coffre verrouille, on ne peut pas chiffrer : une entree promue en favori
   * ne serait sauvegardee nulle part et disparaitrait au rechargement. Mieux
   * vaut refuser explicitement que perdre silencieusement.
   */
  canWriteFavorites(): boolean {
    return this.#vault !== 'locked';
  }

  /** Promeut un temporaire en favori, ou l'inverse. Le jeton ne change pas. */
  setEntryScope(id: string, scope: RegistryEntry['scope']): boolean {
    // Ni sortir du referentiel, ni y entrer : la couche vient du fichier.
    if (this.#isReference(id) || scope === 'reference') return false;
    if (scope === 'favorite' && !this.canWriteFavorites()) return false;
    this.#registry.setScope(id, scope);
    this.#persistAll();
    this.#emit();
    return true;
  }

  removeEntry(id: string): void {
    const entry = this.#registry.get(id);
    if (entry === undefined) return;
    // On oublie le referentiel en entier, jamais une regle a la main.
    if (entry.scope === 'reference') return;
    this.#registry.remove(id);
    this.#persistAfterRegistryChange(entry.scope);
    this.#emit();
  }

  // -- Referentiel RSSI ----------------------------------------------------

  /**
   * Marque le referentiel comme ouvert, apres un import ou un deverrouillage
   * reussi. L'enveloppe, elle, est ecrite par l'appelant : c'est lui qui la
   * tient, et la persister ici obligerait a la retransporter pour rien.
   */
  markReferenceUnlocked(lockDeactivation = false): void {
    this.#reference = 'unlocked';
    this.#referenceLockDeactivation = lockDeactivation;
    this.#emit();
  }

  /** Verrouille le referentiel : les regles quittent la RAM, l'enveloppe reste au repos. */
  lockReference(): void {
    if (this.#reference !== 'unlocked') return;
    this.#registry.removeScope('reference');
    this.#reference = 'locked';
    this.#referenceLockDeactivation = false;
    this.#emit();
  }

  /** Oubli complet : regles, table de jetons et enveloppe. Le plancher reste. */
  forgetReferenceEntirely(): number {
    const removed = forgetReference(this.#registry, this.#persistence);
    this.#reference = 'absent';
    this.#referenceLockDeactivation = false;
    this.#emit();
    return removed;
  }

  /**
   * Vrai quand une copie partirait SANS les regles de l'organisation.
   *
   * C'est la condition de la friction du § 6, et elle n'est pas « le coffre
   * est verrouille » : un poste sans referentiel du tout n'a rien a avertir.
   * Seul l'ecart entre « il y en a un » et « il ne s'applique pas » merite
   * d'arreter l'utilisateur.
   */
  copyWouldSkipReference(): boolean {
    return this.#reference === 'locked';
  }

  /** Acces au registre, pour l'import / export qui y ecrivent directement. */
  get registry(): Registry {
    return this.#registry;
  }

  /**
   * A appeler apres une ecriture faite directement dans le registre (import
   * JSON). Declenche la persistance et le rendu que les methodes du
   * controleur assurent d'ordinaire elles-memes.
   */
  commitExternalRegistryChange(): void {
    this.#persistAll();
    this.#emit();
  }

  // -- Detection locale ----------------------------------------------------

  /** Lance les heuristiques locales. Ne modifie jamais le texte. */
  analyze(): readonly Suggestion[] {
    const already = new Set(this.#registry.list().map((entry) => entry.value.toLocaleLowerCase()));
    this.#suggestions = this.#detect(this.#sourceText, this.#prefs.locale).filter(
      (suggestion) => !already.has(suggestion.value.trim().toLocaleLowerCase()),
    );
    this.#emit();
    return this.#suggestions;
  }

  /**
   * Fusionne des suggestions supplementaires (ex. NER local WebGPU/WASM) dans
   * la liste courante, sans doublon avec le registre ni chevauchement sur les
   * detections deterministes prioritaires. Ne modifie jamais le texte.
   */
  mergeExternalSuggestions(
    extra: readonly Suggestion[],
    expectedSourceText: string,
  ): readonly Suggestion[] {
    if (expectedSourceText !== this.#sourceText || extra.length === 0) {
      return this.#suggestions;
    }
    const already = new Set(this.#registry.list().map((entry) => entry.value.toLocaleLowerCase()));
    const current = [...this.#suggestions];
    const seenValues = new Set(current.map((s) => s.value.trim().toLocaleLowerCase()));

    const overlaps = (a: Suggestion, b: Suggestion): boolean =>
      a.start < b.end && b.start < a.end;

    let addedAny = false;
    for (const candidate of extra) {
      const key = candidate.value.trim().toLocaleLowerCase();
      if (key === '' || already.has(key) || seenValues.has(key)) continue;
      if (current.some((existing) => overlaps(existing, candidate))) continue;
      seenValues.add(key);
      current.push(candidate);
      addedAny = true;
    }

    if (addedAny) {
      current.sort((a, b) => a.start - b.start || b.end - a.end);
      this.#suggestions = current;
      this.#emit();
    }
    return this.#suggestions;
  }

  acceptSuggestion(suggestion: Suggestion): void {
    this.#batch(() => {
      this.addEntry({ value: suggestion.value, category: suggestion.category });
      this.dismissSuggestion(suggestion);
    });
  }

  acceptAllSuggestions(): number {
    const pending = [...this.#suggestions];
    // Sans groupement, 24 candidats produisaient 24 rendus complets de
    // l'interface pour un seul clic. Meme defaut que `acceptSuggestion`.
    this.#batch(() => {
      for (const suggestion of pending) {
        this.addEntry({ value: suggestion.value, category: suggestion.category });
      }
      this.#suggestions = [];
      this.#emit();
    });
    return pending.length;
  }

  dismissSuggestion(suggestion: Suggestion): void {
    this.#suggestions = this.#suggestions.filter(
      (item) => item.start !== suggestion.start || item.kind !== suggestion.kind,
    );
    this.#emit();
  }

  dismissAllSuggestions(): void {
    this.#suggestions = [];
    this.#emit();
  }

  // -- Preferences ---------------------------------------------------------

  /** Ecrit en `localStorage` : appelee uniquement sur action utilisateur. */
  setPreferences(patch: Partial<UiPreferences>): void {
    const localeChanged = patch.locale !== undefined && patch.locale !== this.#prefs.locale;
    this.#prefs = { ...this.#prefs, ...patch };
    if (localeChanged) this.#suggestions = [];
    this.#persistence.savePreferences(this.#prefs);
    this.#emit();
  }

  /**
   * Applique une langue issue de l'URL (`?lang=en`) SANS ecrire en stockage.
   * Respecte l'invariant 3 (zero ecriture au chargement).
   */
  setTransientLocale(locale: Locale): void {
    if (this.#prefs.locale === locale) return;
    this.#prefs = { ...this.#prefs, locale };
    this.#suggestions = [];
    this.#emit();
  }

  // -- Purge ---------------------------------------------------------------

  /**
   * Purge de session.
   *
   * N'appelle PAS `registry.clear()` : cela remettrait les compteurs a zero,
   * et le prochain temporaire recevrait `[PRENOM_1]`, deja porte par un favori
   * encore stocke. Seules les entrees temporaires partent ; la ligne de plus
   * haute eau reste ou elle est.
   */
  purgeSession(): void {
    this.#registry.removeScope('temporary');
    this.#persistence.clearSession();

    if (this.#vault === 'unlocked') this.lockVault();
    if (this.#vault === 'locked') this.#registry.removeScope('favorite');
    if (this.#reference === 'unlocked') {
      this.#registry.removeScope('reference');
      this.#reference = 'locked';
      this.#referenceLockDeactivation = false;
    }

    this.#sourceText = '';
    this.#llmText = '';
    this.#suggestions = [];
    this.#orphanOverrides.clear();
    this.#emit();
  }

  /** Effacement definitif des favoris. Confirmation a la charge de la vue. */
  deleteAllFavorites(): void {
    this.#vaultGeneration += 1;
    this.#registry.removeScope('favorite');
    this.#persistence.clearFavorites();
    this.#vault = 'clear';
    this.#vaultKey = null;
    this.#vaultSalt = null;
    this.#lockedEnvelope = null;
    this.#emit();
  }

  // -- Coffre --------------------------------------------------------------

  /** Chiffre les favoris existants et bascule le coffre en mode chiffre. */
  async enableEncryption(passphrase: string): Promise<VaultOutcome> {
    const en = this.#prefs.locale === 'en';
    if (passphrase === '') {
      return {
        ok: false,
        message: en
          ? 'Empty passphrase: vault was not encrypted.'
          : 'Phrase de passe vide : coffre non chiffré.',
      };
    }
    this.#vaultGeneration += 1;
    const payload = JSON.stringify(this.#registry.byScope('favorite'));
    const { envelope, key, salt } = await createVault(payload, passphrase, this.#iterations);

    this.#vaultKey = key;
    this.#vaultSalt = salt;
    this.#vaultIterations = envelope.kdf.iterations;
    this.#vault = 'unlocked';
    // Memoriser l'enveloppe des maintenant : sans cela, verrouiller puis
    // deverrouiller DANS LA MEME SESSION echoue, l'enveloppe n'etant lue
    // qu'a l'hydratation. Bug constate en recette, serveur coupe.
    this.#lockedEnvelope = envelope;
    this.#persistence.saveFavoritesEncrypted(envelope);
    this.#persistence.saveFavoriteCounters(this.#registry.countersForScope('favorite'));
    this.#emit();
    return {
      ok: true,
      message: en
        ? 'Favorites encrypted. Vault unlocked for this session.'
        : 'Favoris chiffrés. Coffre déverrouillé pour cette session.',
    };
  }

  /** Ouvre le coffre et injecte les favoris dans le registre. */
  async unlockVault(passphrase: string): Promise<VaultOutcome> {
    const en = this.#prefs.locale === 'en';
    const envelope = this.#lockedEnvelope;
    if (envelope === null) {
      return {
        ok: false,
        message: en ? 'No encrypted vault is stored.' : "Aucun coffre chiffré n'est enregistré.",
      };
    }
    try {
      const opened = await openVault(envelope, passphrase);
      const parsed: unknown = JSON.parse(opened.plaintext);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          const entry = this.#parseFavorite(item);
          if (entry !== null) this.#registry.restore(entry);
        }
      }
      this.#vaultKey = opened.key;
      this.#vaultSalt = opened.salt;
      this.#vaultIterations = opened.iterations;
      this.#vault = 'unlocked';
      this.#emit();
      return { ok: true, message: en ? 'Vault unlocked.' : 'Coffre déverrouillé.' };
    } catch (error: unknown) {
      if (error instanceof VaultUnlockError) {
        return { ok: false, message: en ? 'Incorrect passphrase or altered vault.' : error.message };
      }
      return { ok: false, message: en ? 'Unreadable vault.' : 'Coffre illisible.' };
    }
  }

  #parseFavorite(value: unknown): RegistryEntry | null {
    if (typeof value !== 'object' || value === null) return null;
    const record = value as Record<string, unknown>;
    const id = record['id'];
    const entryValue = record['value'];
    const category = record['category'];
    const index = record['index'];
    if (typeof id !== 'string' || typeof entryValue !== 'string') return null;
    if (typeof category !== 'string' || typeof index !== 'number') return null;
    return {
      id,
      value: entryValue,
      category,
      index,
      scope: 'favorite',
      active: record['active'] !== false,
      caseInsensitive: record['caseInsensitive'] !== false,
      accentInsensitive: record['accentInsensitive'] === true,
      createdAt: typeof record['createdAt'] === 'number' ? record['createdAt'] : 0,
    };
  }

  /** Verrouille : la cle quitte la RAM, les favoris quittent le registre. */
  lockVault(): void {
    this.#vaultKey = null;
    this.#vaultSalt = null;
    this.#registry.removeScope('favorite');
    this.#vault = 'locked';
    this.#emit();
  }

  /** Remet le coffre en clair, apres confirmation de la vue. */
  disableEncryption(): void {
    this.#vaultGeneration += 1;
    const favorites = this.#registry.byScope('favorite');
    this.#vaultKey = null;
    this.#vaultSalt = null;
    this.#lockedEnvelope = null;
    this.#vault = 'clear';
    this.#persistence.saveFavoritesClear(favorites);
    this.#emit();
  }

  /** Phrase de passe oubliee : on detruit le coffre, pas les preferences. */
  resetVault(): void {
    this.#vaultGeneration += 1;
    this.#registry.removeScope('favorite');
    this.#persistence.clearFavorites();
    this.#vaultKey = null;
    this.#vaultSalt = null;
    this.#lockedEnvelope = null;
    this.#vault = 'clear';
    this.#emit();
  }

  /** Enveloppe courante, pour l'export chiffre. */
  lockedEnvelope(): VaultEnvelope | null {
    return this.#lockedEnvelope;
  }

  // -- Persistance ---------------------------------------------------------

  #persistAfterRegistryChange(scope: RegistryEntry['scope']): void {
    if (scope === 'temporary') this.#persistSession();
    else if (scope === 'favorite') this.#persistFavorites();
  }

  #persistAll(): void {
    this.#persistSession();
    this.#persistFavorites();
  }

  #persistSession(): void {
    // On persiste la plus haute eau GLOBALE, pas le maximum des entrees
    // temporaires encore vivantes. Sinon ajouter puis supprimer une balise,
    // puis recharger la page, reattribuerait le jeton libere : la monotonie
    // ne tiendrait que tant que l'onglet reste ouvert.
    this.#persistence.saveSession(this.#registry.byScope('temporary'), this.#registry.counters());
  }

  #persistFavorites(): void {
    const favorites = this.#registry.byScope('favorite');
    this.#persistence.saveFavoriteCounters(this.#registry.countersForScope('favorite'));

    if (this.#vault === 'clear') {
      this.#persistence.saveFavoritesClear(favorites);
      return;
    }
    if (this.#vault === 'locked') return;

    const key = this.#vaultKey;
    const salt = this.#vaultSalt;
    /* c8 ignore next */
    if (key === null || salt === null) return;

    const payload = JSON.stringify(favorites);
    const iterations = this.#vaultIterations;

    // Serialisation stricte : sans elle, deux chiffrements concurrents
    // peuvent se terminer dans le desordre et la sauvegarde perimee gagne.
    const generation = this.#vaultGeneration;
    this.#saveChain = this.#saveChain.then(async () => {
      const envelope = await encryptWithKey(payload, key, salt, iterations);
      // Le coffre a-t-il ete detruit ou remplace pendant le chiffrement ?
      if (generation !== this.#vaultGeneration) return;
      // L'enveloppe courante reste en RAM pour que le verrouillage suivi d'un
      // deverrouillage fonctionne sans recharger la page.
      this.#lockedEnvelope = envelope;
      this.#persistence.saveFavoritesEncrypted(envelope);
    });
  }

  /** Attend la fin des sauvegardes chiffrees en cours. Utilise par les tests. */
  async flush(): Promise<void> {
    await this.#saveChain;
  }

  /** Compteurs de plus haute eau, exposes pour les diagnostics. */
  counters(): CounterFloor {
    return this.#registry.counters();
  }
}
