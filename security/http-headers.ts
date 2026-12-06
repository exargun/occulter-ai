/**
 * Source de verite unique des en-tetes HTTP de securite.
 *
 * Consommee par :
 *  - `vite.config.ts` (preview.headers) pour que `npm run preview` serve `dist/`
 *    sous exactement la meme CSP que la production ;
 *  - `tests/http-headers.test.ts` qui verifie que `public/_headers` (Cloudflare
 *    Pages) est strictement aligne sur cette constante.
 *
 * Toute modification se fait ICI, jamais directement dans `public/_headers`.
 */

/**
 * `webrtc 'block'` : ESSAYE LE 27 NOVEMBRE 2026, PUIS RETIRE.
 *
 * WebRTC est la seule voie de sortie qu'aucune directive de cette politique ne
 * gouverne : une `RTCPeerConnection` s'ouvre, rassemble ses candidats ICE
 * (`iceGatheringState: 'complete'`, 2 candidats dans le SDP) et ne declenche
 * aucune violation. La directive `webrtc` existe en brouillon CSP niveau 3 ;
 * ajoutee a cette constante et REELLEMENT SERVIE, elle n'a rien change --
 * meme resultat, zero violation. Ce Chromium ne l'implemente pas.
 *
 * Elle n'est donc pas livree : une directive inerte dans un en-tete laisserait
 * croire que WebRTC est bloque. La garantie reste l'absence de la primitive
 * dans le livrable, verifiee par `scripts/verify-dist.ts`.
 *
 * A reprendre quand un navigateur l'implemente : l'ajout serait purement
 * additif.
 */

/** Directives CSP, dans l'ordre de serialisation. */
export const CSP_DIRECTIVES: readonly (readonly [string, string])[] = [
  ['default-src', "'self'"],
  // `'wasm-unsafe-eval'` autorise uniquement la compilation WebAssembly locale
  // (NER ONNX Runtime WebGPU/WASM). JS `eval()` et `new Function()` restent bloques.
  ['script-src', "'self' 'wasm-unsafe-eval'"],
  ['worker-src', "'self'"],
  ['style-src', "'self'"],
  ['img-src', "'self' data: blob:"],
  ['font-src', "'self'"],
  ['connect-src', "'none'"],
  ['object-src', "'none'"],
  ['base-uri', "'none'"],
  ['frame-ancestors', "'none'"],
  ['form-action', "'none'"],
] as const;

export const CONTENT_SECURITY_POLICY: string = CSP_DIRECTIVES.map(
  ([name, value]) => `${name} ${value}`,
).join('; ');

/** En-tetes appliques a toutes les routes. */
export const SECURITY_HEADERS: Readonly<Record<string, string>> = Object.freeze({
  'Content-Security-Policy': CONTENT_SECURITY_POLICY,
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Permissions-Policy':
    'camera=(), microphone=(), geolocation=(), interest-cohort=(), payment=(), usb=(), serial=(), midi=(), browsing-topics=()',
});

/**
 * Duree de cache par chemin.
 *
 * Mesure du 29 novembre 2026 : AUCUN `Cache-Control` n'etait emis. Le
 * livrable fait 263 ko dont 121 ko de polices et 98 ko de JavaScript, tous
 * identiques d'une visite a l'autre ; sans directive, chaque navigateur
 * applique son heuristique et peut les redemander.
 *
 * Trois regimes, et la distinction n'est pas cosmetique :
 *
 *  - `/build/*` porte un HACHE DE CONTENU dans le nom de fichier
 *    (`index-7Ik8L4IN.js`). Un changement de contenu change le nom, donc
 *    l'ancienne URL ne peut jamais servir un contenu perime : `immutable`
 *    est exact, et un an est la valeur maximale conseillee.
 *
 *  - `/assets/*` ne porte PAS de hache -- les sprites Rita gardent leur nom
 *    d'un build a l'autre. Ils ont justement ete reencodes pendant la mise au
 *    point (1 676 ko -> 17,9 ko) : les figer un an condamnerait un visiteur a
 *    l'ancienne image. Une semaine, revalidable.
 *
 *  - La page elle-meme ne se cache pas. C'est elle qui porte les noms haches
 *    des deux precedents : la mettre en cache rendrait toute mise a jour
 *    invisible, y compris une correction de securite.
 *
 * Volontairement ABSENT : `X-Robots-Tag`. Rien ici ne doit desindexer le
 * site. Verifie par test -- un `noindex` arrive par en-tete est invisible
 * dans les sources et se diagnostique tres mal.
 */
export const CACHE_RULES: readonly (readonly [string, string])[] = [
  ['/build/*', 'public, max-age=31536000, immutable'],
  ['/assets/*', 'public, max-age=604800'],
  ['/', 'public, max-age=0, must-revalidate'],
  ['/index.html', 'public, max-age=0, must-revalidate'],
  ['/tutoriel.html', 'public, max-age=0, must-revalidate'],
  ['/how-it-works.html', 'public, max-age=0, must-revalidate'],
  ['/rssi.html', 'public, max-age=0, must-revalidate'],
] as const;
