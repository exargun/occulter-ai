# Occulter

[English version (README.en.md)](README.en.md) · Instance publique : **[occulter-ai.com](https://occulter-ai.com)**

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

---

## Vérifier la promesse plutôt que la croire

1. Ouvrez les outils de développement (`F12`), onglet **Réseau**.
2. Cochez « Désactiver le cache » et passez en mode **Hors connexion**.
3. Déroulez un cycle complet : collez, balisez, copiez, collez une réponse,
   restituez, chiffrez vos favoris.

Aucune ligne n'apparaît. La politique de sécurité du contenu déclare
`connect-src 'none'` : un appel réseau est bloqué par le navigateur lui-même,
pas seulement par convention. Le tiroir **Audit F12** affiche les compteurs
mesurés à l'exécution.

---

## Ce que l'application fait

| Fonction | Détail |
| --- | --- |
| **Anonymiser** | Sélection à la souris ou au clavier (`Alt+Maj+B`), catégories prédéfinies ou créées à la volée, options casse et accents par entrée. Le texte déjà balisé est surligné dans le champ. |
| **Détecter** | Heuristiques locales : e-mails, téléphones FR/internationaux (espaces insécables compris), IBAN, SIRET, SIREN, NIR, IPv4, URLs — chacune avec sa catégorie sémantique dédiée (`[SIRET_1]`, `[NIR_1]`, etc.). Clés de contrôle arithmétiques (Luhn, mod 97) pour éviter les faux positifs. Validation humaine systématique. |
| **Coller riche** | Word, Outlook, Excel et web convertis en Markdown structuré, listes Word reconstruites comprises. Le HTML passe par un `DOMParser` inerte et n'atteint jamais le DOM. |
| **Restituer** | Tolère les dérives des LLM : casse, espaces internes, échappements Markdown (`\[PRENOM\_1\]`), formatage englobant (`**[PRENOM_1]**`). Une balise inconnue est signalée et corrigeable, jamais remplacée au hasard. |
| **Conserver** | Trois couches séparées : **référentiel RSSI** chiffré de l'organisation, **favoris personnels** (persistants, chiffrables par phrase de passe) et **temporaires** (effacés à la fermeture de l'onglet). Import/export JSON chiffré ou en clair. |
| **Gouverner (RSSI)** | Constructeur local dédié (`rssi.html`, 100 % navigateur, hors connexion) et outil CLI Apache 2.0 (`npm run reference:seal`) pour valider et chiffrer un référentiel `occulter.reference` v1 en AES-GCM 256. |
| **Purger** | Un bouton efface la mémoire de travail, le stockage de session, verrouille le coffre Favoris et le référentiel RSSI, et écrase le presse-papiers. |

---

## Démarrer en local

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

---

## Portes de validation

```bash
npm run verify
```

| Commande | Exigence |
| --- | --- |
| `npm run lint` | 0 erreur, 0 avertissement (`--max-warnings 0`) |
| `npm run typecheck` | 0 erreur, TypeScript strict |
| `npm test` | 512 tests (cœur, UI, sécurité, accessibilité axe-core) |
| `npm audit --audit-level=moderate` | 0 vulnérabilité, dépendances de développement incluses |
| `npm run build` | build Vite multi-pages (`index.html`, `tutoriel.html`, `rssi.html`) |
| `npm run verify:dist` | 0 URL externe dans `dist/`, 3 sprites présents, OFL livrée, 0 référence cassée |
| `npm run verify:release` | Identité légale complète, `LICENSE` et `NOTICE` conformes |
| `npm run reference:seal -- <clair.json> <chiffre.json>` | Valide puis chiffre un référentiel RSSI `occulter.reference` v1 (clé aléatoire 256 bits ou `--phrase`) |

---

## Garanties techniques

- **Zéro dépendance npm dans le cœur métier.** `src/core/` n'utilise que
  TypeScript standard et les API natives du navigateur (`Web Crypto`,
  `DOMParser`, `Storage`). Trois dépendances d'exécution en tout, toutes des
  polices embarquées.
- **Zéro écriture de stockage au chargement.** Ni `localStorage` ni
  `sessionStorage` ne sont touchés avant une action explicite de l'utilisateur
  (exemption de bandeau cookies CNIL art. 82, vérifiée par test).
- **Zéro requête externe.** Polices, icônes et grain sont servis depuis la
  même origine.
- **Chiffrement Web Crypto natif.** PBKDF2-HMAC-SHA-256 (600 000 itérations),
  AES-GCM 256 bits (en-tête lié en AAD pour le référentiel RSSI), clé non
  extractible gardée en RAM uniquement.
- **Accessibilité** visée dans l'interface principale sans surcouche : WCAG 2.2
  AA, RGAA 4.1.2, EN 301 549, Section 508.

---

## Documentation

| Document | Contenu |
| --- | --- |
| [Architecture](docs/ARCHITECTURE.md) | Décisions structurantes, stockage et cryptographie |
| [Carte du code](docs/CODEMAP.md) | Organisation des modules et flux de données |
| [Dépendances](docs/DEPENDANCES.md) | Inventaire complet des paquets et ce qui est bundlé |
| [Spécification référentiel RSSI](docs/SPEC-REFERENTIEL-RSSI.md) | Format ouvert `occulter.reference` v1 et enveloppe chiffrée |
| [Mise en production](docs/MISE-EN-PRODUCTION.md) | En-têtes HTTP, HSTS et vérifications avant diffusion |
| [Sécurité](SECURITY.md) | Signalement de vulnérabilités et modèle de menace |
| [Contribuer](CONTRIBUTING.md) | Invariants du dépôt et portes de validation |

---

## Licence

**Apache License 2.0** — texte complet dans [LICENSE](LICENSE), avis de droit
d'auteur dans [NOTICE](NOTICE).

### Polices de caractères — SIL Open Font License 1.1

Inter, Newsreader et IBM Plex Mono via les paquets `@fontsource` correspondants.
Conformément à la clause 2 de l'OFL, leurs avis de copyright et le texte complet
de la licence sont redistribués avec le site dans `dist/LICENSES.txt`
([public/LICENSES.txt](public/LICENSES.txt)), contrôlé automatiquement par
`npm run verify:dist`.
