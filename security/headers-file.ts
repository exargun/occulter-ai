/**
 * Serialisation du fichier `public/_headers` (format Cloudflare Pages)
 * a partir de la source de verite `security/http-headers.ts`.
 */
import { CACHE_RULES, SECURITY_HEADERS } from './http-headers.ts';

const NGINX_REFERENCE = `# Reference Nginx equivalente (hors Cloudflare Pages) :
#
#   add_header Content-Security-Policy "${SECURITY_HEADERS['Content-Security-Policy'] ?? ''}" always;
#   add_header Referrer-Policy "no-referrer" always;
#   add_header X-Content-Type-Options "nosniff" always;
#   add_header X-Frame-Options "DENY" always;
#   add_header Cross-Origin-Resource-Policy "same-origin" always;
#   add_header Permissions-Policy "${SECURITY_HEADERS['Permissions-Policy'] ?? ''}" always;`;

const LOT2_NOTE = `# ---------------------------------------------------------------------------
# EVOLUTION LOT 2 (OCR local WebGPU / WASM) -- NE PAS activer en Lot 1 :
#
#   connect-src 'self'            <- requis pour recuperer les poids du modele
#                                    depuis la meme origine (fetch vers /models/*).
#   script-src 'self' 'wasm-unsafe-eval'
#                                 <- requis pour instancier un module WebAssembly.
#   Cross-Origin-Opener-Policy: same-origin
#   Cross-Origin-Embedder-Policy: require-corp
#                                 <- requis pour obtenir crossOriginIsolated,
#                                    donc SharedArrayBuffer (threads WASM).
#
# Ces deux dernieres lignes isolent le document : tout asset tiers devient
# inaccessible. Comme le Lot 1 est deja 100 % same-origin, l'activation en
# Lot 2 est purement additive.
# ---------------------------------------------------------------------------`;

/** Contenu exact attendu de `public/_headers`. */
export function renderHeadersFile(): string {
  const lines: string[] = [
    '# Genere depuis security/http-headers.ts -- ne pas editer a la main.',
    '# Regenerer avec : npm run headers:gen',
    '',
    NGINX_REFERENCE,
    '',
    LOT2_NOTE,
    '',
    '/*',
  ];
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    lines.push(`  ${name}: ${value}`);
  }
  // Les regles de cache viennent APRES le bloc `/*`, par chemin. Cloudflare
  // Pages applique le bloc le plus specifique en plus du general, donc les
  // en-tetes de securite restent servis sur ces chemins.
  for (const [path, value] of CACHE_RULES) {
    lines.push('', path, `  Cache-Control: ${value}`);
  }
  lines.push('');
  return lines.join('\n');
}
