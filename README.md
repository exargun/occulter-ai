# Occulter

[Français](#français) · [English](#english) · **[occulter-ai.com](https://occulter-ai.com)** ([EN](https://occulter-ai.com/?lang=en)) · License: **Apache 2.0**

---

## Français

Anonymisation et ré-identification de prompts IA — **100 % dans votre
navigateur**, zéro serveur, vérifiable dans les outils de développement (`F12`).

L'application remplace les valeurs sensibles que vous désignez par des jetons
courts et stables — `Charles` devient `[PRENOM_1]` — avant que vous copiiez le
texte dans l'outil d'IA de votre choix. Au retour, elle restitue les valeurs
d'origine, même si le modèle a déformé les balises en chemin.

> **Positionnement** : Occulter est un **outil d'hygiène de prompt** destiné à
> réduire le risque résiduel avant un copier-coller vers une IA. Ce n'est ni une
> solution infaillible, ni un substitut à un DLP ou à une politique de sécurité
> d'entreprise : la relecture finale reste indispensable.

### Vérifier la promesse plutôt que la croire

1. Ouvrez les outils de développement (`F12`), onglet **Réseau**.
2. Cochez « Désactiver le cache » et passez en mode **Hors connexion**.
3. Déroulez un cycle complet : collez, balisez, copiez, collez une réponse,
   restituez, chiffrez vos favoris.

Aucune ligne n'apparaît. La politique de sécurité du contenu déclare
`connect-src 'none'` : un appel réseau est bloqué par le navigateur lui-même,
pas seulement par convention. Le tiroir **Audit F12** affiche les compteurs
mesurés à l'exécution.

Pour les équipes sécurité / RSSI, une **checklist d'audit en 5 minutes** et le
constructeur hors connexion de référentiels sont disponibles dans l'**Espace
RSSI** (`rssi.html`) et dans [SECURITY.md](SECURITY.md).

### Ce que l'application fait

| Fonction | Détail |
| --- | --- |
| **Anonymiser** | Sélection à la souris ou au clavier (`Alt+Maj+B`), catégories prédéfinies ou créées à la volée, options casse et accents par entrée. Le texte déjà balisé est surligné dans le champ. Prévisualisation en direct (Annoté / Brut), y compris la consigne IA préfixée lorsqu'elle est cochée. |
| **Détecter (déterministe)** | Heuristiques locales : e-mails, téléphones FR/internationaux (espaces insécables compris), IBAN, SIRET, SIREN, NIR, IPv4, URLs — chacune avec sa catégorie sémantique dédiée (`[SIRET_1]`, `[NIR_1]`, etc.). Clés de contrôle arithmétiques (Luhn, mod 97) pour éviter les faux positifs. Validation humaine systématique. |
| **NER local optionnel** | Détection probabiliste des noms propres, sociétés et adresses en **WebGPU / WASM** dans un Web Worker dédié (`onnxruntime-web`), **100 % débrayable** (désactivé par défaut). Les fichiers ONNX + WASM sont chargés depuis un **dossier local** (cache OPFS optionnel) sans aucune requête réseau (`connect-src 'none'` intact). Suggestions à valider uniquement. |
| **Document / Tiny OCR** | Extraction 100 % locale des **PDF natifs** (zéro modèle requis, `pdfjs-dist` hors réseau) et **Tiny OCR** optionnel sur images (PNG/JPEG/WebP) et PDF scannés via **SumoOCR tiny** (~1,8 Mo, Apache 2.0) ou **PP-OCRv5 Mobile Latin** (~12,7 Mo, Apache 2.0) dans un Web Worker ONNX dédié. |
| **Import CSV / TSV** | Import simplifié de listes de valeurs dans les **Favoris** et dans le **Constructeur RSSI** (détection automatique du séparateur `,`/`;`/`\t` et des en-têtes FR/EN), avec aperçu et résolution explicite des conflits. |
| **Coller riche** | Word, Outlook, Excel et web convertis en Markdown structuré, listes Word reconstruites comprises. Le HTML passe par un `DOMParser` inerte et n'atteint jamais le DOM. |
| **Restituer** | Tolère les dérives des LLM : casse, espaces internes, échappements Markdown (`\[PRENOM\_1\]`), formatage englobant (`**[PRENOM_1]**`). Une balise inconnue est signalée et corrigeable, jamais remplacée au hasard. |
| **Conserver** | Trois couches séparées : **référentiel RSSI** chiffré de l'organisation, **favoris personnels** (persistants, chiffrables par phrase de passe) et **temporaires** (effacés à la fermeture de l'onglet). Import/export JSON chiffré ou en clair, et import CSV/TSV. |
| **Gouverner (RSSI)** | Constructeur local dédié (`rssi.html`, 100 % navigateur, hors connexion) et outil CLI Apache 2.0 (`npm run reference:seal`) pour valider et chiffrer un référentiel `occulter.reference` v1 en AES-GCM 256, avec date de validité (`valideJusquau`) et verrouillage de désactivation (`verrouillerDesactivation`). |
| **Bilingue FR / EN** | Bascule instantanée `FR | EN` dans l'en-tête ou via `?lang=en`, avec catégories anglaises dédiées (`[PERSON_1]`, `[COMPANY_1]`, `[PHONE_1]`, etc.), débrayage automatique des identifiants français (SIRET/SIREN/NIR) et guide statique anglais (`how-it-works.html`). |
| **Purger** | Un bouton efface la mémoire de travail, le stockage de session, verrouille le coffre Favoris et le référentiel RSSI, et écrase le presse-papiers. |

