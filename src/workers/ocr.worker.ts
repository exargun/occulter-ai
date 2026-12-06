/**
 * Worker OCR local — execution ONNX Runtime (WASM / WebGPU), 100 % hors reseau.
 *
 * Aucun `fetch()` n'est jamais emis : les buffers `det.onnx`, `rec.onnx`,
 * le dictionnaire de classes et le binaire `ort-wasm-simd-threaded.asyncify.wasm`
 * sont transferes en memoire depuis le thread principal (`wasmBinary`), ce qui
 * preserve strictement `connect-src 'none'`.
 */

import type * as Ort from 'onnxruntime-web/webgpu';
import type { HardwareCapabilities } from '../ocr/capabilities.ts';
import type { OcrInput, OcrProgress } from '../ocr/ocr-adapter.ts';
import type { DocumentPage, StructuredDocument } from '../core/types.ts';
import {
  computeDetectorDimensions,
  decodeCtcGreedy,
  extractTextBoxes,
  linesToStructuredDocument,
  rgbaToBgrNormalizedTensor,
  type RecognizedTextLine,
} from '../ocr/dbnet-postprocess.ts';

/** Requete du thread principal vers le worker. `id` correle la reponse. */
export type OcrWorkerRequest =
  | { readonly kind: 'probe'; readonly id: string }
  | { readonly kind: 'initialize'; readonly id: string }
  | {
      readonly kind: 'load-model';
      readonly id: string;
      readonly detBuffer: ArrayBuffer;
      readonly recBuffer: ArrayBuffer;
      readonly charset: readonly string[];
      readonly recHeight: number;
      readonly timeStride: number;
      readonly preferredBackend: 'wasm' | 'webgpu';
      readonly wasmBuffer: ArrayBuffer;
    }
  | {
      readonly kind: 'recognize';
      readonly id: string;
      readonly input: OcrInput;
      readonly languages?: readonly string[];
    }
  | {
      readonly kind: 'recognize-rgba';
      readonly id: string;
      readonly rgba: ArrayBuffer;
      readonly width: number;
      readonly height: number;
      readonly pageIndex: number;
    }
  | { readonly kind: 'dispose'; readonly id: string };

/** Reponse du worker. `id` reprend celui de la requete, `''` si illisible. */
export type OcrWorkerResponse =
  | {
      readonly kind: 'capabilities';
      readonly id: string;
      readonly capabilities: HardwareCapabilities;
    }
  | { readonly kind: 'progress'; readonly id: string; readonly progress: OcrProgress }
  | {
      readonly kind: 'loaded';
      readonly id: string;
      readonly backend: 'webgpu' | 'wasm';
      readonly charsetSize: number;
    }
  | {
      readonly kind: 'result';
      readonly id: string;
      readonly document: StructuredDocument;
    }
  | {
      readonly kind: 'page-result';
      readonly id: string;
      readonly page: DocumentPage;
      readonly lineCount: number;
    }
  | {
      readonly kind: 'unavailable';
      readonly id: string;
      readonly lot: 2;
      readonly message: string;
    }
  | { readonly kind: 'disposed'; readonly id: string }
  | { readonly kind: 'error'; readonly id: string; readonly message: string };

/** Les deux sens du protocole, pour un import unique cote appelant. */
export interface OcrWorkerProtocol {
  readonly request: OcrWorkerRequest;
  readonly response: OcrWorkerResponse;
}

/** Partie commune a toutes les requetes : un `kind` connu et un `id`. */
export interface OcrWorkerEnvelope {
  readonly kind: OcrWorkerRequest['kind'];
  readonly id: string;
}

function isRequestKind(value: unknown): value is OcrWorkerRequest['kind'] {
  return (
    value === 'probe' ||
    value === 'initialize' ||
    value === 'load-model' ||
    value === 'recognize' ||
    value === 'recognize-rgba' ||
    value === 'dispose'
  );
}

