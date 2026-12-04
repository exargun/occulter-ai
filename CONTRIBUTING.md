# Contribuer à Occulter

Merci pour votre intérêt pour Occulter. Ce projet repose sur quelques invariants
techniques stricts qui fondent la promesse « zéro réseau, vérifiable en F12 ».

## Prérequis et démarrage

- **Node.js 22+** (les scripts utilitaires exécutent directement TypeScript via
  Node natif).

```bash
npm ci
npm run dev
```

Pour tester sous les en-têtes HTTP de production (CSP `connect-src 'none'`) :

```bash
npm run build && npm run preview
```

## Portes de validation obligatoires

Toute contribution doit passer intégralement :

```bash
npm run verify
npm run verify:release
```

Cela contrôle :

- `npm run lint` : ESLint strict, 0 erreur, 0 avertissement (`--max-warnings 0`).
- `npm run typecheck` : TypeScript 6 strict, 0 erreur.
- `npm test` : suite Vitest complète (cœur, UI, sécurité, accessibilité axe-core).
- `npm run audit` : 0 vulnérabilité modérée ou supérieure.
- `npm run build` + `npm run verify:dist` : 0 URL externe, 0 primitive réseau
  interdite, texte OFL présent dans `dist/LICENSES.txt`, 0 asset cassé.

## Invariants non négociables

1. **Zéro requête réseau en production** : aucun CDN, aucune police distante,
   aucune télémétrie (`connect-src 'none'`).
2. **Zéro dépendance npm dans `src/core/`** : TypeScript standard et Web APIs
   natives uniquement.
3. **Zéro écriture de stockage au chargement** : ni `localStorage` ni
   `sessionStorage` ne sont écrits avant une action explicite de l'utilisateur.
4. **Zéro injection HTML et zéro style inline** : pas d'`innerHTML`,
   `outerHTML`, `insertAdjacentHTML`, `document.write`, `eval`, `new Function`
   ni d'attribut `style="..."`.
5. **Remplacement en une passe et compteurs strictement monotones** : un jeton
   émis n'est jamais ré-analysé ni réattribué après suppression.
6. **Pas de caractère invisible littéral** : déclarer les espaces exotiques par
   point de code (`String.fromCodePoint(0x00a0)`).
7. **TypeScript reste en 6.x** tant que `typescript-eslint` borne `<6.1.0`, afin
   de conserver le lint type-aware actif.

## Branches

- **`main`** : version de production stable.
- **`dev`** : développements en cours (i18n, évolutions Lot 2).

Ouvrez vos pull requests vers `dev` (ou vers `main` pour un correctif critique
de sécurité).
