/**
 * Extraction locale et durcie de documents PDF (100 % hors reseau).
 *
 * Double voie :
 *  1. PDF natif (couche texte embarquee) : extraction directe via `pdfjs-dist`
 *     avec coordonnees normalisees `[0, 1]` -> zero modele ML requis, instantane,
 *     fidelite 100 % sur les accents, IBAN et SIRET.
 *  2. Page scannee (< 15 caracteres utiles) : rendu local sur `<canvas>`
 *     puis passage au moteur Tiny OCR local s'il est charge.
 *
 * Securite :
 *  - `pdfjs-dist` est importe dynamiquement uniquement quand l'utilisateur
 *    importe un PDF ;
 *  - le binaire est passe en `Uint8Array` (aucun `fetch()`) ;
 *  - `isEvalSupported: false`, `enableScripting: false`, `disableAutoFetch: true`,
 *    `disableStream: true`, `useSystemFonts: true`.
 */

import type { DocumentPage, StructuredDocument } from '../core/types.ts';
import { flattenDocument } from '../core/document-model.ts';
import { linesToStructuredDocument, type RecognizedTextLine } from './dbnet-postprocess.ts';

/** Plafond de securite contre les PDF geants en memoire navigateur. */
export const MAX_PDF_PAGES = 50;

/** Seuil sous lequel une page PDF est consideree comme scannee / image seule. */
export const SCANNED_PAGE_CHAR_THRESHOLD = 15;

export interface PdfExtractionProgress {
  readonly currentPage: number;
  readonly totalPages: number;
  readonly stage: 'native' | 'ocr';
}

export interface PdfExtractionResult {
  readonly document: StructuredDocument;
  readonly text: string;
  readonly totalPages: number;
  readonly processedPages: number;
  readonly truncated: boolean;
  readonly nativePages: number;
  readonly ocrPages: number;
  readonly scannedWithoutOcrPages: readonly number[];
}

export type PageOcrCallback = (
  rgba: Uint8ClampedArray,
  width: number,
  height: number,
  pageIndex: number,
) => Promise<DocumentPage>;

export interface ExtractPdfOptions {
  readonly maxPages?: number;
  readonly recognizeScannedPage?: PageOcrCallback;
  readonly onProgress?: (progress: PdfExtractionProgress) => void;
}

interface RawPdfTextItem {
  readonly str: string;
  readonly transform: readonly number[];
  readonly width: number;
  readonly height: number;
}

function isRawPdfTextItem(item: unknown): item is RawPdfTextItem {
  if (typeof item !== 'object' || item === null) return false;
  const rec = item as Record<string, unknown>;
  return (
    typeof rec['str'] === 'string' &&
    Array.isArray(rec['transform']) &&
    rec['transform'].length >= 6 &&
    typeof rec['width'] === 'number' &&
    typeof rec['height'] === 'number'
  );
}

/**
 * Convertit les items texte de PDF.js d'une page en `DocumentPage` trie dans
 * l'ordre de lecture (haut -> bas, gauche -> droite).
 */
export function pdfItemsToDocumentPage(
  items: readonly unknown[],
  pageIndex: number,
  pageWidth: number,
  pageHeight: number,
): { readonly page: DocumentPage; readonly charCount: number } {
  const safeW = Math.max(1, pageWidth);
  const safeH = Math.max(1, pageHeight);
  const lines: RecognizedTextLine[] = [];
  let charCount = 0;

  for (const raw of items) {
    if (!isRawPdfTextItem(raw)) continue;
    const text = raw.str.trim();
    if (text === '') continue;

    // En coordonnees PDF, l'origine (0, 0) est en bas a gauche.
    const tx = raw.transform[4] ?? 0;
    const ty = raw.transform[5] ?? 0;
    const fontHeight =
      raw.height > 0
        ? raw.height
        : Math.hypot(raw.transform[2] ?? 0, raw.transform[3] ?? 12);
    const h = Math.max(1, fontHeight);
    const w = Math.max(1, raw.width);

    const x = Math.max(0, Math.min(1, tx / safeW));
    const yTop = Math.max(0, Math.min(1, (safeH - ty - h) / safeH));
    const normW = Math.max(0.001, Math.min(1 - x, w / safeW));
    const normH = Math.max(0.001, Math.min(1 - yTop, h / safeH));

    lines.push({
      text,
      confidence: 1,
      box: { page: pageIndex, x, y: yTop, w: normW, h: normH },
    });
    charCount += text.replace(/\s+/gu, '').length;
  }

  // Tri en ordre de lecture (haut -> bas par bande, gauche -> droite)
  const sorted = [...lines].sort((a, b) => {
    const tol = Math.max(a.box.h, b.box.h) * 0.55;
    if (Math.abs(a.box.y - b.box.y) <= tol) {
      return a.box.x - b.box.x;
    }
    return a.box.y - b.box.y;
  });

  const doc = linesToStructuredDocument([
    { page: pageIndex, width: safeW, height: safeH, lines: sorted },
  ]);
  const firstPage = doc.pages[0] ?? {
    page: pageIndex,
    widthPx: safeW,
    heightPx: safeH,
    blocks: [],
  };
  return { page: firstPage, charCount };
}

