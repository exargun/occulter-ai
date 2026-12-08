/**
 * Modale de configuration du NER local (WebGPU / WASM, 100 % hors reseau).
 *
 * Principes :
 *  - Debrayable en un clic (`prefs.nerEnabled`), desactive par defaut.
 *  - Zero requete reseau (`connect-src 'none'` intouche) : le modele se charge
 *    depuis un dossier local selectionne par l'utilisateur (`webkitdirectory`)
 *    ou depuis le cache OPFS local (uniquement apres opt-in explicite).
 *  - Suggestions uniquement : ne remplace jamais le texte sans validation.
 *  - Zero `https://` dans le rendu (chemins nus copiables).
 */

import type { Locale } from '../../core/types.ts';
import { copyToClipboard } from '../../core/clipboard-payload.ts';
import { probeCapabilities, type HardwareCapabilities } from '../../ocr/capabilities.ts';
import {
  NER_MODEL_PROFILES,
  NER_WASM_FILENAME,
  NER_WASM_UNPKG_PATH,
} from '../../ner/catalog.ts';
import type { NerEngine, NerEngineStatus } from '../../ner/ner-engine.ts';
import type { AppController } from '../app-controller.ts';
import type { Announcer } from '../a11y.ts';
import { button, el, replaceChildren } from '../dom.ts';
import { tr } from '../i18n.ts';
import type { ModalContent } from './modal-host.ts';

export interface NerModalDeps {
  readonly app: AppController;
  readonly ner: NerEngine;
  readonly announcer: Announcer;
}

function formatSizeMb(bytes: number, locale: Locale): string {
  const mb = Math.max(1, Math.round(bytes / (1024 * 1024)));
  return locale === 'en' ? `${String(mb)} MB` : `${String(mb)} Mo`;
}

