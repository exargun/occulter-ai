/**
 * Porte de validation post-build : inspecte `dist/` et echoue (exit 1) si
 *  - une URL externe (http:// ou https://) subsiste dans un fichier texte,
 *    hors namespaces XML du W3C et hors litteraux de detection d'URL ;
 *  - les 3 sprites Rita sont absents ou mal casses ;
 *  - une reference d'asset dans le HTML/CSS/JS pointe vers un fichier absent ;
 *  - une primitive de sortie reseau (`new WebSocket`, `new EventSource`,
 *    `new RTCPeerConnection`, `window.open`, `importScripts`) est construite
 *    dans le bundle, ce qui dementirait ce que le tiroir d'audit affirme ;
 *  - des polices sont redistribuees sans `LICENSES.txt`, ce que la SIL Open
 *    Font License interdit.
 */
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, relative, posix } from 'node:path';

const DIST = 'dist';

const TEXT_EXT = new Set(['.html', '.css', '.js', '.mjs', '.json', '.svg', '.map', '']);

/** Namespaces XML et URLs de specification : inoffensifs, jamais resolus. */
const ALLOWED_URL_PREFIXES = [
  'http://www.w3.org/',
  'https://www.w3.org/',
  'http://ns.adobe.com/',
  'http://www.xfa.org/',
  'http://purl.org/dc/',
];

const RITA_SPRITES = [
  'assets/rita/Rita_censured.webp',
  'assets/rita/Rita_anonimized.webp',
  'assets/rita/Rita_masked.webp',
];

function walk(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, acc);
    else acc.push(full);
  }
  return acc;
}

const problems: string[] = [];

if (!existsSync(DIST)) {
  process.stderr.write('dist/ absent : lancer `npm run build` avant.\n');
  process.exit(1);
}

const files = walk(DIST);

