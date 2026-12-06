/**
 * Moteur NER local cote navigateur — chargement depuis un dossier local,
 * cache OPFS optionnel (reutilisant `src/ocr/model-cache.ts`), execution
 * isolee dans `src/workers/ner.worker.ts`, 100 % debrayable.
 *
 * Invariant 3 : aucune lecture/ecriture OPFS n'est declenchee a la
 * construction. Le cache n'est interroge ou ecrit qu'en reaction a une action
 * explicite de l'utilisateur (activation NER, liaison de dossier, purge cache).
 */

import type { Locale } from '../core/types.ts';
import type { Suggestion } from '../core/detectors.ts';
import { createModelCache, type ModelCacheStore } from '../ocr/model-cache.ts';
import { probeCapabilities } from '../ocr/capabilities.ts';
import { inspectNerFolderFiles, type LocalFileLike } from './catalog.ts';
import type {
  NerBackend,
  NerWorkerRequest,
  NerWorkerResponse,
} from '../workers/ner.worker.ts';

export type NerEnginePhase = 'unloaded' | 'loading' | 'ready' | 'error';

export interface NerEngineStatus {
  readonly phase: NerEnginePhase;
  readonly modelName: string | null;
  readonly backend: NerBackend | null;
  readonly labelCount: number;
  readonly cachedInOpfs: boolean;
  readonly totalBytes: number;
  readonly lastError: string | null;
}

export interface NerLoadOptions {
  /** Sauvegarde les fichiers dans OPFS pour eviter de relier le dossier a chaque visite. */
  readonly persistToOpfs?: boolean;
}

export interface NerEngine {
  status(): NerEngineStatus;
  subscribe(listener: (status: NerEngineStatus) => void): () => void;
  loadFromFiles(files: readonly LocalFileLike[], options?: NerLoadOptions): Promise<NerEngineStatus>;
  tryLoadFromCache(): Promise<NerEngineStatus>;
  hasCachedModel(): Promise<boolean>;
  clearCache(): Promise<void>;
  analyze(text: string, locale: Locale, minConfidence?: number): Promise<readonly Suggestion[]>;
  unload(): void;
}

const CACHE_META_KEY = 'ner/v1/meta.json';
const CACHE_CONFIG_KEY = 'ner/v1/config.json';
const CACHE_TOKENIZER_KEY = 'ner/v1/tokenizer.json';
const CACHE_ONNX_KEY = 'ner/v1/model.onnx';
const CACHE_DATA_KEY = 'ner/v1/model.onnx_data';
const CACHE_WASM_KEY = 'ner/v1/ort.wasm';

const ALL_NER_CACHE_KEYS = [
  CACHE_META_KEY,
  CACHE_CONFIG_KEY,
  CACHE_TOKENIZER_KEY,
  CACHE_ONNX_KEY,
  CACHE_DATA_KEY,
  CACHE_WASM_KEY,
] as const;

interface CachedMeta {
  readonly modelName: string;
  readonly externalDataName: string | null;
  readonly totalBytes: number;
}

