import { describe, it, expect } from 'vitest';
import type {
  ProbeAdapter,
  ProbeGlobals,
  ProbeGpu,
} from '../src/ocr/capabilities.ts';
import { describeCapabilities, probeCapabilities } from '../src/ocr/capabilities.ts';
import type {
  CacheDirectory,
  CacheFileHandle,
  CacheHandleSummary,
} from '../src/ocr/model-cache.ts';
import { createModelCache, OpfsModelCache } from '../src/ocr/model-cache.ts';
import { OcrNotAvailableError } from '../src/ocr/ocr-adapter.ts';
import type { OcrProgress } from '../src/ocr/ocr-adapter.ts';
import { StubWebGpuOcrAdapter } from '../src/ocr/stub-webgpu-adapter.ts';
// Import de type uniquement : charger le module du worker executerait son
// `self.addEventListener` de premier niveau, et `self` n'existe pas sous Node.
import type { OcrWorkerRequest, OcrWorkerResponse } from '../src/workers/ocr.worker.ts';

// ---------------------------------------------------------------------------
// Doubles de portee globale
// ---------------------------------------------------------------------------

/**
 * Double de constructeur de Worker. La sonde ne lit que `typeof === 'function'`,
 * jamais le resultat d'une instanciation.
 */
function WorkerDouble(): never {
  throw new Error("Le double de Worker n'est jamais instancie.");
}

/** `navigator.gpu` qui rend l'adaptateur fourni (ou `null`). */
function gpuReturning(adapter: ProbeAdapter | null): ProbeGpu {
  return { requestAdapter: () => Promise.resolve(adapter) };
}

/** Un adaptateur valide, avec les champs d'information non identifiants. */
const VALID_ADAPTER: ProbeAdapter = {
  info: { vendor: 'acme', architecture: 'gen9', description: 'Acme GPU gen9' },
};

/** Portee totalement vide : aucune des APIs attendues. */
const EMPTY_GLOBALS: ProbeGlobals = {};

// ---------------------------------------------------------------------------
// probeCapabilities
// ---------------------------------------------------------------------------

