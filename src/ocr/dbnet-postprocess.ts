/**
 * Pre/post-traitement pur TypeScript pour les modeles OCR DBNet + CTC
 * (SumoOCR tiny / PP-OCRv6 tiny et PP-OCRv5 mobile).
 *
 * Zero dependance externe (pas d'OpenCV, pas de Canvas requis cote worker) :
 * tout fonctionne sur des buffers `Uint8ClampedArray` RGBA et `Float32Array`,
 * directement testable sous Node/Vitest.
 */

import type { BoundingBox, DocumentPage, StructuredDocument, TextBlock } from '../core/types.ts';

/** Boite de ligne detectee par DBNet, en pixels d'origine et normalisee [0, 1]. */
export interface DetectedTextBox {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly score: number;
  readonly normalized: BoundingBox;
}

/** Ligne reconnue par CTC, associee a sa geometrie sur la page. */
export interface RecognizedTextLine {
  readonly text: string;
  readonly confidence: number;
  readonly box: BoundingBox;
}

/** Options de post-traitement DBNet. */
export interface DbNetOptions {
  /** Seuil binaire sur la carte de probabilites (defaut 0.3). */
  readonly binThreshold?: number;
  /** Score moyen minimal d'une composante retenue (defaut 0.5). */
  readonly boxThreshold?: number;
  /** Facteur d'expansion DBNet (`area * unclipRatio / perimeter`, defaut 1.6). */
  readonly unclipRatio?: number;
  /** Taille minimale en pixels sur l'image d'origine (defaut 4). */
  readonly minBoxSize?: number;
  /** Index de page (0-based) pour le `BoundingBox`. */
  readonly pageIndex?: number;
}

/**
 * Calcule les dimensions d'entree du detecteur : cote long borne a `maxSide`
 * et largeur/hauteur arrondies au multiple superieur de 32.
 */
export function computeDetectorDimensions(
  srcWidth: number,
  srcHeight: number,
  maxSide = 1280,
): { readonly width: number; readonly height: number } {
  const longest = Math.max(srcWidth, srcHeight, 1);
  const scale = longest > maxSide ? maxSide / longest : 1;
  const scaledW = Math.max(32, Math.round(srcWidth * scale));
  const scaledH = Math.max(32, Math.round(srcHeight * scale));
  return {
    width: Math.ceil(scaledW / 32) * 32,
    height: Math.ceil(scaledH / 32) * 32,
  };
}

/**
 * Redimensionne un buffer RGBA (ou un sous-rectangle `[sx0, sy0, sx1, sy1)`)
 * en tenseur NCHW Float32 au format BGR normalise `(x / 255 - 0.5) / 0.5`.
 *
 * Si `paddedWidth > dstWidth`, la marge droite est remplie de `0.0` (gris
 * neutre apres normalisation), exactement comme attendu par SumoOCR / PP-OCR.
 */
export function rgbaToBgrNormalizedTensor(
  rgba: Uint8ClampedArray,
  srcWidth: number,
  srcHeight: number,
  dstWidth: number,
  dstHeight: number,
  options?: {
    readonly crop?: { readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number };
    readonly paddedWidth?: number;
  },
): Float32Array {
  const cropX0 = options?.crop?.x0 ?? 0;
  const cropY0 = options?.crop?.y0 ?? 0;
  const cropW = Math.max(1, (options?.crop?.x1 ?? srcWidth) - cropX0);
  const cropH = Math.max(1, (options?.crop?.y1 ?? srcHeight) - cropY0);
  const padW = Math.max(dstWidth, options?.paddedWidth ?? dstWidth);

  const plane = dstHeight * padW;
  const tensor = new Float32Array(3 * plane);
  const scaleX = cropW / dstWidth;
  const scaleY = cropH / dstHeight;

  for (let y = 0; y < dstHeight; y += 1) {
    const fy = cropY0 + (y + 0.5) * scaleY - 0.5;
    const y0 = Math.max(0, Math.min(srcHeight - 1, Math.floor(fy)));
    const y1 = Math.max(0, Math.min(srcHeight - 1, y0 + 1));
    const wy = Math.max(0, Math.min(1, fy - y0));
    const wy0 = 1 - wy;

    const rowOut = y * padW;
    for (let x = 0; x < dstWidth; x += 1) {
      const fx = cropX0 + (x + 0.5) * scaleX - 0.5;
      const x0 = Math.max(0, Math.min(srcWidth - 1, Math.floor(fx)));
      const x1 = Math.max(0, Math.min(srcWidth - 1, x0 + 1));
      const wx = Math.max(0, Math.min(1, fx - x0));
      const wx0 = 1 - wx;

      const idx00 = (y0 * srcWidth + x0) * 4;
      const idx10 = (y0 * srcWidth + x1) * 4;
      const idx01 = (y1 * srcWidth + x0) * 4;
      const idx11 = (y1 * srcWidth + x1) * 4;

      const w00 = wx0 * wy0;
      const w10 = wx * wy0;
      const w01 = wx0 * wy;
      const w11 = wx * wy;

      const r =
        (rgba[idx00] ?? 255) * w00 +
        (rgba[idx10] ?? 255) * w10 +
        (rgba[idx01] ?? 255) * w01 +
        (rgba[idx11] ?? 255) * w11;
      const g =
        (rgba[idx00 + 1] ?? 255) * w00 +
        (rgba[idx10 + 1] ?? 255) * w10 +
        (rgba[idx01 + 1] ?? 255) * w01 +
        (rgba[idx11 + 1] ?? 255) * w11;
      const b =
        (rgba[idx00 + 2] ?? 255) * w00 +
        (rgba[idx10 + 2] ?? 255) * w10 +
        (rgba[idx01 + 2] ?? 255) * w01 +
        (rgba[idx11 + 2] ?? 255) * w11;

      const out = rowOut + x;
      // Ordre BGR, normalisation (v / 255 - 0.5) / 0.5 = v * (2 / 255) - 1
      tensor[out] = b * (2 / 255) - 1;
      tensor[plane + out] = g * (2 / 255) - 1;
      tensor[2 * plane + out] = r * (2 / 255) - 1;
    }
  }

  return tensor;
}

