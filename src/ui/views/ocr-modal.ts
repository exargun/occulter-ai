/**
 * Modale de configuration du moteur Tiny OCR local (WASM / WebGPU, 100 % hors reseau).
 *
 * Meme philosophie que le NER :
 *  - Zero requete reseau (`connect-src 'none'` intouche) : les poids ONNX et le
 *    dictionnaire sont lus depuis un dossier local (ou le cache OPFS optionnel).
 *  - Reutilisation transparente du binaire `ort-wasm-simd-threaded.asyncify.wasm`
 *    deja mis en cache par le module NER s'il est present.
 *  - Zero `https://` dans le rendu (chemins nus copiables).
 */

import type { Locale } from '../../core/types.ts';
import { copyToClipboard } from '../../core/clipboard-payload.ts';
import { NER_WASM_UNPKG_PATH } from '../../ner/catalog.ts';
import {
  formatOcrProfileSummary,
  OCR_PROFILES,
  OCR_WASM_FILENAME,
} from '../../ocr/catalog.ts';
import type { OcrEngine, OcrEngineStatus } from '../../ocr/ocr-engine.ts';
import type { AppController } from '../app-controller.ts';
import type { Announcer } from '../a11y.ts';
import { button, el, replaceChildren } from '../dom.ts';
import { tr } from '../i18n.ts';
import type { ModalContent } from './modal-host.ts';

export interface OcrModalDeps {
  readonly app: AppController;
  readonly ocr: OcrEngine;
  readonly announcer: Announcer;
}

function formatSizeMb(bytes: number, locale: Locale): string {
  const mb = Math.max(0.1, Math.round((bytes / (1024 * 1024)) * 10) / 10);
  const str = locale === 'en' ? String(mb) : String(mb).replace('.', ',');
  return locale === 'en' ? `${str} MB` : `${str} Mo`;
}

function describeOcrStatus(status: OcrEngineStatus, locale: Locale): string {
  switch (status.phase) {
    case 'unloaded':
      return tr(
        locale,
        'Tiny OCR non chargé. Les PDF natifs (texte sélectionnable) fonctionnent déjà sans modèle ; liez un dossier Tiny OCR (1,8 Mo) pour lire les images et PDF scannés.',
        'Tiny OCR not loaded. Native digital PDFs already work with zero model; link a local Tiny OCR folder (1.8 MB) to read images and scanned PDFs.',
      );
    case 'loading':
      return tr(
        locale,
        `Chargement local de « ${status.modelName ?? 'Tiny OCR'} »…`,
        `Loading local model “${status.modelName ?? 'Tiny OCR'}”…`,
      );
    case 'ready': {
      const backendLabel = status.backend === 'webgpu' ? 'WebGPU' : 'WASM (CPU)';
      const opfsLabel = status.cachedInOpfs
        ? tr(locale, ', mémorisé en cache OPFS', ', cached in OPFS')
        : '';
      return tr(
        locale,
        `Prêt : ${status.modelName ?? 'Tiny OCR'} · ${backendLabel} · ${String(status.charsetSize)} caractères · ${formatSizeMb(status.totalBytes, locale)}${opfsLabel}.`,
        `Ready: ${status.modelName ?? 'Tiny OCR'} · ${backendLabel} · ${String(status.charsetSize)} characters · ${formatSizeMb(status.totalBytes, locale)}${opfsLabel}.`,
      );
    }
    case 'error':
      return tr(
        locale,
        `Erreur : ${status.lastError ?? 'échec du chargement local.'}`,
        `Error: ${status.lastError ?? 'local load failed.'}`,
      );
  }
}

