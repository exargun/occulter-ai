/**
 * Contenus des trois modales d'information : Audit F12, Mentions legales &
 * Confidentialite, Accessibilite.
 *
 * Tout ce qui est chiffre ici est MESURE a l'ouverture, jamais ecrit en dur :
 * un panneau d'audit qui affiche « 0 requete » sans avoir compte ne vaut rien.
 */

import {
  LEGAL,
  REPOSITORY_PATH,
  legalForLocale,
  missingLegalFields,
  storagePurposesForLocale,
} from '../../config/legal.ts';
import type { Locale } from '../../core/types.ts';
import type { Persistence } from '../../core/storage.ts';
import type { HardwareCapabilities } from '../../ocr/capabilities.ts';
import { el } from '../dom.ts';
import { formatBytes, tr } from '../i18n.ts';
import { foreignBytes, isDevServer, listResources, type NetworkAudit } from '../net-audit.ts';

function row(cells: readonly (string | Node)[], header = false): HTMLElement {
  const tag = header ? 'th' : 'td';
  return el('tr', {}, ...cells.map((cell) => el(tag, {}, cell)));
}

function table(headers: readonly string[], rows: readonly HTMLElement[]): HTMLElement {
  return el(
    'table',
    { class: 'table' },
    el('thead', {}, row(headers, true)),
    el('tbody', {}, ...rows),
  );
}

// ---------------------------------------------------------------------------
// Audit F12
// ---------------------------------------------------------------------------

export interface AuditModalInput {
  readonly network: NetworkAudit;
  readonly persistence: Persistence;
  readonly capabilities: HardwareCapabilities | null;
  readonly locale?: Locale;
}