/** Valide l'enveloppe d'un message entrant. */
export function isOcrWorkerEnvelope(value: unknown): value is OcrWorkerEnvelope {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record: Record<string, unknown> = value as Record<string, unknown>;
  return isRequestKind(record['kind']) && typeof record['id'] === 'string';
}

interface LoadedOcrState {
  readonly ort: typeof Ort;
  readonly detSession: Ort.InferenceSession;
  readonly recSession: Ort.InferenceSession;
  readonly detInputName: string;
  readonly recInputName: string;
  readonly charset: readonly string[];
  readonly recHeight: number;
  readonly timeStride: number;
  readonly backend: 'webgpu' | 'wasm';
}

let state: LoadedOcrState | null = null;

function postResponse(response: OcrWorkerResponse): void {
  self.postMessage(response);
}

async function disposeState(): Promise<void> {
  if (state === null) return;
  const current = state;
  state = null;
  await Promise.allSettled([current.detSession.release(), current.recSession.release()]);
}

async function createSessionWithFallback(
  ort: typeof Ort,
  bytes: Uint8Array,
  preferred: 'wasm' | 'webgpu',
): Promise<{ readonly session: Ort.InferenceSession; readonly backend: 'webgpu' | 'wasm' }> {
  const hasWebGpu = preferred === 'webgpu' && typeof navigator !== 'undefined' && 'gpu' in navigator;
  if (hasWebGpu) {
    try {
      const session = await ort.InferenceSession.create(bytes, {
        executionProviders: ['webgpu', 'wasm'],
        graphOptimizationLevel: 'all',
      });
      return { session, backend: 'webgpu' };
    } catch {
      // Repli silencieux vers WASM CPU si le pilote GPU ou un operateur echoue.
    }
  }
  const session = await ort.InferenceSession.create(bytes, {
    executionProviders: ['wasm'],
    graphOptimizationLevel: 'all',
  });
  return { session, backend: 'wasm' };
}

async function handleLoadModel(
  req: Extract<OcrWorkerRequest, { readonly kind: 'load-model' }>,
): Promise<void> {
  await disposeState();

  const ort = await import('onnxruntime-web/webgpu');
  ort.env.wasm.wasmBinary = req.wasmBuffer;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;

  const detBytes = new Uint8Array(req.detBuffer);
  const recBytes = new Uint8Array(req.recBuffer);

  const det = await createSessionWithFallback(ort, detBytes, req.preferredBackend);
  const rec = await createSessionWithFallback(ort, recBytes, det.backend);

  const detInputName = det.session.inputNames[0] ?? 'x';
  const recInputName = rec.session.inputNames[0] ?? 'x';

  state = {
    ort,
    detSession: det.session,
    recSession: rec.session,
    detInputName,
    recInputName,
    charset: req.charset,
    recHeight: req.recHeight,
    timeStride: req.timeStride,
    backend: rec.backend,
  };

  postResponse({
    kind: 'loaded',
    id: req.id,
    backend: rec.backend,
    charsetSize: req.charset.length,
  });
}