/**
 * Extrait les boites de lignes de texte depuis la carte de probabilites DBNet
 * (`Float32Array` de taille `mapW * mapH`), avec expansion unclip et tri en
 * ordre de lecture naturel (haut -> bas, gauche -> droite par ligne).
 */
export function extractTextBoxes(
  probMap: Float32Array,
  mapW: number,
  mapH: number,
  origW: number,
  origH: number,
  options?: DbNetOptions,
): DetectedTextBox[] {
  const binThreshold = options?.binThreshold ?? 0.3;
  const boxThreshold = options?.boxThreshold ?? 0.5;
  const unclipRatio = options?.unclipRatio ?? 1.6;
  const minBoxSize = options?.minBoxSize ?? 4;
  const pageIndex = options?.pageIndex ?? 0;

  const total = mapW * mapH;
  if (total === 0 || probMap.length < total) return [];

  const visited = new Uint8Array(total);
  const queue = new Int32Array(total);
  const rawBoxes: DetectedTextBox[] = [];

  const scaleX = origW / mapW;
  const scaleY = origH / mapH;

  for (let start = 0; start < total; start += 1) {
    if (visited[start] === 1 || (probMap[start] ?? 0) < binThreshold) continue;

    let head = 0;
    let tail = 0;
    queue[tail] = start;
    tail += 1;
    visited[start] = 1;

    let minX = start % mapW;
    let maxX = minX;
    let minY = Math.floor(start / mapW);
    let maxY = minY;
    let sumProb = 0;
    let count = 0;

    while (head < tail) {
      const idx = queue[head] ?? 0;
      head += 1;
      const x = idx % mapW;
      const y = (idx - x) / mapW;

      sumProb += probMap[idx] ?? 0;
      count += 1;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;

      // 4-connexite
      if (x > 0) {
        const left = idx - 1;
        if (visited[left] === 0 && (probMap[left] ?? 0) >= binThreshold) {
          visited[left] = 1;
          queue[tail] = left;
          tail += 1;
        }
      }
      if (x + 1 < mapW) {
        const right = idx + 1;
        if (visited[right] === 0 && (probMap[right] ?? 0) >= binThreshold) {
          visited[right] = 1;
          queue[tail] = right;
          tail += 1;
        }
      }
      if (y > 0) {
        const up = idx - mapW;
        if (visited[up] === 0 && (probMap[up] ?? 0) >= binThreshold) {
          visited[up] = 1;
          queue[tail] = up;
          tail += 1;
        }
      }
      if (y + 1 < mapH) {
        const down = idx + mapW;
        if (visited[down] === 0 && (probMap[down] ?? 0) >= binThreshold) {
          visited[down] = 1;
          queue[tail] = down;
          tail += 1;
        }
      }
    }

    if (count < 4) continue;
    const meanScore = sumProb / count;
    if (meanScore < boxThreshold) continue;

    // Expansion DBNet (unclip) sur la boite englobante de la composante
    const bw = maxX - minX + 1;
    const bh = maxY - minY + 1;
    const area = bw * bh;
    const perimeter = 2 * (bw + bh);
    const pad = perimeter > 0 ? (area * unclipRatio) / perimeter : 0;

    // DBNet etire un peu plus la hauteur que la largeur sur les lignes fines
    const x0 = Math.max(0, Math.floor((minX - pad) * scaleX));
    const y0 = Math.max(0, Math.floor((minY - pad) * scaleY));
    const x1 = Math.min(origW, Math.ceil((maxX + 1 + pad) * scaleX));
    const y1 = Math.min(origH, Math.ceil((maxY + 1 + pad) * scaleY));

    const w = x1 - x0;
    const h = y1 - y0;
    if (w < minBoxSize || h < minBoxSize) continue;

    rawBoxes.push({
      x0,
      y0,
      x1,
      y1,
      score: meanScore,
      normalized: {
        page: pageIndex,
        x: x0 / origW,
        y: y0 / origH,
        w: w / origW,
        h: h / origH,
      },
    });
  }

  return sortBoxesInReadingOrder(rawBoxes);
}

