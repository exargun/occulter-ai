/**
 * Contrat d'un moteur OCR local. Le Lot 1 ne telecharge ni n'execute aucun
 * modele : ce fichier ne contient que des types et une classe d'erreur, pour
 * que le branchement d'un vrai moteur WebGPU au Lot 2 soit purement additif
 * et ne demande aucune refonte de `src/core/`.
 *
 * Point de jonction avec le coeur metier : `recognize` rend un
 * `StructuredDocument`, exactement l'entree de `anonymizeDocument()`. Il n'y a
 * donc qu'un seul moteur d'anonymisation a auditer, OCR ou pas.
 */

import type { StructuredDocument } from '../core/types.ts';
import type { HardwareCapabilities } from './capabilities.ts';

/**
 * Etat des poids du modele dans le cache local.
 *
 * `downloading` existe au contrat mais reste inatteignable en Lot 1 : la CSP
 * `connect-src 'none'` interdit tout telechargement. L'etat est declare ici
 * pour que l'interface du Lot 2 n'ait pas a changer de forme.
 */
export type ModelStatus =
  | { readonly state: 'absent' }
  | {
      readonly state: 'downloading';
      readonly receivedBytes: number;
      /** `null` quand le serveur n'annonce pas de `Content-Length`. */
      readonly totalBytes: number | null;
    }
  | { readonly state: 'ready'; readonly sizeBytes: number; readonly version: string }
  | { readonly state: 'error'; readonly message: string };

export interface OcrProgress {
  readonly phase: 'probe' | 'download' | 'warmup' | 'recognize';
  /** Avancement dans [0, 1], ou null si inconnu. */
  readonly ratio: number | null;
  readonly message: string;
}

export type OcrInput =
  | { readonly kind: 'image'; readonly data: Blob }
  | { readonly kind: 'pdf'; readonly data: Blob }
  | { readonly kind: 'bitmap'; readonly data: ImageBitmap };

export interface RecognizeOptions {
  /** Etiquettes BCP 47, par ordre de preference. */
  readonly languages?: readonly string[];
  readonly signal?: AbortSignal;
}

export interface OcrEngineAdapter {
  /** Identifiant stable de l'implementation, pour journal et diagnostic. */
  readonly id: string;
  probeCapabilities(): Promise<HardwareCapabilities>;
  getModelStatus(): Promise<ModelStatus>;
  initialize(onProgress?: (p: OcrProgress) => void): Promise<void>;
  recognize(input: OcrInput, options?: RecognizeOptions): Promise<StructuredDocument>;
  dispose(): Promise<void>;
}

/**
 * Erreur levee par un adaptateur dont la fonctionnalite arrive au Lot 2.
 *
 * Type d'erreur distinct et non `Error` nu : l'interface doit pouvoir
 * distinguer « pas encore implemente » (message d'information) d'une vraie
 * panne de reconnaissance (message d'echec).
 */
export class OcrNotAvailableError extends Error {
  /** Lot qui apportera la fonctionnalite. */
  readonly lot = 2;

  constructor(message: string) {
    super(message);
    // `name` est pose explicitement : la minification des noms de classe
    // rendrait `this.constructor.name` inutilisable en production.
    this.name = 'OcrNotAvailableError';
  }
}
