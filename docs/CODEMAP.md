# Carte du code

Où vit quoi, et par où passent les données. À lire avant de modifier quoi que
ce soit : le découpage n'est pas décoratif, plusieurs invariants en dépendent.

Volumes au 27 novembre 2026 : `src/core` 3 870 lignes, `src/ui` 4 588,
`src/ocr` 690, `tests` 4 900 (351 tests).

---

## Règle de dépendance

```
  src/config ─┐
              ├─> src/core ──> src/ui ──> src/main.ts
  src/ocr ────┘        ▲
                       └── aucune dépendance npm, aucun accès DOM*
```

**`src/core/` ne connaît pas le DOM** (sauf `html-to-markdown.ts`, qui reçoit
un `DOMParser` et n'en ressort qu'une chaîne) **et n'a aucune dépendance
npm.** C'est ce qui permet de tester tout le métier en environnement Node, et
de l'auditer sans dérouler un arbre de paquets.

**`src/ui/` ne contient aucune règle métier.** Les vues rendent un instantané
et appellent une méthode du contrôleur. Si une vue se met à décider quelque
chose, la décision appartient au contrôleur ou au cœur.

---

## Le cœur — `src/core/`

| Fichier | Rôle | À savoir |
| --- | --- | --- |
| `types.ts` | Contrats partagés. Aucun import. | `BoundingBox`, `StructuredDocument` et compagnie préparent le Lot 2 sans rien coûter au Lot 1. |
| `text-utils.ts` | Repliage casse/accents **réversible**, bornes de mots Unicode. | Le repliage se fait point de code par point de code avec une table d'offsets : un `toLowerCase()` global change la longueur et désaligne tout. `_` compte comme caractère de mot — c'est ce qui empêche une entrée `REF` de mordre dans `[REF_1]`. |
| `tokens.ts` | Grammaire `[CATEGORIE_N]`. | Reconnaissance tolérante : on capture tout `[...]` plausible puis on valide. Le suffixe `_<chiffres>` est **exigé**, sinon `[1]` et `[texte](url)` seraient signalés orphelins. |
| `registry.ts` | Registre dual, compteurs de plus haute eau. | Les compteurs ne redescendent jamais. `restore()` réattribue un identifiant si celui fourni est déjà pris par une autre valeur. |
| `matcher.ts` | Intervalles candidats, arbitrage des chevauchements. | Priorité au plus long **intervalle couvert**, pas à la valeur la plus longue : sous repliage d'accents les deux diffèrent. |
| `anonymizer.ts` | Application en une passe. | Concaténation de segments ; un jeton émis n'est jamais réanalysé. |
| `reidentifier.ts` | Restitution + corrections manuelles. | `OrphanOverride` vit en Zone 2 seulement. Une correction résout toutes les occurrences du jeton. |
| `detectors.ts` | Heuristiques locales. | Luhn, modulo 97 IBAN, clé NIR. Sans clé valide, **rien n'est proposé** : c'est le prix de l'absence de faux positifs. |
| `html-to-markdown.ts` | Collage enrichi. | Trois phases : élagage → blocs abstraits → rendu. Les pseudo-listes Word (`mso-list`) produisent les mêmes blocs qu'une vraie `<ul>`. |
| `crypto-vault.ts` | PBKDF2 + AES-GCM. | IV neuf à chaque chiffrement, clé non extractible. Phrase fausse et contenu altéré rendent la même erreur, volontairement. |
| `storage.ts` | `sessionStorage` / `localStorage`. | **Aucune méthode de lecture n'écrit.** Tout ce qui sort du stockage passe par un validateur, jamais par une assertion de type. |
| `portability.ts` | Import/export JSON. | Politique de collision : la valeur connue est fusionnée en gardant le jeton **local**, le jeton déjà pris est réindexé. |
| `clipboard-payload.ts` | Payload copié. | Un seul constructeur sert le bouton **et** l'aperçu Brut, sinon l'aperçu mentirait. |
| `document-model.ts` | Anonymisation spatiale (Lot 2). | Aplatit en texte + table d'offsets, rejoue le **même** matcher, reprojette en `BoundingBox`. Un seul moteur à auditer. |

