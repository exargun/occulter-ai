/**
 * Panneau lateral « Document / OCR » (Lot OCR-1).
 *
 * - Import local de PDF natifs (0 modele requis) et d'images / PDF scannes
 *   (via Tiny OCR local ONNX debrayable).
 * - Glisser-deposer ou bouton « Importer PDF / image… ».
 * - Si la Zone 1 contient deja du texte, propose Remplacer / Ajouter / Annuler.
 * - Zero requete reseau, zero ecriture au chargement.
 */

import type { Locale } from '../../core/types.ts';
import type { HardwareCapabilities } from '../../ocr/capabilities.ts';
import type { DocumentImportResult, OcrEngine, OcrEngineStatus } from '../../ocr/ocr-engine.ts';
import type { AppController } from '../app-controller.ts';
import type { Announcer } from '../a11y.ts';
import { button, el } from '../dom.ts';
import { tr } from '../i18n.ts';
import type { ModalContent } from './modal-host.ts';

export interface OcrPanelDeps {
  readonly app: AppController;
  readonly ocr: OcrEngine;
  readonly announcer: Announcer;
  readonly openOcrModal: (opener: HTMLElement) => void;
  readonly askModal: <T>(build: (settle: (value: T) => void) => ModalContent) => Promise<T | null>;
  readonly onAnalyzeExtracted?: () => void;
}

export class OcrPanelView {
  readonly root: HTMLElement;
  readonly #app: AppController;
  readonly #ocr: OcrEngine;
  readonly #announcer: Announcer;
  readonly #openOcrModal: (opener: HTMLElement) => void;
  readonly #askModal: OcrPanelDeps['askModal'];
  readonly #onAnalyzeExtracted: (() => void) | undefined;

