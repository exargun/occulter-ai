/**
 * ===========================================================================
 * ZONE A TROUS ASSUMEE — l'une des deux seules du projet.
 * ===========================================================================
 *
 * L'autre est `src/config/legal.ts` (`[A COMPLETER AVANT MISE EN PROD]`).
 *
 * Cet adaptateur **n'execute aucune reconnaissance** et n'en executera pas en
 * Lot 1. Il existe pour que le contrat `OcrEngineAdapter` soit instancie et
 * verifie des maintenant, que l'interface puisse deja afficher l'etat reel du
 * materiel, et que le Lot 2 n'ait qu'a fournir une seconde implementation sans
 * toucher a `src/core/`.
 *
 * Ce qui est **reel** ici :
 *   - `probeCapabilities` delegue a la vraie sonde materielle ;
 *   - `getModelStatus` dit la verite : aucun modele n'est present.
 *
 * Ce qui est **absent** et leve `OcrNotAvailableError` :
 *   - `initialize` : il n'y a ni poids a charger ni pipeline a chauffer, et la
 *     CSP `connect-src 'none'` interdirait de les telecharger ;
 *   - `recognize` : aucune inference.
 *
 * Aucun `fetch`, aucun import de modele, aucune dependance npm.
 */

import type { StructuredDocument } from '../core/types.ts';
import type { HardwareCapabilities } from './capabilities.ts';
import { probeCapabilities } from './capabilities.ts';
import type {
  ModelStatus,
  OcrEngineAdapter,
  OcrInput,
  OcrProgress,
  RecognizeOptions,
} from './ocr-adapter.ts';
import { OcrNotAvailableError } from './ocr-adapter.ts';

/** Etiquette commune aux messages d'indisponibilite. */
const LOT2 = 'Le moteur OCR local WebGPU arrive au Lot 2.';

export class StubWebGpuOcrAdapter implements OcrEngineAdapter {
  readonly id = 'stub-webgpu';

  /** Sonde reelle : c'est la seule capacite effective de cet adaptateur. */
  probeCapabilities(): Promise<HardwareCapabilities> {
    return probeCapabilities();
  }

  /**
   * Toujours `absent` : aucun poids n'est distribue avec l'application, et
   * rien ne peut en telecharger sous `connect-src 'none'`.
   */
  getModelStatus(): Promise<ModelStatus> {
    return Promise.resolve({ state: 'absent' });
  }

  initialize(onProgress?: (p: OcrProgress) => void): Promise<void> {
    // La phase de sonde est le seul jalon honnete que cet adaptateur atteigne :
    // il la signale avant d'echouer, pour que l'interface du Lot 2 n'ait pas a
    // changer de sequence d'evenements.
    onProgress?.({
      phase: 'probe',
      ratio: null,
      message: 'Sonde matérielle effectuée ; aucun modèle à charger en Lot 1.',
    });
    return Promise.reject(
      new OcrNotAvailableError(
        `Initialisation OCR indisponible : aucun modèle n'est embarqué en Lot 1, et la CSP « connect-src 'none' » interdit tout téléchargement. ${LOT2}`,
      ),
    );
  }

  recognize(input: OcrInput, options?: RecognizeOptions): Promise<StructuredDocument> {
    const langues = options?.languages?.join(', ') ?? 'non précisées';
    return Promise.reject(
      new OcrNotAvailableError(
        `Reconnaissance OCR indisponible (entrée « ${input.kind} », langues : ${langues}). ${LOT2}`,
      ),
    );
  }

  /** Rien a liberer : aucun contexte GPU n'a jamais ete cree. */
  dispose(): Promise<void> {
    return Promise.resolve();
  }
}
