# Architecture — Lot 1

> 26 novembre 2026. Document de décision : une session neuve doit pouvoir se
> mettre à niveau en lisant ce fichier, sans réenquêter.

## Arborescence

```
occulter-ai/
├─ index.html                    point d'entrée, landmarks, lien d'évitement
├─ vite.config.ts                base './', assetsDir 'build', CSP en preview
├─ eslint.config.js              flat config, typescript-eslint strict typé
├─ security/
│  ├─ http-headers.ts            SOURCE DE VÉRITÉ des en-têtes
│  ├─ headers-file.ts            sérialisation du fichier Cloudflare
│  └─ write-headers-file.ts      `npm run headers:gen`
├─ scripts/verify-dist.ts        porte post-build
├─ public/
│  ├─ _headers                   généré ; un test échoue s'il dérive
│  └─ assets/
│     ├─ grain.svg               feTurbulence, servi en same-origin
│     └─ rita/                   3 sprites fournis, casse exacte, intouchés
├─ src/
│  ├─ config/legal.ts            identité éditeur/hébergeur [À COMPLÉTER]
│  ├─ core/                      ZÉRO dépendance npm
│  │  ├─ types.ts                contrats partagés
│  │  ├─ text-utils.ts           repliage casse/accents + table d'offsets
│  │  ├─ tokens.ts               grammaire [CATEGORIE_N]
│  │  ├─ registry.ts             registre dual, compteurs monotones
│  │  ├─ matcher.ts              intervalles candidats, arbitrage
│  │  ├─ anonymizer.ts           application en une passe
│  │  ├─ reidentifier.ts         tolérance aux dérives LLM
│  │  ├─ detectors.ts            heuristiques regex + Luhn
│  │  ├─ html-to-markdown.ts     collage enrichi → Markdown
│  │  ├─ crypto-vault.ts         PBKDF2 + AES-GCM (Web Crypto)
│  │  ├─ storage.ts              sessionStorage / localStorage
│  │  ├─ clipboard-payload.ts    payload unique copie + aperçu Brut
│  │  └─ document-model.ts       anonymisation spatiale (prépare le Lot 2)
│  ├─ ocr/                       contrats Lot 2, aucune inférence
│  ├─ workers/ocr.worker.ts      stub typé et compilable
│  ├─ ui/                        vues, zéro logique métier
│  └─ styles/                    système E-Paper
└─ tests/
```

## Décisions structurantes

### 1. Arbitrage des correspondances

Les options casse/accents sont **par entrée** : une alternation regex unique
avec drapeaux globaux les appliquerait à tout le monde. On collecte donc les
intervalles candidats entrée par entrée **sur le texte d'origine**, puis :

1. tri par longueur d'intervalle décroissante ;
2. acceptation gloutonne des intervalles non chevauchants ;
3. émission en une seule passe par concaténation.

L'arbitrage porte sur **l'intervalle réellement couvert**, pas sur la longueur
déclarée de la valeur : sous repliage d'accents, une valeur de 4 caractères
peut couvrir 7 unités de code si la source est en NFD.

### 2. Deux protections contre la corruption de jetons

- `_` compte comme caractère de mot, donc `REF` ne matche pas dans `[REF_1]` ;
- les intervalles occupés par un jeton déjà présent dans la source sont
  verrouillés, ce qui couvre les valeurs contenant elles-mêmes `_` ou un
  chiffre (`PRENOM_1`).

Les deux sont testées séparément : chacune est retirée une fois pour vérifier
qu'un test la détecte.

### 3. Repliage réversible

`foldText` replie **point de code par point de code** et conserve une table
d'offsets vers la source. Un `toLowerCase()` global changerait la longueur
(`ß` → `ss`, `İ` → `i̇`) et désaligne tout. La table garantit que le texte non
remplacé ressort **identique au caractère près**.

### 4. Collision de compteurs Temporaire / Favoris

