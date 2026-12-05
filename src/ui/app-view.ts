/**
 * Assemblage de l'interface : en-tete, zones, registre, ancrage OCR, barre
 * d'etat, pied de page et modales.
 *
 * Aucune logique metier ici. La vue s'abonne au controleur et se contente de
 * refleter l'instantane.
 */

import type { AppController, AppSnapshot } from './app-controller.ts';
import { Announcer, matchesShortcut } from './a11y.ts';
import { button, el, replaceChildren } from './dom.ts';
import type { NetworkAudit } from './net-audit.ts';
import { isDevServer } from './net-audit.ts';
import { ZoneSourceView } from './views/zone-source.ts';
import { ZoneRestoreView, type OrphanResolution } from './views/zone-restore.ts';
import { formatToken } from '../core/tokens.ts';
import { RegistryPanelView } from './views/registry-panel.ts';
import { ModalHost } from './views/modal-host.ts';
import {
  accessibilityModalBody,
  auditModalBody,
  legalModalBody,
} from './views/info-modals.ts';
import { copyToClipboard, overwriteClipboard } from '../core/clipboard-payload.ts';
import { REPOSITORY_PATH } from '../config/legal.ts';
import type { Persistence } from '../core/storage.ts';
import { probeCapabilities, describeCapabilities, type HardwareCapabilities } from '../ocr/capabilities.ts';

/**
 * Sprites Rita.
 *
 * Les trois `<img>` restent dans le DOM en permanence ; on n'en affiche qu'un.
 * Precharger via `new Image()` ne suffisait PAS : cela remplit le cache HTTP,
 * mais un serveur qui repond `304 Not Modified` force une revalidation, qui
 * echoue des que le reseau est coupe. Constate en recette, serveur arrete :
 * `Rita_masked.png`, justement le sprite du mode hors connexion, s'affichait
 * casse. Garder les trois noeuds decodes en memoire rend l'echange immunise.
 */
const RITA = {
  default: 'assets/rita/Rita_censured.webp',
  analyzing: 'assets/rita/Rita_anonimized.webp',
  locked: 'assets/rita/Rita_masked.webp',
} as const;

function ritaUrl(name: keyof typeof RITA): string {
  return `${import.meta.env.BASE_URL}${RITA[name]}`;
}

/**
 * Sprite decoratif : `alt=""` et `aria-hidden`, parce qu'un libelle textuel
 * d'etat l'accompagne toujours (RGAA 1.2). Une image porteuse d'information
 * ET un texte equivalent produiraient une double lecture.
 */
function ritaImage(name: keyof typeof RITA): HTMLImageElement {
  const image = el('img', {
    class: 'rita',
    attrs: { src: ritaUrl(name), alt: '', 'aria-hidden': 'true', width: 44, height: 44 },
  });
  image.hidden = name !== 'default';
  return image;
}

export interface AppViewOptions {
  readonly app: AppController;
  readonly persistence: Persistence;
  readonly network: NetworkAudit;
  readonly root: Document;
}

