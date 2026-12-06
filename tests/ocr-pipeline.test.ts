// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import axe from 'axe-core';
import {
  inspectOcrFolderFiles,
  OCR_WASM_FILENAME,
} from '../src/ocr/catalog.ts';
import {
  computeDetectorDimensions,
  decodeCtcGreedy,
  extractTextBoxes,
  linesToStructuredDocument,
  parseOcrCharset,
  rgbaToBgrNormalizedTensor,
} from '../src/ocr/dbnet-postprocess.ts';
import { pdfItemsToDocumentPage } from '../src/ocr/pdf-extractor.ts';
import { flattenDocument } from '../src/core/document-model.ts';
import {
  parseOptionalOcrConfig,
  type DocumentImportResult,
  type OcrEngine,
  type OcrEngineStatus,
} from '../src/ocr/ocr-engine.ts';
import { Persistence } from '../src/core/storage.ts';
import { AppController } from '../src/ui/app-controller.ts';
import { AppView } from '../src/ui/app-view.ts';
import { NetworkAudit } from '../src/ui/net-audit.ts';

const INDEX_HTML = readFileSync('index.html', 'utf8');

function loadDom(html: string): void {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  document.replaceChild(
    document.importNode(parsed.documentElement, true),
    document.documentElement,
  );
}

describe('ocr/catalog — inspection de dossier local', () => {
  it('reconnait un dossier SumoOCR tiny (1,8 Mo) et accepte un WASM deja en cache OPFS', () => {
    const files = [
      new File(['det'], 'det.onnx'),
      new File(['rec'], 'rec.onnx'),
      new File(['["","a"," "]'], 'rec.classes.json'),
      new File(['{"H":40}'], 'config.json'),
    ];

    const sansCache = inspectOcrFolderFiles(files);
    expect(sansCache.ok).toBe(false);
    expect(sansCache.missing).toContain(OCR_WASM_FILENAME);

    const avecCache = inspectOcrFolderFiles(files, { hasCachedWasm: true });
    expect(avecCache.ok).toBe(true);
    expect(avecCache.profileId).toBe('sumo-tiny');
    expect(avecCache.missing).toStrictEqual([]);
  });

  it('reconnait un dossier PP-OCRv5 Mobile Latin (inference.onnx + rec.onnx + dict.txt + wasm)', () => {
    const files = [
      new File(['det'], 'inference.onnx'),
      new File(['rec'], 'rec.onnx'),
      new File(['a\nb\n'], 'dict.txt'),
      new File(['wasm'], OCR_WASM_FILENAME),
    ];

    const inspected = inspectOcrFolderFiles(files);
    expect(inspected.ok).toBe(true);
    expect(inspected.profileId).toBe('ppocrv5-latin');
    expect(inspected.detFile?.name).toBe('inference.onnx');
  });

  it('parse config.json personnalise (DSI) pour le nom, les dimensions et le backend', () => {
    const parsed = parseOptionalOcrConfig(
      JSON.stringify({
        name: '  OCR Interne Factures\u0007  ',
        H: 48,
        time_stride: 8,
        preferred_backend: 'webgpu',
      }),
    );
    expect(parsed).toStrictEqual({
      recHeight: 48,
      timeStride: 8,
      modelName: 'OCR Interne Factures',
      preferredBackend: 'webgpu',
    });

    expect(parseOptionalOcrConfig('{"H":999,"time_stride":0,"preferred_backend":"cuda"}')).toStrictEqual({});
    expect(parseOptionalOcrConfig('not-json')).toStrictEqual({});
  });
});

