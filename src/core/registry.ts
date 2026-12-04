/**
 * Registre des correspondances valeur <-> jeton.
 *
 * Structure de donnees pure : aucune lecture ni ecriture de stockage ici.
 * La persistance (sessionStorage / localStorage, coffre chiffre) vit dans
 * `src/core/storage.ts`, qui pilote ce registre.
 *
 * ## Monotonie des compteurs
 *
 * Le cahier des charges exige que supprimer `[PRENOM_1]` ne reattribue jamais
 * `[PRENOM_1]` a une autre personne. Un simple `entries.length + 1` ne suffit
 * donc pas : le registre conserve une « ligne de plus haute eau » par
 * categorie, qui ne redescend jamais.
 *
 * ## Collision Temporaire / Favoris
 *
 * Les favoris survivent a la session, les temporaires non. Sans precaution, un
 * nouveau `[PRENOM_1]` temporaire entrerait en collision avec un favori
 * `[PRENOM_1]` cree la semaine precedente. Le plancher de compteur est donc
 * fourni a la construction (`counterFloor`) par la couche de persistance, qui
 * le maintient EN CLAIR dans localStorage : il reste lisible meme lorsque le
 * coffre Favoris est chiffre et verrouille, et ne contient aucune donnee
 * personnelle (un entier par categorie).
 */

import type { Category, EntryScope, NewEntryInput, RegistryEntry } from './types.ts';
import { formatToken, isValidCategory } from './tokens.ts';

/** Compteurs de plus haute eau, par categorie. */
export type CounterFloor = Readonly<Record<Category, number>>;

/** Etat serialisable du registre. */
export interface RegistrySnapshot {
  readonly entries: readonly RegistryEntry[];
  readonly counters: CounterFloor;
}

export interface RegistryOptions {
  /**
   * Indices deja consommes hors de ce registre (typiquement : le maximum
   * atteint par les favoris, y compris coffre verrouille).
   */
  readonly counterFloor?: CounterFloor;
  /** Injection pour les tests. Par defaut `crypto.randomUUID()`. */
  readonly newId?: () => string;
  /** Injection pour les tests. Par defaut `Date.now()`. */
  readonly now?: () => number;
}

function defaultId(): string {
  return crypto.randomUUID();
}

export class Registry {
  readonly #entries = new Map<string, RegistryEntry>();
  readonly #highWater = new Map<Category, number>();
  readonly #newId: () => string;
  readonly #now: () => number;

  constructor(options: RegistryOptions = {}) {
    this.#newId = options.newId ?? defaultId;
    this.#now = options.now ?? Date.now;
    for (const [category, value] of Object.entries(options.counterFloor ?? {})) {
      this.#highWater.set(category, value);
    }
  }

  // -- Lecture ------------------------------------------------------------

