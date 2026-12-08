/**
 * Moteur OCR & extraction de documents local (PDF natif + Tiny OCR ONNX).
 *
 * Respecte tous les invariants de securite d'Occulter :
 *  - zero requete reseau (`connect-src 'none'` 100 % preserve) ;
 *  - zero ecriture en stockage au chargement (Invariant 3) ;
 *  - chargement paresseux du worker ONNX uniquement si l'utilisateur lie un
 *    dossier OCR local (ou recharge son cache OPFS explicitement) ;
 *  - reutilisation transparente du binaire WASM ONNX deja mis en cache par
 *    le module NER si present dans l'OPFS.
 */

import type { DocumentPage, StructuredDocument } from '../core/types.ts';
import { flattenDocument } from '../core/document-model.ts';
import { createModelCache, type ModelCacheStore } from './model-cache.ts';
import {
  inspectOcrFolderFiles,
  ocrProfileById,
  OCR_WASM_FILENAME,
  type OcrProfileId,
} from './catalog.ts';
import { parseOcrCharset } from './dbnet-postprocess.ts';
import {
  detectOfficeKind,
  extractOfficeDocument,
  type OfficeDocumentKind,
} from './office-extractor.ts';
import {
  extractPdfDocument,
  type PdfExtractionProgress,
  type PdfExtractionResult,
} from './pdf-extractor.ts';
import type { OcrWorkerResponse } from '../workers/ocr.worker.ts';

export type OcrPhase = 'unloaded' | 'loading' | 'ready' | 'error';

export interface OcrEngineStatus {
  readonly phase: OcrPhase;
  readonly profileId: OcrProfileId | null;
  readonly modelName: string | null;
  readonly backend: 'webgpu' | 'wasm' | null;
  readonly charsetSize: number;
  readonly cachedInOpfs: boolean;
  readonly totalBytes: number;
  readonly lastError: string | null;
}

export interface DocumentImportResult {
  readonly kind: 'pdf' | 'image' | OfficeDocumentKind;
  readonly fileName: string;
  readonly document: StructuredDocument;
  readonly text: string;
  readonly totalPages: number;
  readonly processedPages: number;
  readonly truncated: boolean;
  readonly nativePages: number;
  readonly ocrPages: number;
  readonly scannedWithoutOcrPages: readonly number[];
  readonly lineCount: number;
  readonly tableCount?: number;
}

export interface OcrEngine {
  status(): OcrEngineStatus;
  subscribe(listener: (status: OcrEngineStatus) => void): () => void;
  hasCachedModel(): Promise<boolean>;
  hasCachedWasm(): Promise<boolean>;
  loadFromFiles(
    files: readonly File[],
    options?: { readonly persistInOpfs?: boolean },
  ): Promise<OcrEngineStatus>;
  tryLoadFromCache(): Promise<OcrEngineStatus>;
  importDocument(
    file: File,
    onProgress?: (progress: PdfExtractionProgress) => void,
  ): Promise<DocumentImportResult>;
  unload(): void;
  clearCache(): Promise<void>;
}

const OPFS_PREFIX = 'ocr/v1';
const KEY_DET = `${OPFS_PREFIX}/det.onnx`;
const KEY_REC = `${OPFS_PREFIX}/rec.onnx`;
const KEY_CHARSET = `${OPFS_PREFIX}/charset.txt`;
const KEY_META = `${OPFS_PREFIX}/meta.json`;
const KEY_WASM = `${OPFS_PREFIX}/${OCR_WASM_FILENAME}`;
/** Cle du binaire WASM partage avec le module NER si deja present en OPFS. */
const NER_SHARED_WASM_KEY = `ner/v1/${OCR_WASM_FILENAME}`;

const INITIAL_STATUS: OcrEngineStatus = {
  phase: 'unloaded',
  profileId: null,
  modelName: null,
  backend: null,
  charsetSize: 0,
  cachedInOpfs: false,
  totalBytes: 0,
  lastError: null,
};

interface CachedOcrMeta {
  readonly profileId: OcrProfileId;
  readonly modelName: string;
  readonly charsetFileName: string;
  readonly recHeight: number;
  readonly timeStride: number;
  readonly preferredBackend: 'wasm' | 'webgpu';
  readonly totalBytes: number;
}

