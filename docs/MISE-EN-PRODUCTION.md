# Mise en production — liste de contrôle

À dérouler avant toute diffusion publique. Les points **bloquants** exposent
à un manquement légal ou à une promesse non tenue ; les autres relèvent de la
qualité.

---

## 1. Bloquant — identité légale

`src/config/legal.ts` porte des champs marqués
`[À COMPLÉTER AVANT MISE EN PROD]`. L'interface affiche un avertissement en
tête des mentions légales tant qu'il en reste, et `missingLegalFields()` les
énumère.

| Champ | Pourquoi c'est obligatoire |
| --- | --- |
| `publisherName`, `publisherLegalForm`, `publisherAddress` | LCEN art. 6-III : identification de l'éditeur. |
| `publisherEmail` | Sans contact, le droit d'accès RGPD (art. 15) est inexerçable. |
| `publisherPhone`, `publicationDirector`, `publisherRegistration` | LCEN. |
| `hostName`, `hostAddress`, `hostPhone` | LCEN art. 6-III. **Relever les coordonnées officielles de l'hébergeur retenu** — les citer de mémoire n'a aucune valeur dans des mentions légales. |
| `accessibilityContact` | RGAA : canal de signalement obligatoire. |
| `accessibilityAuditDate` | Date de la dernière évaluation. |

Vérifier ensuite dans l'application : l'avertissement doit avoir disparu.

---

## 2. Bloquant — en-têtes réellement appliqués

`public/_headers` est au format Cloudflare Pages. **Sur tout autre hébergeur,
ce fichier est ignoré sans le moindre message.** La référence Nginx
équivalente est en commentaire dans le fichier.

Après déploiement, vérifier sur l'URL réelle :

```powershell
curl.exe -sI https://VOTRE-DOMAINE/ | Select-String -Pattern "content-security-policy|referrer-policy|x-content-type|permissions-policy|x-frame"
```

Puis, dans le navigateur, sur la page déployée :

1. Console : `fetch('/')` doit être **refusé** par `connect-src 'none'`.
2. Console : injecter un `<style>` ne doit **rien** changer.
3. Onglet Réseau : **zéro** requête hors de votre domaine.

Si la CSP n'est pas appliquée, la promesse centrale du produit ne tient plus.

### À ajouter au moment du déploiement : HSTS

`security/http-headers.ts` ne porte **pas** `Strict-Transport-Security`, et
c'est volontaire : l'en-tête n'a de sens qu'en HTTPS sur un domaine réel, et
`npm run preview` sert en HTTP. Posé en local, il forcerait le navigateur à
exiger HTTPS sur `localhost` — pour des mois.

Une fois le domaine en place et le certificat valide, l'ajouter **chez
l'hébergeur** :

```
Strict-Transport-Security: max-age=63072000; includeSubDomains
```

`preload` seulement après vérification que tous les sous-domaines sont en
HTTPS : l'inscription à la liste de préchargement est difficile à défaire.

### WebRTC : ce que la CSP ne couvre pas

Mesuré le 27 novembre 2026 : **aucune directive CSP ne gouverne WebRTC.** Une
`RTCPeerConnection` s'ouvre et rassemble ses candidats ICE sans déclencher le
moindre refus. La seule protection est que le livrable n'en contient pas, ce
que `npm run verify:dist` vérifie à chaque construction. Si un jour un
`RTCPeerConnection` entre dans le code, **la CSP ne l'arrêtera pas**.

---

## 3. Bloquant — rejouer la recette navigateur

La recette est à rejouer **sur l'hébergement réel**, en particulier :

- stockage vide après chargement complet (`localStorage` et `sessionStorage`) ;
- cycle complet **hors connexion** : couper le réseau, puis baliser, analyser,
  chiffrer, verrouiller, déverrouiller, purger ;
- reflow à 320 px et zoom à 200 % sans défilement horizontal ;
- les trois sprites se chargent, casse exacte comprise.

---

## 4. Licence et redistribution

- `LICENSE` — texte canonique **Apache License 2.0**, verbatim.
- `NOTICE` — avis de droit d'auteur et recensement des polices redistribuées.
- `public/LICENSES.txt` (`dist/LICENSES.txt`) — avis de copyright et texte
  complet de la **SIL Open Font License 1.1** accompagnant les six fichiers
  WOFF2 redistribués (Inter, Newsreader, IBM Plex Mono). `npm run verify:dist`
  échoue si le fichier manque ou est tronqué.

---

## 5. Commandes de vérification finale

```bash
npm ci && npm run verify && npm run verify:release
```

Doit donner : lint 0, typecheck 0, 557 tests verts, audit 0 vulnérabilité,
build, `verify-dist OK` et `verify-release OK`. Note CSP : `script-src` autorise
`'self' 'wasm-unsafe-eval'` pour compiler le runtime WASM/WebGPU du NER et du
Tiny OCR locaux optionnels, sans jamais autoriser `eval()` JS (`'unsafe-eval'`
interdit) ni aucune requête réseau (`connect-src 'none'` intact).

```bash
npm run preview
```

Puis dérouler la section 2 ci-dessus dans le navigateur.