/**
 * Trie les boites en ordre de lecture naturel : regroupement par bande
 * verticale (tolerance basee sur la demi-hauteur de ligne), puis gauche->droite.
 */
export function sortBoxesInReadingOrder(boxes: readonly DetectedTextBox[]): DetectedTextBox[] {
  if (boxes.length <= 1) return [...boxes];

  const byTop = [...boxes].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  const rows: DetectedTextBox[][] = [];

  for (const box of byTop) {
    const centerY = (box.y0 + box.y1) / 2;
    const height = box.y1 - box.y0;
    const targetRow = rows.find((row) => {
      const ref = row[0];
      if (ref === undefined) return false;
      const refCenter = (ref.y0 + ref.y1) / 2;
      const refHeight = ref.y1 - ref.y0;
      const tol = Math.max(height, refHeight) * 0.5;
      return Math.abs(centerY - refCenter) <= tol;
    });
    if (targetRow !== undefined) {
      targetRow.push(box);
    } else {
      rows.push([box]);
    }
  }

  rows.sort((a, b) => (a[0]?.y0 ?? 0) - (b[0]?.y0 ?? 0));
  const ordered: DetectedTextBox[] = [];
  for (const row of rows) {
    row.sort((a, b) => a.x0 - b.x0);
    ordered.push(...row);
  }
  return ordered;
}

/**
 * Parse un fichier de classes OCR :
 *  - JSON (`rec.classes.json` de SumoOCR tiny : tableau ou index 0 = blank CTC)
 *  - Texte (`dict.txt` de PaddleOCR : 1 caractere par ligne -> index 0 = blank,
 *    indices 1..N = lignes, index N+1 = espace si absent)
 */
export function parseOcrCharset(rawText: string, filename: string): string[] {
  const lower = filename.toLowerCase();
  if (lower.endsWith('.json')) {
    const parsed: unknown = JSON.parse(rawText);
    if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === 'string')) {
      throw new Error('Fichier de classes JSON invalide : tableau de chaînes attendu.');
    }
    return parsed;
  }

  const lines = rawText.replace(/\r\n?/g, '\n').split('\n');
  // Supprime uniquement la ligne vide finale issue du saut de ligne terminal
  if (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  const charset = ['', ...lines];
  if (!charset.includes(' ')) {
    charset.push(' ');
  }
  return charset;
}

export interface CtcDecodeOptions {
  /** Multiplicateur de probabilite sur l'espace avant argmax (defaut 2.0, SumoOCR). */
  readonly spaceBias?: number;
  /** Nombre de pas de temps valides (ignore le padding droit). */
  readonly validSteps?: number;
}

/**
 * Decodage CTC glouton (greedy) avec `spaceBias` (SumoOCR tiny) et gestion
 * transparente des probabilites softmax ou logits bruts.
 */