function baseName(file: LocalFileLike): string {
  const path =
    file.webkitRelativePath !== undefined && file.webkitRelativePath !== ''
      ? file.webkitRelativePath
      : file.name;
  const parts = path.split(/[\\/]/u);
  return parts[parts.length - 1] ?? file.name;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function parseCachedMeta(text: string): CachedMeta | null {
  try {
    const raw: unknown = JSON.parse(text);
    if (!isRecord(raw)) return null;
    if (typeof raw['modelName'] !== 'string' || raw['modelName'] === '') return null;
    const ext = raw['externalDataName'];
    const total = raw['totalBytes'];
    return {
      modelName: raw['modelName'],
      externalDataName: typeof ext === 'string' && ext !== '' ? ext : null,
      totalBytes: typeof total === 'number' && Number.isFinite(total) ? total : 0,
    };
  } catch {
    return null;
  }
}

export class BrowserNerEngine implements NerEngine {
  readonly #listeners = new Set<(status: NerEngineStatus) => void>();
  #status: NerEngineStatus = {
    phase: 'unloaded',
    modelName: null,
    backend: null,
    labelCount: 0,
    cachedInOpfs: false,
    totalBytes: 0,
    lastError: null,
  };

  #worker: Worker | null = null;
  #nextRequestId = 1;
  readonly #pending = new Map<
    number,
    {
      readonly resolve: (res: NerWorkerResponse) => void;
      readonly reject: (err: Error) => void;
    }
  >();
  #cache: ModelCacheStore | null | undefined = undefined;

  status(): NerEngineStatus {
    return this.#status;
  }

  subscribe(listener: (status: NerEngineStatus) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  #setStatus(patch: Partial<NerEngineStatus>): NerEngineStatus {
    this.#status = { ...this.#status, ...patch };
    for (const listener of this.#listeners) listener(this.#status);
    return this.#status;
  }

  async #getCache(): Promise<ModelCacheStore | null> {
    if (this.#cache === undefined) {
      this.#cache = await createModelCache();
    }
    return this.#cache;
  }

  #ensureWorker(): Worker {
    if (this.#worker !== null) return this.#worker;
    const worker = new Worker(new URL('../workers/ner.worker.ts', import.meta.url), {
      type: 'module',
    });
    worker.addEventListener('message', (event: MessageEvent<NerWorkerResponse>) => {
      const res = event.data;
      const waiter = this.#pending.get(res.requestId);
      if (waiter === undefined) return;
      this.#pending.delete(res.requestId);
      if (res.type === 'error') {
        waiter.reject(new Error(res.message));
      } else {
        waiter.resolve(res);
      }
    });
    worker.addEventListener('error', (event: ErrorEvent) => {
      const err = new Error(event.message || 'Erreur du Web Worker NER.');
      for (const waiter of this.#pending.values()) waiter.reject(err);
      this.#pending.clear();
      this.#setStatus({ phase: 'error', lastError: err.message });
    });
    this.#worker = worker;
    return worker;
  }

  #send(req: NerWorkerRequest, transfer: Transferable[] = []): Promise<NerWorkerResponse> {
    const worker = this.#ensureWorker();
    return new Promise<NerWorkerResponse>((resolve, reject) => {
      this.#pending.set(req.requestId, { resolve, reject });
      worker.postMessage(req, transfer);
    });
  }

  async #initWorker(params: {
    readonly modelName: string;
    readonly configText: string;
    readonly tokenizerText: string;
    readonly onnxBuffer: ArrayBuffer;
    readonly externalDataName: string | null;
    readonly externalDataBuffer: ArrayBuffer | null;
    readonly wasmBuffer: ArrayBuffer;
    readonly totalBytes: number;
    readonly cachedInOpfs: boolean;
  }): Promise<NerEngineStatus> {
    this.#setStatus({
      phase: 'loading',
      modelName: params.modelName,
      totalBytes: params.totalBytes,
      lastError: null,
    });

    try {
      const caps = await probeCapabilities();
      const requestId = this.#nextRequestId;
      this.#nextRequestId += 1;

      const transfer: Transferable[] = [params.onnxBuffer, params.wasmBuffer];
      if (params.externalDataBuffer !== null) transfer.push(params.externalDataBuffer);

      const res = await this.#send(
        {
          type: 'init',
          requestId,
          configText: params.configText,
          tokenizerText: params.tokenizerText,
          onnxBuffer: params.onnxBuffer,
          externalDataName: params.externalDataName,
          externalDataBuffer: params.externalDataBuffer,
          wasmBuffer: params.wasmBuffer,
          preferWebGpu: caps.webgpu,
        },
        transfer,
      );

      if (res.type !== 'ready') {
        throw new Error('Réponse inattendue du Worker NER.');
      }

      return this.#setStatus({
        phase: 'ready',
        modelName: params.modelName,
        backend: res.backend,
        labelCount: res.labelCount,
        cachedInOpfs: params.cachedInOpfs,
        totalBytes: params.totalBytes,
        lastError: null,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      return this.#setStatus({
        phase: 'error',
        backend: null,
        lastError: message,
      });
    }
  }

  async loadFromFiles(
    files: readonly LocalFileLike[],
    options: NerLoadOptions = {},
  ): Promise<NerEngineStatus> {
    const inspected = inspectNerFolderFiles(files);
    if (!inspected.ok) {
      return this.#setStatus({
        phase: 'error',
        lastError: `Fichiers manquants dans le dossier : ${inspected.missing.join(', ')}.`,
      });
    }

    const [configText, tokenizerText, onnxBuffer, wasmBuffer, externalDataBuffer] =
      await Promise.all([
        inspected.configFile.text(),
        inspected.tokenizerFile.text(),
        inspected.onnxFile.arrayBuffer(),
        inspected.wasmFile.arrayBuffer(),
        inspected.externalDataFile === null
          ? Promise.resolve(null)
          : inspected.externalDataFile.arrayBuffer(),
      ]);

    const externalDataName =
      inspected.externalDataFile === null ? null : baseName(inspected.externalDataFile);

    let cachedInOpfs = false;
    if (options.persistToOpfs === true) {
      const cache = await this.#getCache();
      if (cache !== null) {
        try {
          const meta: CachedMeta = {
            modelName: inspected.modelName,
            externalDataName,
            totalBytes: inspected.totalBytes,
          };
          await cache.write(CACHE_META_KEY, new Blob([JSON.stringify(meta)]));
          await cache.write(CACHE_CONFIG_KEY, new Blob([configText]));
          await cache.write(CACHE_TOKENIZER_KEY, new Blob([tokenizerText]));
          // Copier avant transfert vers le Worker (le transfert detache les ArrayBuffer).
          await cache.write(CACHE_ONNX_KEY, new Blob([onnxBuffer.slice(0)]));
          await cache.write(CACHE_WASM_KEY, new Blob([wasmBuffer.slice(0)]));
          if (externalDataBuffer !== null) {
            await cache.write(CACHE_DATA_KEY, new Blob([externalDataBuffer.slice(0)]));
          } else {
            await cache.delete(CACHE_DATA_KEY);
          }
          cachedInOpfs = true;
        } catch {
          cachedInOpfs = false;
        }
      }
    }

    return this.#initWorker({
      modelName: inspected.modelName,
      configText,
      tokenizerText,
      onnxBuffer,
      externalDataName,
      externalDataBuffer,
      wasmBuffer,
      totalBytes: inspected.totalBytes,
      cachedInOpfs,
    });
  }

  async hasCachedModel(): Promise<boolean> {
    const cache = await this.#getCache();
    if (cache === null) return false;
    return (
      (await cache.has(CACHE_META_KEY)) &&
      (await cache.has(CACHE_CONFIG_KEY)) &&
      (await cache.has(CACHE_TOKENIZER_KEY)) &&
      (await cache.has(CACHE_ONNX_KEY)) &&
      (await cache.has(CACHE_WASM_KEY))
    );
  }

  async tryLoadFromCache(): Promise<NerEngineStatus> {
    const cache = await this.#getCache();
    if (cache === null) {
      return this.#status;
    }
    const [metaBlob, configBlob, tokenizerBlob, onnxBlob, wasmBlob] = await Promise.all([
      cache.read(CACHE_META_KEY),
      cache.read(CACHE_CONFIG_KEY),
      cache.read(CACHE_TOKENIZER_KEY),
      cache.read(CACHE_ONNX_KEY),
      cache.read(CACHE_WASM_KEY),
    ]);
    if (
      metaBlob === null ||
      configBlob === null ||
      tokenizerBlob === null ||
      onnxBlob === null ||
      wasmBlob === null
    ) {
      return this.#status;
    }

    const meta = parseCachedMeta(await metaBlob.text());
    if (meta === null) return this.#status;

    const dataBlob =
      meta.externalDataName !== null ? await cache.read(CACHE_DATA_KEY) : null;
    if (meta.externalDataName !== null && dataBlob === null) {
      return this.#status;
    }

    const [configText, tokenizerText, onnxBuffer, wasmBuffer, externalDataBuffer] =
      await Promise.all([
        configBlob.text(),
        tokenizerBlob.text(),
        onnxBlob.arrayBuffer(),
        wasmBlob.arrayBuffer(),
        dataBlob === null ? Promise.resolve(null) : dataBlob.arrayBuffer(),
      ]);

    return this.#initWorker({
      modelName: meta.modelName,
      configText,
      tokenizerText,
      onnxBuffer,
      externalDataName: meta.externalDataName,
      externalDataBuffer,
      wasmBuffer,
      totalBytes: meta.totalBytes,
      cachedInOpfs: true,
    });
  }

  async clearCache(): Promise<void> {
    const cache = await this.#getCache();
    if (cache !== null) {
      for (const key of ALL_NER_CACHE_KEYS) {
        await cache.delete(key);
      }
    }
    this.unload();
  }

  async analyze(
    text: string,
    locale: Locale,
    minConfidence = 0.6,
  ): Promise<readonly Suggestion[]> {
    if (text.trim() === '') return [];
    if (this.#status.phase !== 'ready') return [];

    const requestId = this.#nextRequestId;
    this.#nextRequestId += 1;
    const res = await this.#send({
      type: 'infer',
      requestId,
      text,
      locale,
      minConfidence,
    });
    if (res.type !== 'result') return [];
    return res.suggestions;
  }

  unload(): void {
    if (this.#worker !== null) {
      this.#worker.terminate();
      this.#worker = null;
    }
    for (const waiter of this.#pending.values()) {
      waiter.reject(new Error('Moteur NER déchargé.'));
    }
    this.#pending.clear();
    this.#setStatus({
      phase: 'unloaded',
      modelName: null,
      backend: null,
      labelCount: 0,
      cachedInOpfs: false,
      totalBytes: 0,
      lastError: null,
    });
  }
}