### Démarrer en local ou auto-héberger sur un intranet en 2 minutes

Prérequis : **Node.js 22+**.

```bash
npm ci
npm run dev
```

Pour exécuter l'application **sous ses vrais en-têtes de sécurité de
production** (`connect-src 'none'`) :

```bash
npm run build && npm run preview
```

`npm run dev` n'applique pas la CSP stricte (le rechargement à chaud en a
besoin). Toute mesure de sécurité se fait sur `npm run preview` ou en
production.

#### Auto-hébergement intranet / air-gapped

1. Générez le livrable statique autonome (`npm run build`) ou récupérez l'archive
   d'une release GitHub (`dist/` ~2,1 Mo avec PDF.js paresseux, zéro backend, zéro
   URL externe, chemins relatifs `base: './'`).
2. Copiez le contenu de `dist/` sur votre serveur statique interne (Nginx,
   Apache, IIS, Cloudflare Pages, sous-chemin `/occulter/` accepté).
3. Appliquez les en-têtes HTTP de `public/_headers` (un exemple Nginx prêt à
   l'emploi figure en commentaire dans ce fichier) et vérifiez dans `F12` que
   `Content-Security-Policy` déclare bien `connect-src 'none'`.

#### Préparer un dossier de modèle NER ou Tiny OCR local hors navigateur (optionnel)

```bash
# NER multilingue recommandé (nym-pii-multilingual q4, ~210 Mo, MIT) + WASM local :
npm run ner:download -- --model nym-q4 --out ./modele-ner

# Tiny OCR recommandé pour images et PDF scannés (SumoOCR tiny, ~1,8 Mo, Apache 2.0) :
npm run ocr:download -- --model sumo-tiny --out ./modele-ocr

# Alternative haute précision FP32 WebGPU/WASM (PP-OCRv5 Mobile Latin, ~12,7 Mo, Apache 2.0) :
npm run ocr:download -- --model ppocrv5-latin --out ./modele-ocr-v5
```

Liez ensuite ce dossier depuis le bouton **NER** ou le panneau **Document / OCR**
(un guide pas à pas d'installation manuelle figure aussi dans chaque modale).

### Portes de validation

```bash
npm run verify && npm run verify:release
```

| Commande | Exigence |
| --- | --- |
| `npm run lint` | 0 erreur, 0 avertissement (`--max-warnings 0`) |
| `npm run typecheck` | 0 erreur, TypeScript strict |
| `npm test` | 557 tests (cœur, UI, CSV, NER, OCR/PDF/Office, i18n, sécurité, accessibilité axe-core) |
| `npm audit --audit-level=moderate` | 0 vulnérabilité modérée ou supérieure, dépendances de développement incluses |
| `npm run build` | Build Vite multi-pages (`index.html`, `tutoriel.html`, `how-it-works.html`, `rssi.html`) |
| `npm run verify:dist` | 0 URL externe dans `dist/`, 3 sprites présents, OFL livrée, 0 référence cassée |
| `npm run verify:release` | Identité légale complète, `LICENSE` et `NOTICE` conformes |
| `npm run reference:seal -- <clair.json> <chiffre.json>` | Valide puis chiffre un référentiel RSSI `occulter.reference` v1 (clé aléatoire 256 bits ou `--phrase`) |
| `npm run ner:download -- --model nym-q4 --out <dossier>` | Télécharge hors navigateur un modèle ONNX + runtime WASM local pour le NER optionnel |
| `npm run ocr:download -- --model sumo-tiny --out <dossier>` | Télécharge hors navigateur un modèle Tiny OCR Apache 2.0 + runtime WASM local |

### Garanties techniques

- **Zéro dépendance npm dans le cœur métier.** `src/core/` n'utilise que
  TypeScript standard et les API natives du navigateur (`Web Crypto`,
  `DOMParser`, `Storage`). Côté exécution : trois polices `@fontsource` et
  `onnxruntime-web` (chargé à la demande dans un Web Worker uniquement si le NER
  optionnel est activé).
- **Zéro écriture de stockage au chargement.** Ni `localStorage` ni
  `sessionStorage` ne sont touchés avant une action explicite de l'utilisateur
  (exemption de bandeau cookies CNIL art. 82, vérifiée par test).
- **Zéro requête externe.** Polices, icônes et grain sont servis depuis la
  même origine. Le NER optionnel lit exclusivement les fichiers d'un dossier
  local (ou du cache OPFS du navigateur), sans aucun `fetch()`.
- **Chiffrement Web Crypto natif.** PBKDF2-HMAC-SHA-256 (600 000 itérations),
  AES-GCM 256 bits (en-tête lié en AAD pour le référentiel RSSI), clé non
  extractible gardée en RAM uniquement.
- **Accessibilité** visée dans l'interface principale sans surcouche : WCAG 2.2
  AA, RGAA 4.1.2, EN 301 549, Section 508.

### Documentation (FR)

| Document | Contenu |
| --- | --- |
| [Architecture](docs/ARCHITECTURE.md) | Décisions structurantes, stockage et cryptographie |
| [Carte du code](docs/CODEMAP.md) | Organisation des modules et flux de données |
| [Dépendances](docs/DEPENDANCES.md) | Inventaire complet des paquets et ce qui est bundlé |
| [Spécification référentiel RSSI](docs/SPEC-REFERENTIEL-RSSI.md) | Format ouvert `occulter.reference` v1 et enveloppe chiffrée |
| [Mise en production](docs/MISE-EN-PRODUCTION.md) | En-têtes HTTP, HSTS et vérifications avant diffusion |
| [Sécurité](SECURITY.md) | Signalement de vulnérabilités et modèle de menace (FR/EN) |
| [Contribuer](CONTRIBUTING.md) | Invariants du dépôt et portes de validation |

---

## English

Local prompt anonymization and re-identification for AI assistants — **100%
in your browser**, zero backend, verifiable in Developer Tools (`F12`).

Occulter replaces sensitive values you select with short, stable placeholders —
`Clara` becomes `[PERSON_1]` — before you paste text into the AI tool of your
choice. When the AI replies, it restores your original values even if the model
altered token casing, spacing, or Markdown escaping.

> **Positioning**: Occulter is a **prompt-hygiene tool** designed to reduce
> residual risk before copying text into an AI tool. It is neither an infallible
> solution nor a substitute for a DLP or corporate security policy: final human
> review remains essential.

### Verify the guarantee instead of trusting it

1. Open Developer Tools (`F12`) → **Network** tab.
2. Enable **Disable cache** and switch throttling to **Offline**.
3. Run a full round-trip: paste text, tag values, copy for AI, paste a reply,
   restore values, encrypt favorites.

Zero requests appear. The served Content Security Policy declares
`connect-src 'none'`: outbound calls are blocked by the browser itself, not
merely by code convention. The **Audit F12** drawer displays live runtime
measurements.

For security teams and CISOs, see the **5-minute audit checklist** directly in
the **CISO Space** (`rssi.html?lang=en`), the static guide
(`how-it-works.html`), and [SECURITY.md](SECURITY.md).

### What Occulter does

| Feature | Details |
| --- | --- |
| **Anonymize** | Mouse or keyboard selection (`Alt+Shift+B`), universal English categories (`[PERSON_1]`, `[COMPANY_1]`, `[PHONE_1]`, etc.) or custom categories on the fly, per-entry case and accent options, live Annotated/Raw preview including the prefixed AI instruction when enabled. |
| **Deterministic scan** | Local heuristics: e-mail, phone, IBAN (ISO 13616 mod-97), IPv4, URLs — plus SIRET/SIREN/NIR in French mode (automatically disabled in English mode). Every suggestion requires explicit human approval. |
| **Optional local NER** | Probabilistic detection of person names, organizations, and street addresses via **WebGPU / WASM** in a dedicated Web Worker (`onnxruntime-web`), **100% toggleable** (OFF by default). ONNX model + WASM binary load from a **local folder** (optional OPFS cache) with zero `fetch()` calls (`connect-src 'none'` preserved). Suggestion-only; human review required. |
| **Document / Tiny OCR** | 100% local text extraction from **digital PDFs** (zero model required, offline `pdfjs-dist`) plus optional **Tiny OCR** for images (PNG/JPEG/WebP) and scanned PDFs via **SumoOCR tiny** (~1.8 MB, Apache 2.0) or **PP-OCRv5 Mobile Latin** (~12.7 MB, Apache 2.0) in a dedicated ONNX Web Worker. |
| **CSV / TSV import** | Streamlined import into **Favorites** and the **CISO Reference builder** (auto-detects `,`/`;`/`\t` and FR/EN headers) with preview and explicit conflict resolution. |
| **Rich paste** | Converts Word, Outlook, Excel, and web clipboard HTML into structured Markdown via an inert `DOMParser` (never injected into the DOM). |
| **Restore** | Tolerates typical LLM drift (casing, inner spaces, Markdown escapes `\[PERSON\_1\]`, bold wrapping). Unrecognized tokens are flagged and fixable, never silently replaced. |
| **Three-layer registry** | **Organization CISO reference** (encrypted AES-GCM 256 at rest, RAM-only key), **personal favorites** (persistent, optional PBKDF2 600,000-iteration encrypted vault), and **temporary** entries (cleared when the tab closes). |
| **CISO governance** | Dedicated offline browser builder (`rssi.html?lang=en`) and Apache 2.0 CLI (`npm run reference:seal`) using the open `occulter.reference` v1 schema, supporting expiry dates (`valideJusquau`) and rule lock (`verrouillerDesactivation`). |
| **Emergency purge** | One button wipes both text fields, clears session tokens, locks vaults and references, and overwrites the clipboard. |

### Self-host on an air-gapped intranet in 2 minutes

Prerequisites for building from source: **Node.js 22+**.

```bash
npm ci
npm run verify && npm run verify:release
```

1. `npm run build` outputs a self-contained static `dist/` folder (~2.1 MB with
   lazy-loaded PDF.js, zero backend, zero external URLs, relative paths via `base: './'`).
2. Copy `dist/` to any internal static web server (Nginx, Apache, IIS,
   Cloudflare Pages — subpath hosting such as `/occulter/` works out of the box).
3. Apply the HTTP security headers from `public/_headers` (an equivalent Nginx
   snippet is included in comments) and verify `connect-src 'none'` in DevTools.

```bash
npm run dev      # local dev server (HMR, relaxed CSP)
npm run preview  # serve dist/ under exact production CSP headers (connect-src 'none')
```

#### Prepare a local NER or Tiny OCR model folder offline (optional)

```bash
# Recommended multilingual NER model (nym-pii-multilingual q4, ~210 MB, MIT) + local WASM runtime
npm run ner:download -- --model nym-q4 --out ./ner-model

# Recommended Tiny OCR for images & scanned PDFs (SumoOCR tiny, ~1.8 MB, Apache 2.0)
npm run ocr:download -- --model sumo-tiny --out ./ocr-model

# High-precision FP32 WebGPU/WASM alternative (PP-OCRv5 Mobile Latin, ~12.7 MB, Apache 2.0)
npm run ocr:download -- --model ppocrv5-latin --out ./ocr-model-v5
```

#### Seal an organization reference via CLI

```bash
# Random 256-bit key printed to stdout (recommended)
npm run reference:seal -- source-clear.json reference-encrypted.json

# Passphrase mode via environment variable (PBKDF2-SHA-256, 600,000 iterations)
OCCULTER_REFERENCE_PASSPHRASE="your-strong-passphrase" \
  npm run reference:seal -- source-clear.json reference-encrypted.json --phrase
```

### Guarantees enforced by CI

Every commit passes `npm run verify && npm run verify:release`
([.github/workflows/verify.yml](.github/workflows/verify.yml)):

- **Zero npm dependencies in `src/core/`** (pure TypeScript + Web Crypto API).
- **Zero external URLs in `dist/`**, zero `WebSocket` / `EventSource` /
  `RTCPeerConnection` / `window.open` (`scripts/verify-dist.ts`).
- **Zero storage writes on page load** (`localStorage` / `sessionStorage`
  untouched until explicit user action).
- **557 automated tests**, including WCAG 2.2 Level AA checked via `axe-core`
  across both French and English interfaces.

---

## Licence / License

**Apache License 2.0** — full text in [LICENSE](LICENSE), copyright notice in
[NOTICE](NOTICE).

### Fonts — SIL Open Font License 1.1

Inter, Newsreader, and IBM Plex Mono are bundled via `@fontsource`. Per OFL
clause 2, their copyright notices and full license text are redistributed with
the site in `dist/LICENSES.txt` ([public/LICENSES.txt](public/LICENSES.txt)),
automatically verified by `npm run verify:dist`.