async function handleRecognizeRgba(
  req: Extract<OcrWorkerRequest, { readonly kind: 'recognize-rgba' }>,
): Promise<void> {
  if (state === null) {
    postResponse({
      kind: 'error',
      id: req.id,
      message: 'Modèle OCR non chargé. Liez un dossier local dans le panneau Document / OCR.',
    });
    return;
  }

  const { ort, detSession, recSession, detInputName, recInputName, charset, recHeight, timeStride } =
    state;
  const rgba = new Uint8ClampedArray(req.rgba);

  // 1. Detection des lignes (DBNet)
  const detDims = computeDetectorDimensions(req.width, req.height, 1280);
  const detTensorData = rgbaToBgrNormalizedTensor(
    rgba,
    req.width,
    req.height,
    detDims.width,
    detDims.height,
  );
  const detTensor = new ort.Tensor('float32', detTensorData, [1, 3, detDims.height, detDims.width]);
  const detOutputs = await detSession.run({ [detInputName]: detTensor });
  const detOutName = detSession.outputNames[0];
  const detOut = detOutName !== undefined ? detOutputs[detOutName] : undefined;
  if (detOut === undefined) {
    throw new Error('Sortie du détecteur OCR absente.');
  }

  const outDims = detOut.dims;
  const mapH = outDims[outDims.length - 2] ?? detDims.height;
  const mapW = outDims[outDims.length - 1] ?? detDims.width;
  const probMap =
    detOut.data instanceof Float32Array
      ? detOut.data
      : Float32Array.from(detOut.data as ArrayLike<number>);

  const boxes = extractTextBoxes(probMap, mapW, mapH, req.width, req.height, {
    pageIndex: req.pageIndex,
  });

  // 2. Reconnaissance ligne par ligne (CTC)
  const recognized: RecognizedTextLine[] = [];
  const stride = Math.max(4, timeStride);

  for (const box of boxes) {
    const cropW = Math.max(1, box.x1 - box.x0);
    const cropH = Math.max(1, box.y1 - box.y0);
    const targetW = Math.max(4, Math.min(2048, Math.round((cropW * recHeight) / cropH)));
    const padW = Math.ceil(targetW / stride) * stride;

    const lineData = rgbaToBgrNormalizedTensor(rgba, req.width, req.height, targetW, recHeight, {
      crop: { x0: box.x0, y0: box.y0, x1: box.x1, y1: box.y1 },
      paddedWidth: padW,
    });
    const recTensor = new ort.Tensor('float32', lineData, [1, 3, recHeight, padW]);
    const recOutputs = await recSession.run({ [recInputName]: recTensor });
    const recOutName = recSession.outputNames[0];
    const recOut = recOutName !== undefined ? recOutputs[recOutName] : undefined;
    if (recOut === undefined) continue;

    const rDims = recOut.dims;
    const timeSteps = rDims[1] ?? 0;
    const numClasses = rDims[2] ?? 0;
    const probs =
      recOut.data instanceof Float32Array
        ? recOut.data
        : Float32Array.from(recOut.data as ArrayLike<number>);

    const validSteps = Math.min(timeSteps, Math.ceil((targetW / padW) * timeSteps));
    const decoded = decodeCtcGreedy(probs, timeSteps, numClasses, charset, {
      spaceBias: 2.0,
      validSteps,
    });

    if (decoded.text !== '' && decoded.confidence >= 0.45) {
      recognized.push({
        text: decoded.text,
        confidence: decoded.confidence,
        box: box.normalized,
      });
    }
  }

  const doc = linesToStructuredDocument([
    {
      page: req.pageIndex,
      width: req.width,
      height: req.height,
      lines: recognized,
    },
  ]);
  const page = doc.pages[0] ?? {
    page: req.pageIndex,
    widthPx: req.width,
    heightPx: req.height,
    blocks: [],
  };

  postResponse({
    kind: 'page-result',
    id: req.id,
    page,
    lineCount: recognized.length,
  });
}

self.addEventListener('message', (event: MessageEvent<unknown>): void => {
  const request: unknown = event.data;
  if (!isOcrWorkerEnvelope(request)) {
    postResponse({ kind: 'error', id: '', message: 'Requête worker OCR mal formée.' });
    return;
  }

  const typed = request as OcrWorkerRequest;
  const run = async (): Promise<void> => {
    switch (typed.kind) {
      case 'load-model':
        await handleLoadModel(typed);
        break;
      case 'recognize-rgba':
        await handleRecognizeRgba(typed);
        break;
      case 'dispose':
        await disposeState();
        postResponse({ kind: 'disposed', id: typed.id });
        break;
      case 'probe':
      case 'initialize':
      case 'recognize':
        postResponse({
          kind: 'unavailable',
          id: typed.id,
          lot: 2,
          message: 'Utilisez load-model et recognize-rgba pour le pipeline Tiny OCR local.',
        });
        break;
    }
  };

  void run().catch((err: unknown) => {
    const message = err instanceof Error ? err.message : String(err);
    postResponse({ kind: 'error', id: typed.id, message });
  });
});