export class AppView {
  /** Bouton de rangement du volet lateral, et la tranche qu'il laisse voir. */
  readonly #asideToggle = button('Ranger le volet', {
    class: 'btn btn--small aside__toggle',
    attrs: { 'aria-expanded': 'true', 'aria-controls': 'aside-content' },
  });
  readonly #asideRail = el('div', { class: 'aside__rail' });
  #asideContent: HTMLElement | null = null;
  #asideCollapsed = false;
  #racine: ParentNode | null = null;

  readonly #app: AppController;
  readonly #persistence: Persistence;
  readonly #network: NetworkAudit;
  readonly #announcer: Announcer;
  readonly #modals: ModalHost;

  readonly #zoneSource: ZoneSourceView;
  readonly #zoneRestore: ZoneRestoreView;
  readonly #registryPanel: RegistryPanelView;

  readonly #ritaImages: Readonly<Record<keyof typeof RITA, HTMLImageElement>> = {
    default: ritaImage('default'),
    analyzing: ritaImage('analyzing'),
    locked: ritaImage('locked'),
  };
  readonly #ritaState = el('span', { class: 'masthead__tagline' });
  readonly #statusbar: HTMLElement;
  readonly #contrastButton: HTMLButtonElement;
  readonly #ocrStatus = el('p', { class: 'muted' });

  #capabilities: HardwareCapabilities | null = null;
  /** Vrai depuis la derniere purge, jusqu'a la prochaine saisie. */
  #purged = false;

  constructor(options: AppViewOptions) {
    const doc = options.root;
    this.#racine = doc;
    this.#app = options.app;
    this.#persistence = options.persistence;
    this.#network = options.network;

    const required = (id: string): HTMLElement => {
      const node = doc.getElementById(id);
      if (node === null) throw new Error(`Élément #${id} absent du document.`);
      return node;
    };

    this.#announcer = new Announcer(
      required('live-polite'),
      required('live-assertive'),
      required('feedback'),
    );

    const masthead = required('masthead');
    const main = required('main-content');
    const colophon = required('colophon');
    this.#statusbar = required('statusbar');

    this.#modals = new ModalHost({
      overlay: required('overlay'),
      dialog: required('modal'),
      background: [masthead, main, this.#statusbar, colophon],
    });

    this.#contrastButton = button('Contraste max', {
      class: 'btn btn--small',
      pressed: false,
      onClick: () => {
        const next = !this.#app.snapshot().prefs.maxContrast;
        this.#app.setPreferences({ maxContrast: next });
        this.#announcer.announce(
          next ? 'Contraste maximal activé, grain supprimé.' : 'Contraste standard rétabli.',
        );
      },
    });

    const askText = (
      title: string,
      message: string,
      options: { readonly label: string; readonly value?: string },
    ): Promise<string | null> => this.#modals.askText(title, message, options);

    this.#zoneSource = new ZoneSourceView({
      app: this.#app,
      announcer: this.#announcer,
      askText,
      confirm: (title, message, danger) => this.#modals.confirm(title, message, danger),
    });
    this.#zoneRestore = new ZoneRestoreView({
      app: this.#app,
      announcer: this.#announcer,
      resolveOrphan: (token) => this.#askOrphanResolution(token),
    });
    this.#registryPanel = new RegistryPanelView({
      app: this.#app,
      announcer: this.#announcer,
      persistence: this.#persistence,
      confirm: (title, message, danger) => this.#modals.confirm(title, message, danger),
      askPassphrase: (title, message, options) =>
        this.#modals.askPassphrase(title, message, options),
      askText,
    });

    this.#buildMasthead(masthead);
    required('zones').append(this.#zoneSource.root, this.#zoneRestore.root);
    this.#buildAside(required('aside'));
    this.#buildColophon(colophon);

    this.#app.subscribe((snapshot) => {
      this.#update(snapshot);
    });
    for (const event of ['online', 'offline'] as const) {
      globalThis.addEventListener(event, () => {
        this.#update(this.#app.snapshot());
      });
    }
    this.#installShortcuts(doc);
    void this.#probeHardware();
  }

  // -- Volet lateral -------------------------------------------------------

  /**
   * Volet escamotable en BANDEAU LATERAL.
   *
   * ## Ce qui avait ete fait de travers
   *
   * Le proprietaire demandait « un rabattement lateral en mode bandeau
   * vertical qui se range sur un cote de l'ecran ». La premiere version avait
   * livre un rideau qui remonte : le corps du seul panneau Registre passait en
   * `hidden`, la colonne gardait sa largeur, et rien ne se rangeait sur le
   * cote. Capture et fleches a l'appui, l'intention etait la largeur, pas la
   * hauteur.
   *
   * ## Deux consequences sur la portee
   *
   * Le repli est monte ICI et non dans `RegistryPanelView` : le cadre dessine
   * par le proprietaire englobe le Registre ET le panneau Document/OCR, et un
   * panneau parmi deux ne peut pas retrecir une colonne de grille. C'est donc
   * `<aside>` entier qui se replie, et le bouton a quitte le panneau.
   *
   * Le contenu replie passe en `hidden`, il n'est pas pousse hors de l'ecran
   * par une transformation : un contenu translate reste dans l'ordre de
   * tabulation, et l'usager perdrait le focus dans une zone invisible.
   */
  #buildAside(host: HTMLElement): void {
    const contenu = el(
      'div',
      { class: 'aside__content', attrs: { id: 'aside-content' } },
      this.#registryPanel.root,
      this.#buildOcrPanel(),
    );

    host.append(this.#asideToggle, this.#asideRail, contenu);
    this.#asideContent = contenu;

    this.#asideToggle.addEventListener('click', () => {
      this.#setAsideCollapsed(!this.#asideCollapsed);
      this.#announcer.announce(
        this.#asideCollapsed ? 'Volet rangé sur le côté.' : 'Volet déplié.',
      );
    });
    this.#setAsideCollapsed(false);
  }

  #setAsideCollapsed(collapsed: boolean): void {
    this.#asideCollapsed = collapsed;
    const workbench = this.#racine?.querySelector('.workbench');
    if (workbench instanceof HTMLElement) {
      workbench.dataset['aside'] = collapsed ? 'range' : 'deplie';
    }
    this.#asideToggle.setAttribute('aria-expanded', String(!collapsed));
    this.#asideToggle.textContent = collapsed ? 'Déplier le volet' : 'Ranger le volet';
    this.#asideToggle.title = collapsed
      ? 'Déplier le registre et les modules'
      : 'Ranger le registre sur le côté';
    this.#asideRail.hidden = !collapsed;
    if (this.#asideContent !== null) this.#asideContent.hidden = collapsed;
  }

  /** Resume lisible sur la tranche, quand le volet est range. */
  #updateAsideRail(snapshot: AppSnapshot): void {
    const referentiel = snapshot.entries.filter((e) => e.scope === 'reference').length;
    const favoris = snapshot.entries.filter((e) => e.scope === 'favorite').length;
    const temporaires = snapshot.entries.filter((e) => e.scope === 'temporary').length;
    const detail =
      referentiel > 0
        ? `${String(referentiel)} règles du référentiel, ${String(favoris)} favoris et ${String(temporaires)} temporaires`
        : `${String(favoris)} favoris et ${String(temporaires)} temporaires`;
    replaceChildren(
      this.#asideRail,
      el('span', { class: 'aside__rail-label', text: 'Registre' }),
      el('span', {
        class: 'aside__rail-count',
        text: String(snapshot.entries.length),
        attrs: {
          'aria-label': `${String(snapshot.entries.length)} entrées au registre, dont ${detail}`,
        },
      }),
    );
  }

  // -- En-tete -------------------------------------------------------------

  #buildMasthead(host: HTMLElement): void {
    replaceChildren(
      host,
      el(
        'div',
        { class: 'masthead__identity' },
        ...Object.values(this.#ritaImages),
        el(
          'div',
          {},
          el('h1', { class: 'masthead__title', text: 'Occulter' }),
          this.#ritaState,
        ),
      ),
      el(
        'div',
        { class: 'masthead__tools' },
        button('Purger la session', {
          class: 'btn btn--small btn--danger',
          onClick: () => {
            void this.#purge();
          },
        }),
        button('Audit F12', {
          class: 'btn btn--small',
          onClick: (event) => {
            this.#modals.show(
              {
                title: 'Audit F12 — vérifier que rien ne sort',
                body: auditModalBody({
                  network: this.#network,
                  persistence: this.#persistence,
                  capabilities: this.#capabilities,
                }),
              },
              event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
            );
          },
        }),
        this.#contrastButton,
      ),
    );
  }

  // -- Ancrage OCR (Lot 2) --------------------------------------------------

  #buildOcrPanel(): HTMLElement {
    return el(
      'section',
      { class: 'panel', attrs: { 'aria-labelledby': 'ocr-title' } },
      el(
        'div',
        { class: 'panel__head' },
        el('h2', { class: 'panel__title', text: 'Document / OCR', attrs: { id: 'ocr-title' } }),
      ),
      el(
        'div',
        { class: 'panel__body' },
        this.#ocrStatus,
        el('p', {
          class: 'muted',
          text: 'La reconnaissance de texte s’exécutera localement, dans ce navigateur. Aucun document ne sera téléversé.',
        }),
      ),
    );
  }

  async #probeHardware(): Promise<void> {
    this.#capabilities = await probeCapabilities();
    this.#ocrStatus.textContent = describeCapabilities(this.#capabilities);
    this.#renderStatusbar(this.#app.snapshot());
  }

  // -- Pied ------------------------------------------------------------------

  #buildColophon(host: HTMLElement): void {
    const nav = host.querySelector('#colophon-nav');
    host.prepend(
      el(
        'span',
        {},
        'Traitement local — outil d’hygiène de prompt (non infaillible). Open-source Apache 2.0 : ',
        el('code', { text: REPOSITORY_PATH }),
        ' ',
        button('Copier le dépôt', {
          class: 'btn btn--small',
          onClick: () => {
            void copyToClipboard(REPOSITORY_PATH).then((outcome) => {
              if (outcome.ok) {
                this.#announcer.announce(`Chemin du dépôt copié : ${REPOSITORY_PATH}`);
              } else {
                this.#announcer.alert(outcome.reason);
              }
            });
          },
        }),
      ),
    );
    if (nav === null) return;
    replaceChildren(
      nav,
      el(
        'div',
        { class: 'colophon__links' },
        /*
         * Lien vers la page tutoriel, et non bouton : c'est une navigation,
         * elle doit pouvoir s'ouvrir dans un onglet, se copier, s'indexer.
         * Un `<button>` qui change `location` priverait l'utilisateur des
         * trois, et un robot ne suivrait jamais la page.
         */
        el('a', {
          class: 'btn btn--small',
          text: 'Comment ça marche',
          attrs: { href: './tutoriel.html' },
        }),
        el('a', {
          class: 'btn btn--small',
          text: 'Espace RSSI',
          attrs: { href: './rssi.html' },
        }),
        button('Mentions légales & Confidentialité', {
          class: 'btn btn--small',
          onClick: (event) => {
            this.openLegalModal(
              event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
            );
          },
        }),
        button('Accessibilité', {
          class: 'btn btn--small',
          onClick: (event) => {
            this.#modals.show(
              { title: 'Accessibilité', body: accessibilityModalBody() },
              event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
            );
          },
        }),
      ),
    );
  }

  /** Ouvre la modale Mentions legales & Confidentialite sans ecrire en stockage. */
  openLegalModal(returnFocus: HTMLElement | null = null): void {
    this.#modals.show(
      {
        title: 'Mentions légales & Confidentialité',
        body: legalModalBody(this.#persistence),
      },
      returnFocus,
    );
  }

  // -- Barre d'etat ----------------------------------------------------------

  #renderStatusbar(snapshot: AppSnapshot): void {
    const tokens = snapshot.entries.length;
    const foreign = this.#network.count;
    const gpu = this.#capabilities === null
      ? 'SONDE...'
      : this.#capabilities.webgpu
        ? 'READY'
        : 'UNAVAILABLE';

    // Le separateur est un vrai caractere et non un filet CSS : la barre doit
    // rester lisible telle quelle quand un lecteur d'ecran la restitue d'un
    // bloc, et quand elle s'empile en colonne sous 400 px.
    const segments = [
      isDevServer() ? 'LOCAL ONLY · DEV' : 'LOCAL ONLY',
      `NET: ${foreign === 0 ? '0 B' : `${String(foreign)} APPEL(S)`}`,
      `${String(tokens)} BALISES`,
      `WEBGPU: ${gpu}`,
      `COFFRE: ${snapshot.vault.toUpperCase()}`,
      /*
       * Le referentiel n'apparait que s'il existe, et VERROUILLE ne dit rien
       * d'autre que lui-meme : ni organisation, ni nombre de regles, ni
       * version. Tout cela est chiffre, et c'est coherent -- un referentiel
       * verrouille ne doit pas reveler de qui il vient.
       */
      ...(snapshot.reference === 'absent'
        ? []
        : [`RSSI: ${snapshot.reference === 'locked' ? 'VERROUILLÉ' : 'ACTIF'}`]),
    ];
    replaceChildren(
      this.#statusbar,
      ...segments.map((segment, index) =>
        el('span', { text: index === 0 ? segment : `· ${segment}` }),
      ),
    );
  }

  // -- Raccourcis ------------------------------------------------------------

  /**
   * Raccourcis Alt+Maj. On compare `event.code` et non `event.key` : sous
   * Alt, plusieurs dispositions clavier produisent un `key` different de la
   * lettre imprimee, et le raccourci deviendrait injoignable.
   */
  #installShortcuts(doc: Document): void {
    doc.addEventListener('keydown', (event) => {
      if (this.#modals.isOpen) return;

      if (matchesShortcut(event, 'KeyP')) {
        event.preventDefault();
        const next = !this.#app.snapshot().prefs.previewOn;
        this.#app.setPreferences({ previewOn: next });
        this.#announcer.announce(next ? 'Aperçu affiché.' : 'Aperçu masqué.');
        return;
      }
      if (matchesShortcut(event, 'KeyB')) {
        event.preventDefault();
        this.#zoneSource.focusTagger();
      }
    });
  }

  // -- Correction d'une balise non reconnue -----------------------------------

  /**
   * Boîte de correction d'une balise que le registre ne reconnaît pas.
   *
   * Trois issues, dans l'ordre où elles servent : associer à une balise
   * existante (le modèle a traduit ou renuméroté le jeton), remplacer par un
   * texte libre (correction ponctuelle, sans toucher au registre), ou retirer
   * la balise (le modèle a inventé un marqueur). Aucune ne modifie le
   * registre : la correction ne vaut que pour cette réponse.
   */
  #askOrphanResolution(token: string): Promise<OrphanResolution | null> {
    const entries = this.#app.snapshot().entries;
    const already = this.#app.snapshot().orphanOverrides.has(token);

    return this.#modals.ask<OrphanResolution>((settle) => {
      const select = el('select', { class: 'select', attrs: { id: 'orphan-entry' } });
      select.append(el('option', { text: '— choisir une balise —', attrs: { value: '' } }));
      for (const entry of entries) {
        select.append(
          el('option', {
            text: `${formatToken(entry.category, entry.index)} — ${entry.value}`,
            attrs: { value: entry.id },
          }),
        );
      }

      const freeText = el('input', {
        class: 'input',
        attrs: { type: 'text', id: 'orphan-text', autocomplete: 'off' },
      });

      const body: Node[] = [
        el('p', {
          text: `Le modèle a produit ${token}, qui ne correspond à aucune balise active. Votre choix ne vaut que pour cette réponse : le registre n’est pas modifié, et toutes les occurrences de ${token} sont traitées d’un coup.`,
        }),
        el(
          'div',
          { class: 'field' },
          el('label', {
            class: 'field__label',
            text: 'Associer à une balise du registre',
            attrs: { for: 'orphan-entry' },
          }),
          select,
        ),
        el(
          'div',
          { class: 'field' },
          el('label', {
            class: 'field__label',
            text: 'Ou remplacer par un texte',
            attrs: { for: 'orphan-text' },
          }),
          freeText,
        ),
      ];

      if (already) {
        body.push(
          el('p', {
            class: 'note',
            text: 'Cette balise porte déjà une correction. La remplacer écrase la précédente.',
          }),
        );
      }

      const actions: HTMLElement[] = [
        button('Associer', {
          class: 'btn btn--primary',
          onClick: () => {
            if (select.value === '') {
              this.#announcer.alert('Choisissez une balise du registre, ou saisissez un texte.');
              return;
            }
            settle({ kind: 'entry', entryId: select.value });
          },
        }),
        button('Remplacer', {
          class: 'btn',
          onClick: () => {
            if (freeText.value.trim() === '') {
              this.#announcer.alert('Saisissez le texte de remplacement.');
              return;
            }
            settle({ kind: 'text', value: freeText.value });
          },
        }),
        button('Retirer la balise', {
          class: 'btn btn--danger',
          onClick: () => {
            settle({ kind: 'remove' });
          },
        }),
      ];

      if (already) {
        actions.push(
          button('Annuler la correction', {
            class: 'btn btn--small',
            onClick: () => {
              settle({ kind: 'cancel-override' });
            },
          }),
        );
      }

      return { title: `Corriger ${token}`, body, actions };
    });
  }

  // -- Purge d'urgence --------------------------------------------------------

  async #purge(): Promise<void> {
    const ok = await this.#modals.confirm(
      'Purger la session ?',
      'Les deux zones de texte et toutes les balises temporaires seront effacées immédiatement. Le coffre Favoris et le référentiel RSSI seront verrouillés, sans être détruits. Le presse-papiers sera écrasé.',
      true,
    );
    if (!ok) return;

    this.#app.purgeSession();
    this.#purged = true;
    const clipboard = await overwriteClipboard();
    this.#announcer.alert(
      clipboard.ok
        ? 'Session purgée. Presse-papiers écrasé, coffre verrouillé.'
        : `Session purgée, coffre verrouillé. Presse-papiers non écrasé : ${clipboard.reason}`,
    );
  }

  // -- Rendu -----------------------------------------------------------------

  #update(snapshot: AppSnapshot): void {
    if (snapshot.sourceText !== '' || snapshot.entries.length > 0) this.#purged = false;
    this.#zoneSource.update(snapshot);
    this.#zoneRestore.update(snapshot);
    this.#registryPanel.update(snapshot);
    this.#updateAsideRail(snapshot);
    this.#renderStatusbar(snapshot);

    document.body.classList.toggle('contrast-max', snapshot.prefs.maxContrast);
    this.#contrastButton.setAttribute('aria-pressed', String(snapshot.prefs.maxContrast));

    this.#updateRita(snapshot);
  }

  /**
   * Etat de la mascotte.
   *
   * L'image est purement decorative : le libelle textuel a cote porte
   * l'information, donc `alt=""` et `aria-hidden` (RGAA 1.2). Une image
   * porteuse d'information ET un texte equivalent produiraient une double
   * lecture au lecteur d'ecran.
   */
  #updateRita(snapshot: AppSnapshot): void {
    let name: keyof typeof RITA = 'default';
    let label = 'Anonymisation active';

    if (!navigator.onLine) {
      name = 'locked';
      label = 'Hors connexion — tout fonctionne';
    } else if (snapshot.vault === 'locked') {
      name = 'locked';
      label = 'Coffre verrouillé';
    } else if (this.#purged && snapshot.entries.length === 0 && snapshot.sourceText === '') {
      name = 'locked';
      label = 'Session purgée';
    } else if (snapshot.suggestions.length > 0) {
      name = 'analyzing';
      label = 'Candidats à valider';
    }

    for (const [key, image] of Object.entries(this.#ritaImages)) {
      image.hidden = key !== name;
    }
    this.#ritaState.textContent = label;
  }
}

/**
 * Precharge les six fontes.
 *
 * Sans Service Worker, une fonte reclamee apres la coupure reseau echouerait.
 * Or le mode hors connexion est un scenario revendique : il faut que les six
 * fichiers soient demandes au demarrage, pas a la premiere glyphe affichee.
 * Les sprites, eux, sont maintenus dans le DOM (voir RITA ci-dessus).
 */
export function preloadAssets(): void {
  // jsdom n'implemente pas l'API Font Loading : on interroge l'objet, pas le
  // type, qui la declare pourtant toujours presente.
  if (!('fonts' in document)) return;
  for (const family of ['Inter', 'Newsreader', 'IBM Plex Mono']) {
    for (const weight of ['400', '600']) {
      void document.fonts.load(`${weight} 1rem "${family}"`);
    }
  }
}
