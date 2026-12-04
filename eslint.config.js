import { defineConfig, globalIgnores } from 'eslint/config';
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import globals from 'globals';

/**
 * Regles de l'art Occulter :
 *  - `any`, `eval`, `new Function`, `innerHTML`, `outerHTML`, `document.write`
 *    sont interdits par le cahier des charges (surface XSS / CSP).
 *  - L'interdiction d'innerHTML passe par un selecteur de syntaxe et non par
 *    une regle typee : elle doit s'appliquer a n'importe quel objet, y compris
 *    ceux dont le type n'est pas resolu.
 */
const FORBIDDEN_SINKS = [
  {
    selector:
      'MemberExpression[property.name=/^(innerHTML|outerHTML|insertAdjacentHTML)$/]',
    message:
      "Injection HTML interdite (XSS). Construire les noeuds via document.createTextNode / createElement.",
  },
  {
    selector: "MemberExpression[property.value=/^(innerHTML|outerHTML)$/]",
    message: "Injection HTML interdite (XSS), meme en acces indexe.",
  },
  {
    selector:
      'MemberExpression[object.name="document"][property.name=/^(write|writeln)$/]',
    message: 'document.write est interdit.',
  },
  {
    selector: 'NewExpression[callee.name="Function"]',
    message: "new Function est interdit (CSP script-src 'self').",
  },
  {
    selector: 'CallExpression[callee.name="eval"]',
    message: "eval est interdit (CSP script-src 'self').",
  },
  {
    selector: 'JSXAttribute[name.name="dangerouslySetInnerHTML"]',
    message: 'Injection HTML interdite (XSS).',
  },
  {
    selector:
      'CallExpression[callee.property.name="setAttribute"][arguments.0.value="style"]',
    message:
      "Attribut style inline interdit (CSP style-src 'self'). Utiliser une classe CSS ou element.style.setProperty.",
  },
];

export default defineConfig(
  globalIgnores(['dist/**', 'dist-recette/**', 'node_modules/**', 'coverage/**']),
  js.configs.recommended,
  ...tseslint.configs.strictTypeChecked,
  ...tseslint.configs.stylisticTypeChecked,
  {
    languageOptions: {
      parserOptions: {
        projectService: {
          allowDefaultProject: ['eslint.config.js'],
        },
        tsconfigRootDir: import.meta.dirname,
      },
      globals: { ...globals.browser, ...globals.node },
    },
    rules: {
      'no-restricted-syntax': ['error', ...FORBIDDEN_SINKS],
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unsafe-assignment': 'error',
      '@typescript-eslint/no-unsafe-member-access': 'error',
      '@typescript-eslint/no-unsafe-call': 'error',
      '@typescript-eslint/no-unsafe-return': 'error',
      '@typescript-eslint/no-unsafe-argument': 'error',
      '@typescript-eslint/explicit-module-boundary-types': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-implied-eval': 'error',
      // Les donnees relues du stockage sont des `Record<string, unknown>` non
      // fiables : y acceder en crochets signale au lecteur qu'aucune forme
      // n'est garantie, la notation pointee suggererait l'inverse.
      '@typescript-eslint/dot-notation': ['error', { allowIndexSignaturePropertyAccess: true }],
      '@typescript-eslint/switch-exhaustiveness-check': 'error',
      'no-implied-eval': 'off',
      'no-console': ['error', { allow: ['warn', 'error'] }],
      eqeqeq: ['error', 'always'],
      'prefer-const': 'error',
      'no-var': 'error',
    },
  },
  {
    files: ['tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      'no-restricted-syntax': ['error', ...FORBIDDEN_SINKS],
    },
  },
);