function describeStatus(status: NerEngineStatus, locale: Locale): string {
  switch (status.phase) {
    case 'unloaded':
      return tr(
        locale,
        'Aucun modèle chargé en mémoire.',
        'No model loaded in memory.',
      );
    case 'loading':
      return tr(
        locale,
        `Chargement local de « ${status.modelName ?? 'modèle'} »…`,
        `Loading local model “${status.modelName ?? 'model'}”…`,
      );
    case 'ready': {
      const backendLabel = status.backend === 'webgpu' ? 'WebGPU' : 'WASM (CPU)';
      const opfsLabel = status.cachedInOpfs
        ? tr(locale, ', mémorisé en cache OPFS', ', cached in OPFS')
        : '';
      return tr(
        locale,
        `Prêt : ${status.modelName ?? 'modèle'} · ${backendLabel} · ${String(status.labelCount)} étiquettes · ${formatSizeMb(status.totalBytes, locale)}${opfsLabel}.`,
        `Ready: ${status.modelName ?? 'model'} · ${backendLabel} · ${String(status.labelCount)} labels · ${formatSizeMb(status.totalBytes, locale)}${opfsLabel}.`,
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

function describeHardware(caps: HardwareCapabilities | null, locale: Locale): string {
  if (caps === null) {
    return tr(locale, 'Sonde matérielle en cours…', 'Probing hardware…');
  }
  if (caps.webgpu) {
    const adapter = caps.webgpuAdapterInfo === null ? '' : ` (${caps.webgpuAdapterInfo})`;
    return tr(
      locale,
      `WebGPU disponible${adapter} — accélération GPU locale utilisée en priorité.`,
      `WebGPU available${adapter} — local GPU acceleration used first.`,
    );
  }
  if (caps.webWorker) {
    return tr(
      locale,
      'WebGPU indisponible — repli automatique sur WebAssembly (CPU) dans un Worker isolé.',
      'WebGPU unavailable — automatic WebAssembly (CPU) fallback in an isolated Worker.',
    );
  }
  return tr(
    locale,
    'Ce navigateur ne dispose ni de WebGPU ni de Web Worker : le NER local ne peut pas s’exécuter.',
    'This browser lacks both WebGPU and Web Workers: local NER cannot run.',
  );
}

/** Construit le contenu de la modale « NER local » (WebGPU / WASM). */
export function buildNerModal(deps: NerModalDeps): ModalContent {
  const locale = deps.app.snapshot().prefs.locale;

  const container = el('div', { class: 'ner-modal' });
  const hwNote = el('p', { class: 'muted', text: describeHardware(null, locale) });
  const statusBox = el('p', {
    class: 'note',
    text: describeStatus(deps.ner.status(), locale),
  });
  const opfsRow = el('div', { class: 'ner-modal__actions' });

  const enableCheckbox = el('input', { attrs: { type: 'checkbox' } });
  enableCheckbox.checked = deps.app.snapshot().prefs.nerEnabled;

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
        'Sélectionner un dossier modèle NER local',
        'Select a local NER model folder',
      ),
    },
  });

  const renderOpfsActions = (status: NerEngineStatus, hasCache: boolean): void => {
    statusBox.textContent = describeStatus(status, locale);
    statusBox.className = status.phase === 'error' ? 'note note--warning' : 'note';

    const buttons: HTMLElement[] = [
      button(
        tr(locale, 'Lier un dossier modèle local…', 'Link local model folder…'),
        {
          class: 'btn btn--primary btn--small',
          dataset: { nerAction: 'pick-folder' },
          onClick: () => {
            folderInput.click();
          },
        },
      ),
    ];

    if (hasCache && status.phase !== 'ready' && status.phase !== 'loading') {
      buttons.push(
        button(
          tr(locale, 'Recharger depuis le cache OPFS', 'Reload from OPFS cache'),
          {
            class: 'btn btn--small',
            dataset: { nerAction: 'load-cache' },
            onClick: () => {
              void (async () => {
                const next = await deps.ner.tryLoadFromCache();
                deps.announcer.announce(describeStatus(next, locale));
              })();
            },
          },
        ),
      );
    }

    if (status.phase === 'ready') {
      buttons.push(
        button(tr(locale, 'Décharger de la RAM', 'Unload from RAM'), {
          class: 'btn btn--small',
          dataset: { nerAction: 'unload' },
          onClick: () => {
            deps.ner.unload();
            deps.announcer.announce(
              tr(locale, 'Modèle NER déchargé de la mémoire.', 'NER model unloaded from memory.'),
            );
          },
        }),
      );
    }

    if (hasCache || status.cachedInOpfs) {
      buttons.push(
        button(tr(locale, 'Oublier le cache OPFS', 'Clear OPFS cache'), {
          class: 'btn btn--small btn--danger',
          dataset: { nerAction: 'clear-cache' },
          onClick: () => {
            void (async () => {
              await deps.ner.clearCache();
              cachedFlag = false;
              renderOpfsActions(deps.ner.status(), false);
              deps.announcer.announce(
                tr(
                  locale,
                  'Modèle NER effacé du cache OPFS.',
                  'NER model cleared from OPFS cache.',
                ),
              );
            })();
          },
        }),
      );
    }

    replaceChildren(opfsRow, ...buttons);
  };

  let cachedFlag = deps.ner.status().cachedInOpfs;
  renderOpfsActions(deps.ner.status(), cachedFlag);

  const unsubscribe = deps.ner.subscribe((st) => {
    if (!container.isConnected) {
      unsubscribe();
      return;
    }
    if (st.cachedInOpfs) cachedFlag = true;
    renderOpfsActions(st, cachedFlag);
  });

  enableCheckbox.addEventListener('change', () => {
    const enabled = enableCheckbox.checked;
    deps.app.setPreferences({ nerEnabled: enabled });
    if (!enabled) {
      deps.ner.unload();
      deps.announcer.announce(
        tr(
          locale,
          'NER local désactivé : seule la détection déterministe reste active.',
          'Local NER disabled: deterministic scan only.',
        ),
      );
    } else {
      deps.announcer.announce(
        tr(
          locale,
          'NER local activé : les entités détectées seront proposées en suggestions à valider.',
          'Local NER enabled: detected entities will appear as suggestions to review.',
        ),
      );
      if (deps.ner.status().phase === 'unloaded' && cachedFlag) {
        void deps.ner.tryLoadFromCache();
      }
    }
  });

  folderInput.addEventListener('change', () => {
    const files = folderInput.files === null ? [] : [...folderInput.files];
    folderInput.value = '';
    if (files.length === 0) return;
    void (async () => {
      const next = await deps.ner.loadFromFiles(files, {
        persistToOpfs: persistCheckbox.checked,
      });
      if (next.phase === 'ready') {
        if (!enableCheckbox.checked) {
          enableCheckbox.checked = true;
          deps.app.setPreferences({ nerEnabled: true });
        }
        deps.announcer.announce(describeStatus(next, locale));
      } else {
        deps.announcer.alert(describeStatus(next, locale));
      }
    })();
  });

  void probeCapabilities().then((caps) => {
    if (!container.isConnected) return;
    hwNote.textContent = describeHardware(caps, locale);
  });

  // On ne consulte OPFS qu'ici (ouverture explicite de la modale par l'utilisateur,
  // jamais au chargement de la page — invariant 3).
  void deps.ner.hasCachedModel().then((has) => {
    if (!container.isConnected) return;
    cachedFlag = has;
    renderOpfsActions(deps.ner.status(), has);
  });

  const copyCommand = (cmd: string, labelFr: string, labelEn: string): HTMLButtonElement =>
    button(tr(locale, 'Copier', 'Copy'), {
      class: 'btn btn--small',
      onClick: () => {
        void copyToClipboard(cmd, locale).then((outcome) => {
          if (outcome.ok) {
            deps.announcer.announce(tr(locale, `${labelFr} copié.`, `${labelEn} copied.`));
          }
        });
      },
    });

  const profileCards = NER_MODEL_PROFILES.map((profile) => {
    const cliCmd = `npm run ner:download -- ${profile.id} ./ner-${profile.id}`;
    return el(
      'div',
      { class: 'ner-profile' },
      el(
        'div',
        { class: 'ner-profile__head' },
        el('strong', { text: profile.name }),
        el('span', {
          class: 'counter',
          text: `${profile.license} · ~${String(profile.approxSizeMb)} ${locale === 'en' ? 'MB' : 'Mo'}${profile.recommended ? tr(locale, ' · recommandé', ' · recommended') : ''}`,
        }),
      ),
      el('p', {
        class: 'muted',
        text: locale === 'en' ? profile.summaryEn : profile.summaryFr,
      }),
      el(
        'div',
        { class: 'ner-profile__row' },
        el('code', { class: 'mono', text: profile.repoPath }),
        copyCommand(profile.repoPath, 'Chemin Hugging Face', 'Hugging Face path'),
      ),
      el(
        'div',
        { class: 'ner-profile__row' },
        el('code', { class: 'mono', text: cliCmd }),
        copyCommand(cliCmd, 'Commande CLI', 'CLI command'),
      ),
      el(
        'p',
        { class: 'muted' },
        el('strong', {
          text: tr(locale, 'Fichiers requis dans le dossier : ', 'Required files in folder: '),
        }),
        el('code', { class: 'mono', text: profile.files.join(', ') }),
      ),
    );
  });

  const manualGuide = el(
    'details',
    { class: 'coverage' },
    el('summary', {
      class: 'coverage__summary',
      text: tr(
        locale,
        'Installation manuelle pas à pas (sans Node.js ni terminal)',
        'Manual step-by-step setup (no Node.js or terminal required)',
      ),
    }),
    el(
      'p',
      { class: 'note' },
      tr(
        locale,
        'Le plus simple : téléchargez le pack tout-en-un « occulter-ner-nym-q4-pack.zip » (modèle + moteur WASM + SHA256SUMS.txt) depuis la page Releases : ',
        'Easiest option: download the all-in-one “occulter-ner-nym-q4-pack.zip” pack (model + WASM runtime + SHA256SUMS.txt) from the Releases page: ',
      ),
      el('code', { class: 'mono', text: 'github.com/exargun/occulter-ai/releases' }),
      tr(locale, ', dézippez-le, puis liez le dossier.', ', unzip it, then link the folder.'),
    ),
    el(
      'ol',
      { class: 'csv-list' },
      el('li', {
        text: tr(
          locale,
          'Créez un dossier vide sur votre ordinateur (ex. ner-nym-q4).',
          'Create an empty folder on your computer (e.g. ner-nym-q4).',
        ),
      }),
      el('li', {
        text: tr(
          locale,
          'Sur la page Hugging Face du modèle choisi, téléchargez à la racine config.json et tokenizer.json.',
          'On the chosen model’s Hugging Face page, download config.json and tokenizer.json from the root.',
        ),
      }),
      el('li', {
        text: tr(
          locale,
          'Dans le sous-dossier onnx/, téléchargez model_q4.onnx ET model_q4.onnx_data (pour nym-q4 ; ou uniquement model_quantized.onnx pour mbert-q8) et placez-les dans votre dossier.',
          'Inside the onnx/ subfolder, download model_q4.onnx AND model_q4.onnx_data (for nym-q4; or only model_quantized.onnx for mbert-q8) and place them in your folder.',
        ),
      }),
      el(
        'li',
        {},
        tr(
          locale,
          `Téléchargez le moteur WebAssembly (${NER_WASM_FILENAME}) dans le même dossier : `,
          `Download the WebAssembly runtime (${NER_WASM_FILENAME}) into the same folder: `,
        ),
        el(
          'div',
          { class: 'ner-profile__row' },
          el('code', { class: 'mono', text: NER_WASM_UNPKG_PATH }),
          copyCommand(NER_WASM_UNPKG_PATH, 'Chemin WASM', 'WASM path'),
        ),
      ),
      el('li', {
        text: tr(
          locale,
          'Revenez ici, cochez « Mémoriser dans le cache OPFS » (pour ne le faire qu’une seule fois), puis cliquez sur « Lier un dossier modèle local… ».',
          'Come back here, check “Remember in OPFS cache” (to do this only once), then click “Link local model folder…”.',
        ),
      }),
    ),
  );

  container.append(
    el(
      'p',
      { class: 'note note--warning' },
      el('strong', {
        text: tr(locale, 'Suggestions uniquement : ', 'Suggestions only: '),
      }),
      tr(
        locale,
        'le NER local repère des noms, sociétés ou adresses possibles et les ajoute à la liste des suggestions à valider. Il n’est ni infaillible ni obligatoire, et ne modifie jamais le texte automatiquement.',
        'local NER spots candidate names, organizations, or addresses and adds them to the reviewable suggestions list. It is neither infallible nor mandatory, and never modifies text automatically.',
      ),
    ),
    el(
      'label',
      { class: 'checkbox' },
      enableCheckbox,
      tr(
        locale,
        'Activer le NER local lors de « Analyser (local) » (débrayable à tout moment)',
        'Enable local NER during “Scan (local)” (toggleable anytime)',
      ),
    ),
    hwNote,
    statusBox,
    folderInput,
    el(
      'label',
      { class: 'checkbox' },
      persistCheckbox,
      tr(
        locale,
        'Mémoriser le dossier modèle dans le cache OPFS de ce navigateur (évite de le resélectionner)',
        'Remember model folder in this browser’s OPFS cache (avoids re-linking each visit)',
      ),
    ),
    opfsRow,
    el('h3', {
      text: tr(
        locale,
        'Préparer un dossier modèle hors ligne (0 requête dans le navigateur)',
        'Prepare an offline model folder (zero browser requests)',
      ),
    }),
    el('p', {
      class: 'muted',
      text: tr(
        locale,
        'Pour préserver connect-src \'none\', Occulter ne télécharge jamais de modèle depuis le navigateur. Utilisez la commande CLI ci-dessous ou suivez l’installation manuelle pas à pas.',
        'To preserve connect-src \'none\', Occulter never downloads models from the browser. Use the CLI command below or follow the manual step-by-step setup.',
      ),
    }),
    manualGuide,
    ...profileCards,
  );

  return {
    title: tr(locale, 'NER local (WebGPU / WASM)', 'Local NER (WebGPU / WASM)'),
    body: [container],
  };
}