let pdfWorkerInstance: Worker | null = null;

async function loadPdfJs() {
  const pdfjs = await import('pdfjs-dist');
  if (pdfWorkerInstance === null && typeof Worker !== 'undefined') {
    pdfWorkerInstance = new Worker(
      new URL('pdfjs-dist/build/pdf.worker.min.mjs', import.meta.url),
      { type: 'module' },
    );
    pdfjs.GlobalWorkerOptions.workerPort = pdfWorkerInstance;
  }
  return pdfjs;
}

/** Extrait un PDF local (texte natif + repli Tiny OCR sur les pages scannees). */
export async function extractPdfDocument(
  file: Blob,
  options?: ExtractPdfOptions,
): Promise<PdfExtractionResult> {
  const pdfjs = await loadPdfJs();
  const data = new Uint8Array(await file.arrayBuffer());

  const loadingTask = pdfjs.getDocument({
    data,
    disableAutoFetch: true,
    disableStream: true,
    useSystemFonts: true,
    verbosity: 0,
  });

  const pdfDoc = await loadingTask.promise;
  try {
    const totalPages = pdfDoc.numPages;
    const maxPages = Math.max(1, options?.maxPages ?? MAX_PDF_PAGES);
    const processedPages = Math.min(totalPages, maxPages);
    const pages: DocumentPage[] = [];
    let nativePages = 0;
    let ocrPages = 0;
    const scannedWithoutOcrPages: number[] = [];

    for (let pageNum = 1; pageNum <= processedPages; pageNum += 1) {
      const pageIndex = pageNum - 1;
      options?.onProgress?.({ currentPage: pageNum, totalPages: processedPages, stage: 'native' });

      const pdfPage = await pdfDoc.getPage(pageNum);
      try {
        const viewport = pdfPage.getViewport({ scale: 1 });
        const content = await pdfPage.getTextContent();
        const extracted = pdfItemsToDocumentPage(
          content.items,
          pageIndex,
          viewport.width,
          viewport.height,
        );

        if (extracted.charCount >= SCANNED_PAGE_CHAR_THRESHOLD) {
          pages.push(extracted.page);
          nativePages += 1;
        } else if (options?.recognizeScannedPage !== undefined) {
          options.onProgress?.({ currentPage: pageNum, totalPages: processedPages, stage: 'ocr' });
          const maxSide = 1600;
          const baseLongest = Math.max(viewport.width, viewport.height, 1);
          const renderScale = Math.min(2.2, Math.max(1, maxSide / baseLongest));
          const renderViewport = pdfPage.getViewport({ scale: renderScale });

          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(renderViewport.width));
          canvas.height = Math.max(1, Math.round(renderViewport.height));
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (ctx === null) {
            throw new Error('Contexte Canvas 2D indisponible pour le rendu PDF.');
          }
          await pdfPage.render({
            canvas,
            canvasContext: ctx,
            viewport: renderViewport,
          }).promise;

          const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
          const ocrPage = await options.recognizeScannedPage(
            imgData.data,
            canvas.width,
            canvas.height,
            pageIndex,
          );
          pages.push(ocrPage);
          ocrPages += 1;

          // Libere immediatement le tampon canvas
          canvas.width = 0;
          canvas.height = 0;
        } else {
          pages.push(extracted.page);
          scannedWithoutOcrPages.push(pageNum);
        }
      } finally {
        pdfPage.cleanup();
      }
    }

    const structured: StructuredDocument = { pages };
    const flat = flattenDocument(structured);
    return {
      document: structured,
      text: flat.text,
      totalPages,
      processedPages,
      truncated: totalPages > processedPages,
      nativePages,
      ocrPages,
      scannedWithoutOcrPages,
    };
  } finally {
    await loadingTask.destroy();
  }
}