export interface ParsedOcrConfig {
  readonly recHeight?: number;
  readonly timeStride?: number;
  readonly modelName?: string;
  readonly preferredBackend?: 'wasm' | 'webgpu';
}

export function parseOptionalOcrConfig(raw: string | null): ParsedOcrConfig {
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return {};
    const rec = parsed as Record<string, unknown>;
    const recHeight =
      typeof rec['H'] === 'number' && rec['H'] >= 16 && rec['H'] <= 128 ? rec['H'] : undefined;
    const timeStride =
      typeof rec['time_stride'] === 'number' && rec['time_stride'] >= 1 && rec['time_stride'] <= 32
        ? rec['time_stride']
        : undefined;
    const rawName = typeof rec['name'] === 'string' ? rec['name'].replace(/\p{Cc}/gu, '').trim() : '';
    const modelName = rawName !== '' ? rawName.slice(0, 64) : undefined;
    const preferredBackend =
      rec['preferred_backend'] === 'wasm' || rec['preferred_backend'] === 'webgpu'
        ? rec['preferred_backend']
        : undefined;
    return {
      ...(recHeight !== undefined ? { recHeight } : {}),
      ...(timeStride !== undefined ? { timeStride } : {}),
      ...(modelName !== undefined ? { modelName } : {}),
      ...(preferredBackend !== undefined ? { preferredBackend } : {}),
    };
  } catch {
    return {};
  }
}

async function decodeImageFileToRgba(
  file: Blob,
): Promise<{ readonly rgba: Uint8ClampedArray; readonly width: number; readonly height: number }> {
  const maxSide = 2200;
  if (typeof createImageBitmap === 'function') {
    const bitmap = await createImageBitmap(file);
    try {
      const longest = Math.max(bitmap.width, bitmap.height, 1);
      const scale = longest > maxSide ? maxSide / longest : 1;
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));

      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (ctx === null) throw new Error('Contexte Canvas 2D indisponible.');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, width, height);
      ctx.drawImage(bitmap, 0, 0, width, height);
      const imgData = ctx.getImageData(0, 0, width, height);
      canvas.width = 0;
      canvas.height = 0;
      return { rgba: imgData.data, width, height };
    } finally {
      bitmap.close();
    }
  }

  throw new Error('Décodage d’image indisponible dans cet environnement.');
}

function isPdfFile(file: File): boolean {
  return (
    file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')
  );
}

function isImageFile(file: File): boolean {
  if (file.type.startsWith('image/')) return true;
  const lower = file.name.toLowerCase();
  return (
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.webp') ||
    lower.endsWith('.bmp')
  );
}

export class BrowserOcrEngine implements OcrEngine {
  #status: OcrEngineStatus = INITIAL_STATUS;
  readonly #listeners = new Set<(status: OcrEngineStatus) => void>();
  #worker: Worker | null = null;
  #cachePromise: Promise<ModelCacheStore | null> | null = null;
  #reqCounter = 0;

  status(): OcrEngineStatus {
    return this.#status;
  }

  subscribe(listener: (status: OcrEngineStatus) => void): () => void {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  }

