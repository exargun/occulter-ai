/**
 * Cache local des poids du modele OCR.
 *
 * `ModelCacheStore` est volontairement abstrait **au-dessus d'OPFS et de la
 * Cache API** : les deux savent conserver des octets opaques par cle, et le
 * choix se fait au Lot 2 selon ce que le navigateur expose. Seule
 * l'implementation OPFS est ecrite ici, parce qu'elle est disponible des
 * aujourd'hui et ne fait **aucun acces reseau** — le remplissage du cache,
 * lui, attend le Lot 2 et l'assouplissement de `connect-src`.
 *
 * Aucun `fetch` dans ce fichier, aucune ecriture a la construction : le
 * repertoire n'est cree que par `write()`, ce qui preserve l'invariant « zero
 * ecriture de stockage au chargement ».
 *
 * Les octets circulent en `Blob` et non en `ArrayBuffer` : les poids d'un
 * modele OCR pesent des dizaines de megaoctets, et `getFile()` rend deja un
 * `Blob` paresseux qu'il serait absurde de materialiser en memoire pour le
 * recopier ailleurs.
 */

/** Une entree presente dans le cache. */
export interface ModelCacheEntry {
  readonly key: string;
  readonly sizeBytes: number;
}

/** Magasin de poids adressable par cle. Implementable sur OPFS ou Cache API. */
export interface ModelCacheStore {
  /** Identifiant du support effectif, pour diagnostic. */
  readonly id: string;
  has(key: string): Promise<boolean>;
  /** `null` si la cle est absente. */
  read(key: string): Promise<Blob | null>;
  write(key: string, data: Blob): Promise<void>;
  /** `true` si la cle existait, `false` sinon. */
  delete(key: string): Promise<boolean>;
  /** Entrees triees par cle croissante. */
  list(): Promise<readonly ModelCacheEntry[]>;
  totalBytes(): Promise<number>;
}

// ---------------------------------------------------------------------------
// Portee injectable : sous-ensembles structurels de l'API File System Access
// ---------------------------------------------------------------------------

/** Ce qu'un flux d'ecriture OPFS doit offrir au cache. */
export interface CacheWritable {
  write(data: Blob): Promise<void>;
  close(): Promise<void>;
}

/** Ce qu'un descripteur de fichier OPFS doit offrir au cache. */
export interface CacheFileHandle {
  getFile(): Promise<Blob>;
  createWritable(): Promise<CacheWritable>;
}

/** Une entree enumeree dans le repertoire. */
export interface CacheHandleSummary {
  readonly kind: string;
  readonly name: string;
}

/**
 * Ce qu'un repertoire OPFS doit offrir au cache. Un vrai
 * `FileSystemDirectoryHandle` y est assignable sans conversion, et un double
 * de test l'est aussi.
 */
export interface CacheDirectory {
  getFileHandle(
    name: string,
    options?: { readonly create?: boolean },
  ): Promise<CacheFileHandle>;
  removeEntry(name: string): Promise<void>;
  values(): AsyncIterable<CacheHandleSummary>;
  getDirectoryHandle(
    name: string,
    options?: { readonly create?: boolean },
  ): Promise<CacheDirectory>;
}

/** Portee globale injectable, reduite a l'acces OPFS. */
export interface ModelCacheGlobals {
  readonly navigator?:
    | {
        readonly storage?:
          | { getDirectory?: (() => Promise<CacheDirectory>) | undefined }
          | undefined;
      }
    | undefined;
}

/** Sous-repertoire de l'origine ou vivent les poids. */
/*
 * RENOMME AVEC LE PRODUIT, contrairement aux cles de `localStorage`.
 *
 * La difference tient a une seule question : y a-t-il des donnees installees ?
 * Pour les cles de stockage, oui -- ce poste en porte -- donc elles sont lues
 * en secours. Ici, non : le Lot 2 n'est pas monte, `write()` est la seule
 * fonction qui cree le repertoire, et aucun poids de modele n'existe. Ecrire un
 * secours de lecture pour un repertoire qui n'a jamais ete cree serait du code
 * non eprouve dans un chemin jamais pris.
 *
 * Si des poids avaient deja ete mis en cache quelque part, il faudrait ajouter
 * ce secours AVANT de renommer.
 */
export const MODEL_CACHE_DIRECTORY = 'occulter-models';

// ---------------------------------------------------------------------------
// Encodage des cles
// ---------------------------------------------------------------------------

/**
 * Une cle de cache est logique (`ocr/v1/weights.bin`) alors qu'un nom de
 * fichier OPFS ne peut contenir ni `/` ni `\`. `encodeURIComponent` donne une
 * transformation injective et reversible, donc `list()` peut rendre les cles
 * d'origine et non des noms de fichiers.
 */
function encodeKey(key: string): string {
  if (key === '') {
    throw new RangeError('Une clé de cache ne peut pas être vide.');
  }
  return encodeURIComponent(key);
}

/** Inverse de `encodeKey`. Rend `null` sur un nom qui n'en vient pas. */
function decodeKey(name: string): string | null {
  try {
    return decodeURIComponent(name);
  } catch {
    // Nom depose par autre chose que ce cache : on l'ignore plutot que de
    // faire echouer l'enumeration complete.
    return null;
  }
}

/** `true` si l'erreur signale une entree absente et non une vraie panne. */
function isNotFound(error: unknown): boolean {
  return error instanceof Error && error.name === 'NotFoundError';
}

