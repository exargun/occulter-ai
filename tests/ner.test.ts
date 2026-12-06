// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import axe from 'axe-core';

import {
  inspectNerFolderFiles,
  mapNerLabelToCategory,
  NER_MODEL_PROFILES,
  NER_WASM_FILENAME,
  type LocalFileLike,
} from '../src/ner/catalog.ts';
import { parseTokenizerJson } from '../src/ner/tokenizer.ts';
import {
  decodeBioLogits,
  mergeHeuristicAndNerSuggestions,
  nerEntitiesToSuggestions,
  parseId2Label,
} from '../src/ner/bio-decoder.ts';
import type { NerEngine, NerEngineStatus } from '../src/ner/ner-engine.ts';
import type { Suggestion } from '../src/core/detectors.ts';
import { Persistence } from '../src/core/storage.ts';
import { AppController } from '../src/ui/app-controller.ts';
import { AppView } from '../src/ui/app-view.ts';
import { NetworkAudit } from '../src/ui/net-audit.ts';

const INDEX_HTML = readFileSync(resolve(process.cwd(), 'index.html'), 'utf8');

function loadDom(html: string): void {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  document.replaceChild(
    document.importNode(parsed.documentElement, true),
    document.documentElement,
  );
}

function fakeLocalFile(relPath: string, size = 1024, text = ''): LocalFileLike {
  const parts = relPath.split('/');
  const name = parts[parts.length - 1] ?? relPath;
  return {
    name,
    size,
    webkitRelativePath: relPath,
    arrayBuffer: () => Promise.resolve(new ArrayBuffer(size)),
    text: () => Promise.resolve(text),
  };
}