export function auditModalBody(input: AuditModalInput): Node[] {
  const locale: Locale = input.locale ?? 'fr';
  const resources = listResources();
  const foreign = resources.filter((resource) => !resource.sameOrigin);
  const inventory = input.persistence.inventory();
  const dev = isDevServer();

  const nodes: Node[] = [];

  nodes.push(
    el('h3', { text: tr(locale, 'Vérifier vous-même, en trois étapes', 'Verify it yourself in three steps') }),
    el(
      'ol',
      {},
      el(
        'li',
        {},
        tr(locale, 'Ouvrez les outils de développement (', 'Open Developer Tools ('),
        el('kbd', { text: 'F12' }),
        tr(locale, ') puis l’onglet Réseau.', ') and open the Network tab.'),
      ),
      el(
        'li',
        {},
        tr(
          locale,
          'Cochez « Désactiver le cache » et passez le mode sur « Hors connexion ».',
          'Check “Disable cache” and switch network throttling to “Offline”.',
        ),
      ),
      el(
        'li',
        {},
        tr(
          locale,
          'Déroulez un cycle complet : collez un texte, balisez, copiez, collez une réponse, restituez. Aucune ligne ne doit apparaître.',
          'Run a full round-trip: paste text, tag, copy, paste a reply, restore. Zero requests should appear.',
        ),
      ),
    ),
    el(
      'p',
      { class: 'note' },
      tr(locale, 'Pour les équipes sécurité : ', 'For security teams: '),
      el('a', {
        text: tr(locale, 'checklist d’audit en 5 minutes (Espace RSSI)', '5-minute audit checklist (CISO Space)'),
        attrs: {
          href: locale === 'en' ? './rssi.html?lang=en#checklist-audit' : './rssi.html#checklist-audit',
        },
      }),
      ' · ',
      tr(locale, 'Code source Apache 2.0 : ', 'Open-source Apache 2.0: '),
      el('code', { text: REPOSITORY_PATH }),
    ),
  );

  if (dev) {
    nodes.push(
      el(
        'p',
        { class: 'note note--warning' },
        el('strong', { text: tr(locale, 'Mode développement. ', 'Development mode. ') }),
        tr(
          locale,
          'Vite sert les modules un par un et ouvre un WebSocket de rechargement à chaud. Ce bruit n’existe pas dans la version compilée : refaites la mesure sur un `npm run build` servi par `npm run preview`.',
          'Vite serves individual modules and opens a live-reload WebSocket. That noise does not exist in production builds: re-verify on `npm run build` served via `npm run preview`.',
        ),
      ),
    );
  }

  nodes.push(
    el('h3', { text: tr(locale, 'Appels sortants interceptés', 'Intercepted outbound calls') }),
    el(
      'p',
      {},
      tr(
        locale,
        'Les trois interfaces par lesquelles du code applicatif envoie des données (',
        'The three application-level APIs used to send data (',
      ),
      el('code', { text: 'fetch' }),
      ', ',
      el('code', { text: 'XMLHttpRequest' }),
      ', ',
      el('code', { text: 'navigator.sendBeacon' }),
      tr(
        locale,
        ') sont enveloppées avant tout autre code. Compteur depuis le chargement : ',
        ') are wrapped before any other code runs. Counter since page load: ',
      ),
      el('strong', { text: String(input.network.count) }),
      '.',
    ),
    el(
      'p',
      { class: 'muted' },
      tr(locale, 'Ce compteur ne voit pas tout. Il ignore ', 'This counter does not see everything. It ignores '),
      el('code', { text: 'WebSocket' }),
      ', ',
      el('code', { text: 'EventSource' }),
      tr(
        locale,
        ', les chargements déclenchés par une balise (image, script, police), et WebRTC. Cinq tentatives par ces voies laissent le compteur à zéro.',
        ', tag-initiated loads (image, script, font), and WebRTC. Attempts through those channels leave this counter at zero.',
      ),
    ),
    el(
      'p',
      { class: 'muted' },
      tr(
        locale,
        'Les trois premières sont bloquées par la politique de sécurité, et le tableau des ressources ci-dessous montre celles qui laissent une trace — une ',
        'The first three are blocked by the Content Security Policy, and the resource table below shows tag loads — a ',
      ),
      el('code', { text: 'WebSocket' }),
      tr(locale, ' n’en laisse aucune. ', ' leaves none. '),
      el('strong', {
        text: tr(locale, 'WebRTC, lui, n’est pas bloqué', 'WebRTC is not blocked by CSP'),
      }),
      tr(locale, ' : une ', ': an '),
      el('code', { text: 'RTCPeerConnection' }),
      tr(
        locale,
        ' s’ouvre et rassemble ses candidats sans déclencher le moindre refus. La directive ',
        ' can open and gather candidates without triggering a CSP violation. The draft ',
      ),
      el('code', { text: "webrtc 'block'" }),
      tr(
        locale,
        ' du brouillon CSP a été essayée, réellement servie, sans aucun effet. La seule garantie est donc que le fichier livré n’en contient pas — ni elle, ni ',
        ' directive was tested and had no effect. The actual guarantee is therefore that the shipped bundle contains none of them — neither it, nor ',
      ),
      el('code', { text: 'WebSocket' }),
      tr(locale, ', ni ', ', nor '),
      el('code', { text: 'EventSource' }),
      tr(locale, '. C’est vérifié à chaque construction par ', '. This is enforced on every build by '),
      el('code', { text: 'npm run verify:dist' }),
      tr(locale, ', qui échoue si l’une apparaît.', ', which fails if any appears.'),
    ),
  );

  if (input.network.count > 0) {
    nodes.push(
      table(
        ['API', 'URL'],
        input.network.calls.map((call) => row([call.api, call.url])),
      ),
    );
  }

  nodes.push(
    el('h3', { text: tr(locale, 'Ressources chargées', 'Loaded resources') }),
    el(
      'p',
      {},
      tr(locale, `${String(resources.length)} ressource(s), dont `, `${String(resources.length)} resource(s), including `),
      el('strong', { text: String(foreign.length) }),
      tr(locale, ' hors de cette origine, pour ', ' off-origin, totaling '),
      el('strong', { text: formatBytes(foreignBytes(resources), locale) }),
      tr(locale, ' transférés depuis un tiers.', ' transferred from third parties.'),
    ),
    resources.length === 0
      ? el('p', {
          class: 'muted',
          text: tr(
            locale,
            'Aucune ressource rapportée par l’API Performance.',
            'No resources reported by the Performance API.',
          ),
        })
      : table(
          locale === 'en' ? ['Resource', 'Type', 'Origin'] : ['Ressource', 'Type', 'Origine'],
          resources.map((resource) =>
            row([
              resource.name.replace(location.origin, ''),
              resource.initiatorType,
              resource.sameOrigin ? 'same-origin' : tr(locale, 'TIERS', 'THIRD-PARTY'),
            ]),
          ),
        ),
  );

  nodes.push(
    el('h3', { text: tr(locale, 'Stockage local', 'Local storage') }),
    inventory.session.length === 0 && inventory.local.length === 0
      ? el('p', {
          class: 'muted',
          text: tr(
            locale,
            'Aucune clé écrite. Rien n’est posé au chargement de la page.',
            'No keys written. Nothing is stored on page load.',
          ),
        })
      : table(
          locale === 'en' ? ['Key', 'Store', 'Size', 'Origin'] : ['Clé', 'Support', 'Taille', 'Origine'],
          [
            ...inventory.session.map((item) =>
              row([
                item.key,
                'sessionStorage',
                formatBytes(item.bytes, locale),
                item.owned ? 'Occulter' : tr(locale, 'autre', 'other'),
              ]),
            ),
            ...inventory.local.map((item) =>
              row([
                item.key,
                'localStorage',
                formatBytes(item.bytes, locale),
                item.owned ? 'Occulter' : tr(locale, 'autre', 'other'),
              ]),
            ),
          ],
        ),
  );

  const caps = input.capabilities;
  const yes = tr(locale, 'oui', 'yes');
  const no = tr(locale, 'non', 'no');
  nodes.push(
    el('h3', {
      text: tr(locale, 'Compatibilité matérielle (Lot 2)', 'Hardware capabilities (Phase 2)'),
    }),
    caps === null
      ? el('p', {
          class: 'muted',
          text: tr(locale, 'Sonde matérielle en cours.', 'Probing hardware capabilities…'),
        })
      : table(
          locale === 'en' ? ['Capability', 'Status'] : ['Capacité', 'État'],
          [
            row([
              'WebGPU',
              caps.webgpu
                ? `${yes} (${caps.webgpuAdapterInfo ?? tr(locale, 'adaptateur anonyme', 'anonymous adapter')})`
                : no,
            ]),
            row(['Web Worker', caps.webWorker ? yes : no]),
            row(['OPFS', caps.opfs ? yes : no]),
            row(['Cache API', caps.cacheApi ? yes : no]),
            row(['SharedArrayBuffer', caps.sharedArrayBuffer ? yes : no]),
            row(['crossOriginIsolated', caps.crossOriginIsolated ? yes : no]),
            row([tr(locale, 'Moteur envisagé', 'Planned backend'), caps.recommendedBackend]),
          ],
        ),
  );

  return nodes;
}