  readonly #title = el('h2', {
    class: 'panel__title',
    text: 'Document / OCR',
    attrs: { id: 'ocr-title' },
  });
  readonly #configButton: HTMLButtonElement;
  readonly #importButton: HTMLButtonElement;
  readonly #analyzeButton: HTMLButtonElement;
  readonly #dropZone = el('div', { class: 'ocr-dropzone' });
  readonly #statusLine = el('p', { class: 'muted' });
  readonly #resultNote = el('p', { class: 'note', attrs: { hidden: true } });

  #locale: Locale = 'fr';
  #capabilities: HardwareCapabilities | null = null;
  #busy = false;

  constructor(deps: OcrPanelDeps) {
    this.#app = deps.app;
    this.#ocr = deps.ocr;
    this.#announcer = deps.announcer;
    this.#openOcrModal = deps.openOcrModal;
    this.#askModal = deps.askModal;
    this.#onAnalyzeExtracted = deps.onAnalyzeExtracted;

    this.#configButton = button('Tiny OCR : inactif', {
      class: 'btn btn--small',
      dataset: { ocrTrigger: 'open' },
      pressed: false,
      onClick: (event) => {
        const opener =
          event.currentTarget instanceof HTMLElement ? event.currentTarget : this.#configButton;
        this.#openOcrModal(opener);
      },
    });

    this.#importButton = button('Importer document / image…', {
      class: 'btn btn--small btn--primary',
      dataset: { ocrAction: 'import-file' },
      onClick: () => {
        this.#openFilePicker();
      },
    });

    this.#analyzeButton = button('Analyser le texte extrait', {
      class: 'btn btn--small',
      dataset: { ocrAction: 'analyze-extracted' },
      attrs: { hidden: true },
      onClick: () => {
        this.#analyzeButton.hidden = true;
        this.#onAnalyzeExtracted?.();
      },
    });

    this.root = this.#build();
    this.#wire();
    this.#ocr.subscribe(() => {
      this.#syncStatus();
    });
    this.#syncStatus();
  }

  #openFilePicker(): void {
    const input = el('input', {
      attrs: {
        type: 'file',
        accept:
          '.pdf,.docx,.xlsx,.pptx,.odt,application/pdf,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.openxmlformats-officedocument.presentationml.presentation,application/vnd.oasis.opendocument.text,image/png,image/jpeg,image/webp,image/bmp',
      },
    });
    input.addEventListener('change', () => {
      const file = input.files?.[0];
      if (file !== undefined) {
        void this.#handleFile(file);
      }
    });
    input.click();
  }

  #build(): HTMLElement {
    const actions = el(
      'div',
      { class: 'ocr-dropzone__actions' },
      this.#importButton,
      this.#analyzeButton,
    );
    this.#dropZone.append(this.#statusLine, actions, this.#resultNote);

    return el(
      'section',
      { class: 'panel', attrs: { 'aria-labelledby': 'ocr-title' } },
      el('div', { class: 'panel__head' }, this.#title, this.#configButton),
      el('div', { class: 'panel__body' }, this.#dropZone),
    );
  }

  #wire(): void {
    this.#dropZone.addEventListener('dragover', (event) => {
      event.preventDefault();
      this.#dropZone.dataset['drag'] = 'over';
    });
    this.#dropZone.addEventListener('dragleave', () => {
      delete this.#dropZone.dataset['drag'];
    });
    this.#dropZone.addEventListener('drop', (event) => {
      event.preventDefault();
      delete this.#dropZone.dataset['drag'];
      const file = event.dataTransfer?.files[0];
      if (file !== undefined) {
        void this.#handleFile(file);
      }
    });
  }

  setCapabilities(capabilities: HardwareCapabilities): void {
    this.#capabilities = capabilities;
    this.#syncStatus();
  }

  setLocale(locale: Locale): void {
    if (this.#locale === locale) return;
    this.#locale = locale;
    this.#title.textContent = tr(locale, 'Document / OCR', 'Document / OCR');
    this.#importButton.textContent = tr(
      locale,
      'Importer document / image…',
      'Import document / image…',
    );
    this.#analyzeButton.textContent = tr(
      locale,
      'Analyser le texte extrait',
      'Scan extracted text',
    );
    this.#syncStatus();
  }

  syncSourceEmpty(empty: boolean): void {
    if (empty) {
      this.#analyzeButton.hidden = true;
    }
  }

  #syncStatus(): void {
    const locale = this.#locale;
    const status: OcrEngineStatus = this.#ocr.status();
    const ready = status.phase === 'ready';

    this.#configButton.setAttribute('aria-pressed', String(ready));
    if (status.phase === 'loading') {
      this.#configButton.textContent = tr(locale, 'Tiny OCR : chargement…', 'Tiny OCR: loading…');
    } else if (status.phase === 'ready') {
      const builtInTag = status.profileId === 'ppocrv5-latin' ? 'PP-OCRv5' : 'SumoOCR';
      const custom =
        status.modelName !== null &&
        !status.modelName.startsWith('SumoOCR') &&
        !status.modelName.startsWith('PP-OCRv5')
          ? status.modelName.slice(0, 24)
          : builtInTag;
      this.#configButton.textContent = `Tiny OCR : ${custom}`;
    } else if (status.phase === 'error') {
      this.#configButton.textContent = tr(locale, 'Tiny OCR : erreur', 'Tiny OCR: error');
    } else {
      this.#configButton.textContent = tr(locale, 'Tiny OCR : inactif', 'Tiny OCR: off');
    }

    if (this.#busy) return;

    const hwTag =
      this.#capabilities === null
        ? ''
        : this.#capabilities.webgpu
          ? tr(locale, ' · WebGPU prêt', ' · WebGPU ready')
          : this.#capabilities.webWorker
            ? tr(locale, ' · WASM prêt', ' · WASM ready')
            : '';

    this.#statusLine.textContent = ready
      ? tr(
          locale,
          `PDF, DOCX/XLSX/PPTX/ODT + Tiny OCR prêts (100 % local${hwTag}). La précision sur scans dépend du modèle OCR choisi — relisez toujours le texte extrait.`,
          `PDF, DOCX/XLSX/PPTX/ODT + Tiny OCR ready (100% local${hwTag}). Scan accuracy depends on the selected OCR model — always review extracted text.`,
        )
      : tr(
          locale,
          `PDF natif, DOCX, XLSX, PPTX et ODT prêts sans modèle (100 % local${hwTag}). Liez Tiny OCR (ou modèle ONNX DSI) pour les scans et images.`,
          `Native PDF, DOCX, XLSX, PPTX & ODT ready with zero model (100% local${hwTag}). Link Tiny OCR (or custom IT ONNX model) for scans & images.`,
        );
  }

  async #handleFile(file: File): Promise<void> {
    if (this.#busy) return;
    const locale = this.#locale;
    this.#busy = true;
    this.#importButton.disabled = true;
    this.#analyzeButton.hidden = true;
    this.#resultNote.hidden = true;
    this.#statusLine.textContent = tr(
      locale,
      `Lecture locale de « ${file.name} »…`,
      `Reading “${file.name}” locally…`,
    );

    try {
      const result = await this.#ocr.importDocument(file, (progress) => {
        const mode =
          progress.stage === 'ocr'
            ? 'Tiny OCR'
            : tr(locale, 'texte natif', 'native text');
        this.#statusLine.textContent = tr(
          locale,
          `Page ${String(progress.currentPage)} / ${String(progress.totalPages)} (${mode})…`,
          `Page ${String(progress.currentPage)} / ${String(progress.totalPages)} (${mode})…`,
        );
      });

      this.#busy = false;
      this.#importButton.disabled = false;
      this.#syncStatus();

      await this.#applyImportResult(result);
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      this.#busy = false;
      this.#importButton.disabled = false;
      this.#syncStatus();
      this.#resultNote.hidden = false;
      this.#resultNote.className = 'note note--warning';
      this.#resultNote.textContent = detail;
      this.#announcer.alert(detail);
    }
  }

  async #applyImportResult(result: DocumentImportResult): Promise<void> {
    const locale = this.#locale;
    const extracted = result.text.trim();

    if (extracted === '') {
      this.#resultNote.hidden = false;
      this.#resultNote.className = 'note note--warning';
      if (result.scannedWithoutOcrPages.length > 0) {
        const msg = tr(
          locale,
          `${String(result.scannedWithoutOcrPages.length)} page(s) scannée(s) sans couche texte dans « ${result.fileName} ». Cliquez sur « Tiny OCR : inactif » pour lier un dossier Tiny OCR (1,8 Mo).`,
          `${String(result.scannedWithoutOcrPages.length)} scanned page(s) with no text layer in “${result.fileName}”. Click “Tiny OCR: off” to link a Tiny OCR folder (1.8 MB).`,
        );
        this.#resultNote.textContent = msg;
        this.#announcer.alert(msg);
      } else {
        const msg = tr(
          locale,
          `Aucun texte détecté dans « ${result.fileName} ».`,
          `No text detected in “${result.fileName}”.`,
        );
        this.#resultNote.textContent = msg;
        this.#announcer.alert(msg);
      }
      return;
    }

    const existing = this.#app.snapshot().sourceText;
    let mode: 'replace' | 'append' | 'cancel' = 'replace';

    if (existing.trim() !== '') {
      mode = await this.#askInsertMode(result);
      if (mode === 'cancel') return;
    }

    const nextText =
      mode === 'append' ? `${existing.replace(/\s+$/u, '')}\n\n${extracted}` : extracted;
    this.#app.setSourceText(nextText);

    const summary = this.#formatSummary(result, locale);
    this.#resultNote.hidden = false;
    this.#resultNote.className =
      result.scannedWithoutOcrPages.length > 0 || result.truncated
        ? 'note note--warning'
        : 'note';
    this.#resultNote.textContent = summary;
    this.#analyzeButton.hidden = this.#onAnalyzeExtracted === undefined;

    const shortToast =
      result.kind === 'pdf'
        ? tr(
            locale,
            `Document importé (${String(result.processedPages)} page(s)). Lancez l’analyse locale.`,
            `Document imported (${String(result.processedPages)} page(s)). Run local scan.`,
          )
        : result.kind === 'image'
          ? tr(
              locale,
              `Image importée (${String(result.lineCount)} ligne(s) via Tiny OCR). Relisez puis lancez l’analyse locale.`,
              `Image imported (${String(result.lineCount)} line(s) via Tiny OCR). Review then run local scan.`,
            )
          : tr(
              locale,
              `Document ${result.kind.toUpperCase()} importé localement. Lancez l’analyse locale.`,
              `${result.kind.toUpperCase()} document imported locally. Run local scan.`,
            );
    this.#announcer.announce(shortToast);
  }

  #formatSummary(result: DocumentImportResult, locale: Locale): string {
    const parts: string[] = [];
    if (result.kind === 'pdf') {
      parts.push(
        tr(
          locale,
          `« ${result.fileName} » : ${String(result.processedPages)} page(s) lue(s) localement`,
          `“${result.fileName}”: ${String(result.processedPages)} page(s) read locally`,
        ),
      );
      if (result.nativePages > 0 && result.ocrPages > 0) {
        parts.push(
          tr(
            locale,
            `(${String(result.nativePages)} native(s), ${String(result.ocrPages)} par Tiny OCR)`,
            `(${String(result.nativePages)} native, ${String(result.ocrPages)} via Tiny OCR)`,
          ),
        );
      } else if (result.ocrPages > 0) {
        parts.push(tr(locale, '(Tiny OCR)', '(Tiny OCR)'));
      } else {
        parts.push(tr(locale, '(texte natif)', '(native text)'));
      }
    } else if (result.kind === 'image') {
      parts.push(
        tr(
          locale,
          `« ${result.fileName} » : ${String(result.lineCount)} ligne(s) extraite(s) par Tiny OCR.`,
          `“${result.fileName}”: ${String(result.lineCount)} line(s) extracted via Tiny OCR.`,
        ),
      );
    } else {
      const label = result.kind.toUpperCase();
      const tables = result.tableCount ?? 0;
      const tableTag =
        tables > 0
          ? tr(
              locale,
              `, ${String(tables)} tableau${tables > 1 ? 'x' : ''} Markdown`,
              `, ${String(tables)} Markdown table${tables === 1 ? '' : 's'}`,
            )
          : '';
      const unitTag =
        result.kind === 'xlsx'
          ? tr(
              locale,
              `${String(result.processedPages)} feuille(s)`,
              `${String(result.processedPages)} sheet(s)`,
            )
          : result.kind === 'pptx'
            ? tr(
                locale,
                `${String(result.processedPages)} diapositive(s)`,
                `${String(result.processedPages)} slide(s)`,
              )
            : tr(locale, 'lu localement', 'read locally');
      parts.push(
        tr(
          locale,
          `« ${result.fileName} » : ${unitTag} (${label}${tableTag}).`,
          `“${result.fileName}”: ${unitTag} (${label}${tableTag}).`,
        ),
      );
    }

    if (result.scannedWithoutOcrPages.length > 0) {
      parts.push(
        tr(
          locale,
          `— ${String(result.scannedWithoutOcrPages.length)} page(s) scannée(s) ignorée(s) (liez Tiny OCR pour les lire).`,
          `— ${String(result.scannedWithoutOcrPages.length)} scanned page(s) skipped (link Tiny OCR to read them).`,
        ),
      );
    }
    if (result.truncated) {
      parts.push(
        result.kind === 'xlsx'
          ? tr(
              locale,
              '— classeur tronqué aux limites de sécurité (50 feuilles / 2 000 lignes / 50 colonnes).',
              '— workbook truncated to safety limits (50 sheets / 2,000 rows / 50 columns).',
            )
          : tr(
              locale,
              `— limité aux ${String(result.processedPages)} premières pages sur ${String(result.totalPages)}.`,
              `— limited to the first ${String(result.processedPages)} of ${String(result.totalPages)} pages.`,
            ),
      );
    }

    if (result.ocrPages > 0 || result.kind === 'image') {
      parts.push(
        tr(
          locale,
          '— Relisez le texte extrait (la précision dépend du modèle OCR et du scan).',
          '— Review extracted text (accuracy depends on the OCR model and scan quality).',
        ),
      );
    }

    return parts.join(' ');
  }

  async #askInsertMode(
    result: DocumentImportResult,
  ): Promise<'replace' | 'append' | 'cancel'> {
    const locale = this.#locale;
    const choice = await this.#askModal<'replace' | 'append'>((settle) => ({
      title: tr(locale, 'Insérer le texte extrait', 'Insert extracted text'),
      body: [
        el('p', {
          text: tr(
            locale,
            `La zone source contient déjà du texte. Comment insérer les ${String(result.text.trim().length)} caractères extraits de « ${result.fileName} » ?`,
            `The source field already contains text. How should the ${String(result.text.trim().length)} characters extracted from “${result.fileName}” be inserted?`,
          ),
        }),
      ],
      actions: [
        button(tr(locale, 'Ajouter à la suite', 'Append below'), {
          class: 'btn',
          onClick: () => {
            settle('append');
          },
        }),
        button(tr(locale, 'Remplacer le texte', 'Replace text'), {
          class: 'btn btn--primary',
          onClick: () => {
            settle('replace');
          },
        }),
      ],
    }));

    return choice ?? 'cancel';
  }
}
