/**
 * Web Worker dedie a l'inference NER locale (WebGPU avec repli WASM).
 *
 * Contraintes absolues :
 *  - ZERO `fetch()` : le binaire WASM, le graphe `.onnx`, son eventuel sidecar
 *    `.onnx_data`, `config.json` et `tokenizer.json` arrivent en `ArrayBuffer`
 *    transferes depuis le dossier local (ou le cache OPFS). `connect-src 'none'`
 *    reste donc 100 % intact.
 *  - `onnxruntime-web/webgpu` est charge paresseusement (`import()`), donc le
 *    bundle principal ne paie pas son cout tant que l'utilisateur n'active pas
 *    le NER.
 */

import type * as Ort from 'onnxruntime-web/webgpu';
import type { Locale } from '../core/types.ts';
import type { Suggestion } from '../core/detectors.ts';
import { parseTokenizerJson, type HfTokenizer } from '../ner/tokenizer.ts';
import {
  decodeBioLogits,
  nerEntitiesToSuggestions,
  parseId2Label,
  type NerDecodedEntity,
} from '../ner/bio-decoder.ts';

export type NerBackend = 'webgpu' | 'wasm';

export type NerWorkerRequest =
  | {
      readonly type: 'init';
      readonly requestId: number;
      readonly configText: string;
      readonly tokenizerText: string;
      readonly onnxBuffer: ArrayBuffer;
      readonly externalDataName: string | null;
      readonly externalDataBuffer: ArrayBuffer | null;
      readonly wasmBuffer: ArrayBuffer;
      readonly preferWebGpu: boolean;
    }
  | {
      readonly type: 'infer';
      readonly requestId: number;
      readonly text: string;
      readonly locale: Locale;
      readonly minConfidence: number;
    }
  | {
      readonly type: 'dispose';
      readonly requestId: number;
    };

export type NerWorkerResponse =
  | {
      readonly type: 'ready';
      readonly requestId: number;
      readonly backend: NerBackend;
      readonly labelCount: number;
      readonly tokenizerKind: string;
    }
  | {
      readonly type: 'result';
      readonly requestId: number;
      readonly suggestions: readonly Suggestion[];
      readonly durationMs: number;
    }
  | {
      readonly type: 'disposed';
      readonly requestId: number;
    }
  | {
      readonly type: 'error';
      readonly requestId: number;
      readonly message: string;
    };

let ortMod: typeof Ort | null = null;
let session: Ort.InferenceSession | null = null;
let tokenizer: HfTokenizer | null = null;
let id2label: ReadonlyMap<number, string> = new Map();
let maxSeqLength = 512;

interface WorkerScopeLike {
  postMessage(message: NerWorkerResponse): void;
  addEventListener(type: 'message', listener: (ev: MessageEvent<NerWorkerRequest>) => void): void;
}

const scope = globalThis as unknown as WorkerScopeLike;

function reply(msg: NerWorkerResponse): void {
  scope.postMessage(msg);
}

function asErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function handleInit(req: Extract<NerWorkerRequest, { type: 'init' }>): Promise<void> {
  if (session !== null) {
    await session.release();
    session = null;
  }

  const parsedConfig: unknown = JSON.parse(req.configText);
  const configObj =
    typeof parsedConfig === 'object' && parsedConfig !== null
      ? (parsedConfig as Record<string, unknown>)
      : {};

  id2label = parseId2Label(configObj);
  if (id2label.size === 0) {
    throw new Error('config.json ne contient aucune table "id2label" exploitable pour le NER.');
  }

  const maxPos = configObj['max_position_embeddings'];
  if (typeof maxPos === 'number' && Number.isFinite(maxPos) && maxPos >= 64) {
    // Plafond prudent pour la RAM/VRAM navigateur tout en couvrant les textes longs par fenetres.
    maxSeqLength = Math.min(1024, Math.max(256, maxPos));
  } else {
    maxSeqLength = 512;
  }

  tokenizer = parseTokenizerJson(req.tokenizerText, configObj);

  ortMod ??= await import('onnxruntime-web/webgpu');
  const ort = ortMod;

  // Execution 100 % hors reseau : binaire WASM injecte directement, pas de proxy worker,
  // 1 thread (ne requiert pas SharedArrayBuffer / COOP-COEP).
  ort.env.wasm.wasmBinary = req.wasmBuffer;
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;

  const modelBytes = new Uint8Array(req.onnxBuffer);
  const externalData =
    req.externalDataName !== null && req.externalDataBuffer !== null
      ? [{ path: req.externalDataName, data: new Uint8Array(req.externalDataBuffer) }]
      : undefined;

  const providersToTry: readonly NerBackend[] = req.preferWebGpu
    ? ['webgpu', 'wasm']
    : ['wasm'];

  let activeBackend: NerBackend = 'wasm';
  let lastError: unknown = null;

  for (const provider of providersToTry) {
    try {
      const options: Ort.InferenceSession.SessionOptions = {
        executionProviders: [provider],
        graphOptimizationLevel: 'all',
        ...(externalData === undefined ? {} : { externalData }),
      };
      session = await ort.InferenceSession.create(modelBytes, options);
      activeBackend = provider;
      break;
    } catch (err: unknown) {
      lastError = err;
      session = null;
    }
  }

  if (session === null) {
    throw lastError instanceof Error
      ? lastError
      : new Error('Impossible d’initialiser la session ONNX Runtime (WebGPU / WASM).');
  }

  reply({
    type: 'ready',
    requestId: req.requestId,
    backend: activeBackend,
    labelCount: id2label.size,
    tokenizerKind: tokenizer.kind,
  });
}

async function handleInfer(req: Extract<NerWorkerRequest, { type: 'infer' }>): Promise<void> {
  if (session === null || tokenizer === null || ortMod === null) {
    throw new Error('Aucun modèle NER chargé.');
  }

  const started = performance.now();
  const chunks = tokenizer.encode(req.text, { maxLength: maxSeqLength, stride: 64 });
  const allEntities: NerDecodedEntity[] = [];

  const inputNames = session.inputNames;
  const needsTokenTypeIds = inputNames.includes('token_type_ids');

  for (const chunk of chunks) {
    const seqLen = chunk.inputIds.length;
    const feeds: Record<string, Ort.Tensor> = {
      input_ids: new ortMod.Tensor('int64', chunk.inputIds, [1, seqLen]),
      attention_mask: new ortMod.Tensor('int64', chunk.attentionMask, [1, seqLen]),
    };
    if (needsTokenTypeIds) {
      feeds['token_type_ids'] = new ortMod.Tensor(
        'int64',
        new BigInt64Array(seqLen),
        [1, seqLen],
      );
    }

    const outputs = await session.run(feeds);
    const outName = session.outputNames[0];
    const outTensor = outName === undefined ? undefined : outputs[outName];
    if (outTensor === undefined) {
      throw new Error('Sortie ONNX absente.');
    }

    const dims = outTensor.dims;
    const numLabels = dims[dims.length - 1] ?? id2label.size;
    const rawData = outTensor.data;
    const logits =
      rawData instanceof Float32Array
        ? rawData
        : Float32Array.from(rawData as Iterable<number>);

    const decoded = decodeBioLogits({
      logits,
      seqLen,
      numLabels,
      offsets: chunk.offsets,
      id2label,
      minConfidence: req.minConfidence,
      skipContentTokens: chunk.overlapPrefix,
    });
    allEntities.push(...decoded);
  }

  const suggestions = nerEntitiesToSuggestions(req.text, allEntities, req.locale);
  reply({
    type: 'result',
    requestId: req.requestId,
    suggestions,
    durationMs: Math.round(performance.now() - started),
  });
}

async function handleDispose(req: Extract<NerWorkerRequest, { type: 'dispose' }>): Promise<void> {
  if (session !== null) {
    await session.release();
    session = null;
  }
  tokenizer = null;
  id2label = new Map();
  reply({ type: 'disposed', requestId: req.requestId });
}

if (typeof scope.addEventListener === 'function') {
  scope.addEventListener('message', (event: MessageEvent<NerWorkerRequest>) => {
    const req = event.data;
    void (async () => {
      try {
        if (req.type === 'init') {
          await handleInit(req);
        } else if (req.type === 'infer') {
          await handleInfer(req);
        } else {
          await handleDispose(req);
        }
      } catch (err: unknown) {
        reply({
          type: 'error',
          requestId: req.requestId,
          message: asErrorMessage(err),
        });
      }
    })();
  });
}