describe('ocr/dbnet-postprocess — tenseurs BGR, DBNet, CTC et ordre de lecture', () => {
  it('calcule des dimensions multiples de 32 et normalise RGBA -> BGR NCHW avec padding gris neutre', () => {
    const dims = computeDetectorDimensions(2000, 1000, 1280);
    expect(dims.width).toBe(1280);
    expect(dims.height).toBe(640);
    expect(dims.width % 32).toBe(0);
    expect(dims.height % 32).toBe(0);

    // 1 pixel rouge pur (R=255, G=0, B=0) redimensionne en 1x1 avec padW=2
    const rgba = new Uint8ClampedArray([255, 0, 0, 255]);
    const tensor = rgbaToBgrNormalizedTensor(rgba, 1, 1, 1, 1, { paddedWidth: 2 });
    expect(tensor.length).toBe(3 * 1 * 2);
    // Canal 0 = B (-1), padding = 0
    expect(tensor[0]).toBeCloseTo(-1, 5);
    expect(tensor[1]).toBeCloseTo(0, 5);
    // Canal 1 = G (-1), padding = 0
    expect(tensor[2]).toBeCloseTo(-1, 5);
    expect(tensor[3]).toBeCloseTo(0, 5);
    // Canal 2 = R (+1), padding = 0
    expect(tensor[4]).toBeCloseTo(1, 5);
    expect(tensor[5]).toBeCloseTo(0, 5);
  });

  it('extrait les boites DBNet et les trie en ordre de lecture naturel', () => {
    const mapW = 64;
    const mapH = 64;
    const map = new Float32Array(mapW * mapH);

    const fillRect = (x0: number, y0: number, x1: number, y1: number, val: number): void => {
      for (let y = y0; y < y1; y += 1) {
        for (let x = x0; x < x1; x += 1) {
          map[y * mapW + x] = val;
        }
      }
    };

    // Ligne du bas (y 40..46), ligne du haut droite (x 36..54, y 8..14), ligne du haut gauche (x 6..24, y 9..15)
    fillRect(8, 40, 48, 46, 0.9);
    fillRect(36, 8, 54, 14, 0.85);
    fillRect(6, 9, 24, 15, 0.88);
    // Bruit sous le seuil de boite
    fillRect(2, 55, 6, 58, 0.35);

    const boxes = extractTextBoxes(map, mapW, mapH, 640, 640, { pageIndex: 0 });
    expect(boxes).toHaveLength(3);
    const [b0, b1, b2] = boxes;
    if (b0 === undefined || b1 === undefined || b2 === undefined) {
      throw new Error('3 boites attendues');
    }
    // Ordre attendu : haut gauche, haut droite, puis bas
    expect(b0.x0).toBeLessThan(b1.x0);
    expect(b0.y0).toBeLessThan(b2.y0);
    expect(b1.y0).toBeLessThan(b2.y0);
  });

  it('parse rec.classes.json et dict.txt et decode CTC (probabilites et logits) avec spaceBias', () => {
    const jsonCharset = parseOcrCharset('["","B","o","n","j","u","r"," "]', 'rec.classes.json');
    expect(jsonCharset[0]).toBe('');
    expect(jsonCharset[7]).toBe(' ');

    const dictCharset = parseOcrCharset('A\nB\né\n', 'dict.txt');
    expect(dictCharset).toStrictEqual(['', 'A', 'B', 'é', ' ']);

    // Sequence probabilites : B, B, blank, o, (espace favorise par spaceBias=2), n
    const C = jsonCharset.length;
    const T = 6;
    const probs = new Float32Array(T * C);
    const setStep = (t: number, pairs: readonly (readonly [number, number])[]): void => {
      for (const [cls, p] of pairs) probs[t * C + cls] = p;
    };
    setStep(0, [[1, 0.95], [0, 0.05]]); // B
    setStep(1, [[1, 0.92], [0, 0.08]]); // B (repete -> fusionne)
    setStep(2, [[0, 0.98], [1, 0.02]]); // blank
    setStep(3, [[2, 0.91], [0, 0.09]]); // o
    setStep(4, [[0, 0.55], [7, 0.38]]); // space * 2 = 0.76 > 0.55 -> espace
    setStep(5, [[3, 0.94], [0, 0.06]]); // n

    const decoded = decodeCtcGreedy(probs, T, C, jsonCharset, { spaceBias: 2.0 });
    expect(decoded.text).toBe('Bo n');
    expect(decoded.confidence).toBeGreaterThan(0.7);

    // Verification avec logits bruts (valeurs negatives -> softmax automatique)
    const logits = new Float32Array(2 * dictCharset.length).fill(-5);
    logits[0 * dictCharset.length + 1] = 4; // A
    logits[1 * dictCharset.length + 3] = 4; // é
    const fromLogits = decodeCtcGreedy(logits, 2, dictCharset.length, dictCharset);
    expect(fromLogits.text).toBe('Aé');
  });
});

describe('ocr/pdf-extractor — conversion PDF.js en StructuredDocument', () => {
  it('ordonne les items PDF (origine bas-gauche) en ordre de lecture haut-bas, gauche-droite', () => {
    const items = [
      { str: 'Lyon', transform: [12, 0, 0, 12, 200, 700], width: 40, height: 12 },
      { str: 'Bonjour', transform: [12, 0, 0, 12, 50, 700], width: 60, height: 12 },
      { str: 'IBAN FR76', transform: [12, 0, 0, 12, 50, 650], width: 90, height: 12 },
    ];

    const { page, charCount } = pdfItemsToDocumentPage(items, 0, 595, 842);
    expect(charCount).toBe('LyonBonjourIBANFR76'.length);
    const flat = flattenDocument({ pages: [page] });
    expect(flat.text).toBe('Bonjour Lyon\nIBAN FR76');

    const rebuilt = linesToStructuredDocument([
      {
        page: 0,
        width: 595,
        height: 842,
        lines: [
          { text: 'Ligne 1', confidence: 0.95, box: { page: 0, x: 0.1, y: 0.1, w: 0.3, h: 0.03 } },
          { text: 'Ligne 2', confidence: 0.92, box: { page: 0, x: 0.1, y: 0.2, w: 0.3, h: 0.03 } },
        ],
      },
    ]);
    expect(flattenDocument(rebuilt).text).toBe('Ligne 1\nLigne 2');
  });
});

