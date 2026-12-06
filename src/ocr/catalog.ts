/**
 * Catalogue des profils OCR locaux (100 % hors reseau, Apache 2.0).
 *
 * Comme pour le NER, Occulter n'emet jamais de requete reseau (`connect-src 'none'`).
 * Les fichiers ONNX + dictionnaire + runtime WASM sont fournis par l'utilisateur
 * depuis un dossier local (ou mis en cache dans l'OPFS du navigateur).
 *
 * Aucune URL `http://` ou `https://` n'est ecrite dans ce module (invariant
 * `verify-dist` : 0 URL externe dans `dist/`).
 */

import { NER_WASM_FILENAME } from '../ner/catalog.ts';
import type { Locale } from '../core/types.ts';

export type OcrProfileId = 'sumo-tiny' | 'ppocrv5-latin';

export interface OcrModelProfile {
  readonly id: OcrProfileId;
  readonly name: string;
  readonly repo: string;
  readonly license: string;
  readonly approxSizeMb: number;
  readonly recHeight: number;
  readonly timeStride: number;
  readonly preferredBackend: 'wasm' | 'webgpu';
  readonly recommended: boolean;
  readonly requiredFiles: readonly string[];
  readonly manualDownloadPaths: readonly string[];
  readonly summaryFr: string;
  readonly summaryEn: string;
}

/** Meme binaire WASM ONNX Runtime que le NER : partageable entre les deux modules. */
export const OCR_WASM_FILENAME = NER_WASM_FILENAME;

export const OCR_PROFILES: readonly OcrModelProfile[] = [
  {
    id: 'sumo-tiny',
    name: 'SumoOCR tiny (PP-OCRv6 tiny INT8 — 1,8 Mo)',
    repo: 'docsumo/sumoOCR-tiny',
    license: 'Apache 2.0',
    approxSizeMb: 2,
    recHeight: 40,
    timeStride: 4,
    preferredBackend: 'wasm',
    recommended: true,
    requiredFiles: ['det.onnx', 'rec.onnx', 'rec.classes.json', OCR_WASM_FILENAME],
    manualDownloadPaths: [
      'huggingface.co/docsumo/sumoOCR-tiny/resolve/main/sumoocr/models/det.onnx',
      'huggingface.co/docsumo/sumoOCR-tiny/resolve/main/sumoocr/models/rec.onnx',
      'huggingface.co/docsumo/sumoOCR-tiny/resolve/main/sumoocr/models/rec.classes.json',
      'huggingface.co/docsumo/sumoOCR-tiny/resolve/main/sumoocr/models/config.json',
    ],
    summaryFr:
      'Ultra-léger (~1,8 Mo), fine-tuné sur documents métier et européens (758 caractères latins FR/EN). Rapide sur CPU sans GPU requis.',
    summaryEn:
      'Ultra-light (~1.8 MB), fine-tuned on business & EU documents (758 Latin characters FR/EN). Fast on CPU with no GPU required.',
  },
  {
    id: 'ppocrv5-latin',
    name: 'PP-OCRv5 Mobile Latin (FP32 — 12,7 Mo)',
    repo: 'PaddlePaddle/PP-OCRv5_mobile_det_onnx + monkt/paddleocr-onnx',
    license: 'Apache 2.0',
    approxSizeMb: 13,
    recHeight: 48,
    timeStride: 8,
    preferredBackend: 'webgpu',
    recommended: false,
    requiredFiles: ['det.onnx', 'rec.onnx', 'dict.txt', OCR_WASM_FILENAME],
    manualDownloadPaths: [
      'huggingface.co/PaddlePaddle/PP-OCRv5_mobile_det_onnx/resolve/main/inference.onnx (renommer en det.onnx)',
      'huggingface.co/monkt/paddleocr-onnx/resolve/main/languages/latin/rec.onnx',
      'huggingface.co/monkt/paddleocr-onnx/resolve/main/languages/latin/dict.txt',
    ],
    summaryFr:
      'Haute précision FP32 (WebGPU ou WASM), 32 langues latines, recommandé sur scans dégradés ou polices difficiles.',
    summaryEn:
      'High-precision FP32 (WebGPU or WASM), 32 Latin languages, recommended for degraded scans or challenging fonts.',
  },
];

