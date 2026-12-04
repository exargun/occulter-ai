/**
 * Worker OCR — stub type et compilable (Lot 1).
 *
 * Le worker existe des maintenant pour figer le **protocole de messages** :
 * c'est la frontiere la plus couteuse a changer apres coup, puisqu'elle
 * traverse deux contextes d'execution. Le Lot 2 remplacera le corps du
 * gestionnaire, pas la forme des messages.
 *
 * En Lot 1, toute requete recoit `unavailable`. Aucun import de modele, aucun
 * `fetch` : la CSP de production est `connect-src 'none'`, et un worker n'y
 * echappe pas.
 */

import type { HardwareCapabilities } from '../ocr/capabilities.ts';
import type { OcrInput, OcrProgress } from '../ocr/ocr-adapter.ts';
import type { StructuredDocument } from '../core/types.ts';

/** Requete du thread principal vers le worker. `id` correle la reponse. */
export type OcrWorkerRequest =
  | { readonly kind: 'probe'; readonly id: string }
  | { readonly kind: 'initialize'; readonly id: string }
  | {
      readonly kind: 'recognize';
      readonly id: string;
      readonly input: OcrInput;
      readonly languages?: readonly string[];
    }
  | { readonly kind: 'dispose'; readonly id: string };

/** Reponse du worker. `id` reprend celui de la requete, `''` si illisible. */
export type OcrWorkerResponse =
  | {
      readonly kind: 'capabilities';
      readonly id: string;
      readonly capabilities: HardwareCapabilities;
    }
  | { readonly kind: 'progress'; readonly id: string; readonly progress: OcrProgress }
  | {
      readonly kind: 'result';
      readonly id: string;
      readonly document: StructuredDocument;
    }
  | {
      readonly kind: 'unavailable';
      readonly id: string;
      readonly lot: 2;
      readonly message: string;
    }
  | { readonly kind: 'error'; readonly id: string; readonly message: string };

/** Les deux sens du protocole, pour un import unique cote appelant. */
export interface OcrWorkerProtocol {
  readonly request: OcrWorkerRequest;
  readonly response: OcrWorkerResponse;
}

/** Partie commune a toutes les requetes : un `kind` connu et un `id`. */
export interface OcrWorkerEnvelope {
  readonly kind: OcrWorkerRequest['kind'];
  readonly id: string;
}

function isRequestKind(value: unknown): value is OcrWorkerRequest['kind'] {
  return (
    value === 'probe' ||
    value === 'initialize' ||
    value === 'recognize' ||
    value === 'dispose'
  );
}

/**
 * Valide l'enveloppe d'un message entrant. `event.data` arrive en `unknown` :
 * un worker ne fait aucune hypothese sur ce qu'on lui poste, meme depuis sa
 * propre page.
 *
 * Volontairement limite a `kind` et `id`, et c'est ce que le type de retour
 * annonce : la charge utile de `recognize` (`input`) n'est pas verifiee, parce
 * qu'elle n'est pas lue en Lot 1. Un predicat `value is OcrWorkerRequest`
 * serait un mensonge de type. La validation complete appartient au
 * gestionnaire du Lot 2, qui sera le premier a consommer `input`.
 */
export function isOcrWorkerEnvelope(value: unknown): value is OcrWorkerEnvelope {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const record: Record<string, unknown> = value as Record<string, unknown>;
  return isRequestKind(record['kind']) && typeof record['id'] === 'string';
}

/**
 * `lib.dom` et `lib.webworker` sont tous deux charges dans ce projet, donc
 * `self` est statiquement type `Window`. On ne touche ici qu'a
 * `addEventListener('message')` et `postMessage`, identiques dans les deux
 * portees ; `postResponse` reintroduit le typage strict au point d'appel.
 */
function postResponse(response: OcrWorkerResponse): void {
  self.postMessage(response);
}

self.addEventListener('message', (event: MessageEvent<unknown>): void => {
  const request: unknown = event.data;
  const id = isOcrWorkerEnvelope(request) ? request.id : '';
  postResponse({
    kind: 'unavailable',
    id,
    lot: 2,
    message:
      "Moteur OCR indisponible : le Lot 1 ne fournit que les contrats. Le moteur local WebGPU arrive au Lot 2.",
  });
});
