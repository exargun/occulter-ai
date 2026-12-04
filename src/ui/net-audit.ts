/**
 * Instrumentation reseau — la preuve derriere « LOCAL ONLY · NET: 0 B ».
 *
 * Un libelle « 0 octet » ecrit en dur dans l'interface ne vaut rien. Ces
 * compteurs sont donc reels : les trois interfaces par lesquelles du code
 * applicatif envoie des donnees (`fetch`, `XMLHttpRequest`,
 * `navigator.sendBeacon`) sont enveloppees AVANT tout autre code applicatif,
 * dans `main.ts`, et l'inventaire des ressources chargees est lu depuis
 * `performance.getEntriesByType('resource')`.
 *
 * Les enveloppes n'empechent rien : la CSP `connect-src 'none'` s'en charge.
 * Elles rendent visible ce qui aurait ete tente.
 *
 * ## CE QUE CE COMPTEUR NE VOIT PAS
 *
 * Mesure du 27 novembre 2026, sept tentatives de sortie sur le build livre :
 * `WebSocket`, `EventSource`, une image externe et un script externe injecte
 * ont tous ete bloques par la CSP, et AUCUN n'a incremente ce compteur. Une
 * `WebSocket` ne laisse meme aucune entree dans `performance`.
 *
 * WebRTC est le cas le plus serieux, et il a ete mesure : une
 * `RTCPeerConnection` s'ouvre, rassemble ses candidats ICE
 * (`iceGatheringState: 'complete'`, 2 candidats dans le SDP) et ne declenche
 * AUCUNE violation. La politique actuelle ne le bloque pas. La directive
 * `webrtc 'block'` du brouillon CSP niveau 3 a ete ajoutee a
 * `security/http-headers.ts` et REELLEMENT SERVIE : meme resultat, zero
 * violation -- ce Chromium ne l'implemente pas. Elle a donc ete retiree
 * plutot que livree inerte (voir le commentaire dans `http-headers.ts`).
 *
 * La seule protection est l'absence de la primitive dans le livrable,
 * verifiee par `scripts/verify-dist.ts`.
 *
 * Ce compteur mesure donc les appels applicatifs, pas « toute sortie du
 * navigateur ». L'ancienne formulation de la modale disait le contraire :
 * elle est corrigee, et l'interface enumere desormais ce qui echappe au
 * compteur. Un compteur qui ne dit pas ses angles morts rassure a tort.
 *
 * La garantie de fond ne vient pas d'ici : elle vient de ce que le livrable
 * ne contient AUCUNE de ces primitives (verifie par `grep` sur `dist/`), et
 * de la CSP qui bloque celles qu'on ajouterait par accident.
 */

export interface NetworkCall {
  readonly api: 'fetch' | 'XMLHttpRequest' | 'sendBeacon';
  readonly url: string;
  readonly at: number;
}

export interface ResourceEntry {
  readonly name: string;
  readonly initiatorType: string;
  readonly transferSize: number;
  readonly sameOrigin: boolean;
}

/** Compteurs d'appels sortants observes depuis le chargement. */
export class NetworkAudit {
  readonly #calls: NetworkCall[] = [];
  #installed = false;

  get calls(): readonly NetworkCall[] {
    return this.#calls;
  }

  get count(): number {
    return this.#calls.length;
  }

  #record(api: NetworkCall['api'], url: string): void {
    this.#calls.push({ api, url, at: Date.now() });
  }

  /**
   * Enveloppe les trois APIs de sortie. Idempotent : un second appel ne
   * reempile pas les enveloppes.
   */
  install(scope: typeof globalThis = globalThis): void {
    if (this.#installed) return;
    this.#installed = true;

    const originalFetch = scope.fetch.bind(scope);
    scope.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      this.#record('fetch', url);
      return originalFetch(input, init);
    };

    const record = (api: NetworkCall['api'], url: string): void => {
      this.#record(api, url);
    };

    // `unbound-method` signale a juste titre qu'une methode detachee perd son
    // `this`. C'est precisement pourquoi on la reapplique via `Reflect.apply`
    // avec le `this` d'origine : la reference detachee est deliberee.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const originalOpen = scope.XMLHttpRequest.prototype.open;
    scope.XMLHttpRequest.prototype.open = function (
      this: XMLHttpRequest,
      method: string,
      url: string | URL,
      ...rest: unknown[]
    ): void {
      record('XMLHttpRequest', typeof url === 'string' ? url : url.href);
      Reflect.apply(originalOpen, this, [method, url, ...rest]);
    };

    if ('sendBeacon' in scope.navigator) {
      const originalBeacon = scope.navigator.sendBeacon.bind(scope.navigator);
      scope.navigator.sendBeacon = (url: string | URL, data?: BodyInit | null): boolean => {
        this.#record('sendBeacon', typeof url === 'string' ? url : url.href);
        return originalBeacon(url, data);
      };
    }
  }
}

/**
 * Ressources effectivement chargees par le navigateur, depuis l'API
 * Performance. C'est ce que l'onglet Reseau de DevTools montre, lu par le
 * code : le tableau affiche dans le tiroir d'audit est donc verifiable
 * cote utilisateur en ouvrant F12.
 */
function isSameOrigin(resourceUrl: string, origin: string): boolean {
  if (resourceUrl.startsWith('data:')) return true;
  try {
    return new URL(resourceUrl, origin).origin === origin;
  } catch {
    return false;
  }
}

export function listResources(origin: string = location.origin): ResourceEntry[] {
  if (typeof performance.getEntriesByType !== 'function') return [];

  return performance
    .getEntriesByType('resource')
    .filter((entry): entry is PerformanceResourceTiming => 'initiatorType' in entry)
    .map((entry) => ({
      name: entry.name,
      initiatorType: entry.initiatorType,
      transferSize: entry.transferSize,
      sameOrigin: isSameOrigin(entry.name, origin),
    }));
}

/** Octets transferes depuis une origine tierce. Doit valoir 0 en production. */
export function foreignBytes(resources: readonly ResourceEntry[]): number {
  return resources
    .filter((resource) => !resource.sameOrigin)
    .reduce((sum, resource) => sum + resource.transferSize, 0);
}

/**
 * Vrai si la page tourne sous le serveur de developpement de Vite.
 *
 * Le tiroir d'audit doit le dire : en dev, Vite ouvre un WebSocket de HMR et
 * sert les modules un par un. Presenter ce bruit comme le comportement de
 * production serait malhonnete.
 */
export function isDevServer(): boolean {
  return import.meta.env.DEV;
}
