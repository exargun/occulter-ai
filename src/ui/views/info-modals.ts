/**
 * Contenus des trois modales d'information : Audit F12, Mentions legales &
 * Confidentialite, Accessibilite.
 *
 * Tout ce qui est chiffre ici est MESURE a l'ouverture, jamais ecrit en dur :
 * un panneau d'audit qui affiche « 0 requete » sans avoir compte ne vaut rien.
 */

import { LEGAL, REPOSITORY_PATH, STORAGE_PURPOSES, missingLegalFields } from '../../config/legal.ts';
import type { Persistence } from '../../core/storage.ts';
import type { HardwareCapabilities } from '../../ocr/capabilities.ts';
import { el } from '../dom.ts';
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

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${String(bytes)} o`;
  return `${(bytes / 1024).toFixed(1)} ko`;
}

// ---------------------------------------------------------------------------
// Audit F12
// ---------------------------------------------------------------------------

export interface AuditModalInput {
  readonly network: NetworkAudit;
  readonly persistence: Persistence;
  readonly capabilities: HardwareCapabilities | null;
}

export function auditModalBody(input: AuditModalInput): Node[] {
  const resources = listResources();
  const foreign = resources.filter((resource) => !resource.sameOrigin);
  const inventory = input.persistence.inventory();
  const dev = isDevServer();

  const nodes: Node[] = [];

  nodes.push(
    el('h3', { text: 'Vérifier vous-même, en trois étapes' }),
    el(
      'ol',
      {},
      el('li', {}, 'Ouvrez les outils de développement (', el('kbd', { text: 'F12' }), ') puis l’onglet Réseau.'),
      el('li', {}, 'Cochez « Désactiver le cache » et passez le mode sur « Hors connexion ».'),
      el(
        'li',
        {},
        'Déroulez un cycle complet : collez un texte, balisez, copiez, collez une réponse, restituez. Aucune ligne ne doit apparaître.',
      ),
    ),
  );

  if (dev) {
    nodes.push(
      el(
        'p',
        { class: 'note note--warning' },
        el('strong', { text: 'Mode développement. ' }),
        'Vite sert les modules un par un et ouvre un WebSocket de rechargement à chaud. Ce bruit n’existe pas dans la version compilée : refaites la mesure sur un `npm run build` servi par `npm run preview`.',
      ),
    );
  }

  nodes.push(
    el('h3', { text: 'Appels sortants interceptés' }),
    el(
      'p',
      {},
      'Les trois interfaces par lesquelles du code applicatif envoie des données (',
      el('code', { text: 'fetch' }),
      ', ',
      el('code', { text: 'XMLHttpRequest' }),
      ', ',
      el('code', { text: 'navigator.sendBeacon' }),
      ') sont enveloppées avant tout autre code. Compteur depuis le chargement : ',
      el('strong', { text: String(input.network.count) }),
      '.',
    ),
    /*
     * Dire « les trois voies de sortie du navigateur » etait faux, et
     * mesure comme tel le 27 novembre 2026 : une `WebSocket` ouverte depuis
     * la console n'incremente pas ce compteur et ne laisse aucune entree
     * dans le tableau ci-dessous. Un compteur honnete doit dire ce qu'il ne
     * voit pas, sinon il rassure a tort.
     */
    el(
      'p',
      { class: 'muted' },
      'Ce compteur ne voit pas tout. Il ignore ',
      el('code', { text: 'WebSocket' }),
      ', ',
      el('code', { text: 'EventSource' }),
      ', les chargements déclenchés par une balise (image, script, police), et WebRTC. Cinq tentatives par ces voies laissent le compteur à zéro.',
    ),
    el(
      'p',
      { class: 'muted' },
      'Les trois premières sont bloquées par la politique de sécurité, et le tableau des ressources ci-dessous montre celles qui laissent une trace — une ',
      el('code', { text: 'WebSocket' }),
      ' n’en laisse aucune. ',
      el('strong', { text: 'WebRTC, lui, n’est pas bloqué' }),
      ' : une ',
      el('code', { text: 'RTCPeerConnection' }),
      ' s’ouvre et rassemble ses candidats sans déclencher le moindre refus. La directive ',
      el('code', { text: "webrtc 'block'" }),
      ' du brouillon CSP a été essayée, réellement servie, sans aucun effet. La seule garantie est donc que le fichier livré n’en contient pas — ni elle, ni ',
      el('code', { text: 'WebSocket' }),
      ', ni ',
      el('code', { text: 'EventSource' }),
      '. C’est vérifié à chaque construction par ',
      el('code', { text: 'npm run verify:dist' }),
      ', qui échoue si l’une apparaît.',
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
    el('h3', { text: 'Ressources chargées' }),
    el(
      'p',
      {},
      `${String(resources.length)} ressource(s), dont `,
      el('strong', { text: String(foreign.length) }),
      ' hors de cette origine, pour ',
      el('strong', { text: formatBytes(foreignBytes(resources)) }),
      ' transférés depuis un tiers.',
    ),
    resources.length === 0
      ? el('p', { class: 'muted', text: 'Aucune ressource rapportée par l’API Performance.' })
      : table(
          ['Ressource', 'Type', 'Origine'],
          resources.map((resource) =>
            row([
              resource.name.replace(location.origin, ''),
              resource.initiatorType,
              resource.sameOrigin ? 'same-origin' : 'TIERS',
            ]),
          ),
        ),
  );

  nodes.push(
    el('h3', { text: 'Stockage local' }),
    inventory.session.length === 0 && inventory.local.length === 0
      ? el('p', { class: 'muted', text: 'Aucune clé écrite. Rien n’est posé au chargement de la page.' })
      : table(
          ['Clé', 'Support', 'Taille', 'Origine'],
          [
            ...inventory.session.map((item) =>
              row([item.key, 'sessionStorage', formatBytes(item.bytes), item.owned ? 'Occulter' : 'autre']),
            ),
            ...inventory.local.map((item) =>
              row([item.key, 'localStorage', formatBytes(item.bytes), item.owned ? 'Occulter' : 'autre']),
            ),
          ],
        ),
  );

  const caps = input.capabilities;
  nodes.push(
    el('h3', { text: 'Compatibilité matérielle (Lot 2)' }),
    caps === null
      ? el('p', { class: 'muted', text: 'Sonde matérielle en cours.' })
      : table(
          ['Capacité', 'État'],
          [
            row(['WebGPU', caps.webgpu ? `oui (${caps.webgpuAdapterInfo ?? 'adaptateur anonyme'})` : 'non']),
            row(['Web Worker', caps.webWorker ? 'oui' : 'non']),
            row(['OPFS', caps.opfs ? 'oui' : 'non']),
            row(['Cache API', caps.cacheApi ? 'oui' : 'non']),
            row(['SharedArrayBuffer', caps.sharedArrayBuffer ? 'oui' : 'non']),
            row(['crossOriginIsolated', caps.crossOriginIsolated ? 'oui' : 'non']),
            row(['Moteur envisagé', caps.recommendedBackend]),
          ],
        ),
  );

  return nodes;
}

// ---------------------------------------------------------------------------
// Mentions legales & Confidentialite
// ---------------------------------------------------------------------------

export function legalModalBody(persistence: Persistence): Node[] {
  const missing = missingLegalFields();
  const nodes: Node[] = [];

  if (missing.length > 0) {
    nodes.push(
      el(
        'p',
        { class: 'note note--warning' },
        el('strong', { text: 'Mentions incomplètes. ' }),
        `Champs à renseigner dans src/config/legal.ts avant toute mise en ligne : ${missing.join(', ')}.`,
      ),
    );
  }

  nodes.push(
    el('h3', { text: 'Traitement 100 % local' }),
    el(
      'p',
      { text:
        'Les textes que vous saisissez ou collez ne quittent jamais votre navigateur. Ils ne sont transmis à aucun serveur, y compris celui qui vous a servi cette page. L’éditeur fournit un logiciel statique : il n’a accès à aucun de vos contenus et n’agit donc pas comme sous-traitant au sens de l’article 28 du RGPD pour les textes traités ici.' },
    ),
    el(
      'p',
      { text:
        'La politique de sécurité du contenu de cette page interdit toute connexion sortante (connect-src ‘none’). Un appel réseau est bloqué par le navigateur lui-même, pas seulement par convention. Le tiroir Audit F12 vous permet de le vérifier.' },
    ),
  );

  nodes.push(
    el('h3', { text: 'Données stockées sur votre appareil' }),
    el(
      'p',
      { text:
        'Aucune écriture n’a lieu au chargement de la page : le stockage n’est utilisé qu’après une action de votre part (ajout d’une balise, d’un favori, ou changement d’une préférence). À ce titre, ce stockage est strictement nécessaire au service que vous demandez et n’appelle pas de consentement préalable (article 82 de la loi Informatique et Libertés).' },
    ),
    table(
      ['Clé', 'Support', 'Finalité', 'Durée'],
      STORAGE_PURPOSES.map((purpose) =>
        row([purpose.key, purpose.support, purpose.purpose, purpose.lifetime]),
      ),
    ),
    el(
      'p',
      { text:
        'Le bouton « Purger la session » efface immédiatement la mémoire de travail et le stockage de session. L’action « Effacer les favoris » supprime définitivement les entités conservées.' },
    ),
  );

  const inventory = persistence.inventory();
  nodes.push(
    el('p', { class: 'muted', text: `Actuellement stocké sur cet appareil : ${formatBytes(inventory.totalBytes)}.` }),
  );

  nodes.push(
    el('h3', { text: 'Journaux techniques de l’hébergeur' }),
    el(
      'p',
      { text:
        'Le téléchargement initial des fichiers de l’application (page, scripts, styles, polices, images) passe par un hébergeur, qui consigne les informations techniques usuelles : adresse IP, date, fichier demandé, type de navigateur. Ces journaux relèvent de l’hébergeur et de son intérêt légitime à sécuriser son infrastructure. Aucun contenu que vous saisissez n’y figure, puisque rien n’est transmis.' },
    ),
    el(
      'p',
      { text:
        'L’hébergeur retenu (Cloudflare, Inc., États-Unis) peut traiter ces seuls journaux techniques de connexion hors de l’Union européenne, encadrés par le cadre de protection des données UE–États-Unis (Data Privacy Framework) et les clauses contractuelles types.' },
    ),
  );

  nodes.push(
    el('h3', { text: 'Absence de traceur' }),
    el(
      'p',
      { text:
        'Aucun cookie HTTP, aucun pixel, aucune mesure d’audience, aucune requête vers un tiers, aucune vente ni partage de données personnelles au sens du CCPA/CPRA. Les polices de caractères sont embarquées dans l’application, pas chargées depuis un service externe.' },
    ),
  );

  nodes.push(
    el('h3', { text: 'Éditeur' }),
    table(
      ['Champ', 'Valeur'],
      [
        row(['Éditeur', LEGAL.publisherName]),
        row(['Forme juridique', LEGAL.publisherLegalForm]),
        row(['Adresse', LEGAL.publisherAddress]),
        row(['Contact', LEGAL.publisherEmail]),
        row(['Téléphone', LEGAL.publisherPhone]),
        row(['Directeur de la publication', LEGAL.publicationDirector]),
        row(['Immatriculation', LEGAL.publisherRegistration]),
      ],
    ),
    el('h3', { text: 'Hébergeur' }),
    table(
      ['Champ', 'Valeur'],
      [
        row(['Hébergeur', LEGAL.hostName]),
        row(['Adresse', LEGAL.hostAddress]),
        row(['Téléphone', LEGAL.hostPhone]),
      ],
    ),
    el('h3', { text: 'Vos droits' }),
    el(
      'p',
      { text:
        'Les données que vous saisissez restant sur votre appareil, l’éditeur n’en détient aucune copie et ne peut donc ni les communiquer, ni les rectifier, ni les effacer à votre place : vous en gardez le contrôle direct. Pour toute question relative à ce traitement, écrivez à l’adresse de contact indiquée ci-dessus. Vous disposez également du droit d’introduire une réclamation auprès de la CNIL (Commission nationale de l’informatique et des libertés).' },
    ),
    el('h3', { text: 'Conditions d’utilisation et limitation de responsabilité' }),
    el(
      'p',
      { text:
        'Occulter est un outil d’hygiène de prompt destiné à réduire le risque résiduel avant un copier-coller vers une IA. Il ne constitue ni une solution infaillible ni un substitut à un DLP ou à une politique de sécurité. Il est mis à disposition gratuitement, « en l’état » (AS IS), sans garantie d’exhaustivité de détection, de disponibilité continue ni d’adéquation à un usage particulier. Les détections automatiques locales ne constituent qu’une aide technique : elles ne couvrent pas toutes les catégories de données personnelles (notamment les noms de personnes, raisons sociales ou adresses postales).' },
    ),
    el(
      'p',
      { text:
        'La relecture et la vérification finale du texte anonymisé avant tout envoi à un service tiers, ainsi que la conservation de vos phrases de passe, clés de référentiel et onglets de travail, demeurent sous votre seule responsabilité ou celle de votre organisation. Dans les limites permises par la loi applicable, l’éditeur ne saurait être tenu responsable de tout dommage direct ou indirect résultant de l’utilisation de l’outil, d’une entité non masquée ou d’une perte de données locales.' },
    ),
    /*
     * La licence est annoncee DANS l'application et pas seulement dans le
     * depot : pour un outil dont la promesse est verifiable, savoir sous
     * quelles conditions on peut lire et reprendre le code fait partie de la
     * promesse. L'avis OFL est livre dans le site, pas seulement ici : la
     * clause 2 de l'OFL l'exige des lors qu'on redistribue les fichiers de
     * police, ce que fait toute page qui les sert.
     */
    el('h3', { text: 'Licence et code source' }),
    el(
      'p',
      {},
      'Cette application est distribuée sous la licence Apache, version 2.0. Code source public et auditable : ',
      el('code', { text: REPOSITORY_PATH }),
      '. Vous pouvez en lire, reprendre et modifier le code, y compris en entreprise ; la licence comporte une clause de brevets explicite ainsi que ses clauses d’exclusion de garantie et de limitation de responsabilité. Son texte complet se trouve dans le fichier LICENSE du dépôt.',
    ),
    el(
      'p',
      { text:
        'Les trois familles de caractères employées — Inter, Newsreader et IBM Plex Mono — sont sous SIL Open Font License 1.1. Leur licence et leurs avis de droit d’auteur sont livrés avec le site, dans le fichier LICENSES.txt servi à sa racine : l’OFL l’exige dès lors que les fichiers de police sont redistribués.' },
    ),
  );

  return nodes;
}

// ---------------------------------------------------------------------------
// Accessibilite
// ---------------------------------------------------------------------------

export function accessibilityModalBody(): Node[] {
  return [
    el('h3', { text: 'Niveau visé' }),
    el(
      'p',
      { text:
        'WCAG 2.2 niveau AA, RGAA 4.1.2, EN 301 549 (directive européenne sur l’accessibilité) et Section 508. L’accessibilité est traitée dans l’interface principale : il n’existe pas de version dégradée parallèle, ni de surcouche automatique.' },
    ),
    el(
      'p',
      LEGAL.accessibilityAuditDate.startsWith('[')
        ? { class: 'note note--warning', text: 'Date de la dernière évaluation : à renseigner dans src/config/legal.ts.' }
        : { text: `Dernière évaluation : ${LEGAL.accessibilityAuditDate}.` },
    ),

    el('h3', { text: 'Raccourcis clavier' }),
    el(
      'p',
      { text:
        'Tous les raccourcis combinent Alt et Maj : aucun raccourci sur touche unique, conformément au critère WCAG 2.1.4.' },
    ),
    table(
      ['Raccourci', 'Action'],
      [
        row([el('kbd', { text: 'Alt + Maj + P' }), 'Afficher ou masquer les aperçus']),
        row([el('kbd', { text: 'Alt + Maj + B' }), 'Baliser la sélection en cours']),
        row([el('kbd', { text: 'Échap' }), 'Fermer la fenêtre ouverte']),
        row([el('kbd', { text: 'Tab' }), 'Parcourir les contrôles, sans piège']),
      ],
    ),

    el('h3', { text: 'Dispositions prises' }),
    el(
      'ul',
      {},
      el('li', { text: 'Lien d’évitement en premier élément focusable, repères de page explicites (en-tête, principal, pied).' }),
      el('li', { text: 'Étiquette explicite sur chaque champ ; aucune information portée par la seule couleur (soulignement, bordure et libellé accompagnent chaque état).' }),
      el('li', { text: 'Anneau de focus franc, de contraste supérieur à 3:1 sur les deux fonds.' }),
      el('li', { text: 'Cibles interactives d’au moins 24 par 24 pixels, 36 pixels sur les actions principales. Pour une case à cocher, la case mesure 13 pixels mais c’est son étiquette entière qui est cliquable, soit 24 pixels de haut. Seule exception : les balises de l’aperçu annoté font 18 pixels de haut, taille imposée par la ligne de texte qui les contient — l’exception « en ligne » du critère. Le registre latéral donne accès aux mêmes actions en pleine taille.' }),
      el('li', { text: 'Zoom jusqu’à 200 % et affichage à 320 pixels de large sans défilement horizontal ni perte de contenu.' }),
      el('li', { text: 'Animations supprimées si votre système demande une réduction des animations ; contraste renforcé si votre système le demande.' }),
      el('li', { text: 'Bouton « Contraste max » dans l’en-tête : fond blanc, texte noir, grain supprimé, bordures doublées.' }),
      el('li', { text: 'Fenêtres modales avec piège de focus, fermeture par Échap et retour du focus sur le bouton d’origine.' }),
      el('li', { text: 'Annonces vocales des résultats d’action (copie, analyse, purge, coffre) via une région dédiée.' }),
    ),

    el('h3', { text: 'Limites connues' }),
    el(
      'ul',
      {},
      el('li', { text: 'Dans l’aperçu annoté, chaque balise est un arrêt de tabulation : sur un document très balisé, le parcours au clavier est long. Le registre latéral offre la même information sous forme de liste.' }),
      el('li', { text: 'La conversion d’un collage enrichi en Markdown peut simplifier une mise en forme complexe (styles imbriqués, tableaux fusionnés).' }),
      el('li', { text: 'L’accessibilité a été vérifiée par analyse automatique (axe-core, sur l’interface vide, peuplée et chaque fenêtre), par mesure de contraste et au clavier réel. Elle n’a pas encore été écoutée avec un lecteur d’écran — NVDA, JAWS ou VoiceOver. Un outil automatique ne détecte qu’une part des obstacles : si vous en rencontrez un à l’écoute, signalez-le, ce retour manque.' }),
    ),

    el('h3', { text: 'Signaler un problème' }),
    el(
      'p',
      LEGAL.accessibilityContact.startsWith('[')
        ? { class: 'note note--warning', text: 'Canal de signalement : à renseigner dans src/config/legal.ts.' }
        : { text: `Si vous rencontrez un obstacle, écrivez à ${LEGAL.accessibilityContact}. Vous pouvez également saisir le Défenseur des droits.` },
    ),
  ];
}