---

## L'interface — `src/ui/`

```
main.ts
  │  1. NetworkAudit.install()   ← AVANT tout le reste
  │  2. Persistence
  │  3. AppController
  │  4. AppView
  │  5. app.hydrate()            ← lit, n'écrit jamais
  └─ 6. preloadAssets()
```

| Fichier | Rôle |
| --- | --- |
| `app-controller.ts` | **Tout l'état.** Registre, persistance, coffre, préférences, suggestions, corrections d'orphelines. Testé en Node, sans DOM. Une action composée ne notifie qu'une fois : deux rendus pour un clic détruisaient le focus. |
| `app-view.ts` | Assemblage : en-tête, zones, registre, ancrage OCR, barre d'état, pied, modales, raccourcis. |
| `a11y.ts` | `Announcer` (régions vocales + relais visible, placement qui ne masque pas le focus) et `Modal` (piège de focus, Échap, restitution du focus). |
| `dom.ts` | Construction de nœuds **sans injection HTML**. La raison pour laquelle `innerHTML` n'est jamais nécessaire. |
| `net-audit.ts` | Enveloppes `fetch` / `XHR` / `sendBeacon` + `PerformanceResourceTiming`. Ce qui rend `NET: 0 B` mesuré. |
| `preview.ts` | Rendu des aperçus Annoté et Brut. |
| `views/zone-source.ts` | Zone 1 : champ, calque de surlignage, collage, barre de balisage, suggestions. |
| `views/zone-restore.ts` | Zone 2 : champ, aperçu, bandeau des orphelines, correction. |
| `views/registry-panel.ts` | Registre repliable, coffre, import/export. |
| `views/modal-host.ts` | Hôte unique des modales : `show`, `ask`, `confirm`, `askPassphrase`, `askText`. `askPassphrase({ confirm: true })` exige deux saisies concordantes — à la **création** du coffre seulement. |
| `views/info-modals.ts` | Contenus Audit F12, Mentions légales, Accessibilité. **Tout y est mesuré à l'ouverture**, rien n'est écrit en dur. |

### Cycle de rendu

```
action utilisateur
      │
      ▼
AppController.méthode()  ──> registre / persistance / coffre
      │
      ▼
   #emit()  ──> snapshot()  ──> chaque vue.update(snapshot)
```

Les vues sont **construites une fois** puis mutées. Une reconstruction à
chaque frappe ferait perdre le curseur du champ et le focus clavier — ce
qu'aucun test axe ne détecte. Seule la liste du registre est reconstruite,
et chaque contrôle y porte `data-entry` / `data-action` pour que le focus soit
rendu au même élément après rendu.

---

## Le Lot 2 — `src/ocr/`

Contrats uniquement, **aucune inférence, aucun téléchargement**. C'est, avec
`src/config/legal.ts`, la seule zone à trous autorisée du projet.

| Fichier | Rôle |
| --- | --- |
| `capabilities.ts` | Sonde matérielle réelle : `requestAdapter()`, OPFS, Worker, `crossOriginIsolated`. Ne lève jamais. |
| `ocr-adapter.ts` | Interface `OcrEngineAdapter` et ses types. |
| `model-cache.ts` | `ModelCacheStore` + implémentation OPFS réelle. Aucun `fetch`. |
| `stub-webgpu-adapter.ts` | Rejette avec `OcrNotAvailableError`. En-tête explicite. |
| `../workers/ocr.worker.ts` | Protocole typé, compilable, sans modèle. |

Le branchement du Lot 2 est **additif** : `anonymizeDocument()` existe déjà et
rejoue le même matcher. L'évolution CSP requise est documentée en commentaire
dans `public/_headers`.

---

## Autour

