# Dépendances

Relevé au 27 novembre 2026. `npm audit --audit-level=moderate` : **0
vulnérabilité**, dépendances de développement incluses.

---

## Ce qui part chez l'utilisateur

**Trois paquets, tous des polices de caractères.** Aucune bibliothèque
d'exécution. Aucun framework.

| Paquet | Version | Rôle | Poids dans `dist/` |
| --- | --- | --- | --- |
| `@fontsource/inter` | 5.3.0 | Interface et contrôles | 48 ko (2 graisses) |
| `@fontsource/newsreader` | 5.3.0 | Titres, ton éditorial | 46 ko (2 graisses) |
| `@fontsource/ibm-plex-mono` | 5.3.0 | Jetons, compteurs, mode Brut | 30 ko (2 graisses) |

Les `@font-face` sont **écrits à la main** dans `src/styles/fonts.css` au lieu
d'importer les feuilles des paquets : celles-ci référencent aussi un repli
`.woff` qui atterrissait dans `dist/` sans jamais être téléchargé — six
fichiers, environ 145 ko morts, mesurés sur un premier build.

Sous-ensemble **latin** uniquement. Il couvre tout le français : `U+0152-0153`
pour Œ/œ, `U+20AC` pour l'euro, les guillemets et tirets typographiques.

### Pourquoi pas de framework

Le cœur métier (`src/core/`, 3 870 lignes) n'a **aucune dépendance npm**. Il
n'utilise que TypeScript standard et les API natives : `Web Crypto`,
`DOMParser`, `Storage`, `Performance`. Trois raisons, dans l'ordre :

1. **Auditabilité.** Un outil de confidentialité dont le cœur tient en
   fichiers lisibles sans dérouler un arbre de paquets est vérifiable par un
   RSSI en une après-midi.
2. **Surface d'attaque.** Zéro dépendance d'exécution, c'est zéro vecteur de
   compromission de chaîne d'approvisionnement sur le code qui manipule les
   données sensibles.
3. **Poids.** Le bundle JavaScript fait **91 ko** non compressé, pour la
   totalité des fonctionnalités.

---

## Ce qui reste sur la machine de développement

Dix paquets directs, **164 paquets** en comptant les dépendances transitives.

| Paquet | Version | Rôle | Pourquoi celui-là |
| --- | --- | --- | --- |
| `vite` | 8.4.0 | Build et serveur | Build statique pur, pas de runtime injecté. `preview` sert `dist/` sous les en-têtes réels, ce qui en fait une porte de validation. |
| `typescript` | **6.0.3** | Typage strict | **Pas 7.0.2**, voir ci-dessous. |
| `vitest` | 5.1.2 | Tests | Partage la configuration de Vite, donc la résolution des imports est la même qu'au build. |
| `jsdom` | 31.0.1 | DOM pour les tests | Limites connues ci-dessous. |
| `eslint` | 10.15.0 | Lint | Configuration plate. |
| `typescript-eslint` | 8.74.0 | Règles typées | `strictTypeChecked` + `stylisticTypeChecked`. C'est lui qui rend `any` réellement interdit. |
| `@eslint/js` | 10.0.1 | Règles de base | |
| `globals` | 17.14.0 | Globales navigateur/node | |
| `axe-core` | 4.14.1 | Tests d'accessibilité | Utilisé **directement**, voir ci-dessous. |
| `@types/node` | 24.10.1 | Types Node | Pour `security/`, `scripts/` et `vite.config.ts`. |

### TypeScript 6.0.3 et non 7.0.2

`typescript-eslint@8.74.0` déclare `typescript >=4.8.4 <6.1.0`. Installer
TypeScript 7 **désactive silencieusement** tout le lint type-aware : plus de
`no-unsafe-*`, plus d'interdiction effective de `any`. La porte de lint prime
sur le numéro de version.

À revoir quand `typescript-eslint` publiera un support de TS 7.

### `axe-core` direct, pas `vitest-axe`

`vitest-axe` est figé en 0.1.0. On appelle `axe.run()` directement, ce qui
évite une dépendance obsolète et donne la main sur la configuration — en
particulier la désactivation motivée de `color-contrast` et `target-size`
sous jsdom.

### Limites de jsdom, relevées et contournées

Mesurées sous Vitest 5, pas supposées :

| API | État | Conséquence |
| --- | --- | --- |
| `crypto.subtle` | **disponible** | Les parcours de coffre sont testables dans les tests DOM. |
| `performance.getEntriesByType` | **disponible** | |
| `HTMLDialogElement.showModal()` | **absent** | Les modales sont écrites à la main. Un `showModal` bouchonné rendrait tout test de piège de focus creux. |
| `matchMedia` | **absent** | Les préférences système passent par des media queries CSS, jamais par JS. |
| `document.fonts` | **absent** | Le préchargement des polices est gardé par `'fonts' in document`. |
| `navigator.clipboard` | **absent** | Le garde est `'clipboard' in navigator`, pas un test de type. |
| `inert` (propriété) | **absent** | Posé par `setAttribute`, qui fonctionne indépendamment du support. |
| Mise en page | **absente** | Contraste, taille de cible, reflow et ordre visuel sont couverts ailleurs. |

---

## Chaîne d'approvisionnement

- `package-lock.json` est commité. Toutes les versions directes sont
  **épinglées à l'exact** (`--save-exact`), pas en `^`.
- `npm audit --audit-level=moderate` fait partie de `npm run verify`.
  Zéro vulnérabilité tolérée, y compris en développement.
- `scripts/verify-dist.ts` échoue si une URL externe apparaît dans `dist/`,
  ce qui attraperait une dépendance qui tenterait de charger une ressource
  distante.
- **Scripts d'installation** : aucun `preinstall`, `install` ni `postinstall`
  dans les dix dépendances directes. `globals` et `jsdom` déclarent un
  `prepare`, qui ne s'exécute **pas** lors d'une installation depuis le
  registre npm — seulement depuis une source Git. Vérifié paquet par paquet.
- **Licence des polices** : les trois sont redistribuées sous **OFL-1.1**
  (SIL Open Font License), relevé dans leur `package.json`. À citer dans le
  fichier de licence du projet.

### Vérifier soi-même

```powershell
npm audit --audit-level=moderate
```

```powershell
npm ls --all
```

```powershell
npm run build; npm run verify:dist
```

---

## Poids livré

```
dist/  1,9 Mo au total
├─ assets/rita/      1,67 Mo   ← les trois sprites fournis
├─ build/index.js      91 ko
├─ build/style.css     17 ko
├─ build/*.woff2      124 ko   ← six fichiers, trois familles
├─ assets/grain.svg   < 1 ko
└─ index.html           3 ko
```

**Les sprites pèsent 88 % du livrable.** Ce sont les fichiers fournis, non
modifiés sur consigne. Un passage par `oxipng` ou une réduction à la taille
d'affichage (48 px) ramènerait l'ensemble sous 250 ko. À arbitrer avec le
propriétaire : c'est le seul gain de poids significatif disponible.

Hors sprites, l'application complète pèse **230 ko**.