export function decodeCtcGreedy(
  output: Float32Array,
  timeSteps: number,
  numClasses: number,
  charset: readonly string[],
  options?: CtcDecodeOptions,
): { readonly text: string; readonly confidence: number } {
  if (timeSteps <= 0 || numClasses <= 0 || output.length < timeSteps * numClasses) {
    return { text: '', confidence: 0 };
  }

  const limit = Math.min(timeSteps, options?.validSteps ?? timeSteps);
  const spaceBias = options?.spaceBias ?? 2.0;
  let spaceIdx = -1;
  for (let i = charset.length - 1; i >= 1; i -= 1) {
    if (charset[i] === ' ') {
      spaceIdx = i;
      break;
    }
  }

  // Detecte si la sortie est deja passee par softmax ou si ce sont des logits
  let firstSum = 0;
  let hasNegative = false;
  for (let c = 0; c < numClasses; c += 1) {
    const v = output[c] ?? 0;
    if (v < -0.01) hasNegative = true;
    firstSum += v;
  }
  const needsSoftmax = hasNegative || firstSum < 0.9 || firstSum > 1.1;

  const chars: string[] = [];
  let confSum = 0;
  let confCount = 0;
  let prevIdx = -1;

  for (let t = 0; t < limit; t += 1) {
    const base = t * numClasses;
    let bestIdx = 0;
    let bestVal = -Infinity;

    if (needsSoftmax) {
      let maxLogit = -Infinity;
      for (let c = 0; c < numClasses; c += 1) {
        const v = output[base + c] ?? -Infinity;
        if (v > maxLogit) maxLogit = v;
      }
      let denom = 0;
      for (let c = 0; c < numClasses; c += 1) {
        denom += Math.exp((output[base + c] ?? 0) - maxLogit);
      }
      const inv = denom > 0 ? 1 / denom : 0;
      for (let c = 0; c < numClasses; c += 1) {
        const prob = Math.exp((output[base + c] ?? 0) - maxLogit) * inv;
        if (prob > bestVal) {
          bestVal = prob;
          bestIdx = c;
        }
      }
      if (spaceBias !== 1.0 && spaceIdx > 0 && spaceIdx < numClasses) {
        const spProb = Math.exp((output[base + spaceIdx] ?? 0) - maxLogit) * inv;
        if (spProb * spaceBias > bestVal) {
          bestIdx = spaceIdx;
          bestVal = spProb;
        }
      }
    } else {
      for (let c = 0; c < numClasses; c += 1) {
        const prob = output[base + c] ?? 0;
        if (prob > bestVal) {
          bestVal = prob;
          bestIdx = c;
        }
      }
      if (spaceBias !== 1.0 && spaceIdx > 0 && spaceIdx < numClasses) {
        const spProb = output[base + spaceIdx] ?? 0;
        if (spProb * spaceBias > bestVal) {
          bestIdx = spaceIdx;
          bestVal = spProb;
        }
      }
    }

    if (bestIdx !== prevIdx) {
      prevIdx = bestIdx;
      if (bestIdx !== 0) {
        const ch = charset[bestIdx];
        if (ch !== undefined) {
          chars.push(ch);
          confSum += bestVal;
          confCount += 1;
        }
      }
    }
  }

  return {
    text: chars.join('').trim(),
    confidence: confCount > 0 ? confSum / confCount : 0,
  };
}

/**
 * Assemble des pages de lignes reconnues en `StructuredDocument`, en groupant
 * les boites d'une meme ligne visuelle dans le meme `DocumentBlock` (pour que
 * `flattenDocument` separe les mots par espace et les lignes par `\n`).
 */
export function linesToStructuredDocument(
  pages: readonly {
    readonly page: number;
    readonly width: number;
    readonly height: number;
    readonly lines: readonly RecognizedTextLine[];
  }[],
  source?: 'ocr' | 'pdf-text',
): StructuredDocument {
  const docPages: DocumentPage[] = pages.map((p) => {
    const blocks: TextBlock[] = [];
    let currentRow: RecognizedTextLine[] = [];

    const flushRow = (): void => {
      const first = currentRow[0];
      if (first === undefined) return;
      let minX = first.box.x;
      let minY = first.box.y;
      let maxX = first.box.x + first.box.w;
      let maxY = first.box.y + first.box.h;
      for (const item of currentRow) {
        minX = Math.min(minX, item.box.x);
        minY = Math.min(minY, item.box.y);
        maxX = Math.max(maxX, item.box.x + item.box.w);
        maxY = Math.max(maxY, item.box.y + item.box.h);
      }
      blocks.push({
        id: `p${String(p.page)}-b${String(blocks.length)}`,
        box: { page: p.page, x: minX, y: minY, w: maxX - minX, h: maxY - minY },
        spans: currentRow.map((item) => ({
          text: item.text,
          box: item.box,
          confidence: item.confidence,
        })),
      });
      currentRow = [];
    };

    for (const line of p.lines) {
      if (line.text === '') continue;
      const prev = currentRow[0];
      if (prev !== undefined) {
        const prevCenter = prev.box.y + prev.box.h / 2;
        const curCenter = line.box.y + line.box.h / 2;
        const tol = Math.max(prev.box.h, line.box.h) * 0.5;
        if (Math.abs(curCenter - prevCenter) > tol) {
          flushRow();
        }
      }
      currentRow.push(line);
    }
    flushRow();

    return {
      page: p.page,
      widthPx: p.width,
      heightPx: p.height,
      blocks,
    };
  });

  return source !== undefined ? { pages: docPages, source } : { pages: docPages };
}