export interface OcrFolderInspection {
  readonly ok: boolean;
  readonly profileId: OcrProfileId | null;
  readonly detFile: File | null;
  readonly recFile: File | null;
  readonly charsetFile: File | null;
  readonly configFile: File | null;
  readonly wasmFile: File | null;
  readonly missing: readonly string[];
  readonly totalBytes: number;
}

function baseName(file: File): string {
  const rawRel: unknown = file.webkitRelativePath;
  const rel = typeof rawRel === 'string' && rawRel !== '' ? rawRel : file.name;
  const parts = rel.split(/[\\/]/u);
  return (parts[parts.length - 1] ?? file.name).toLowerCase();
}

function isDetModelName(name: string): boolean {
  return (
    name === 'det.onnx' ||
    name === 'inference.onnx' ||
    (name.endsWith('.onnx') && name.includes('det'))
  );
}

function isRecModelName(name: string): boolean {
  return name === 'rec.onnx' || (name.endsWith('.onnx') && name.includes('rec'));
}

function isCharsetName(name: string): boolean {
  return (
    name === 'rec.classes.json' ||
    name === 'dict.txt' ||
    (name.endsWith('.txt') && name.includes('dict')) ||
    (name.endsWith('.json') && name.includes('classes'))
  );
}

/**
 * Inspecte un lot de fichiers locaux selectionnes par l'utilisateur.
 *
 * `hasCachedWasm` permet d'accepter un dossier sans `.wasm` si le binaire
 * `ort-wasm-simd-threaded.asyncify.wasm` est deja present en cache OPFS
 * (par exemple via le module NER).
 */
export function inspectOcrFolderFiles(
  files: readonly File[],
  options?: { readonly hasCachedWasm?: boolean },
): OcrFolderInspection {
  let detFile: File | null = null;
  let recFile: File | null = null;
  let charsetFile: File | null = null;
  let configFile: File | null = null;
  let wasmFile: File | null = null;

  for (const file of files) {
    const name = baseName(file);
    if (detFile === null && isDetModelName(name)) {
      detFile = file;
    } else if (recFile === null && isRecModelName(name)) {
      recFile = file;
    } else if (charsetFile === null && isCharsetName(name)) {
      charsetFile = file;
    } else if (configFile === null && name === 'config.json') {
      configFile = file;
    } else if (
      wasmFile === null &&
      (name === OCR_WASM_FILENAME || (name.endsWith('.wasm') && name.startsWith('ort-wasm')))
    ) {
      wasmFile = file;
    }
  }

  const missing: string[] = [];
  if (detFile === null) missing.push('det.onnx');
  if (recFile === null) missing.push('rec.onnx');
  if (charsetFile === null) missing.push('rec.classes.json / dict.txt');
  if (wasmFile === null && options?.hasCachedWasm !== true) {
    missing.push(OCR_WASM_FILENAME);
  }

  let profileId: OcrProfileId | null = null;
  if (charsetFile !== null) {
    profileId = baseName(charsetFile).endsWith('.json') ? 'sumo-tiny' : 'ppocrv5-latin';
  }

  const present = [detFile, recFile, charsetFile, configFile, wasmFile].filter(
    (f): f is File => f !== null,
  );
  const totalBytes = present.reduce((sum, f) => sum + f.size, 0);

  return {
    ok: missing.length === 0,
    profileId,
    detFile,
    recFile,
    charsetFile,
    configFile,
    wasmFile,
    missing,
    totalBytes,
  };
}

export function ocrProfileById(id: OcrProfileId): OcrModelProfile {
  const found = OCR_PROFILES.find((p) => p.id === id);
  if (found !== undefined) return found;
  const fallback = OCR_PROFILES[0];
  if (fallback === undefined) throw new Error('Catalogue OCR vide.');
  return fallback;
}

export function formatOcrProfileSummary(profile: OcrModelProfile, locale: Locale): string {
  return locale === 'en' ? profile.summaryEn : profile.summaryFr;
}