describe('ner/catalog — validation de dossier local et mapping BIO FR/EN', () => {
  it('valide un dossier nym-q4 avec sidecar .onnx_data et runtime WASM', () => {
    const files = [
      fakeLocalFile('ner-nym-q4/config.json', 4096),
      fakeLocalFile('ner-nym-q4/tokenizer.json', 15_000_000),
      fakeLocalFile('ner-nym-q4/model_q4.onnx', 500_000),
      fakeLocalFile('ner-nym-q4/model_q4.onnx_data', 190_000_000),
      fakeLocalFile(`ner-nym-q4/${NER_WASM_FILENAME}`, 28_000_000),
    ];

    const inspected = inspectNerFolderFiles(files);
    expect(inspected.ok).toBe(true);
    if (!inspected.ok) return;
    expect(inspected.modelName).toBe('ner-nym-q4');
    expect(inspected.onnxFile.name).toBe('model_q4.onnx');
    expect(inspected.externalDataFile?.name).toBe('model_q4.onnx_data');
    expect(inspected.wasmFile.name).toBe(NER_WASM_FILENAME);
  });

  it('liste exactement les fichiers manquants sur un dossier incomplet', () => {
    const inspected = inspectNerFolderFiles([fakeLocalFile('pack/config.json', 100)]);
    expect(inspected.ok).toBe(false);
    if (inspected.ok) return;
    expect(inspected.missing).toStrictEqual([
      'tokenizer.json',
      'model*.onnx',
      NER_WASM_FILENAME,
    ]);
  });

  it('ne contient aucune URL https:// dans le catalogue intégré', () => {
    for (const profile of NER_MODEL_PROFILES) {
      expect(profile.repoPath).not.toMatch(/^https?:\/\//u);
    }
  });

  it('mappe les étiquettes BIO vers les catégories FR et EN', () => {
    expect(mapNerLabelToCategory('O', 'fr')).toBeNull();
    expect(mapNerLabelToCategory('B-PER', 'fr')).toBe('PERSONNE');
    expect(mapNerLabelToCategory('B-PER', 'en')).toBe('PERSON');
    expect(mapNerLabelToCategory('B-FIRST_NAME', 'fr')).toBe('PRENOM');
    expect(mapNerLabelToCategory('B-FIRST_NAME', 'en')).toBe('FIRST_NAME');
    expect(mapNerLabelToCategory('I-COMPANY', 'fr')).toBe('ENTREPRISE');
    expect(mapNerLabelToCategory('I-COMPANY', 'en')).toBe('COMPANY');
    expect(mapNerLabelToCategory('B-STREET_ADDRESS', 'fr')).toBe('ADRESSE');
    expect(mapNerLabelToCategory('B-STREET_ADDRESS', 'en')).toBe('ADDRESS');
    expect(mapNerLabelToCategory('B-PHONE_NUMBER', 'fr')).toBe('TELEPHONE');
    expect(mapNerLabelToCategory('B-PHONE_NUMBER', 'en')).toBe('PHONE');
    expect(mapNerLabelToCategory('B-DATE_OF_BIRTH', 'fr')).toBe('REF');
  });
});

describe('ner/tokenizer — WordPiece, BPE, Unigram et fenêtres glissantes', () => {
  it('encode en WordPiece avec offsets exacts sur la chaîne source', () => {
    const tokJson = JSON.stringify({
      model: {
        type: 'WordPiece',
        unk_token: '[UNK]',
        continuing_subword_prefix: '##',
        vocab: {
          '[UNK]': 0,
          '[CLS]': 1,
          '[SEP]': 2,
          Bonjour: 3,
          Camille: 4,
          Du: 5,
          '##pont': 6,
        },
      },
    });
    const tok = parseTokenizerJson(tokJson);
    const text = 'Bonjour Camille Dupont';
    const chunks = tok.encode(text, { maxLength: 32 });
    expect(chunks).toHaveLength(1);
    const chunk = chunks[0]!;
    expect([...chunk.inputIds]).toStrictEqual([1n, 3n, 4n, 5n, 6n, 2n]);
    expect(text.slice(chunk.offsets[2]![0], chunk.offsets[2]![1])).toBe('Camille');
    expect(text.slice(chunk.offsets[3]![0], chunk.offsets[4]![1])).toBe('Dupont');
  });

  it('encode en BPE Metaspace (ModernBERT / SentencePiece) avec fusions ordonnées', () => {
    const tokJson = JSON.stringify({
      pre_tokenizer: { type: 'Metaspace', replacement: '\u2581' },
      model: {
        type: 'BPE',
        unk_token: '<unk>',
        vocab: {
          '<unk>': 0,
          '<bos>': 1,
          '<eos>': 2,
          '\u2581A': 3,
          c: 4,
          m: 5,
          e: 6,
          '\u2581Ac': 7,
          me: 8,
          '\u2581Acme': 9,
        },
        merges: ['\u2581 A', '\u2581A c', 'm e', '\u2581Ac me'],
      },
    });
    const tok = parseTokenizerJson(tokJson);
    expect(tok.kind).toBe('BPE');
    const chunks = tok.encode('Acme');
    expect([...chunks[0]!.inputIds]).toStrictEqual([1n, 9n, 2n]);
    expect(chunks[0]!.offsets[1]).toStrictEqual([0, 4]);
  });

  it('encode en Unigram (Viterbi) et découpe les textes longs en fenêtres glissantes', () => {
    const tokJson = JSON.stringify({
      pre_tokenizer: { type: 'Metaspace', replacement: '\u2581' },
      model: {
        type: 'Unigram',
        unk_id: 0,
        vocab: [
          ['<unk>', 0],
          ['<s>', 0],
          ['</s>', 0],
          ['\u2581mot', -1.0],
          ['\u2581m', -4.0],
          ['ot', -4.0],
        ],
      },
    });
    const tok = parseTokenizerJson(tokJson);
    expect(tok.kind).toBe('Unigram');
    const longText = Array.from({ length: 20 }, () => 'mot').join(' ');
    const chunks = tok.encode(longText, { maxLength: 16, stride: 4 });
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0]!.overlapPrefix).toBe(0);
    expect(chunks[1]!.overlapPrefix).toBeGreaterThan(0);
  });
});