// ---------------------------------------------------------------------------
// Mentions legales & Confidentialite
// ---------------------------------------------------------------------------

export function legalModalBody(persistence: Persistence, locale: Locale = 'fr'): Node[] {
  const missing = missingLegalFields();
  const nodes: Node[] = [];

  if (missing.length > 0) {
    nodes.push(
      el(
        'p',
        { class: 'note note--warning' },
        el('strong', { text: tr(locale, 'Mentions incomplètes. ', 'Incomplete legal notice. ') }),
        tr(
          locale,
          `Champs à renseigner dans src/config/legal.ts avant toute mise en ligne : ${missing.join(', ')}.`,
          `Fields to complete in src/config/legal.ts before public release: ${missing.join(', ')}.`,
        ),
      ),
    );
  }

  nodes.push(
    el('h3', { text: tr(locale, 'Traitement 100 % local', '100% local processing') }),
    el('p', {
      text: tr(
        locale,
        'Les textes que vous saisissez ou collez ne quittent jamais votre navigateur. Ils ne sont transmis à aucun serveur, y compris celui qui vous a servi cette page. L’éditeur fournit un logiciel statique : il n’a accès à aucun de vos contenus et n’agit donc pas comme sous-traitant au sens de l’article 28 du RGPD pour les textes traités ici.',
        'Text you type or paste never leaves your browser. Nothing is transmitted to any server, including the host serving this page. The publisher provides static software: it has zero access to your content and therefore does not act as a GDPR Article 28 data processor for text handled here.',
      ),
    }),
    el('p', {
      text: tr(
        locale,
        'La politique de sécurité du contenu de cette page interdit toute connexion sortante (connect-src ‘none’). Un appel réseau est bloqué par le navigateur lui-même, pas seulement par convention. Le tiroir Audit F12 vous permet de le vérifier.',
        "This page's Content Security Policy blocks all outbound connections (connect-src 'none'). Network calls are enforced by the browser itself, not merely by convention. Use the Audit F12 drawer to verify.",
      ),
    }),
  );

  nodes.push(
    el('h3', { text: tr(locale, 'Données stockées sur votre appareil', 'Data stored on your device') }),
    el('p', {
      text: tr(
        locale,
        'Aucune écriture n’a lieu au chargement de la page : le stockage n’est utilisé qu’après une action de votre part (ajout d’une balise, d’un favori, ou changement d’une préférence). À ce titre, ce stockage est strictement nécessaire au service que vous demandez et n’appelle pas de consentement préalable (article 82 de la loi Informatique et Libertés).',
        'Nothing is written on page load: browser storage is only touched after an explicit user action (tagging an entity, saving a favorite, or changing a preference). As strictly necessary storage for the requested service, no cookie banner is required (ePrivacy / French Data Protection Act Art. 82).',
      ),
    }),
    table(
      locale === 'en' ? ['Key', 'Store', 'Purpose', 'Lifetime'] : ['Clé', 'Support', 'Finalité', 'Durée'],
      storagePurposesForLocale(locale).map((purpose) =>
        row([purpose.key, purpose.support, purpose.purpose, purpose.lifetime]),
      ),
    ),
    el('p', {
      text: tr(
        locale,
        'Le bouton « Purger la session » efface immédiatement la mémoire de travail et le stockage de session. L’action « Effacer les favoris » supprime définitivement les entités conservées.',
        'The “Purge session” button immediately clears working memory and session storage. “Erase favorites” permanently deletes saved recurring entities.',
      ),
    }),
  );

  const inventory = persistence.inventory();
  nodes.push(
    el('p', {
      class: 'muted',
      text: tr(
        locale,
        `Actuellement stocké sur cet appareil : ${formatBytes(inventory.totalBytes, locale)}.`,
        `Currently stored on this device: ${formatBytes(inventory.totalBytes, locale)}.`,
      ),
    }),
  );

  nodes.push(
    el('h3', { text: tr(locale, 'Journaux techniques de l’hébergeur', 'Hosting technical logs') }),
    el('p', {
      text: tr(
        locale,
        'Le téléchargement initial des fichiers de l’application (page, scripts, styles, polices, images) passe par un hébergeur, qui consigne les informations techniques usuelles : adresse IP, date, fichier demandé, type de navigateur. Ces journaux relèvent de l’hébergeur et de son intérêt légitime à sécuriser son infrastructure. Aucun contenu que vous saisissez n’y figure, puisque rien n’est transmis.',
        'Initial delivery of static assets (HTML, scripts, stylesheets, fonts, images) goes through the hosting provider, which logs standard technical metadata (IP address, timestamp, requested asset, user agent) under legitimate interest to secure its infrastructure. None of your text ever appears there.',
      ),
    }),
    el('p', {
      text: tr(
        locale,
        'L’hébergeur retenu (Cloudflare, Inc., États-Unis) peut traiter ces seuls journaux techniques de connexion hors de l’Union européenne, encadrés par le cadre de protection des données UE–États-Unis (Data Privacy Framework) et les clauses contractuelles types.',
        'The host (Cloudflare, Inc., United States) may process these technical connection logs outside the European Union under the EU–US Data Privacy Framework and Standard Contractual Clauses.',
      ),
    }),
  );

  nodes.push(
    el('h3', { text: tr(locale, 'Absence de traceur', 'Zero tracking') }),
    el('p', {
      text: tr(
        locale,
        'Aucun cookie HTTP, aucun pixel, aucune mesure d’audience, aucune requête vers un tiers, aucune vente ni partage de données personnelles au sens du CCPA/CPRA. Les polices de caractères sont embarquées dans l’application, pas chargées depuis un service externe.',
        'No HTTP cookies, no tracking pixels, no analytics, no third-party requests, and no sale or sharing of personal information under CCPA/CPRA. All fonts are bundled locally.',
      ),
    }),
  );

  const legal = legalForLocale(locale);
  nodes.push(
    el('h3', { text: tr(locale, 'Éditeur', 'Publisher') }),
    table(
      locale === 'en' ? ['Field', 'Value'] : ['Champ', 'Valeur'],
      [
        row([tr(locale, 'Éditeur', 'Publisher'), legal.publisherName]),
        row([tr(locale, 'Forme juridique', 'Legal status'), legal.publisherLegalForm]),
        row([tr(locale, 'Adresse', 'Address'), legal.publisherAddress]),
        row([tr(locale, 'Contact', 'Contact'), legal.publisherEmail]),
        row([tr(locale, 'Téléphone', 'Phone'), legal.publisherPhone]),
        row([tr(locale, 'Directeur de la publication', 'Publication director'), legal.publicationDirector]),
        row([tr(locale, 'Immatriculation', 'Registration'), legal.publisherRegistration]),
      ],
    ),
    el('h3', { text: tr(locale, 'Hébergeur', 'Hosting provider') }),
    table(
      locale === 'en' ? ['Field', 'Value'] : ['Champ', 'Valeur'],
      [
        row([tr(locale, 'Hébergeur', 'Host'), legal.hostName]),
        row([tr(locale, 'Adresse', 'Address'), legal.hostAddress]),
        row([tr(locale, 'Téléphone', 'Phone'), legal.hostPhone]),
      ],
    ),
    el('h3', { text: tr(locale, 'Vos droits', 'Your rights') }),
    el('p', {
      text: tr(
        locale,
        'Les données que vous saisissez restant sur votre appareil, l’éditeur n’en détient aucune copie et ne peut donc ni les communiquer, ni les rectifier, ni les effacer à votre place : vous en gardez le contrôle direct. Pour toute question relative à ce traitement, écrivez à l’adresse de contact indiquée ci-dessus. Vous disposez également du droit d’introduire une réclamation auprès de la CNIL (Commission nationale de l’informatique et des libertés).',
        'Because your data remains solely on your device, the publisher holds no copy and cannot disclose, modify, or erase it on your behalf: you retain direct control. For any question, write to the contact address above. You also have the right to lodge a complaint with the French supervisory authority (CNIL) or your local EU data protection authority.',
      ),
    }),
    el('h3', {
      text: tr(
        locale,
        'Conditions d’utilisation et limitation de responsabilité',
        'Terms of use and limitation of liability',
      ),
    }),
    el('p', {
      text: tr(
        locale,
        'Occulter est un outil d’hygiène de prompt destiné à réduire le risque résiduel avant un copier-coller vers une IA. Il ne constitue ni une solution infaillible ni un substitut à un DLP ou à une politique de sécurité. Il est mis à disposition gratuitement, « en l’état » (AS IS), sans garantie d’exhaustivité de détection, de disponibilité continue ni d’adéquation à un usage particulier. Les détections automatiques locales ne constituent qu’une aide technique : elles ne couvrent pas toutes les catégories de données personnelles (notamment les noms de personnes, raisons sociales ou adresses postales).',
        'Occulter is a prompt-hygiene tool designed to reduce residual risk before pasting text into an AI tool. It is neither an infallible solution nor a substitute for a DLP or corporate security policy. It is provided free of charge, “AS IS”, without warranty of complete detection, continuous availability, or fitness for a particular purpose. Local automatic detections are only a technical aid and do not cover all personal data categories (such as person names, company names, or street addresses).',
      ),
    }),
    el('p', {
      text: tr(
        locale,
        'La relecture et la vérification finale du texte anonymisé avant tout envoi à un service tiers, ainsi que la conservation de vos phrases de passe, clés de référentiel et onglets de travail, demeurent sous votre seule responsabilité ou celle de votre organisation. Dans les limites permises par la loi applicable, l’éditeur ne saurait être tenu responsable de tout dommage direct ou indirect résultant de l’utilisation de l’outil, d’une entité non masquée ou d’une perte de données locales.',
        'Final review of the anonymized text before sharing it with any third-party AI service, as well as safeguarding passphrases, reference keys, and active browser tabs, remains solely your responsibility or that of your organization. To the fullest extent permitted by applicable law, the publisher shall not be liable for any direct or indirect damages arising from use of this tool, an unmasked entity, or local data loss.',
      ),
    }),
    el('h3', { text: tr(locale, 'Licence et code source', 'License and source code') }),
    el(
      'p',
      {},
      tr(
        locale,
        'Cette application est distribuée sous la licence Apache, version 2.0. Code source public et auditable : ',
        'This application is distributed under the Apache License, Version 2.0. Public, auditable source code: ',
      ),
      el('code', { text: REPOSITORY_PATH }),
      tr(
        locale,
        '. Vous pouvez en lire, reprendre et modifier le code, y compris en entreprise ; la licence comporte une clause de brevets explicite ainsi que ses clauses d’exclusion de garantie et de limitation de responsabilité. Son texte complet se trouve dans le fichier LICENSE du dépôt.',
        '. You may inspect, reuse, and self-host the code, including in enterprise environments; the license includes an explicit patent grant as well as warranty disclaimer and liability limitation clauses. See the LICENSE file in the repository.',
      ),
    ),
    el('p', {
      text: tr(
        locale,
        'Les trois familles de caractères employées — Inter, Newsreader et IBM Plex Mono — sont sous SIL Open Font License 1.1. Leur licence et leurs avis de droit d’auteur sont livrés avec le site, dans le fichier LICENSES.txt servi à sa racine : l’OFL l’exige dès lors que les fichiers de police sont redistribués.',
        'The three bundled typefaces — Inter, Newsreader, and IBM Plex Mono — are licensed under the SIL Open Font License 1.1. Their license text and copyright notices are served at LICENSES.txt at the site root.',
      ),
    }),
  );

  return nodes;
}