/** Construit le contenu de la modale « Tiny OCR local ». */
export function buildOcrModal(deps: OcrModalDeps): ModalContent {
  const locale = deps.app.snapshot().prefs.locale;

  const container = el('div', { class: 'ner-modal' });
  const statusBox = el('p', {
    class: 'note',
    text: describeOcrStatus(deps.ocr.status(), locale),
  });
  const sharedWasmNote = el('p', { class: 'muted', attrs: { hidden: true } });
  const actionRow = el('div', { class: 'ner-modal__actions' });

  const persistCheckbox = el('input', { attrs: { type: 'checkbox' } });
  persistCheckbox.checked = true;

  const folderInput = el('input', {
    class: 'sr-only',
    attrs: {
      type: 'file',
      multiple: true,
      webkitdirectory: '',
      'aria-label': tr(
        locale,
        'Sélectionner un dossier modèle Tiny OCR local',
        'Select a local Tiny OCR model folder',
      ),
    },
  });

  const renderActions = (status: OcrEngineStatus, hasCache: boolean): void => {
    statusBox.textContent = describeOcrStatus(status, locale);
    statusBox.className = status.phase === 'error' ? 'note note--warning' : 'note';

    const buttons: HTMLElement[] = [
      button(tr(locale, 'Lier un dossier Tiny OCR…', 'Link Tiny OCR folder…'), {
        class: 'btn btn--primary btn--small',
        dataset: { ocrAction: 'pick-folder' },
        onClick: () => {
          folderInput.click();
        },
      }),
    ];

    if (hasCache && status.phase !== 'ready' && status.phase !== 'loading') {
      buttons.push(
        button(tr(locale, 'Recharger depuis le cache OPFS', 'Reload from OPFS cache'), {
          class: 'btn btn--small',
          dataset: { ocrAction: 'load-cache' },
          onClick: () => {
            void (async () => {
              const next = await deps.ocr.tryLoadFromCache();
              deps.announcer.announce(describeOcrStatus(next, locale));
            })();
          },
        }),
      );
    }

    if (status.phase === 'ready') {
      buttons.push(
        button(tr(locale, 'Décharger de la mémoire', 'Unload from memory'), {
          class: 'btn btn--small',
          dataset: { ocrAction: 'unload' },
          onClick: () => {
            deps.ocr.unload();
            deps.announcer.announce(
              tr(locale, 'Modèle Tiny OCR déchargé.', 'Tiny OCR model unloaded.'),
            );
          },
        }),
      );
    }

    if (hasCache || status.cachedInOpfs) {
      buttons.push(
        button(tr(locale, 'Vider le cache OPFS OCR', 'Clear OCR OPFS cache'), {
          class: 'btn btn--small btn--danger',
          dataset: { ocrAction: 'clear-cache' },
          onClick: () => {
            void (async () => {
              await deps.ocr.clearCache();
              deps.announcer.announce(
                tr(locale, 'Cache OPFS OCR vidé.', 'OCR OPFS cache cleared.'),
              );
              renderActions(deps.ocr.status(), false);
            })();
          },
        }),
      );
    }

    replaceChildren(actionRow, ...buttons);
  };

  let cachedState = false;
  const unsubscribe = deps.ocr.subscribe((next) => {
    if (!container.isConnected) {
      unsubscribe();
      return;
    }
    if (next.cachedInOpfs) cachedState = true;
    renderActions(next, cachedState);
  });

  void Promise.all([deps.ocr.hasCachedModel(), deps.ocr.hasCachedWasm()]).then(
    ([hasModel, hasWasm]) => {
      cachedState = hasModel;
      if (hasWasm) {
        sharedWasmNote.hidden = false;
        sharedWasmNote.textContent = tr(
          locale,
          `Binaire WASM déjà présent en cache local OPFS (${OCR_WASM_FILENAME}) : vous n’avez besoin que des fichiers du modèle OCR.`,
          `WASM binary already cached locally in OPFS (${OCR_WASM_FILENAME}): you only need the OCR model files.`,
        );
      }
      renderActions(deps.ocr.status(), cachedState);
    },
  );

  folderInput.addEventListener('change', () => {
    const selected = folderInput.files === null ? [] : [...folderInput.files];
    folderInput.value = '';
    if (selected.length === 0) return;
    void (async () => {
      const next = await deps.ocr.loadFromFiles(selected, {
        persistInOpfs: persistCheckbox.checked,
      });
      deps.announcer.announce(describeOcrStatus(next, locale));
    })();
  });

  const persistLabel = el(
    'label',
    { class: 'checkbox' },
    persistCheckbox,
    tr(
      locale,
      'Mémoriser ce modèle dans le cache local du navigateur (OPFS)',
      'Remember this model in browser local storage (OPFS)',
    ),
  );

  const profileCards = OCR_PROFILES.map((profile) => {
    const cliCommand = `npm run ocr:download -- --model ${profile.id} --out ./modele-ocr`;
    const copyCli = button(tr(locale, 'Copier la commande', 'Copy command'), {
      class: 'btn btn--small',
      onClick: () => {
        void copyToClipboard(cliCommand, locale).then((outcome) => {
          deps.announcer.announce(
            outcome.ok
              ? tr(locale, 'Commande copiée.', 'Command copied.')
              : outcome.reason,
          );
        });
      },
    });

    return el(
      'div',
      { class: 'ner-profile' },
      el(
        'div',
        { class: 'ner-profile__head' },
        el('strong', {
          text:
            profile.recommended
              ? `${profile.name} — ${tr(locale, 'Recommandé', 'Recommended')}`
              : profile.name,
        }),
        el('span', { class: 'counter', text: `${profile.license} · ~${String(profile.approxSizeMb)} Mo` }),
      ),
      el('p', { class: 'muted', text: formatOcrProfileSummary(profile, locale) }),
      el(
        'div',
        { class: 'ner-profile__row' },
        el('code', { text: cliCommand }),
        copyCli,
      ),
      el(
        'p',
        { class: 'muted' },
        tr(
          locale,
          `Fichiers attendus : ${profile.requiredFiles.join(', ')}`,
          `Required files: ${profile.requiredFiles.join(', ')}`,
        ),
      ),
    );
  });

  const copyWasmPath = button(tr(locale, 'Copier le chemin WASM', 'Copy WASM path'), {
    class: 'btn btn--small',
    onClick: () => {
      void copyToClipboard(NER_WASM_UNPKG_PATH, locale).then((outcome) => {
        deps.announcer.announce(
          outcome.ok
            ? tr(locale, 'Chemin WASM copié.', 'WASM path copied.')
            : outcome.reason,
        );
      });
    },
  });

  const manualGuide = el(
    'details',
    { class: 'coverage' },
    el('summary', {
      class: 'coverage__summary',
      text: tr(
        locale,
        'Installation manuelle sans ligne de commande (pas à pas)',
        'Manual installation without CLI (step by step)',
      ),
    }),
    el(
      'p',
      { class: 'note' },
      tr(
        locale,
        'Le plus simple : téléchargez un pack tout-en-un prêt à dézipper (« occulter-ocr-sumo-tiny-pack.zip » ou « occulter-ocr-ppocrv5-latin-pack.zip », moteur WASM inclus) depuis la page Releases : ',
        'Easiest option: download a ready-to-unzip all-in-one pack (“occulter-ocr-sumo-tiny-pack.zip” or “occulter-ocr-ppocrv5-latin-pack.zip”, WASM runtime included) from the Releases page: ',
      ),
      el('code', { class: 'mono', text: 'github.com/exargun/occulter-ai/releases' }),
      '.',
    ),
    el(
      'ol',
      { class: 'csv-list' },
      el('li', {
        text: tr(
          locale,
          'Créez un dossier local vide (ex. « modele-ocr ») sur votre ordinateur.',
          'Create an empty local folder (e.g. “ocr-model”) on your computer.',
        ),
      }),
      el(
        'li',
        {},
        tr(
          locale,
          'Pour SumoOCR tiny (1,8 Mo, recommandé), téléchargez les 4 fichiers dans ce dossier depuis : ',
          'For SumoOCR tiny (1.8 MB, recommended), download the 4 files into that folder from: ',
        ),
        el('code', {
          text: (OCR_PROFILES[0]?.manualDownloadPaths ?? []).join(' · '),
        }),
      ),
      el(
        'li',
        {},
        tr(
          locale,
          `Ajoutez le moteur WebAssembly (${OCR_WASM_FILENAME}) dans le même dossier (inutile si vous l’avez déjà mis en cache OPFS via le NER) : `,
          `Add the WebAssembly runtime (${OCR_WASM_FILENAME}) to the same folder (not needed if already cached in OPFS via NER): `,
        ),
        el('code', { text: NER_WASM_UNPKG_PATH }),
        ' ',
        copyWasmPath,
      ),
      el('li', {
        text: tr(
          locale,
          'Cliquez sur « Lier un dossier Tiny OCR… » ci-dessus et choisissez ce dossier.',
          'Click “Link Tiny OCR folder…” above and select that folder.',
        ),
      }),
    ),
  );

  const ocrDisclaimer = el('p', {
    class: 'note note--warning',
    text: tr(
      locale,
      'Avertissement OCR : la précision d’extraction dépend directement du modèle OCR sélectionné et de la qualité du document (résolution, contraste, tableaux, écriture manuscrite). Une erreur de lecture peut faire manquer une donnée sensible à l’analyse automatique : relisez toujours le texte extrait avant de le copier vers une IA.',
      'OCR disclaimer: extraction accuracy depends directly on the selected OCR model and source quality (resolution, contrast, tables, handwriting). Misread characters can cause automatic detection to miss sensitive data: always review extracted text before copying to an AI.',
    ),
  });

  const customModelCard = el(
    'div',
    { class: 'ner-profile' },
    el(
      'div',
      { class: 'ner-profile__head' },
      el('strong', {
        text: tr(
          locale,
          'Autre modèle ONNX ou modèle interne (DSI)',
          'Other ONNX model or internal IT-supplied model',
        ),
      }),
      el('span', { class: 'counter', text: 'DBNet + CTC (ONNX)' }),
    ),
    el('p', {
      class: 'muted',
      text: tr(
        locale,
        'Les deux profils ci-dessus sont des recommandations Apache 2.0 prêtes à l’emploi, mais Occulter n’est pas limité à ces deux modèles. Toute DSI ou tout utilisateur peut charger un autre modèle ONNX compatible DBNet + CTC (autres langues PP-OCRv3/v4/v5 ou modèle interne fine-tuné sur vos documents métier) depuis un dossier local contenant un détecteur (*det*.onnx ou inference.onnx), un reconnaisseur (*rec*.onnx) et son dictionnaire (dict.txt ou rec.classes.json).',
        'The two profiles above are ready-to-use Apache 2.0 recommendations, but Occulter is not locked to them. Any IT team or user can load another DBNet + CTC compatible ONNX model (other PP-OCRv3/v4/v5 languages or an internally fine-tuned domain model) from a local folder containing a detector (*det*.onnx or inference.onnx), a recognizer (*rec*.onnx), and its charset (dict.txt or rec.classes.json).',
      ),
    }),
    el(
      'p',
      { class: 'muted' },
      tr(
        locale,
        'Optionnel : ajoutez un fichier config.json pour déclarer le nom affiché et les paramètres du reconnaisseur — exemple : ',
        'Optional: include a config.json file to declare the display name and recognizer parameters — example: ',
      ),
      el('code', { text: '{"name":"OCR Interne","H":48,"time_stride":8,"preferred_backend":"webgpu"}' }),
      tr(
        locale,
        '. Les architectures différentes (VLM, TrOCR, fichiers .traineddata Tesseract) ne sont pas prises en charge sans adaptateur dédié.',
        '. Different architectures (VLMs, TrOCR, Tesseract .traineddata files) are not supported without a dedicated adapter.',
      ),
    ),
  );

  renderActions(deps.ocr.status(), cachedState);

  container.append(
    el('p', {
      text: tr(
        locale,
        'Les PDF natifs (texte sélectionnable) sont lus localement sans aucun modèle. Pour les scans et images (PNG, JPEG, WebP), Occulter peut exécuter un Tiny OCR local en WebAssembly/WebGPU dans un Worker isolé, sans aucune requête réseau (connect-src ’none’ intact).',
        'Digital PDFs (selectable text) are read locally with zero model required. For scans and images (PNG, JPEG, WebP), Occulter can run a local Tiny OCR engine in WebAssembly/WebGPU inside an isolated Worker, with zero network requests (connect-src ’none’ preserved).',
      ),
    }),
    ocrDisclaimer,
    statusBox,
    sharedWasmNote,
    persistLabel,
    folderInput,
    actionRow,
    el('h3', {
      class: 'panel__title',
      text: tr(locale, 'Profils Tiny OCR recommandés (Apache 2.0)', 'Recommended Tiny OCR profiles (Apache 2.0)'),
    }),
    ...profileCards,
    customModelCard,
    manualGuide,
  );

  return {
    title: tr(locale, 'Tiny OCR local (PDF scannés & images)', 'Local Tiny OCR (scanned PDFs & images)'),
    body: [container],
  };
}
