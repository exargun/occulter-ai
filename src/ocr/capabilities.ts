/**
 * Sonde materielle pour le futur moteur OCR local (Lot 2).
 *
 * Contrainte absolue : la CSP de production est `connect-src 'none'`. Cette
 * sonde n'emet donc **aucune** requete reseau, meme vouee a l'echec : elle se
 * contente d'interroger des APIs locales (`navigator.gpu`, `navigator.storage`,
 * `crossOriginIsolated`). Elle n'ecrit rien non plus : aucun `caches.open()`,
 * aucune creation de repertoire OPFS, pour ne pas violer l'invariant « zero
 * ecriture de stockage au chargement ».
 *
 * Toutes les lectures passent par l'objet `globals` injecte, jamais par les
 * globales ambiantes : `lib.dom` declare `navigator` et `SharedArrayBuffer`
 * comme toujours presents alors qu'ils peuvent manquer a l'execution (Node,
 * navigateurs anciens). Les types locaux ci-dessous sont donc volontairement
 * tous optionnels, ce qui rend chaque garde defensive legitime et permet de
 * tester la sonde avec des doubles sans aucune conversion de type.
 */

// ---------------------------------------------------------------------------
// Portee injectable
// ---------------------------------------------------------------------------

/** Sous-ensemble de `GPUAdapterInfo` reellement lu. */
export interface ProbeAdapterInfo {
  readonly vendor?: string | undefined;
  readonly architecture?: string | undefined;
  readonly description?: string | undefined;
}

/** Sous-ensemble de `GPUAdapter` reellement lu. */
export interface ProbeAdapter {
  readonly info?: ProbeAdapterInfo | undefined;
}

/** Sous-ensemble de `GPU` reellement appele. */
export interface ProbeGpu {
  requestAdapter(): Promise<ProbeAdapter | null>;
}

/** Sous-ensemble de `StorageManager` reellement teste (presence seule). */
export interface ProbeStorage {
  getDirectory?: (() => Promise<unknown>) | undefined;
}

/** Sous-ensemble de `Navigator` reellement lu. */
export interface ProbeNavigator {
  readonly gpu?: ProbeGpu | undefined;
  readonly storage?: ProbeStorage | undefined;
}

/**
 * Portee globale injectable. `Worker`, `caches` et `SharedArrayBuffer` sont
 * declares `unknown` : seule leur presence compte, jamais leur contenu.
 */
export interface ProbeGlobals {
  readonly navigator?: ProbeNavigator | undefined;
  readonly Worker?: unknown;
  readonly caches?: unknown;
  readonly SharedArrayBuffer?: unknown;
  readonly crossOriginIsolated?: boolean | undefined;
}

// ---------------------------------------------------------------------------
// Contrat public
// ---------------------------------------------------------------------------

export interface HardwareCapabilities {
  readonly webgpu: boolean;
  /** Nom de l'adaptateur si expose, sinon null. Jamais d'identifiant unique. */
  readonly webgpuAdapterInfo: string | null;
  readonly webWorker: boolean;
  /**
   * Origin Private File System, pour le cache des poids du modele. Presence
   * de l'API seulement : `getDirectory()` n'est pas appele ici, donc `true`
   * peut etre un faux positif (navigation privee, quota nul). Seul
   * `createModelCache()` tranche.
   */
  readonly opfs: boolean;
  readonly cacheApi: boolean;
  readonly sharedArrayBuffer: boolean;
  readonly crossOriginIsolated: boolean;
  /** Moteur realiste au Lot 2 compte tenu du materiel detecte. */
  readonly recommendedBackend: 'webgpu' | 'wasm' | 'none';
}

/**
 * Extrait un nom d'adaptateur non identifiant.
 *
 * `info.vendor` et `info.architecture` sont des familles ("nvidia", "turing"),
 * donc partagees par des millions de machines. `info.device` est au contraire
 * un identifiant specifique au fournisseur : il est **deliberement ignore**,
 * c'est de la surface d'empreinte pour aucun gain fonctionnel. `description`
 * n'est retenue qu'a defaut des deux premiers.
 */
function readAdapterName(adapter: ProbeAdapter): string | null {
  let info: ProbeAdapterInfo | undefined;
  try {
    // L'acces a `info` est un accesseur : il peut jeter sur une
    // implementation partielle.
    info = adapter.info;
  } catch {
    return null;
  }
  if (info === undefined) {
    return null;
  }
  const parts: string[] = [];
  if (typeof info.vendor === 'string' && info.vendor !== '') {
    parts.push(info.vendor);
  }
  if (typeof info.architecture === 'string' && info.architecture !== '') {
    parts.push(info.architecture);
  }
  if (parts.length > 0) {
    return parts.join(' ');
  }
  if (typeof info.description === 'string' && info.description !== '') {
    return info.description;
  }
  return null;
}

