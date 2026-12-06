import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { SECURITY_HEADERS } from './security/http-headers.ts';

import type { Plugin } from 'vite';

/**
 * Adapte le bundle `onnxruntime-web/webgpu` aux invariants Occulter :
 *  1. Le binaire `.wasm` (~28 Mo, au-dela de la limite 25 Mio de Cloudflare
 *     Workers Static Assets) est fourni par le dossier modele local via
 *     `ort.env.wasm.wasmBinary`, jamais par `fetch()`. Neutraliser la
 *     reference `new URL("ort-wasm-simd-threaded.asyncify.wasm", import.meta.url)`
 *     evite sa copie inutile dans `dist/`.
 *  2. Les deux URLs de documentation inertes dans les messages d'erreur
 *     Emscripten/Rolldown sont rendues sans protocole pour preserver
 *     l'invariant « 0 URL externe dans dist/ » sans aucune exception.
 */
function occulterOrtOfflinePlugin(): Plugin {
  return {
    name: 'occulter-ort-offline',
    transform(code, id) {
      if (id.includes('onnxruntime-web')) {
        const next = code
          .replaceAll(
            'new URL("ort-wasm-simd-threaded.asyncify.wasm",import.meta.url)',
            '({href:""})',
          )
          .replaceAll(
            'https://web.dev/cross-origin-isolation-guide/',
            'web.dev/cross-origin-isolation-guide/',
          );
        return next === code ? null : { code: next, map: null };
      }
      if (id.includes('pdfjs-dist')) {
        const next = code
          .replaceAll('"http://example.com"', '"file:///"')
          .replaceAll('"https://foo.bar"', '"file:///"')
          .replaceAll('`http://${', '`file://${');
        return next === code ? null : { code: next, map: null };
      }
      return null;
    },
    renderChunk(code) {
      let next = code;
      if (next.includes('https://web.dev/cross-origin-isolation-guide/')) {
        next = next.replaceAll(
          'https://web.dev/cross-origin-isolation-guide/',
          'web.dev/cross-origin-isolation-guide/',
        );
      }
      if (next.includes('https://rolldown.rs/in-depth/bundling-cjs#require-external-modules')) {
        next = next.replaceAll(
          'https://rolldown.rs/in-depth/bundling-cjs#require-external-modules',
          'rolldown.rs/in-depth/bundling-cjs#require-external-modules',
        );
      }
      if (next.includes('"http://example.com"')) {
        next = next.replaceAll('"http://example.com"', '"file:///"');
      }
      if (next.includes('"https://foo.bar"')) {
        next = next.replaceAll('"https://foo.bar"', '"file:///"');
      }
      return next === code ? null : { code: next, map: null };
    },
  };
}

export default defineConfig({
  // Chemins relatifs : l'application fonctionne a la racine d'un domaine
  // comme dans un sous-dossier intranet, sans rebuild.
  base: './',

  plugins: [occulterOrtOfflinePlugin()],

  build: {
    /*
     * Deux pages. `tutoriel.html` enseigne le parcours et porte la prose que
     * l'ecran principal n'a pas : mesure du 29 novembre 2026, le HTML
     * statique de `index.html` tient en 24 mots et zero titre, tout le reste
     * etant construit par le script. Google rend le JavaScript, Bing et les
     * robots d'apercu de lien, non.
     *
     * La page tutoriel, elle, est entierement statique : son contenu est
     * dans le HTML livre, donc lisible sans executer une ligne de script.
     */
    rolldownOptions: {
      input: {
        index: resolve(dirname(fileURLToPath(import.meta.url)), 'index.html'),
        tutoriel: resolve(dirname(fileURLToPath(import.meta.url)), 'tutoriel.html'),
        howItWorks: resolve(dirname(fileURLToPath(import.meta.url)), 'how-it-works.html'),
        rssi: resolve(dirname(fileURLToPath(import.meta.url)), 'rssi.html'),
      },
    },
    target: 'es2022',
    // `assets/` reste le dossier statique public (Rita, grain) ; les artefacts
    // de build vont dans `build/` pour qu'aucune collision de nom ne soit possible.
    assetsDir: 'build',
    // Aucun asset inline : une police inlinee en data: URI serait bloquee par
    // `font-src 'self'`, et un SVG inline par `img-src` selon le contexte.
    assetsInlineLimit: 0,
    // Le polyfill modulepreload de Vite embarque un appel fetch() : il
    // declencherait `connect-src 'none'` et polluerait l'onglet Reseau.
    modulePreload: { polyfill: false },
    sourcemap: false,
    cssCodeSplit: false,
    reportCompressedSize: false,
  },

  // `npm run preview` sert dist/ sous exactement les en-tetes de production :
  // c'est la porte de validation CSP reelle (vite dev, lui, a besoin de HMR).
  preview: {
    headers: { ...SECURITY_HEADERS },
  },

  worker: {
    format: 'es',
    plugins: () => [occulterOrtOfflinePlugin()],
  },

  // Environnement par defaut : node (le coeur metier n'a aucune dependance DOM).
  // Les tests qui ont besoin du DOM declarent `// @vitest-environment jsdom`.
  test: {
    globals: false,
    environment: 'node',
    include: ['tests/**/*.test.ts'],
  },
});