// 1. URLs externes.
const urlRe = /https?:[/][/][^\s"'`)<>]+/g;
for (const file of files) {
  const ext = file.slice(file.lastIndexOf('.')).toLowerCase();
  if (!TEXT_EXT.has(ext)) continue;
  const text = readFileSync(file, 'utf8');
  for (const match of text.matchAll(urlRe)) {
    const url = match[0];
    if (ALLOWED_URL_PREFIXES.some((p) => url.startsWith(p))) continue;
    // Litteral de la regex de detection d'URL du module detectors :
    // il apparait sous forme echappee `https?:\/\/` et n'est donc jamais
    // capture ici ; tout autre cas est une vraie fuite.
    problems.push(`URL externe dans ${relative(DIST, file)} : ${url}`);
  }
}

// 2. Sprites Rita, casse exacte.
for (const sprite of RITA_SPRITES) {
  const full = join(DIST, ...sprite.split('/'));
  if (!existsSync(full)) {
    problems.push(`sprite manquant : dist/${sprite}`);
    continue;
  }
  // Verification de casse reelle (Windows est insensible a la casse).
  const dir = join(DIST, ...sprite.split('/').slice(0, -1));
  const base = sprite.split('/').at(-1);
  if (base !== undefined && !readdirSync(dir).includes(base)) {
    problems.push(`casse incorrecte pour dist/${sprite}`);
  }
}

// 3. Primitives de sortie reseau CONSTRUITES dans le livrable.
//
// Le tiroir « Audit F12 » enumere ce que son compteur ne voit pas :
// `WebSocket`, `EventSource`, WebRTC. Cette affirmation doit etre gardee par
// une porte, sinon elle se perime au premier ajout. On cherche la
// CONSTRUCTION et non le mot : `WebSocket` apparait une fois dans le bundle,
// a l'interieur d'une phrase qui explique le bruit du HMR de Vite.
//
// `fetch`, `XMLHttpRequest` et `sendBeacon` ne sont pas cherches ici : c'est
// `src/ui/net-audit.ts` qui les enveloppe, leur presence est voulue.
//
// Recherche par SOUS-CHAINE litterale et non par expression reguliere : c'est
// un fil-piege, pas une preuve. Un alias (`const W = WebSocket; new W()`) y
// echapperait -- mais le mot `WebSocket` resterait, et la CSP bloquerait
// l'appel. La garantie de fond est la CSP ; cette porte evite seulement qu'un
// ajout distrait rende fausse une phrase affichee a l'utilisateur.
const FORBIDDEN_SINKS = [
  'new WebSocket',
  'new EventSource',
  'new RTCPeerConnection',
  'window.open(',
  'importScripts(',
];
for (const file of files.filter((f) => f.endsWith('.js'))) {
  const text = readFileSync(file, 'utf8');
  for (const sink of FORBIDDEN_SINKS) {
    if (text.includes(sink)) {
      problems.push(`primitive de sortie dans ${relative(DIST, file)} : ${sink}`);
    }
  }
}

// 4. Obligation de licence : l'OFL voyage AVEC les polices.
//
// `dist/` redistribue six fichiers WOFF2 issus de trois familles sous SIL Open
// Font License 1.1. La clause 2 de l'OFL exige que son texte accompagne chaque
// copie du logiciel de police. Le texte dans le DEPOT ne suffit donc pas : il
// doit etre dans le LIVRABLE. Manquement releve le 27 novembre 2026, a
// l'occasion du choix de licence.
const WOFF2 = files.filter((f) => f.endsWith('.woff2'));
if (WOFF2.length > 0) {
  const avis = join(DIST, 'LICENSES.txt');
  if (!existsSync(avis)) {
    problems.push(
      `${String(WOFF2.length)} police(s) redistribuee(s) sans dist/LICENSES.txt : l'OFL l'exige`,
    );
  } else {
    const texte = readFileSync(avis, 'utf8');
    for (const attendu of ['SIL OPEN FONT LICENSE', 'PERMISSION & CONDITIONS', 'TERMINATION']) {
      if (!texte.includes(attendu)) {
        problems.push(`dist/LICENSES.txt tronque : section « ${attendu} » absente`);
      }
    }
    for (const famille of ['Inter', 'Newsreader', 'IBM Plex Mono']) {
      if (!texte.includes(famille)) {
        problems.push(`dist/LICENSES.txt : avis de copyright manquant pour ${famille}`);
      }
    }
  }
}

// 5. References d'assets resolvables (toutes les pages HTML livrees + CSS).
const refRe = /(?:src|href)="\.\/([^"]+)"|url\(["']?\.?\/?([^)"']+)["']?\)/g;
const html = files
  .filter((f) => f.endsWith('.html'))
  .map((f) => readFileSync(f, 'utf8'))
  .join('\n');
const css = files
  .filter((f) => f.endsWith('.css'))
  .map((f) => readFileSync(f, 'utf8'))
  .join('\n');
for (const match of `${html}\n${css}`.matchAll(refRe)) {
  const ref = match[1] ?? match[2];
  if (ref === undefined || ref.startsWith('data:') || ref.startsWith('#')) continue;
  const clean = ref.split('?')[0]?.split('#')[0];
  if (clean === undefined || clean === '') continue;
  const candidates = [
    join(DIST, ...clean.split('/')),
    join(DIST, 'build', ...clean.split('/')),
  ];
  if (!candidates.some((c) => existsSync(c))) {
    problems.push(`reference non resolue : ${posix.normalize(clean)}`);
  }
}

if (problems.length > 0) {
  process.stderr.write(`\nverify-dist : ${String(problems.length)} probleme(s)\n`);
  for (const p of problems) process.stderr.write(`  - ${p}\n`);
  process.exit(1);
}

const total = files.reduce((sum, f) => sum + statSync(f).size, 0);
process.stdout.write(
  `verify-dist OK : ${String(files.length)} fichiers, ${String(Math.round(total / 1024))} ko, 0 URL externe, 3 sprites Rita presents.\n`,
);
