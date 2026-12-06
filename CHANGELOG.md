# Changelog — Occulter

Toutes les évolutions notables d’Occulter sont consignées ici.  
Le projet suit le versionnement sémantique ([SemVer](https://semver.org/)).

---

## [0.2.0] — 2026-12-06

### Nouveautés majeures (100 % local, `connect-src 'none'`)

- **Extraction PDF natif & Tiny OCR ONNX local (`Document / OCR`)**
  - Lecture locale des PDF natifs (texte sélectionnable) via `pdfjs-dist` sans aucun modèle ni requête réseau.
  - Tiny OCR débrayable dans un Web Worker isolé (WASM / WebGPU) : deux profils Apache 2.0 prêts à l’emploi (`SumoOCR tiny` ~1,8 Mo INT8 CPU et `PP-OCRv5 Mobile Latin` ~12,7 Mo FP32 WebGPU/WASM) via dossier local, cache OPFS optionnel, partage automatique du binaire WASM avec le module NER, et script CLI `npm run ocr:download`.
  - Support ouvert de **tout modèle OCR ONNX compatible DBNet + CTC** (autres langues ou modèles internes fournis par une DSI) avec `config.json` optionnel (`name`, `H`, `time_stride`, `preferred_backend`).
  - Avertissement clair sur la dépendance de la précision OCR au modèle sélectionné et à la qualité du document source, et bouton 1-clic **« Analyser le texte extrait »** après import.
- **NER local WebGPU / WASM 100 % débrayable**
  - Modèle ONNX exécuté en Worker isolé depuis un dossier local ou le cache OPFS (`npm run ner:download` + guide manuel pas à pas dans la modale).
  - Mapping complet des 40 labels du modèle `nym` et fusion intelligente des adresses postales.
- **Import simplifié CSV / TSV avec gestion des conflits**
  - Import de listes de termes sensibles dans les **Favoris** et dans le **Constructeur RSSI** (`rssi.html`), avec aperçu et résolution des conflits (ignorer / écraser / conserver).

### Expérience utilisateur, accessibilité & gouvernance RSSI

- **Prise en main rapide en 3 étapes** dans l’état vide de la Zone 1 (disparaît dès la saisie).
- **Barre d’actions épurée + tiroir `Options` repliable** (avec compteur d’options actives) et harmonisation visuelle des boutons Zone 1 / Zone 2.
- **Aperçu en direct de la consigne IA préfixée** en modes Annoté et Brut.
- **Clarté Temporaires / Favoris / Organisation** (badges de portée `cet onglet` / `conservés` / `organisation`) + garde-fou natif `beforeunload` si des correspondances temporaires non restaurées risquent d’être perdues.
- **Accès 1-clic à la checklist d’audit 5 minutes** dans `rssi.html#checklist-audit` et depuis la modale `Audit F12`, plus documentation dédiée aux modèles OCR ONNX fournis par la DSI.
- **Retrait du bouton « Exemple »** sur l’écran principal (accessible uniquement via le parcours guidé `Comment ça marche` / `How it works`).

### Qualité & sécurité

- **550 tests automatisés** (34 fichiers), conformité WCAG 2.2 niveau AA vérifiée sous `axe-core` (FR & EN).
- **0 erreur / 0 avertissement** ESLint et TypeScript strict, **0 vulnérabilité** `npm audit`, **0 URL externe** dans `dist/` (`verify:dist` + `verify:release`).

---

## [0.1.0] — 2026-12-04

- Première version complète : anonymisation déterministe et balisage manuel, ré-identification Zone 2, conversion HTML → Markdown au collage, coffre chiffré AES-GCM 256 (PBKDF2 600 000 itérations), référentiels RSSI chiffrés (`occulter.reference.vault`), interface bilingue FR/EN, WCAG 2.2 AA, zéro réseau (`connect-src 'none'`) et zéro écriture de stockage au chargement.