// ---------------------------------------------------------------------------
// Accessibilite
// ---------------------------------------------------------------------------

export function accessibilityModalBody(locale: Locale = 'fr'): Node[] {
  return [
    el('h3', { text: tr(locale, 'Niveau visé', 'Target standard') }),
    el('p', {
      text: tr(
        locale,
        'WCAG 2.2 niveau AA, RGAA 4.1.2, EN 301 549 (directive européenne sur l’accessibilité) et Section 508. L’accessibilité est traitée dans l’interface principale : il n’existe pas de version dégradée parallèle, ni de surcouche automatique.',
        'WCAG 2.2 Level AA, RGAA 4.1.2, EN 301 549, and Section 508. Accessibility is built directly into the main interface without overlays or degraded parallel views.',
      ),
    }),
    el(
      'p',
      LEGAL.accessibilityAuditDate.startsWith('[')
        ? {
            class: 'note note--warning',
            text: tr(
              locale,
              'Date de la dernière évaluation : à renseigner dans src/config/legal.ts.',
              'Last evaluation date: to be filled in src/config/legal.ts.',
            ),
          }
        : {
            text: tr(
              locale,
              `Dernière évaluation : ${LEGAL.accessibilityAuditDate}.`,
              `Last evaluation: ${LEGAL.accessibilityAuditDate}.`,
            ),
          },
    ),

    el('h3', { text: tr(locale, 'Raccourcis clavier', 'Keyboard shortcuts') }),
    el('p', {
      text: tr(
        locale,
        'Tous les raccourcis combinent Alt et Maj : aucun raccourci sur touche unique, conformément au critère WCAG 2.1.4.',
        'All shortcuts use Alt+Shift combinations: no single-character shortcuts, per WCAG 2.1.4.',
      ),
    }),
    table(
      locale === 'en' ? ['Shortcut', 'Action'] : ['Raccourci', 'Action'],
      [
        row([
          el('kbd', { text: tr(locale, 'Alt + Maj + P', 'Alt + Shift + P') }),
          tr(locale, 'Afficher ou masquer les aperçus', 'Toggle previews'),
        ]),
        row([
          el('kbd', { text: tr(locale, 'Alt + Maj + B', 'Alt + Shift + B') }),
          tr(locale, 'Baliser la sélection en cours', 'Tag current selection'),
        ]),
        row([
          el('kbd', { text: tr(locale, 'Échap', 'Escape') }),
          tr(locale, 'Fermer la fenêtre ouverte', 'Close open dialog'),
        ]),
        row([
          el('kbd', { text: 'Tab' }),
          tr(locale, 'Parcourir les contrôles, sans piège', 'Navigate controls without keyboard traps'),
        ]),
      ],
    ),

    el('h3', { text: tr(locale, 'Dispositions prises', 'Measures implemented') }),
    el(
      'ul',
      {},
      el('li', {
        text: tr(
          locale,
          'Lien d’évitement en premier élément focusable, repères de page explicites (en-tête, principal, pied).',
          'Skip link as the first focusable element, explicit landmarks (header, main, footer).',
        ),
      }),
      el('li', {
        text: tr(
          locale,
          'Étiquette explicite sur chaque champ ; aucune information portée par la seule couleur (soulignement, bordure et libellé accompagnent chaque état).',
          'Explicit labels on every field; no state conveyed by color alone.',
        ),
      }),
      el('li', {
        text: tr(
          locale,
          'Anneau de focus franc, de contraste supérieur à 3:1 sur les deux fonds.',
          'High-visibility focus ring with >3:1 contrast on both backgrounds.',
        ),
      }),
      el('li', {
        text: tr(
          locale,
          'Cibles interactives d’au moins 24 par 24 pixels, 36 pixels sur les actions principales. Pour une case à cocher, la case mesure 13 pixels mais c’est son étiquette entière qui est cliquable, soit 24 pixels de haut. Seule exception : les balises de l’aperçu annoté font 18 pixels de haut, taille imposée par la ligne de texte qui les contient — l’exception « en ligne » du critère. Le registre latéral donne accès aux mêmes actions en pleine taille.',
          'Interactive targets at least 24×24 px (36 px for primary actions), with full-size actions duplicated in the side registry.',
        ),
      }),
      el('li', {
        text: tr(
          locale,
          'Zoom jusqu’à 200 % et affichage à 320 pixels de large sans défilement horizontal ni perte de contenu.',
          'Supports 200% zoom and 320 px viewport width without horizontal scrolling or content loss.',
        ),
      }),
      el('li', {
        text: tr(
          locale,
          'Animations supprimées si votre système demande une réduction des animations ; contraste renforcé si votre système le demande.',
          'Respects prefers-reduced-motion and prefers-contrast system settings.',
        ),
      }),
      el('li', {
        text: tr(
          locale,
          'Bouton « Contraste max » dans l’en-tête : fond blanc, texte noir, grain supprimé, bordures doublées.',
          '“Max contrast” toggle in the header: pure white background, black text, grain removed, thicker borders.',
        ),
      }),
      el('li', {
        text: tr(
          locale,
          'Fenêtres modales avec piège de focus, fermeture par Échap et retour du focus sur le bouton d’origine.',
          'Dialogs with focus trap, Escape dismissal, and focus restoration to the trigger.',
        ),
      }),
      el('li', {
        text: tr(
          locale,
          'Annonces vocales des résultats d’action (copie, analyse, purge, coffre) via une région dédiée.',
          'Live-region announcements for action outcomes (copy, scan, purge, vault).',
        ),
      }),
    ),

    el('h3', { text: tr(locale, 'Limites connues', 'Known limitations') }),
    el(
      'ul',
      {},
      el('li', {
        text: tr(
          locale,
          'Dans l’aperçu annoté, chaque balise est un arrêt de tabulation : sur un document très balisé, le parcours au clavier est long. Le registre latéral offre la même information sous forme de liste.',
          'In the annotated preview, each token is a tab stop; on heavily tagged documents, use the side registry list instead.',
        ),
      }),
      el('li', {
        text: tr(
          locale,
          'La conversion d’un collage enrichi en Markdown peut simplifier une mise en forme complexe (styles imbriqués, tableaux fusionnés).',
          'Rich-text paste conversion to Markdown may simplify complex formatting (nested styles, merged tables).',
        ),
      }),
      el('li', {
        text: tr(
          locale,
          'L’accessibilité a été vérifiée par analyse automatique (axe-core, sur l’interface vide, peuplée et chaque fenêtre), par mesure de contraste et au clavier réel. Elle n’a pas encore été écoutée avec un lecteur d’écran — NVDA, JAWS ou VoiceOver. Un outil automatique ne détecte qu’une part des obstacles : si vous en rencontrez un à l’écoute, signalez-le, ce retour manque.',
          'Verified with automated axe-core audits, contrast measurements, and real keyboard testing, but not yet audited live with NVDA, JAWS, or VoiceOver. Feedback from screen-reader users is welcome.',
        ),
      }),
    ),

    el('h3', { text: tr(locale, 'Signaler un problème', 'Report an issue') }),
    el(
      'p',
      LEGAL.accessibilityContact.startsWith('[')
        ? {
            class: 'note note--warning',
            text: tr(
              locale,
              'Canal de signalement : à renseigner dans src/config/legal.ts.',
              'Reporting contact: to be filled in src/config/legal.ts.',
            ),
          }
        : {
            text: tr(
              locale,
              `Si vous rencontrez un obstacle, écrivez à ${LEGAL.accessibilityContact}. Vous pouvez également saisir le Défenseur des droits.`,
              `If you encounter an accessibility barrier, write to ${LEGAL.accessibilityContact}.`,
            ),
          },
    ),
  ];
}