describe('probeCapabilities', () => {
  it('rend un objet complet a false sur un environnement totalement vide', async () => {
    const caps = await probeCapabilities(EMPTY_GLOBALS);

    expect(caps).toEqual({
      webgpu: false,
      webgpuAdapterInfo: null,
      webWorker: false,
      opfs: false,
      cacheApi: false,
      sharedArrayBuffer: false,
      crossOriginIsolated: false,
      recommendedBackend: 'none',
    });
  });

  it("rend webgpu: false quand navigator.gpu existe mais ne rend aucun adaptateur", async () => {
    // Le piege : tester la seule presence de `navigator.gpu` donnerait `true`
    // sur une machine ou WebGPU est compile mais sans pilote utilisable.
    const caps = await probeCapabilities({ navigator: { gpu: gpuReturning(null) } });

    expect(caps.webgpu).toBe(false);
    expect(caps.webgpuAdapterInfo).toBeNull();
    expect(caps.recommendedBackend).toBe('none');
  });

  it('rend webgpu: true et recommande webgpu avec un adaptateur valide', async () => {
    const caps = await probeCapabilities({
      navigator: { gpu: gpuReturning(VALID_ADAPTER) },
    });

    expect(caps.webgpu).toBe(true);
    expect(caps.recommendedBackend).toBe('webgpu');
  });

  it("compose le nom d'adaptateur a partir du fournisseur et de l'architecture", async () => {
    const caps = await probeCapabilities({
      navigator: { gpu: gpuReturning(VALID_ADAPTER) },
    });

    expect(caps.webgpuAdapterInfo).toBe('acme gen9');
  });

  it("n'expose aucun nom quand l'adaptateur ne publie pas d'information", async () => {
    const caps = await probeCapabilities({ navigator: { gpu: gpuReturning({}) } });

    expect(caps.webgpu).toBe(true);
    expect(caps.webgpuAdapterInfo).toBeNull();
  });

  it('recommande wasm sans WebGPU mais avec Worker', async () => {
    const caps = await probeCapabilities({ Worker: WorkerDouble });

    expect(caps.webgpu).toBe(false);
    expect(caps.webWorker).toBe(true);
    expect(caps.recommendedBackend).toBe('wasm');
  });

  it('ne propage pas le rejet de requestAdapter', async () => {
    const rejecting: ProbeGpu = {
      requestAdapter: () =>
        Promise.reject(new Error('WebGPU derriere un drapeau experimental.')),
    };

    // `Worker` est present pour que l'assertion distingue une garde ciblee
    // d'un catch global qui renverrait tout a false.
    const caps = await probeCapabilities({
      navigator: { gpu: rejecting },
      Worker: WorkerDouble,
    });

    expect(caps.webgpu).toBe(false);
    expect(caps.webgpuAdapterInfo).toBeNull();
    expect(caps.webWorker).toBe(true);
    expect(caps.recommendedBackend).toBe('wasm');
  });

  it('detecte OPFS, Cache API, SharedArrayBuffer et crossOriginIsolated', async () => {
    const caps = await probeCapabilities({
      navigator: { storage: { getDirectory: () => Promise.resolve({}) } },
      caches: {},
      SharedArrayBuffer: WorkerDouble,
      crossOriginIsolated: true,
    });

    expect(caps.opfs).toBe(true);
    expect(caps.cacheApi).toBe(true);
    expect(caps.sharedArrayBuffer).toBe(true);
    expect(caps.crossOriginIsolated).toBe(true);
  });

  it("n'appelle jamais getDirectory : la sonde ne doit rien ecrire", async () => {
    let appels = 0;
    const caps = await probeCapabilities({
      navigator: {
        storage: {
          getDirectory: () => {
            appels += 1;
            return Promise.resolve({});
          },
        },
      },
    });

    expect(caps.opfs).toBe(true);
    expect(appels).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// describeCapabilities
// ---------------------------------------------------------------------------

describe('describeCapabilities', () => {
  it('produit une phrase distincte pour webgpu, wasm et none', async () => {
    const avecGpu = describeCapabilities(
      await probeCapabilities({ navigator: { gpu: gpuReturning(VALID_ADAPTER) } }),
    );
    const avecWorker = describeCapabilities(
      await probeCapabilities({ Worker: WorkerDouble }),
    );
    const sansRien = describeCapabilities(await probeCapabilities(EMPTY_GLOBALS));

    expect(avecGpu).toContain('WebGPU prêt');
    expect(avecWorker).toContain('repli WASM');
    expect(sansRien).toContain('aucun moteur OCR');

    expect(new Set([avecGpu, avecWorker, sansRien]).size).toBe(3);
    for (const phrase of [avecGpu, avecWorker, sansRien]) {
      expect(phrase).toContain('Lot 2');
    }
  });

  it("mentionne l'adaptateur quand son nom est connu", async () => {
    const phrase = describeCapabilities(
      await probeCapabilities({ navigator: { gpu: gpuReturning(VALID_ADAPTER) } }),
    );

    expect(phrase).toContain('acme gen9');
  });
});

// ---------------------------------------------------------------------------
// StubWebGpuOcrAdapter
// ---------------------------------------------------------------------------

describe('StubWebGpuOcrAdapter', () => {
  it('rend un statut de modele absent', async () => {
    const adapter = new StubWebGpuOcrAdapter();

    await expect(adapter.getModelStatus()).resolves.toEqual({ state: 'absent' });
  });

  it('rejette initialize avec OcrNotAvailableError en mentionnant le Lot 2', async () => {
    const adapter = new StubWebGpuOcrAdapter();

    await expect(adapter.initialize()).rejects.toBeInstanceOf(OcrNotAvailableError);
    await expect(adapter.initialize()).rejects.toThrow(/Lot 2/);
  });

  it('signale la phase de sonde avant de rejeter initialize', async () => {
    const adapter = new StubWebGpuOcrAdapter();
    const phases: OcrProgress[] = [];

    await expect(
      adapter.initialize((p) => {
        phases.push(p);
      }),
    ).rejects.toBeInstanceOf(OcrNotAvailableError);

    expect(phases).toHaveLength(1);
    expect(phases[0]?.phase).toBe('probe');
    expect(phases[0]?.ratio).toBeNull();
  });

  it('rejette recognize avec OcrNotAvailableError en mentionnant le Lot 2', async () => {
    const adapter = new StubWebGpuOcrAdapter();
    const input = { kind: 'image', data: new Blob(['x']) } as const;

    await expect(adapter.recognize(input)).rejects.toBeInstanceOf(OcrNotAvailableError);
    await expect(adapter.recognize(input)).rejects.toThrow(/Lot 2/);
    await expect(
      adapter.recognize(input, { languages: ['fr', 'en'] }),
    ).rejects.toThrow(/fr, en/);
  });

  it('sonde sans jeter dans un environnement sans navigateur', async () => {
    const adapter = new StubWebGpuOcrAdapter();
    const caps = await adapter.probeCapabilities();

    // Sous Node, `navigator` existe mais sans `gpu` ni `storage` : la sonde
    // doit malgre tout rendre un objet complet.
    expect(caps.webgpu).toBe(false);
    expect(caps.opfs).toBe(false);
    expect(typeof caps.recommendedBackend).toBe('string');
  });

  it('libere ses ressources sans erreur', async () => {
    const adapter = new StubWebGpuOcrAdapter();

    await expect(adapter.dispose()).resolves.toBeUndefined();
    expect(adapter.id).toBe('stub-webgpu');
  });
});

// ---------------------------------------------------------------------------
// Cache de modele
// ---------------------------------------------------------------------------

/** Erreur OPFS d'entree absente, telle que la rendent les navigateurs. */
function notFound(name: string): Error {
  const error = new Error(`Entree absente : ${name}`);
  error.name = 'NotFoundError';
  return error;
}

/** Repertoire OPFS en memoire, conforme a `CacheDirectory`. */
class FakeDirectory implements CacheDirectory {
  readonly files = new Map<string, Blob>();

  readonly #children = new Map<string, FakeDirectory>();

  getDirectoryHandle(
    name: string,
    options?: { readonly create?: boolean },
  ): Promise<CacheDirectory> {
    const existing = this.#children.get(name);
    if (existing !== undefined) {
      return Promise.resolve(existing);
    }
    if (options?.create !== true) {
      return Promise.reject(notFound(name));
    }
    const created = new FakeDirectory();
    this.#children.set(name, created);
    return Promise.resolve(created);
  }

  getFileHandle(
    name: string,
    options?: { readonly create?: boolean },
  ): Promise<CacheFileHandle> {
    if (!this.files.has(name)) {
      if (options?.create !== true) {
        return Promise.reject(notFound(name));
      }
      this.files.set(name, new Blob([]));
    }
    const files = this.files;
    return Promise.resolve({
      getFile: () => {
        const blob = files.get(name);
        return blob === undefined ? Promise.reject(notFound(name)) : Promise.resolve(blob);
      },
      createWritable: () =>
        Promise.resolve({
          write: (data: Blob) => {
            files.set(name, data);
            return Promise.resolve();
          },
          close: () => Promise.resolve(),
        }),
    });
  }

  removeEntry(name: string): Promise<void> {
    return this.files.delete(name) ? Promise.resolve() : Promise.reject(notFound(name));
  }

  async *values(): AsyncIterableIterator<CacheHandleSummary> {
    for (const name of [...this.files.keys()]) {
      yield await Promise.resolve({ kind: 'file', name });
    }
  }
}

describe('createModelCache', () => {
  it('rend null quand OPFS est absent', async () => {
    await expect(createModelCache({})).resolves.toBeNull();
    await expect(createModelCache({ navigator: {} })).resolves.toBeNull();
    await expect(createModelCache({ navigator: { storage: {} } })).resolves.toBeNull();
  });

  it('rend null quand getDirectory echoue', async () => {
    const cache = await createModelCache({
      navigator: {
        storage: {
          getDirectory: () => Promise.reject(new Error('Stockage refuse.')),
        },
      },
    });

    expect(cache).toBeNull();
  });

  it('rend une implementation OPFS quand getDirectory repond', async () => {
    const cache = await createModelCache({
      navigator: {
        storage: { getDirectory: () => Promise.resolve(new FakeDirectory()) },
      },
    });

    expect(cache).not.toBeNull();
    expect(cache?.id).toBe('opfs');
  });
});

describe('OpfsModelCache', () => {
  it("n'ecrit rien tant que write() n'est pas appele", async () => {
    const root = new FakeDirectory();
    const cache = new OpfsModelCache(root);

    // Une simple interrogation ne doit pas creer le sous-repertoire :
    // l'invariant « zero ecriture de stockage au chargement » en depend.
    await expect(cache.has('ocr/v1/weights.bin')).resolves.toBe(false);
    await expect(cache.read('ocr/v1/weights.bin')).resolves.toBeNull();
    await expect(cache.delete('ocr/v1/weights.bin')).resolves.toBe(false);
    await expect(cache.list()).resolves.toEqual([]);
    await expect(cache.totalBytes()).resolves.toBe(0);
    await expect(root.getDirectoryHandle('occulter-models')).rejects.toThrow(
      /Entree absente/,
    );
  });

  it('relit les octets ecrits, cle logique avec separateurs comprise', async () => {
    const cache = new OpfsModelCache(new FakeDirectory());
    await cache.write('ocr/v1/weights.bin', new Blob(['abcde']));

    await expect(cache.has('ocr/v1/weights.bin')).resolves.toBe(true);
    const relu = await cache.read('ocr/v1/weights.bin');
    expect(relu).not.toBeNull();
    expect(await relu?.text()).toBe('abcde');
  });

  it('enumere les cles triees et cumule leur taille', async () => {
    const cache = new OpfsModelCache(new FakeDirectory());
    await cache.write('ocr/v1/weights.bin', new Blob(['abcde']));
    await cache.write('ocr/v1/config.json', new Blob(['{}']));

    await expect(cache.list()).resolves.toEqual([
      { key: 'ocr/v1/config.json', sizeBytes: 2 },
      { key: 'ocr/v1/weights.bin', sizeBytes: 5 },
    ]);
    await expect(cache.totalBytes()).resolves.toBe(7);
  });

  it('supprime une cle existante et signale une cle absente', async () => {
    const cache = new OpfsModelCache(new FakeDirectory());
    await cache.write('ocr/v1/weights.bin', new Blob(['abcde']));

    await expect(cache.delete('ocr/v1/weights.bin')).resolves.toBe(true);
    await expect(cache.delete('ocr/v1/weights.bin')).resolves.toBe(false);
    await expect(cache.has('ocr/v1/weights.bin')).resolves.toBe(false);
  });

  it('refuse une cle vide', async () => {
    const cache = new OpfsModelCache(new FakeDirectory());

    await expect(cache.write('', new Blob(['x']))).rejects.toBeInstanceOf(RangeError);
  });
});

// ---------------------------------------------------------------------------
// Protocole du worker : verification au type, sans charger le module
// ---------------------------------------------------------------------------

describe('protocole du worker OCR', () => {
  it('accepte une requete et une reponse conformes au type', () => {
    const request: OcrWorkerRequest = { kind: 'probe', id: 'r1' };
    const response: OcrWorkerResponse = {
      kind: 'unavailable',
      id: 'r1',
      lot: 2,
      message: 'Moteur OCR indisponible en Lot 1.',
    };

    expect(request.kind).toBe('probe');
    expect(response.kind).toBe('unavailable');
  });
});