  #setStatus(next: OcrEngineStatus): void {
    this.#status = next;
    for (const listener of this.#listeners) {
      listener(next);
    }
  }

  #getCache(): Promise<ModelCacheStore | null> {
    this.#cachePromise ??= createModelCache();
    return this.#cachePromise;
  }

  async hasCachedModel(): Promise<boolean> {
    const cache = await this.#getCache();
    if (cache === null) return false;
    const [hasDet, hasRec, hasCharset, hasMeta, hasWasm] = await Promise.all([
      cache.has(KEY_DET),
      cache.has(KEY_REC),
      cache.has(KEY_CHARSET),
      cache.has(KEY_META),
      this.hasCachedWasm(),
    ]);
    return hasDet && hasRec && hasCharset && hasMeta && hasWasm;
  }

  async hasCachedWasm(): Promise<boolean> {
    const cache = await this.#getCache();
    if (cache === null) return false;
    if (await cache.has(KEY_WASM)) return true;
    return cache.has(NER_SHARED_WASM_KEY);
  }

  async #readCachedWasm(): Promise<ArrayBuffer | null> {
    const cache = await this.#getCache();
    if (cache === null) return null;
    const own = await cache.read(KEY_WASM);
    if (own !== null) return own.arrayBuffer();
    const shared = await cache.read(NER_SHARED_WASM_KEY);
    if (shared !== null) return shared.arrayBuffer();
    return null;
  }

  #ensureWorker(): Worker {
    if (this.#worker !== null) return this.#worker;
    if (typeof Worker === 'undefined') {
      throw new Error('Web Workers indisponibles dans cet environnement.');
    }
    this.#worker = new Worker(new URL('../workers/ocr.worker.ts', import.meta.url), {
      type: 'module',
    });
    return this.#worker;
  }

  #callWorker<T extends OcrWorkerResponse>(
    payload: Record<string, unknown>,
    transfer: Transferable[] = [],
  ): Promise<T> {
    const worker = this.#ensureWorker();
    const id = `ocr-${String(++this.#reqCounter)}`;
    return new Promise<T>((resolve, reject) => {
      const onMessage = (event: MessageEvent<OcrWorkerResponse>): void => {
        const msg = event.data;
        if (msg.id !== id) return;
        cleanup();
        if (msg.kind === 'error') {
          reject(new Error(msg.message));
          return;
        }
        resolve(msg as T);
      };
      const onError = (event: ErrorEvent): void => {
        cleanup();
        reject(new Error(event.message || 'Erreur dans le worker OCR.'));
      };
      const cleanup = (): void => {
        worker.removeEventListener('message', onMessage);
        worker.removeEventListener('error', onError);
      };
      worker.addEventListener('message', onMessage);
      worker.addEventListener('error', onError);
      worker.postMessage({ ...payload, id }, transfer);
    });
  }

  async loadFromFiles(
    files: readonly File[],
    options?: { readonly persistInOpfs?: boolean },
  ): Promise<OcrEngineStatus> {
    const hasCachedWasm = await this.hasCachedWasm();
    const inspected = inspectOcrFolderFiles(files, { hasCachedWasm });
    if (
      !inspected.ok ||
      inspected.detFile === null ||
      inspected.recFile === null ||
      inspected.charsetFile === null
    ) {
      const message = `Fichiers OCR manquants : ${inspected.missing.join(', ')}.`;
      this.#setStatus({ ...INITIAL_STATUS, phase: 'error', lastError: message });
      return this.#status;
    }

    const profileId = inspected.profileId ?? 'sumo-tiny';
    const profile = ocrProfileById(profileId);

    this.#setStatus({
      phase: 'loading',
      profileId,
      modelName: profile.name,
      backend: null,
      charsetSize: 0,
      cachedInOpfs: false,
      totalBytes: inspected.totalBytes,
      lastError: null,
    });

    try {
      const [detBuffer, recBuffer, charsetText, configText, wasmBuffer] = await Promise.all([
        inspected.detFile.arrayBuffer(),
        inspected.recFile.arrayBuffer(),
        inspected.charsetFile.text(),
        inspected.configFile !== null ? inspected.configFile.text() : Promise.resolve(null),
        inspected.wasmFile !== null
          ? inspected.wasmFile.arrayBuffer()
          : this.#readCachedWasm(),
      ]);

      if (wasmBuffer === null) {
        throw new Error(`Binaire WASM introuvable (${OCR_WASM_FILENAME}).`);
      }

      const parsedConfig = parseOptionalOcrConfig(configText);
      const recHeight = parsedConfig.recHeight ?? profile.recHeight;
      const timeStride = parsedConfig.timeStride ?? profile.timeStride;
      const modelName = parsedConfig.modelName ?? profile.name;
      const preferredBackend = parsedConfig.preferredBackend ?? profile.preferredBackend;
      const charset = parseOcrCharset(charsetText, inspected.charsetFile.name);

      let cachedInOpfs = false;
      if (options?.persistInOpfs === true) {
        const cache = await this.#getCache();
        if (cache !== null) {
          const meta: CachedOcrMeta = {
            profileId,
            modelName,
            charsetFileName: inspected.charsetFile.name,
            recHeight,
            timeStride,
            preferredBackend,
            totalBytes: inspected.totalBytes,
          };
          const writes: Promise<void>[] = [
            cache.write(KEY_DET, new Blob([detBuffer])),
            cache.write(KEY_REC, new Blob([recBuffer])),
            cache.write(KEY_CHARSET, new Blob([charsetText], { type: 'text/plain' })),
            cache.write(KEY_META, new Blob([JSON.stringify(meta)], { type: 'application/json' })),
          ];
          if (inspected.wasmFile !== null) {
            writes.push(cache.write(KEY_WASM, new Blob([wasmBuffer])));
          }
          await Promise.all(writes);
          cachedInOpfs = true;
        }
      }

      const detTransfer = detBuffer.slice(0);
      const recTransfer = recBuffer.slice(0);
      const wasmTransfer = wasmBuffer.slice(0);

      const loaded = await this.#callWorker<
        Extract<OcrWorkerResponse, { readonly kind: 'loaded' }>
      >(
        {
          kind: 'load-model',
          detBuffer: detTransfer,
          recBuffer: recTransfer,
          charset,
          recHeight,
          timeStride,
          preferredBackend,
          wasmBuffer: wasmTransfer,
        },
        [detTransfer, recTransfer, wasmTransfer],
      );

      this.#setStatus({
        phase: 'ready',
        profileId,
        modelName,
        backend: loaded.backend,
        charsetSize: loaded.charsetSize,
        cachedInOpfs,
        totalBytes: inspected.totalBytes,
        lastError: null,
      });
      return this.#status;
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      this.#setStatus({ ...INITIAL_STATUS, phase: 'error', lastError: detail });
      return this.#status;
    }
  }

  async tryLoadFromCache(): Promise<OcrEngineStatus> {
    const cache = await this.#getCache();
    if (cache === null) return this.#status;

    const [detBlob, recBlob, charsetBlob, metaBlob, wasmBuffer] = await Promise.all([
      cache.read(KEY_DET),
      cache.read(KEY_REC),
      cache.read(KEY_CHARSET),
      cache.read(KEY_META),
      this.#readCachedWasm(),
    ]);

    if (
      detBlob === null ||
      recBlob === null ||
      charsetBlob === null ||
      metaBlob === null ||
      wasmBuffer === null
    ) {
      return this.#status;
    }

    try {
      const meta = JSON.parse(await metaBlob.text()) as CachedOcrMeta;
      this.#setStatus({
        phase: 'loading',
        profileId: meta.profileId,
        modelName: meta.modelName,
        backend: null,
        charsetSize: 0,
        cachedInOpfs: true,
        totalBytes: meta.totalBytes,
        lastError: null,
      });

      const [detBuffer, recBuffer, charsetText] = await Promise.all([
        detBlob.arrayBuffer(),
        recBlob.arrayBuffer(),
        charsetBlob.text(),
      ]);
      const charset = parseOcrCharset(charsetText, meta.charsetFileName);

      const loaded = await this.#callWorker<
        Extract<OcrWorkerResponse, { readonly kind: 'loaded' }>
      >(
        {
          kind: 'load-model',
          detBuffer,
          recBuffer,
          charset,
          recHeight: meta.recHeight,
          timeStride: meta.timeStride,
          preferredBackend: meta.preferredBackend,
          wasmBuffer,
        },
        [detBuffer, recBuffer, wasmBuffer],
      );

      this.#setStatus({
        phase: 'ready',
        profileId: meta.profileId,
        modelName: meta.modelName,
        backend: loaded.backend,
        charsetSize: loaded.charsetSize,
        cachedInOpfs: true,
        totalBytes: meta.totalBytes,
        lastError: null,
      });
      return this.#status;
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      this.#setStatus({ ...INITIAL_STATUS, phase: 'error', lastError: detail });
      return this.#status;
    }
  }

  async #recognizeRgbaPage(
    rgba: Uint8ClampedArray,
    width: number,
    height: number,
    pageIndex: number,
  ): Promise<{ readonly page: DocumentPage; readonly lineCount: number }> {
    const copy = new Uint8ClampedArray(rgba).buffer;
    const response = await this.#callWorker<
      Extract<OcrWorkerResponse, { readonly kind: 'page-result' }>
    >(
      {
        kind: 'recognize-rgba',
        rgba: copy,
        width,
        height,
        pageIndex,
      },
      [copy],
    );
    return { page: response.page, lineCount: response.lineCount };
  }

  async importDocument(
    file: File,
    onProgress?: (progress: PdfExtractionProgress) => void,
  ): Promise<DocumentImportResult> {
    const officeKind = detectOfficeKind(file);
    if (officeKind !== null) {
      onProgress?.({ currentPage: 1, totalPages: 1, stage: 'native' });
      const res = await extractOfficeDocument(file);
      const lineCount = res.text === '' ? 0 : res.text.split('\n').length;
      return {
        kind: res.kind,
        fileName: file.name,
        document: { pages: [] },
        text: res.text,
        totalPages: res.sectionCount,
        processedPages: res.sectionCount,
        truncated: res.truncated,
        nativePages: res.sectionCount,
        ocrPages: 0,
        scannedWithoutOcrPages: [],
        lineCount,
        tableCount: res.tableCount,
      };
    }

    if (this.#status.phase === 'unloaded' && (await this.hasCachedModel())) {
      await this.tryLoadFromCache();
    }

    if (isPdfFile(file)) {
      let totalLines = 0;
      const ocrReady = this.#status.phase === 'ready';
      const pdfRes: PdfExtractionResult = await extractPdfDocument(file, {
        ...(onProgress !== undefined ? { onProgress } : {}),
        ...(ocrReady
          ? {
              recognizeScannedPage: async (rgba, width, height, pageIndex) => {
                const { page, lineCount } = await this.#recognizeRgbaPage(
                  rgba,
                  width,
                  height,
                  pageIndex,
                );
                totalLines += lineCount;
                return page;
              },
            }
          : {}),
      });

      if (totalLines === 0) {
        for (const p of pdfRes.document.pages) totalLines += p.blocks.length;
      }

      return {
        kind: 'pdf',
        fileName: file.name,
        document: pdfRes.document,
        text: pdfRes.text,
        totalPages: pdfRes.totalPages,
        processedPages: pdfRes.processedPages,
        truncated: pdfRes.truncated,
        nativePages: pdfRes.nativePages,
        ocrPages: pdfRes.ocrPages,
        scannedWithoutOcrPages: pdfRes.scannedWithoutOcrPages,
        lineCount: totalLines,
      };
    }

    if (isImageFile(file)) {
      if (this.#status.phase !== 'ready') {
        throw new Error(
          'Tiny OCR local non chargé : cliquez sur « Tiny OCR… » pour lier un dossier local (1,8 Mo) avant d’importer une image.',
        );
      }
      onProgress?.({ currentPage: 1, totalPages: 1, stage: 'ocr' });
      const decoded = await decodeImageFileToRgba(file);
      const { page, lineCount } = await this.#recognizeRgbaPage(
        decoded.rgba,
        decoded.width,
        decoded.height,
        0,
      );
      const document: StructuredDocument = { pages: [page] };
      const text = flattenDocument(document).text;
      return {
        kind: 'image',
        fileName: file.name,
        document,
        text,
        totalPages: 1,
        processedPages: 1,
        truncated: false,
        nativePages: 0,
        ocrPages: 1,
        scannedWithoutOcrPages: [],
        lineCount,
      };
    }

    throw new Error(
      `Format non pris en charge (${file.name}). Formats acceptés : PDF, DOCX, XLSX, PPTX, ODT, PNG, JPEG, WebP.`,
    );
  }

  unload(): void {
    if (this.#worker !== null) {
      this.#worker.terminate();
      this.#worker = null;
    }
    this.#setStatus({
      ...INITIAL_STATUS,
      cachedInOpfs: this.#status.cachedInOpfs,
    });
  }

  async clearCache(): Promise<void> {
    const cache = await this.#getCache();
    if (cache !== null) {
      await Promise.all([
        cache.delete(KEY_DET),
        cache.delete(KEY_REC),
        cache.delete(KEY_CHARSET),
        cache.delete(KEY_META),
        cache.delete(KEY_WASM),
      ]);
    }
    this.#setStatus({ ...this.#status, cachedInOpfs: false });
  }
}