// ---------------------------------------------------------------------------
// Implementation OPFS
// ---------------------------------------------------------------------------

/**
 * Cache reel sur l'Origin Private File System.
 *
 * Le repertoire racine de l'origine est fourni a la construction ; le
 * sous-repertoire du cache est resolu paresseusement, et cree uniquement a la
 * premiere ecriture.
 */
export class OpfsModelCache implements ModelCacheStore {
  readonly id = 'opfs';

  readonly #root: CacheDirectory;

  readonly #directoryName: string;

  constructor(root: CacheDirectory, directoryName: string = MODEL_CACHE_DIRECTORY) {
    this.#root = root;
    this.#directoryName = directoryName;
  }

  /**
   * Resout le sous-repertoire du cache. `create: false` en lecture : une
   * simple interrogation ne doit rien ecrire sur le disque.
   */
  async #directory(create: boolean): Promise<CacheDirectory | null> {
    try {
      return await this.#root.getDirectoryHandle(this.#directoryName, { create });
    } catch (error: unknown) {
      if (isNotFound(error)) {
        return null;
      }
      throw error;
    }
  }

  async #file(key: string): Promise<CacheFileHandle | null> {
    const directory = await this.#directory(false);
    if (directory === null) {
      return null;
    }
    try {
      return await directory.getFileHandle(encodeKey(key), { create: false });
    } catch (error: unknown) {
      if (isNotFound(error)) {
        return null;
      }
      throw error;
    }
  }

  /** Taille d'une entree, ou `null` si elle a disparu entre-temps. */
  static async #sizeOf(
    directory: CacheDirectory,
    name: string,
  ): Promise<number | null> {
    try {
      const file = await directory.getFileHandle(name, { create: false });
      return (await file.getFile()).size;
    } catch (error: unknown) {
      if (isNotFound(error)) {
        return null;
      }
      throw error;
    }
  }

  async has(key: string): Promise<boolean> {
    return (await this.#file(key)) !== null;
  }

  async read(key: string): Promise<Blob | null> {
    const file = await this.#file(key);
    if (file === null) {
      return null;
    }
    try {
      return await file.getFile();
    } catch (error: unknown) {
      if (isNotFound(error)) {
        return null;
      }
      throw error;
    }
  }

  async write(key: string, data: Blob): Promise<void> {
    // Seul endroit du module qui cree quelque chose.
    const directory = await this.#root.getDirectoryHandle(this.#directoryName, {
      create: true,
    });
    const file = await directory.getFileHandle(encodeKey(key), { create: true });
    const stream = await file.createWritable();
    try {
      await stream.write(data);
    } finally {
      // Sans `close()`, OPFS laisse un fichier tronque et un verrou ouvert.
      await stream.close();
    }
  }

  async delete(key: string): Promise<boolean> {
    const directory = await this.#directory(false);
    if (directory === null) {
      return false;
    }
    try {
      await directory.removeEntry(encodeKey(key));
      return true;
    } catch (error: unknown) {
      if (isNotFound(error)) {
        return false;
      }
      throw error;
    }
  }

  async list(): Promise<readonly ModelCacheEntry[]> {
    const directory = await this.#directory(false);
    if (directory === null) {
      return [];
    }
    const entries: ModelCacheEntry[] = [];
    for await (const handle of directory.values()) {
      if (handle.kind !== 'file') {
        continue;
      }
      const key = decodeKey(handle.name);
      if (key === null) {
        continue;
      }
      const sizeBytes = await OpfsModelCache.#sizeOf(directory, handle.name);
      if (sizeBytes === null) {
        // Entree supprimee pendant l'enumeration : on la saute.
        continue;
      }
      entries.push({ key, sizeBytes });
    }
    entries.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
    return entries;
  }

  async totalBytes(): Promise<number> {
    const entries = await this.list();
    return entries.reduce((sum, entry) => sum + entry.sizeBytes, 0);
  }
}

/**
 * Rend l'implementation OPFS si le navigateur l'expose, sinon `null`.
 *
 * ECART AU CONTRAT INITIAL : la fabrique est **asynchrone** et accepte un
 * `globals` optionnel. `navigator.storage.getDirectory()` est asynchrone : une
 * fabrique synchrone ne pourrait rendre qu'une promesse de magasin, ce qui
 * deplacerait la complexite dans chaque appelant. Le `globals` rend la
 * fabrique testable hors navigateur.
 *
 * A APPELER SUR ACTION UTILISATEUR, JAMAIS AU CHARGEMENT : `getDirectory()`
 * materialise le repertoire racine de l'origine. Le sous-repertoire du cache,
 * lui, n'est cree que par `write()`. Aucun `fetch`.
 */
export async function createModelCache(
  globals: ModelCacheGlobals = globalThis,
): Promise<ModelCacheStore | null> {
  const getDirectory = globals.navigator?.storage?.getDirectory;
  if (typeof getDirectory !== 'function') {
    return null;
  }
  try {
    // Appel sur l'objet porteur : extraire la methode casserait son `this`.
    const root = await globals.navigator?.storage?.getDirectory?.();
    if (root === undefined) {
      return null;
    }
    return new OpfsModelCache(root);
  } catch {
    // OPFS declare mais inutilisable (mode prive, quota a zero, iframe sans
    // permission de stockage) : c'est une absence de cache, pas une panne.
    return null;
  }
}