  /** Toutes les entrees, dans l'ordre de creation. */
  list(): readonly RegistryEntry[] {
    return [...this.#entries.values()].sort((a, b) => a.createdAt - b.createdAt || a.index - b.index);
  }

  get(id: string): RegistryEntry | undefined {
    return this.#entries.get(id);
  }

  /** Entrees actives : les seules que le moteur de remplacement applique. */
  activeEntries(): readonly RegistryEntry[] {
    return this.list().filter((entry) => entry.active);
  }

  byScope(scope: EntryScope): readonly RegistryEntry[] {
    return this.list().filter((entry) => entry.scope === scope);
  }

  /** Index du jeton canonique vers l'entree, pour la re-identification. */
  tokenIndex(): ReadonlyMap<string, RegistryEntry> {
    const index = new Map<string, RegistryEntry>();
    for (const entry of this.#entries.values()) {
      index.set(formatToken(entry.category, entry.index), entry);
    }
    return index;
  }

  counters(): CounterFloor {
    return Object.fromEntries(this.#highWater);
  }

  /** Compteurs de plus haute eau restreints aux entrees d'une portee. */
  countersForScope(scope: EntryScope): CounterFloor {
    const result: Record<Category, number> = {};
    for (const entry of this.#entries.values()) {
      if (entry.scope !== scope) continue;
      result[entry.category] = Math.max(result[entry.category] ?? 0, entry.index);
    }
    return result;
  }

  snapshot(): RegistrySnapshot {
    return { entries: this.list(), counters: this.counters() };
  }

  size(): number {
    return this.#entries.size;
  }

  // -- Allocation ---------------------------------------------------------

  /** Prochain indice libre pour une categorie, sans le consommer. */
  peekNextIndex(category: Category): number {
    return (this.#highWater.get(category) ?? 0) + 1;
  }

  #allocate(category: Category): number {
    const next = this.peekNextIndex(category);
    this.#highWater.set(category, next);
    return next;
  }

  /** Remonte la ligne de plus haute eau sans jamais la faire redescendre. */
  raiseFloor(floor: CounterFloor): void {
    for (const [category, value] of Object.entries(floor)) {
      this.#highWater.set(category, Math.max(this.#highWater.get(category) ?? 0, value));
    }
  }

  // -- Ecriture -----------------------------------------------------------

  /**
   * Cherche une entree deja presente pour cette valeur.
   *
   * Comparaison exacte d'abord ; a defaut, comparaison insensible a la casse
   * contre les entrees qui sont elles-memes insensibles a la casse, sinon
   * saisir `charles` apres avoir balise `Charles` creerait un doublon qui ne
   * matcherait jamais (la premiere entree, plus prioritaire, absorbe le texte).
   */
  findByValue(value: string, within?: EntryScope): RegistryEntry | undefined {
    /*
     * `within` restreint la recherche a un ESPACE de deduplication.
     *
     * Le referentiel est un espace a part : une regle `ACME` de
     * l'organisation et un favori personnel `ACME` doivent COEXISTER. La
     * regle prevaut a l'anonymisation -- rang de couche, a longueur egale --
     * mais le jeton du favori doit rester restituable, parce que des textes
     * deja anonymises circulent avec. Dedupliquer entre les deux ferait
     * disparaitre l'un des deux jetons et rendrait ces textes illisibles.
     *
     * Entre favoris et temporaires, en revanche, la deduplication reste
     * entiere : sans elle, baliser une valeur deja en favori creerait un
     * second jeton qui ne matcherait jamais, la premiere entree absorbant le
     * texte.
     */
    const memeEspace = (entry: RegistryEntry): boolean =>
      within === undefined
        ? true
        : (entry.scope === 'reference') === (within === 'reference');

    for (const entry of this.#entries.values()) {
      if (memeEspace(entry) && entry.value === value) return entry;
    }
    const lowered = value.toLocaleLowerCase();
    for (const entry of this.#entries.values()) {
      if (!memeEspace(entry)) continue;
      if (entry.caseInsensitive && entry.value.toLocaleLowerCase() === lowered) return entry;
    }
    return undefined;
  }

  /**
   * Ajoute une entree, ou retourne l'entree existante si la valeur est deja
   * balisee (jamais deux jetons pour une meme valeur).
   */
  add(input: NewEntryInput): RegistryEntry {
    const value = input.value;
    if (value === '') throw new Error('Valeur vide : rien à baliser.');
    if (!isValidCategory(input.category)) {
      throw new Error(`Catégorie invalide : ${input.category}`);
    }

    const existing = this.findByValue(value, input.scope ?? 'temporary');
    if (existing !== undefined) return existing;

    const entry: RegistryEntry = {
      id: this.#newId(),
      value,
      category: input.category,
      index: this.#allocate(input.category),
      scope: input.scope ?? 'temporary',
      active: input.active ?? true,
      caseInsensitive: input.caseInsensitive ?? true,
      accentInsensitive: input.accentInsensitive ?? false,
      createdAt: this.#now(),
    };
    this.#entries.set(entry.id, entry);
    return entry;
  }

  /**
   * Reinsere une entree deja constituee (rechargement depuis le stockage,
   * deverrouillage du coffre, import JSON). Remonte la ligne de plus haute
   * eau en consequence et retourne l'entree effectivement stockee.
   *
   * Si l'identifiant est deja pris par une entree de valeur DIFFERENTE, un
   * identifiant neuf est attribue plutot que d'ecraser l'existante. Le cas
   * arrive des qu'une source exterieure fournit les identifiants : un coffre
   * chiffre relu dans une session ou le registre a deja servi, ou un fichier
   * importe. Avec `crypto.randomUUID()` la collision est invraisemblable,
   * mais un ecrasement silencieux ferait disparaitre une balise sans trace.
   */
  restore(entry: RegistryEntry): RegistryEntry {
    const occupant = this.#entries.get(entry.id);
    const stored: RegistryEntry =
      occupant !== undefined && occupant.value !== entry.value
        ? { ...entry, id: this.#newId() }
        : entry;

    this.#entries.set(stored.id, stored);
    this.#highWater.set(
      stored.category,
      Math.max(this.#highWater.get(stored.category) ?? 0, stored.index),
    );
    return stored;
  }

  /**
   * Modifie une entree.
   *
   * Changer de categorie reattribue un indice neuf dans la nouvelle categorie :
   * conserver l'ancien indice produirait un jeton incoherent, et reutiliser un
   * indice deja servi casserait la monotonie.
   */
  update(
    id: string,
    patch: Partial<Omit<RegistryEntry, 'id' | 'index' | 'createdAt'>>,
  ): RegistryEntry {
    const current = this.#entries.get(id);
    if (current === undefined) throw new Error(`Entrée inconnue : ${id}`);

    if (patch.value !== undefined && patch.value === '') {
      throw new Error('Valeur vide : rien à baliser.');
    }
    if (patch.category !== undefined && !isValidCategory(patch.category)) {
      throw new Error(`Catégorie invalide : ${patch.category}`);
    }

    const categoryChanged =
      patch.category !== undefined && patch.category !== current.category;

    const next: RegistryEntry = {
      ...current,
      ...patch,
      index: categoryChanged ? this.#allocate(patch.category ?? current.category) : current.index,
    };
    this.#entries.set(id, next);
    return next;
  }

  /** Bascule actif / inactif. */
  toggleActive(id: string): RegistryEntry {
    const current = this.#entries.get(id);
    if (current === undefined) throw new Error(`Entrée inconnue : ${id}`);
    return this.update(id, { active: !current.active });
  }

  /** Promeut en favori, ou retrograde en temporaire. Le jeton ne change pas. */
  setScope(id: string, scope: EntryScope): RegistryEntry {
    return this.update(id, { scope });
  }

  /**
   * Supprime une entree. La ligne de plus haute eau N'EST PAS abaissee :
   * c'est exactement ce qui garantit que le jeton libere n'est jamais reattribue.
   */
  remove(id: string): boolean {
    return this.#entries.delete(id);
  }

  /** Supprime toutes les entrees d'une portee (purge de session). */
  removeScope(scope: EntryScope): number {
    let removed = 0;
    for (const [id, entry] of this.#entries) {
      if (entry.scope === scope) {
        this.#entries.delete(id);
        removed += 1;
      }
    }
    return removed;
  }

  /** Vide entierement le registre, compteurs compris. */
  clear(): void {
    this.#entries.clear();
    this.#highWater.clear();
  }
}