Les favoris survivent à la session, les temporaires non. Sans précaution un
nouveau `[PRENOM_1]` temporaire entrerait en collision avec un favori
`[PRENOM_1]` créé la semaine précédente.

Le prochain indice d'une catégorie est donc :

```
max( plus_haute_eau_session , plus_haute_eau_favoris ) + 1
```

La plus haute eau des favoris est persistée **en clair** dans
`localStorage` (`occulter.favorites.counters.v1`, et un plancher distinct
`occulter.reference.counters.v1` pour le référentiel RSSI) : elle doit rester
lisible **coffre verrouillé**, et un entier par catégorie n'est pas une donnée
personnelle.

À l'import JSON, une entrée dont le jeton est déjà pris par une **autre**
valeur reçoit un indice neuf ; une entrée de même valeur dans l'espace
personnel est fusionnée sans jamais toucher aux règles du référentiel RSSI.

### 5. Reconnaissance tolérante des jetons

On capture d'abord tout `[...]` plausible, puis on valide le contenu après
suppression des antislashs et des espaces, en exigeant le suffixe `_<chiffres>`.
Cette exigence évite de signaler comme orphelins les appels de note `[1]`, les
références `[Dupont]` et les liens Markdown `[texte](url)`.

Le formatage englobant survit naturellement : seul le jeton est remplacé, donc
`**[PRENOM_1]**` → `**Charles**`.

### 6. Un seul constructeur de payload

`buildClipboardPayload()` produit la chaîne envoyée au presse-papiers **et**
celle affichée en mode Brut. Deux chemins distincts dériveraient, et l'aperçu
« tel que copié » mentirait.

## Clés de stockage

| Clé | Support | Écrite quand | Contenu |
| --- | --- | --- | --- |
| `occulter.session.v1` | `sessionStorage` | ajout/modif d'une balise temporaire | entrées temporaires + compteurs de session |
| `occulter.favorites.v1` | `localStorage` | ajout/modif d'un favori | favoris, en clair ou enveloppe chiffrée AES-GCM |
| `occulter.favorites.counters.v1` | `localStorage` | ajout d'un favori | entier par catégorie, lisible coffre verrouillé |
| `occulter.prefs.v1` | `localStorage` | modification d'une préférence UI | aperçu ON/OFF, Annoté/Brut, consigne IA, contraste max |
| `occulter.reference.vault.v1` | `localStorage` | import d'un référentiel RSSI | enveloppe AES-GCM chiffrée au repos |
| `occulter.reference.tokens.v1` | `localStorage` | installation d'un référentiel RSSI | table `id aléatoire -> (catégorie, index)` sans aucune valeur |
| `occulter.reference.counters.v1` | `localStorage` | installation d'un référentiel RSSI | plancher de compteurs séparé des favoris |

Aucune de ces clés n'est écrite au chargement de la page.

## Coffre Favoris et Référentiel RSSI

PBKDF2-SHA-256, **600 000 itérations**, sel 16 octets aléatoires ; AES-GCM 256
bits, IV 12 octets aléatoires par chiffrement (et en-tête lié en AAD pour
l'enveloppe RSSI, avec mode par défaut clé aléatoire 256 bits en base 32
lisible). La clé dérivée reste en RAM (`CryptoKey` non extractible) pour la
durée de la session. Trois états pour le coffre Favoris : `clair`, `chiffré
déverrouillé`, `chiffré verrouillé`.

## Préparation du Lot 2

`anonymizeDocument()` **aplatit** le document en texte + table d'offsets,
exécute exactement le même matcher que `anonymizeText()`, puis reprojette les
intervalles en `BoundingBox`. Il n'y a donc qu'un seul moteur à auditer, et le
Lot 2 est purement additif.

L'évolution CSP requise au Lot 2 est documentée en commentaire dans
`public/_headers` : `connect-src 'self'`, `'wasm-unsafe-eval'`, COOP/COEP.