| Chemin | Rôle |
| --- | --- |
| `security/http-headers.ts` | **Source de vérité** des en-têtes. Consommée par `vite.config.ts` et par un test qui échoue si `public/_headers` dérive. |
| `scripts/verify-dist.ts` | Porte post-build : URLs externes, sprites, références. |
| `scripts/verify-release.ts` | **Porte de sortie**, hors `verify` : champs légaux, `LICENSE`, texte de remplissage. Échoue tant qu'une décision du propriétaire manque. |
| `scripts/accents.py` | Outil de session : accents français dans les littéraux de chaîne uniquement. |
| `src/config/legal.ts` | Identité éditeur/hébergeur, finalités de stockage. |
| `src/config/sample-text.ts` | Texte de démonstration. Aucune donnée réelle ; clés de contrôle calculées pour que les détecteurs mordent. |
| `src/styles/tokens.css` | **Source de vérité** de la palette. Le test de contraste la parse. |
| `public/assets/rita/` | Les trois sprites. **Ne jamais renommer ni écraser** : la casse exacte compte sur Linux. |

---

## Tests — `tests/`

| Fichier | Tests | Couvre |
| --- | --- | --- |
| `html-to-markdown.test.ts` | 46 | Word, Outlook, Excel, web, injections |
| `detectors.test.ts` | 43 | Luhn, IBAN, NIR, faux positifs, offsets |
| `reidentifier.test.ts` | 27 | Dérives LLM, faux positifs, corrections |
| `ocr-contracts.test.ts` | 26 | Sonde matérielle, cache OPFS, stub |
| `anonymizer.test.ts` | 20 | Bornes, accents, chevauchements, passe unique |
| `app-controller.test.ts` | 23 | Purge, coffre, collisions, zéro écriture |
| `portability.test.ts` | 18 | Export, import, collisions, coffre chiffré |
| `contrast.test.ts` | 17 | Palette parsée depuis `tokens.css` |
| `a11y.test.ts` | 22 | axe-core, structure, modales, focus, placement du bandeau |
| `registry.test.ts` | 16 | Monotonie, doublons, portées |
| `crypto-vault.test.ts` | 14 | IV, sel, clé non extractible, altération |
| `storage.test.ts` | 12 | Zéro écriture, robustesse DevTools |
| `document-model.test.ts` | 10 | Aplatissement, boîtes, fusion |
| `ui-flows.test.ts` | 38 | Parcours montés dans jsdom, passe UX, durcissement |
| `http-headers.test.ts` | 3 | Alignement `_headers` / constante |
| `reflow-tableaux.test.ts` | 3 | Parse `components.css` : reflow des tableaux de modale à 320 px |
| `identifiants-persistes.test.ts` | 9 | Clés `occulter.*` figées, anciennes lues en secours, purges des deux générations, et la modale lue depuis le code |

Environnement **Node par défaut**. Les tests qui ont besoin du DOM déclarent
`// @vitest-environment jsdom` en première ligne.

### Ce que les tests ne peuvent pas prouver

jsdom n'a ni rendu, ni géométrie, ni réseau. `color-contrast` et `target-size`
sont donc désactivés dans axe — les laisser actifs donnerait une fausse
assurance. Ils sont couverts par `contrast.test.ts` (qui parse les jetons CSS)
et par une recette manuelle dans le navigateur sous les en-têtes de production.

---

## Pièges connus

- **Ne pas écrire de code source via un heredoc Bash** : `\\` y est transformé.
  **Les outils Write et Edit décodent `\uXXXX`** avant écriture : un
  `' '` arrive sur disque en vraie insécable, et ESLint le refuse.
  Déclarer les points de code (`String.fromCodePoint(0x00a0)`).
- **`git checkout --` restaure le dernier commit**, pas l'état de travail.
  Pour défaire une mutation de test sur un fichier dont le correctif n'est pas
  commité, sauvegarder le fichier d'abord.
- **TypeScript reste en 6.x.** `typescript-eslint` déclare
  `typescript >=4.8.4 <6.1.0` : passer en 7 désactive silencieusement tout le
  lint typé, donc l'interdiction effective de `any`.