describe('ner/bio-decoder — décodage BIO et fusion déterministe prioritaire', () => {
  it('regroupe B-PER + I-PER, filtre sous le seuil et ignore les jetons Occulter', () => {
    const id2label = parseId2Label({
      id2label: { '0': 'O', '1': 'B-PER', '2': 'I-PER', '3': 'B-ORG' },
    });
    const text = 'Camille Dupont travaille chez [ENTREPRISE_1] et Boréal';
    // Offsets : [CLS], Camille, Dupont, travaille, [ENTREPRISE_1], Boréal, [SEP]
    const offsets = [
      [0, 0],
      [0, 7],
      [8, 14],
      [15, 24],
      [30, 44],
      [48, 54],
      [0, 0],
    ] as const;

    // 7 tokens x 4 labels
    const logits = new Float32Array([
      5, 0, 0, 0, // [CLS]
      0, 6, 0, 0, // B-PER Camille
      0, 0, 6, 0, // I-PER Dupont
      6, 0, 0, 0, // O travaille
      0, 0, 0, 6, // B-ORG [ENTREPRISE_1] -> doit etre ignore (balise Occulter)
      0, 0, 0, 5, // B-ORG Boréal
      5, 0, 0, 0, // [SEP]
    ]);

    const entities = decodeBioLogits({
      logits,
      seqLen: 7,
      numLabels: 4,
      offsets,
      id2label,
      minConfidence: 0.6,
    });
    const suggestions = nerEntitiesToSuggestions(text, entities, 'fr');
    expect(suggestions).toHaveLength(2);
    expect(suggestions[0]).toMatchObject({
      kind: 'NER',
      category: 'PERSONNE',
      value: 'Camille Dupont',
      confidence: 'high',
    });
    expect(suggestions[1]).toMatchObject({
      kind: 'NER',
      category: 'ENTREPRISE',
      value: 'Boréal',
    });
  });

  it('mappe BUILDING_NUMBER/STREET_NAME/ZIP_CODE/CITY en ADRESSE et les fusionne en une seule adresse postale', () => {
    const text = 'Son siège est au 14 rue des Charmilles, 69007 Lyon.';
    const entities = [
      { label: 'BUILDING_NUMBER', start: 17, end: 19, score: 0.99 },
      { label: 'STREET_NAME', start: 20, end: 38, score: 0.98 },
      { label: 'ZIP_CODE', start: 40, end: 45, score: 0.99 },
      { label: 'CITY', start: 46, end: 50, score: 1.0 },
    ];

    const fr = nerEntitiesToSuggestions(text, entities, 'fr');
    expect(fr).toHaveLength(1);
    expect(fr[0]).toMatchObject({
      kind: 'NER',
      category: 'ADRESSE',
      value: '14 rue des Charmilles, 69007 Lyon',
    });

    const en = nerEntitiesToSuggestions(text, entities, 'en');
    expect(en).toHaveLength(1);
    expect(en[0]?.category).toBe('ADDRESS');
  });

  it('conserve les heuristiques déterministes prioritaires sur les chevauchements NER', () => {
    const heuristic: Suggestion[] = [
      {
        kind: 'EMAIL',
        start: 10,
        end: 29,
        value: 'camille@example.com',
        category: 'EMAIL',
        confidence: 'medium',
      },
    ];
    const ner: Suggestion[] = [
      {
        kind: 'NER',
        start: 10,
        end: 29,
        value: 'camille@example.com',
        category: 'EMAIL',
        confidence: 'high',
        score: 0.96,
      },
      {
        kind: 'NER',
        start: 0,
        end: 7,
        value: 'Camille',
        category: 'PERSONNE',
        confidence: 'high',
        score: 0.92,
      },
    ];
    const merged = mergeHeuristicAndNerSuggestions(heuristic, ner);
    expect(merged).toHaveLength(2);
    expect(merged[0]?.kind).toBe('NER');
    expect(merged[1]?.kind).toBe('EMAIL');
  });
});

