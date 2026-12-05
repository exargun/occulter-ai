# Politique de sécurité / Security Policy — Occulter

[Français](#français) · [English](#english)

---

## Français

### Signaler une vulnérabilité

Si vous découvrez une faille de sécurité (contournement de CSP, fuite réseau,
faille XSS, défaut cryptographique ou fuite de données locales), **ne publiez pas
d'issue publique** avant coordination.

- **Contact** : `my.rooster.fr@gmail.com` (objet : `[SECURITY] Occulter — ...`)
- **Informations utiles** : version ou commit concerné, étapes de reproduction,
  impact estimé et preuve de concept si applicable.
- **Accusé de réception visé** : sous 72 heures.

### Garanties de sécurité vérifiables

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

### Modèle de menace et limites assumées

- **Hors périmètre** : un poste déjà compromis, une extension navigateur
  malveillante ayant accès au DOM, ou un utilisateur autorisé qui inspecte la
  mémoire vive via `F12` après avoir saisi sa propre clé.
- **WebRTC** : aucune directive CSP actuellement implémentée par les navigateurs
  ne bloque `RTCPeerConnection`. La garantie repose sur l'absence vérifiée de
  toute primitive WebRTC dans le livrable (`scripts/verify-dist.ts`).
- **Aide à la conformité** : un outil côté client ne remplace pas une politique
  DLP ni une relecture humaine avant envoi vers une IA tierce.

---

## English

### Reporting a vulnerability

If you discover a security vulnerability (CSP bypass, network leak, XSS,
cryptographic flaw, or unintended local data persistence), **please do not open
a public issue** before coordinated disclosure.

- **Contact**: `my.rooster.fr@gmail.com` (subject: `[SECURITY] Occulter — ...`)
- **Helpful details**: affected version or commit, reproduction steps, estimated
  impact, and proof of concept if applicable.
- **Target acknowledgement**: within 72 hours.

### Verifiable security guarantees

Occulter is engineered to withstand direct inspection in browser Developer Tools
(`F12`):

1. **Zero outbound network requests**: `Content-Security-Policy` enforces
   `connect-src 'none'`, `object-src 'none'`, `frame-ancestors 'none'`,
   `base-uri 'none'`, and `form-action 'none'` (single source of truth in
   `security/http-headers.ts`).
2. **Zero `innerHTML`, zero `eval`, zero inline styles**: DOM construction uses
   `createElement` / `createTextNode` only, enforced by ESLint.
3. **Zero npm dependencies in `src/core/`**: pure strict TypeScript built solely
   on native browser Web APIs (`Web Crypto`, `DOMParser`, `Storage`).
4. **Native Web Crypto encryption**:
   - Favorites vault: AES-GCM 256-bit, fresh 12-byte random IV per write,
     PBKDF2-HMAC-SHA-256 at 600,000 iterations, non-extractable `CryptoKey`
     kept in RAM only.
   - CISO reference: AES-GCM 256-bit with header bound as AAD (256-bit random
     readable base-32 key by default, or PBKDF2 600,000-iteration passphrase).
5. **Automated post-build verification** (`npm run verify:dist`): the build
   fails if any external URL (`http://` / `https://`) or egress primitive
   (`new WebSocket`, `new EventSource`, `new RTCPeerConnection`, `window.open`,
   `importScripts`) appears anywhere in `dist/`.

### Threat model and assumed limitations

- **Out of scope**: an already-compromised endpoint, a malicious browser
  extension with DOM access, or an authorized user inspecting RAM via `F12`
  after entering their own key.
- **WebRTC**: no CSP directive currently implemented by browsers blocks
  `RTCPeerConnection`. The guarantee relies on the verified absence of any
  WebRTC primitive in the built bundle (`scripts/verify-dist.ts`).
- **Prompt-hygiene aid**: a client-side tool does not replace a corporate DLP,
  an AI governance policy, or final human review before sending text to an AI.