describe('ocr — intégration UI (Document / OCR, modale Tiny OCR, Remplacer/Ajouter, axe-core)', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    loadDom(INDEX_HTML);
  });

  it('respecte zéro écriture au chargement, passe axe-core dans la modale Tiny OCR et importe un PDF', async () => {
    const listeners = new Set<(status: OcrEngineStatus) => void>();
    const status: OcrEngineStatus = {
      phase: 'unloaded',
      profileId: null,
      modelName: null,
      backend: null,
      charsetSize: 0,
      cachedInOpfs: false,
      totalBytes: 0,
      lastError: null,
    };

    const importDocument = vi.fn(
      (file: File): Promise<DocumentImportResult> =>
        Promise.resolve({
          kind: 'pdf',
          fileName: file.name,
          document: { pages: [] },
          text: 'Contrat signé par Mme Clotilde Vanneste (clotilde@exemple.fr).',
          totalPages: 1,
          processedPages: 1,
          truncated: false,
          nativePages: 1,
          ocrPages: 0,
          scannedWithoutOcrPages: [],
          lineCount: 1,
        }),
    );

    const mockOcr: OcrEngine = {
      status: () => status,
      subscribe: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      hasCachedModel: () => Promise.resolve(false),
      hasCachedWasm: () => Promise.resolve(false),
      loadFromFiles: () => Promise.resolve(status),
      tryLoadFromCache: () => Promise.resolve(status),
      importDocument,
      unload: () => undefined,
      clearCache: () => Promise.resolve(),
    };

    const persistence = new Persistence({ session: sessionStorage, local: localStorage });
    const app = new AppController({ persistence });
    new AppView({
      app,
      persistence,
      network: new NetworkAudit(),
      root: document,
      ocr: mockOcr,
    });
    app.hydrate();

    // Invariant 3 : aucune ecriture au chargement.
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);

    // Ouvrir la modale Tiny OCR : 0 https:// et conforme WCAG 2.2 AA.
    const ocrTrigger = document.querySelector<HTMLButtonElement>('[data-ocr-trigger="open"]');
    expect(ocrTrigger?.textContent).toBe('Tiny OCR : inactif');
    ocrTrigger?.click();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain('SumoOCR tiny');
    expect(dialog?.textContent).toContain('Avertissement OCR');
    expect(dialog?.textContent).toContain('DBNet + CTC');
    expect(dialog?.textContent).not.toMatch(/https?:\/\//u);

    const axeRes = await axe.run(document.body, { resultTypes: ['violations'] });
    expect(axeRes.violations).toStrictEqual([]);

    // Fermer la modale puis simuler le depot d'un PDF sur .ocr-dropzone (champ vide).
    dialog?.querySelector<HTMLButtonElement>('button[aria-label="Fermer la fenêtre"]')?.click();

    const dropZone = document.querySelector<HTMLElement>('.ocr-dropzone');
    expect(dropZone).not.toBeNull();
    const dispatchDrop = (file: File): void => {
      const event = new Event('drop', { bubbles: true, cancelable: true });
      Object.defineProperty(event, 'dataTransfer', { value: { files: [file] } });
      dropZone?.dispatchEvent(event);
    };

    dispatchDrop(new File(['%PDF-1.4'], 'contrat.pdf', { type: 'application/pdf' }));

    await new Promise((r) => setTimeout(r, 20));
    expect(importDocument).toHaveBeenCalledTimes(1);
    expect(app.snapshot().sourceText).toBe(
      'Contrat signé par Mme Clotilde Vanneste (clotilde@exemple.fr).',
    );

    // Le bouton direct « Analyser le texte extrait » apparait et declenche l'analyse locale en 1 clic.
    const analyzeExtracted = document.querySelector<HTMLButtonElement>(
      '[data-ocr-action="analyze-extracted"]',
    );
    expect(analyzeExtracted).not.toBeNull();
    expect(analyzeExtracted?.hidden).toBe(false);
    analyzeExtracted?.click();
    expect(analyzeExtracted?.hidden).toBe(true);
    expect(app.snapshot().suggestions.some((s) => s.value === 'clotilde@exemple.fr')).toBe(true);

    // Re-importer quand la Zone 1 contient deja du texte -> modale Remplacer / Ajouter.
    dispatchDrop(new File(['%PDF-1.4'], 'annexe.pdf', { type: 'application/pdf' }));

    await new Promise((r) => setTimeout(r, 20));
    const appendBtn = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Ajouter à la suite',
    );
    expect(appendBtn).toBeDefined();
    appendBtn?.click();

    await new Promise((r) => setTimeout(r, 20));
    expect(app.snapshot().sourceText).toContain(
      'Contrat signé par Mme Clotilde Vanneste (clotilde@exemple.fr).',
    );
    expect(app.snapshot().sourceText.split('Contrat signé').length).toBe(3);
  });
});
