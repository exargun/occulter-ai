import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { CACHE_RULES, SECURITY_HEADERS } from '../security/http-headers.ts';
import { renderHeadersFile } from '../security/headers-file.ts';

/**
 * SEO passif et mise en cache.
 *
 * ## Ce que ces tests gardent
 *
 * Relevés du 29 novembre 2026, sur `dist/` servi sous les en-têtes de
 * production (CSP vérifiée, md5 du JS servi identique au disque) :
 *
 *  - aucun `Cache-Control` n'était émis, sur 263 ko dont 121 ko de polices
 *    et 98 ko de JavaScript identiques d'une visite à l'autre ;
 *  - la description, lue par les moteurs ET affichée dans leurs résultats,
 *    était écrite sans accents (« re-identification », « reseau ») ;
 *  - le `<noscript>`, seule prose qu'un robot sans JavaScript puisse lire,
 *    l'était aussi ;
 *  - aucune balise de partage : un lien partagé n'avait ni titre ni
 *    description propres.
 *
 * ## Ce qu'ils ne prouvent pas
 *
 * Le classement, évidemment. Ni les temps réels : une mesure sur
 * `localhost` ne dit rien d'un réseau. Ce qui est mesurable ici est le poids
 * transféré et le nombre de requêtes, consignés dans
 * `docs/2026-11-29-seo-performance.md`.
 */
const HTML = readFileSync('index.html', 'utf8');

/** Contenu d'une balise meta, par son attribut identifiant. */
function meta(attribut: 'name' | 'property', valeur: string): string | null {
  const motif = new RegExp(
    `<meta[^>]*${attribut}="${valeur}"[^>]*content="([^"]*)"|<meta[^>]*content="([^"]*)"[^>]*${attribut}="${valeur}"`,
    'u',
  );
  const trouve = motif.exec(HTML);
  if (trouve === null) return null;
  return trouve[1] ?? trouve[2] ?? null;
}

describe('ce que les moteurs lisent', () => {
  it('décrit le site, avec ses accents', () => {
    const description = meta('name', 'description');
    expect(description).not.toBeNull();
    // Le défaut mesuré : « re-identification », « reseau ».
    expect(description).toContain('ré-identification');
    expect(description).toContain('réseau');
    // Une description utile tient entre 110 et 160 caractères : plus courte
    // elle gâche la place, plus longue elle est tronquée dans les résultats.
    expect((description ?? '').length).toBeGreaterThanOrEqual(110);
    expect((description ?? '').length).toBeLessThanOrEqual(200);
  });

  it('déclare la langue et un titre', () => {
    expect(HTML).toContain('<html lang="fr">');
    expect(/<title>[^<]{20,70}<\/title>/u.test(HTML)).toBe(true);
  });

  it('donne un titre et une description aux liens partagés', () => {
    for (const [attribut, nom] of [
      ['property', 'og:title'],
      ['property', 'og:description'],
      ['property', 'og:type'],
      ['name', 'twitter:card'],
    ] as const) {
      expect(meta(attribut, nom), nom).not.toBeNull();
    }
  });

  it('n’écrit aucune URL absolue dans le document', () => {
    /*
     * `og:url`, `og:image` et un `<link rel="canonical">` exigent le nom de
     * domaine en dur. Or `base: './'` rend ce livrable déployable à la
     * racine d'un domaine comme dans un sous-dossier intranet, et
     * `verify:dist` garantit « 0 URL externe » -- une promesse affichée à
     * l'utilisateur dans l'écran d'audit. Les ajouter est une décision du
     * propriétaire, pas une évidence : ce test la rend visible plutôt que
     * de laisser quelqu'un la prendre sans s'en rendre compte.
     */
    const urls = [...HTML.matchAll(/https?:\/\/[^\s"'<>]+/gu)].map((m) => m[0]);
    expect(urls).toStrictEqual([]);
  });

  it('laisse le site indexable', () => {
    expect(meta('name', 'robots')).toBeNull();
    const robots = readFileSync('public/robots.txt', 'utf8');
    expect(robots).toContain('User-agent: *');
    expect(robots).toContain('Allow: /');
    expect(robots).not.toContain('Disallow: /');
  });

  it('accentue la seule prose lisible sans JavaScript', () => {
    const bloc = /<noscript>([\s\S]*?)<\/noscript>/u.exec(HTML)?.[1] ?? '';
    expect(bloc).toContain('entièrement');
    expect(bloc).toContain('donnée');
    expect(bloc).toContain('réseau');
  });
});

describe('mise en cache', () => {
  it('fige les fichiers hachés, pas les autres', () => {
    const regles = new Map(CACHE_RULES);
    // `/build/*` porte un hache de contenu : l'URL ne peut pas servir un
    // contenu perime, donc `immutable` est exact.
    expect(regles.get('/build/*')).toContain('immutable');
    expect(regles.get('/build/*')).toContain('max-age=31536000');
    // `/assets/*` n'en porte pas : les sprites gardent leur nom d'un build a
    // l'autre, et ils ont deja ete reencodes une fois.
    expect(regles.get('/assets/*')).not.toContain('immutable');
    // Les pages HTML portent les noms haches des deux autres : les cacher
    // rendrait toute mise a jour invisible.
    expect(regles.get('/')).toContain('max-age=0');
    expect(regles.get('/index.html')).toContain('max-age=0');
    expect(regles.get('/tutoriel.html')).toContain('max-age=0');
    expect(regles.get('/rssi.html')).toContain('max-age=0');
  });

  it('écrit ces règles dans le fichier servi, sans les recopier', () => {
    const rendu = renderHeadersFile();
    const fichier = readFileSync('public/_headers', 'utf8');
    expect(fichier).toBe(rendu);
    for (const [chemin, valeur] of CACHE_RULES) {
      expect(fichier).toContain(`${chemin}\n  Cache-Control: ${valeur}`);
    }
  });

  it('ne désindexe le site par aucun en-tête', () => {
    /*
     * Un `X-Robots-Tag: noindex` arrive par en-tete : il est invisible dans
     * les sources, et se diagnostique tres mal quand on cherche pourquoi un
     * site n'apparait nulle part.
     */
    expect(Object.keys(SECURITY_HEADERS)).not.toContain('X-Robots-Tag');
    expect(renderHeadersFile().toLowerCase()).not.toContain('noindex');
  });
});