describe('ner — intégration UI débrayable, zéro écriture au chargement et axe-core', () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
    loadDom(INDEX_HTML);
  });

  it('reste désactivé par défaut (zéro écriture), propose des suggestions à valider quand activé, et se débraye proprement', async () => {
    const listeners = new Set<(status: NerEngineStatus) => void>();
    let status: NerEngineStatus = {
      phase: 'ready',
      modelName: 'ner-nym-q4',
      backend: 'webgpu',
      labelCount: 81,
      cachedInOpfs: false,
      totalBytes: 210 * 1024 * 1024,
      lastError: null,
    };
    const unload = vi.fn(() => {
      status = {
        phase: 'unloaded',
        modelName: null,
        backend: null,
        labelCount: 0,
        cachedInOpfs: false,
        totalBytes: 0,
        lastError: null,
      };
      for (const l of listeners) l(status);
    });
    const analyze = vi.fn((): Promise<readonly Suggestion[]> =>
      Promise.resolve([
        {
          kind: 'NER',
          start: 0,
          end: 14,
          value: 'Camille Dupont',
          category: 'PERSONNE',
          confidence: 'high',
          score: 0.94,
          nerLabel: 'PER',
        },
      ]),
    );

    const mockNer: NerEngine = {
      status: () => status,
      subscribe: (l) => {
        listeners.add(l);
        return () => listeners.delete(l);
      },
      loadFromFiles: () => Promise.resolve(status),
      tryLoadFromCache: () => Promise.resolve(status),
      hasCachedModel: () => Promise.resolve(false),
      clearCache: () => Promise.resolve(),
      analyze,
      unload,
    };

    const persistence = new Persistence({ session: sessionStorage, local: localStorage });
    const app = new AppController({ persistence });
    new AppView({
      app,
      persistence,
      network: new NetworkAudit(),
      root: document,
      ner: mockNer,
    });
    app.hydrate();

    // Invariant 3 : aucune ecriture au chargement, NER OFF par defaut.
    expect(localStorage.length).toBe(0);
    expect(sessionStorage.length).toBe(0);
    expect(app.snapshot().prefs.nerEnabled).toBe(false);

    // Ouvrir la modale NER, vérifier 0 https:// et conformité WCAG 2.2 AA.
    const nerBtn = document.querySelector<HTMLButtonElement>('[data-ner-trigger="open"]');
    expect(nerBtn?.textContent).toBe('NER : inactif');
    nerBtn?.click();

    const dialog = document.querySelector<HTMLElement>('[role="dialog"]');
    expect(dialog?.textContent).toContain('nym-pii-multilingual');
    expect(dialog?.textContent).not.toMatch(/https?:\/\//u);

    const axeRes = await axe.run(document.body, { resultTypes: ['violations'] });
    expect(axeRes.violations).toStrictEqual([]);

    // Activer le NER dans la modale.
    const enableBox = dialog?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    expect(enableBox).not.toBeNull();
    if (enableBox !== null && enableBox !== undefined) {
      enableBox.checked = true;
      enableBox.dispatchEvent(new Event('change'));
    }
    expect(app.snapshot().prefs.nerEnabled).toBe(true);
    expect(nerBtn?.textContent).toBe('NER : WebGPU');

    // Fermer la modale, saisir un texte et analyser : suggestion NER proposée SANS modifier le texte.
    const closeBtn = dialog?.querySelector<HTMLButtonElement>('button[aria-label="Fermer la fenêtre"]');
    closeBtn?.click();

    app.setSourceText('Camille Dupont travaille chez Boréal.');
    const scanBtn = [...document.querySelectorAll('button')].find(
      (b) => b.textContent === 'Analyser (local)',
    );
    scanBtn?.click();

    await new Promise((r) => setTimeout(r, 20));
    expect(analyze).toHaveBeenCalledTimes(1);
    expect(app.snapshot().entries).toHaveLength(0); // Jamais anonymisé sans validation humaine !
    expect(app.snapshot().suggestions).toHaveLength(1);
    expect(document.querySelector('.suggestions')?.textContent).toContain('NER · 94 %');
    expect(document.querySelector('.coverage__summary')?.textContent).toContain('NER local actif');
    expect(document.querySelector('.coverage__summary')?.textContent).not.toContain(
      'Ce que l’analyse ne cherche pas',
    );

    // Débrayer le NER : décharge immédiatement le modèle.
    nerBtn?.click();
    const enableBox2 = document
      .querySelector<HTMLElement>('[role="dialog"]')
      ?.querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (enableBox2 !== null && enableBox2 !== undefined) {
      enableBox2.checked = false;
      enableBox2.dispatchEvent(new Event('change'));
    }
    expect(unload).toHaveBeenCalledTimes(1);
    expect(app.snapshot().prefs.nerEnabled).toBe(false);
  });
});