/**
 * Sonde reelle, asynchrone (`requestAdapter` l'est). Ne jette jamais : sur un
 * navigateur qui n'a rien de tout cela, renvoie un objet complet a `false`.
 *
 * ECART AU CONTRAT INITIAL : parametre optionnel `globals`. La signature
 * `probeCapabilities()` sans parametre n'est pas testable en environnement
 * Node, ou `navigator` est partiel et `SharedArrayBuffer` present. Appelee
 * sans argument, la fonction lit `globalThis`, donc l'usage applicatif est
 * inchange.
 */
export async function probeCapabilities(
  globals: ProbeGlobals = globalThis,
): Promise<HardwareCapabilities> {
  const nav = globals.navigator;

  // --- WebGPU ------------------------------------------------------------
  // `navigator.gpu` existe parfois sans adaptateur utilisable (pilote non
  // supporte, GPU sur liste noire, machine virtuelle) : la seule reponse
  // fiable est d'appeler requestAdapter() et de regarder ce qui revient.
  let adapter: ProbeAdapter | null = null;
  const gpu = nav?.gpu;
  if (gpu !== undefined && typeof gpu.requestAdapter === 'function') {
    try {
      adapter = await gpu.requestAdapter();
    } catch {
      // `requestAdapter` rejette sur certains environnements (WebGPU derriere
      // un drapeau, contexte non securise). C'est une absence de materiel, pas
      // une erreur a propager : la sonde doit toujours rendre un objet complet.
      adapter = null;
    }
  }
  const webgpu = adapter !== null;

  // --- OPFS --------------------------------------------------------------
  // Presence seule, par precaution : `getDirectory()` materialise le
  // repertoire racine de l'origine, ce qui peut compter comme une ecriture de
  // stockage, et l'invariant « zero ecriture au chargement » ne se discute pas.
  // Consequence assumee : `opfs: true` est une presence d'API, pas une
  // garantie d'usage — en navigation privee ou sans permission de stockage,
  // `getDirectory()` peut rejeter. La reponse qui fait foi est celle de
  // `createModelCache()`, qui rend `null` dans ce cas.
  const storage = nav?.storage;
  const opfs = storage !== undefined && typeof storage.getDirectory === 'function';

  // --- Cache API ---------------------------------------------------------
  // Presence seule, pour la meme raison : `caches.open()` cree le cache.
  const cacheApi = globals.caches !== undefined && globals.caches !== null;

  const webWorker = typeof globals.Worker === 'function';
  const sharedArrayBuffer = typeof globals.SharedArrayBuffer === 'function';
  const crossOriginIsolated = globals.crossOriginIsolated === true;

  let recommendedBackend: HardwareCapabilities['recommendedBackend'];
  if (webgpu) {
    recommendedBackend = 'webgpu';
  } else if (webWorker) {
    // Sans GPU, un moteur WASM reste jouable, mais seulement hors du thread
    // principal : sur le thread principal il figerait l'interface.
    recommendedBackend = 'wasm';
  } else {
    recommendedBackend = 'none';
  }

  return {
    webgpu,
    webgpuAdapterInfo: adapter === null ? null : readAdapterName(adapter),
    webWorker,
    opfs,
    cacheApi,
    sharedArrayBuffer,
    crossOriginIsolated,
    recommendedBackend,
  };
}

/** Phrase d'etat prete a afficher, factuelle, en francais ou en anglais. */
export function describeCapabilities(
  caps: HardwareCapabilities,
  locale: 'fr' | 'en' = 'fr',
): string {
  switch (caps.recommendedBackend) {
    case 'webgpu': {
      const base =
        locale === 'en'
          ? 'WebGPU ready — local OCR module planned for Phase 2'
          : 'WebGPU prêt — module OCR local prévu en Lot 2';
      return caps.webgpuAdapterInfo === null
        ? base
        : locale === 'en'
          ? `${base} (adapter: ${caps.webgpuAdapterInfo})`
          : `${base} (adaptateur : ${caps.webgpuAdapterInfo})`;
    }
    case 'wasm':
      return locale === 'en'
        ? 'WebGPU unavailable — WASM fallback planned for Phase 2'
        : 'WebGPU indisponible — repli WASM prévu en Lot 2';
    case 'none':
      // Pas de « prévu en Lot 2 » ici : sur ce matériel, aucun moteur ne sera
      // exécutable, même au Lot 2. La phrase doit le dire plutôt que laisser
      // espérer une arrivée ultérieure.
      return locale === 'en'
        ? 'Neither WebGPU nor Web Worker — no OCR engine can run in this browser, including Phase 2'
        : 'Ni WebGPU ni Web Worker — aucun moteur OCR exécutable sur ce navigateur, Lot 2 compris';
  }
}
