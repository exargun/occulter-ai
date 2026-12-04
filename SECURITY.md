# Politique de sécurité — Occulter

## Signaler une vulnérabilité

Si vous découvrez une faille de sécurité (contournement de CSP, fuite réseau,
faille XSS, défaut cryptographique ou fuite de données locales), **ne publiez pas
d'issue publique** avant coordination.

- **Contact** : `my.rooster.fr@gmail.com` (objet : `[SECURITY] Occulter — ...`)
- **Informations utiles** : version ou commit concerné, étapes de reproduction,
  impact estimé et preuve de concept si applicable.
- **Accusé de réception visé** : sous 72 heures.

---

## Garanties de sécurité vérifiables

Occulter est conçu pour résister à un audit direct dans les outils de
développement (`F12`) :

1. **Zéro requête réseau sortante** : politique `Content-Security-Policy`
   imposant `connect-src 'none'`, `object-src 'none'`, `frame-ancestors 'none'`,
   `base-uri 'none'` et `form-action 'none'` (source unique dans
   `security/http-headers.ts`).
2. **Zéro `innerHTML`, zéro `eval`, zéro style inline** : construction DOM par
   `createElement` / `createTextNode` uniquement, verrouillée par ESLint.
3. **Zéro dépendance npm dans `src/core/`** : cœur métier en TypeScript strict
   sur les Web APIs natives (`Web Crypto`, `DOMParser`, `Storage`).
4. **Chiffrement natif Web Crypto** :
   - Coffre Favoris : AES-GCM 256 bits, IV 12 octets aléatoire par écriture,
     PBKDF2-HMAC-SHA-256 à 600 000 itérations, clé `CryptoKey` non extractible
     en RAM uniquement.
   - Référentiel RSSI : AES-GCM 256 bits avec en-tête lié en AAD (clé aléatoire
     256 bits en base 32 lisible par défaut, ou phrase de passe PBKDF2 600 000
     itérations).
5. **Contrôles post-build automatisés** (`npm run verify:dist`) : le build
   échoue si une URL externe (`http://` / `https://`) ou une primitive de sortie
   (`new WebSocket`, `new EventSource`, `new RTCPeerConnection`, `window.open`,
   `importScripts`) apparaît dans `dist/`.

---

## Modèle de menace et limites assumées

- **Hors périmètre** : un poste déjà compromis, une extension navigateur
  malveillante ayant accès au DOM, ou un utilisateur autorisé qui inspecte la
  mémoire vive via `F12` après avoir saisi sa propre clé.
- **WebRTC** : aucune directive CSP actuellement implémentée par les navigateurs
  ne bloque `RTCPeerConnection`. La garantie repose sur l'absence vérifiée de
  toute primitive WebRTC dans le livrable (`scripts/verify-dist.ts`).
- **Aide à la conformité** : un outil côté client ne remplace pas une politique
  DLP ni une relecture humaine avant envoi vers une IA tierce.
