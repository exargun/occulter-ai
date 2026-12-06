/**
 * Assemblage de l'interface : en-tete, zones, registre, ancrage OCR, barre
 * d'etat, pied de page et modales.
 *
 * Aucune logique metier ici. La vue s'abonne au controleur et se contente de
 * refleter l'instantane.
 */

import type { AppController, AppSnapshot } from './app-controller.ts';
import type { Locale } from '../core/types.ts';
import { Announcer, matchesShortcut } from './a11y.ts';
import { button, el, replaceChildren } from './dom.ts';
import { localizedHref, tr } from './i18n.ts';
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
import { probeCapabilities, type HardwareCapabilities } from '../ocr/capabilities.ts';
import { BrowserNerEngine, type NerEngine } from '../ner/ner-engine.ts';
import { buildNerModal } from './views/ner-modal.ts';
import { BrowserOcrEngine, type OcrEngine } from '../ocr/ocr-engine.ts';
import { OcrPanelView } from './views/ocr-panel.ts';
import { buildOcrModal } from './views/ocr-modal.ts';

const RITA = {
  default: 'assets/rita/Rita_censured.webp',
  analyzing: 'assets/rita/Rita_anonimized.webp',
  locked: 'assets/rita/Rita_masked.webp',
} as const;

function ritaUrl(name: keyof typeof RITA): string {
  return `${import.meta.env.BASE_URL}${RITA[name]}`;
}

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
  readonly ner?: NerEngine;
  readonly ocr?: OcrEngine;
}

export class AppView {
  readonly #asideToggle = button('Ranger le volet', {
    class: 'btn btn--small aside__toggle',
    attrs: { 'aria-expanded': 'true', 'aria-controls': 'aside-content' },
  });
  readonly #asideRail = el('div', { class: 'aside__rail' });
  #asideContent: HTMLElement | null = null;
  #asideCollapsed = false;
  #racine: Document;
  #locale: Locale = 'fr';

  readonly #app: AppController;
  readonly #persistence: Persistence;
  readonly #network: NetworkAudit;
  readonly #ner: NerEngine;
  readonly #ocr: OcrEngine;
  readonly #announcer: Announcer;
  readonly #modals: ModalHost;

  readonly #zoneSource: ZoneSourceView;
  readonly #zoneRestore: ZoneRestoreView;
  readonly #registryPanel: RegistryPanelView;
  readonly #ocrPanel: OcrPanelView;

  readonly #ritaImages: Readonly<Record<keyof typeof RITA, HTMLImageElement>> = {
    default: ritaImage('default'),
    analyzing: ritaImage('analyzing'),
    locked: ritaImage('locked'),
  };
  readonly #ritaState = el('span', { class: 'masthead__tagline' });
  readonly #statusbar: HTMLElement;
  readonly #contrastButton: HTMLButtonElement;
  readonly #langFrButton: HTMLButtonElement;
  readonly #langEnButton: HTMLButtonElement;
  readonly #langGroup: HTMLElement;
  readonly #purgeButton: HTMLButtonElement;
  readonly #auditButton: HTMLButtonElement;
  readonly #colophonLead = document.createTextNode(
    'Traitement local — outil d’hygiène de prompt (non infaillible). Open-source Apache 2.0 : ',
  );
  readonly #copyRepoButton: HTMLButtonElement;
  readonly #tutorialLink: HTMLAnchorElement;
  readonly #rssiLink: HTMLAnchorElement;
  readonly #legalButton: HTMLButtonElement;
  readonly #accessibilityButton: HTMLButtonElement;

  #capabilities: HardwareCapabilities | null = null;
  #purged = false;

  constructor(options: AppViewOptions) {
    const doc = options.root;
    this.#racine = doc;
    this.#app = options.app;
    this.#persistence = options.persistence;
    this.#network = options.network;
    this.#ner = options.ner ?? new BrowserNerEngine();
    this.#ocr = options.ocr ?? new BrowserOcrEngine();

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
          next
            ? tr(this.#locale, 'Contraste maximal activé, grain supprimé.', 'Max contrast enabled, grain removed.')
            : tr(this.#locale, 'Contraste standard rétabli.', 'Standard contrast restored.'),
        );
      },
    });

    this.#langFrButton = button('FR', {
      class: 'btn btn--small',
      pressed: true,
      label: 'FR — Passer l’interface en français',
      onClick: () => {
        this.#setLocale('fr');
      },
    });
    this.#langEnButton = button('EN', {
      class: 'btn btn--small',
      pressed: false,
      label: 'EN — Switch interface to English',
      onClick: () => {
        this.#setLocale('en');
      },
    });
    this.#langGroup = el(
      'div',
      { class: 'masthead__tools', attrs: { role: 'group', 'aria-label': 'Langue / Language' } },
      this.#langFrButton,
      this.#langEnButton,
    );

    this.#purgeButton = button('Purger la session', {
      class: 'btn btn--small btn--danger',
      onClick: () => {
        void this.#purge();
      },
    });
    this.#auditButton = button('Audit F12', {
      class: 'btn btn--small',
      onClick: (event) => {
        const locale = this.#app.snapshot().prefs.locale;
        this.#modals.show(
          {
            title: tr(
              locale,
              'Audit F12 — vérifier que rien ne sort',
              'Audit F12 — verify zero outbound network',
            ),
            body: auditModalBody({
              network: this.#network,
              persistence: this.#persistence,
              capabilities: this.#capabilities,
              locale,
            }),
          },
          event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
        );
      },
    });

    this.#copyRepoButton = button('Copier le dépôt', {
      class: 'btn btn--small',
      onClick: () => {
        const locale = this.#app.snapshot().prefs.locale;
        void copyToClipboard(REPOSITORY_PATH, locale).then((outcome) => {
          if (outcome.ok) {
            this.#announcer.announce(
              tr(
                locale,
                `Chemin du dépôt copié : ${REPOSITORY_PATH}`,
                `Repository path copied: ${REPOSITORY_PATH}`,
              ),
            );
          } else {
            this.#announcer.alert(outcome.reason);
          }
        });
      },
    });

    this.#tutorialLink = el('a', {
      class: 'btn btn--small',
      text: 'Comment ça marche',
      attrs: { href: './tutoriel.html' },
    });
    this.#rssiLink = el('a', {
      class: 'btn btn--small',
      text: 'Espace RSSI',
      attrs: { href: './rssi.html' },
    });
    this.#legalButton = button('Mentions légales & Confidentialité', {
      class: 'btn btn--small',
      onClick: (event) => {
        this.openLegalModal(
          event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
        );
      },
    });
    this.#accessibilityButton = button('Accessibilité', {
      class: 'btn btn--small',
      onClick: (event) => {
        const locale = this.#app.snapshot().prefs.locale;
        this.#modals.show(
          {
            title: tr(locale, 'Accessibilité', 'Accessibility'),
            body: accessibilityModalBody(locale),
          },
          event.currentTarget instanceof HTMLElement ? event.currentTarget : null,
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
      ner: this.#ner,
      openNer: (opener) => {
        this.#modals.show(
          buildNerModal({
            app: this.#app,
            ner: this.#ner,
            announcer: this.#announcer,
          }),
          opener,
        );
      },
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
      askModal: (build) => this.#modals.ask(build),
    });
    this.#ocrPanel = new OcrPanelView({
      app: this.#app,
      ocr: this.#ocr,
      announcer: this.#announcer,
      openOcrModal: (opener) => {
        this.#modals.show(
          buildOcrModal({
            app: this.#app,
            ocr: this.#ocr,
            announcer: this.#announcer,
          }),
          opener,
        );
      },
      askModal: (build) => this.#modals.ask(build),
      onAnalyzeExtracted: () => {
        this.#zoneSource.runLocalAnalysis();
      },
    });

    this.#buildMasthead(masthead);
    required('zones').append(this.#zoneSource.root, this.#zoneRestore.root);
    this.#buildAside(required('aside'));
    this.#buildColophon(colophon);

    this.#app.subscribe((snapshot) => {
      this.#update(snapshot);
    });
    this.#ner.subscribe(() => {
      this.#zoneSource.update(this.#app.snapshot());
    });
    for (const event of ['online', 'offline'] as const) {
      globalThis.addEventListener(event, () => {
        this.#update(this.#app.snapshot());
      });
    }
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      if (!this.#zoneSource.root.isConnected) {
        globalThis.removeEventListener('beforeunload', onBeforeUnload);
        return;
      }
      const snap = this.#app.snapshot();
      const hasTemporary = snap.entries.some((entry) => entry.scope === 'temporary');
      if (hasTemporary && snap.llmText.trim() === '') {
        event.preventDefault();
      }
    };
    globalThis.addEventListener('beforeunload', onBeforeUnload);
    this.#installShortcuts(doc);
    void this.#probeHardware();
  }

  #setLocale(locale: Locale): void {
    if (this.#app.snapshot().prefs.locale === locale) return;
    this.#app.setPreferences({ locale });
    this.#announcer.announce(
      locale === 'en' ? 'Interface switched to English.' : 'Interface passée en français.',
    );
  }

  #applyLocale(locale: Locale): void {
    if (this.#locale === locale) return;
    this.#locale = locale;
    this.#modals.setLocale(locale);
    this.#racine.documentElement.lang = locale;
    this.#racine.title = tr(
      locale,
      'Occulter — anonymisation locale de prompts',
      'Occulter — local zero-network prompt anonymizer',
    );

    const skip = this.#racine.querySelector<HTMLAnchorElement>('.skip-link');
    if (skip !== null) {
      skip.textContent = tr(locale, 'Aller au contenu principal', 'Skip to main content');
    }

    this.#purgeButton.textContent = tr(locale, 'Purger la session', 'Purge session');
    this.#auditButton.textContent = 'Audit F12';
    this.#contrastButton.textContent = tr(locale, 'Contraste max', 'Max contrast');
    this.#ocrPanel.setLocale(locale);

    this.#colophonLead.textContent = tr(
      locale,
      'Traitement local — outil d’hygiène de prompt (non infaillible). Open-source Apache 2.0 : ',
      '100% local processing — prompt-hygiene tool (not infallible). Open-source Apache 2.0: ',
    );
    this.#copyRepoButton.textContent = tr(locale, 'Copier le dépôt', 'Copy repo path');
    this.#tutorialLink.textContent = tr(locale, 'Comment ça marche', 'How it works');
    this.#tutorialLink.setAttribute('href', locale === 'en' ? './how-it-works.html' : './tutoriel.html');
    this.#rssiLink.textContent = tr(locale, 'Espace RSSI', 'CISO Space');
    this.#rssiLink.setAttribute('href', localizedHref('./rssi.html', locale));
    this.#legalButton.textContent = tr(
      locale,
      'Mentions légales & Confidentialité',
      'Legal & Privacy',
    );
    this.#accessibilityButton.textContent = tr(locale, 'Accessibilité', 'Accessibility');
    this.#setAsideCollapsed(this.#asideCollapsed);
  }

  // -- Volet lateral -------------------------------------------------------

  #buildAside(host: HTMLElement): void {
    const contenu = el(
      'div',
      { class: 'aside__content', attrs: { id: 'aside-content' } },
      this.#registryPanel.root,
      this.#ocrPanel.root,
    );

    host.append(this.#asideToggle, this.#asideRail, contenu);
    this.#asideContent = contenu;

    this.#asideToggle.addEventListener('click', () => {
      this.#setAsideCollapsed(!this.#asideCollapsed);
      this.#announcer.announce(
        this.#asideCollapsed
          ? tr(this.#locale, 'Volet rangé sur le côté.', 'Side panel collapsed.')
          : tr(this.#locale, 'Volet déplié.', 'Side panel expanded.'),
      );
    });
    this.#setAsideCollapsed(false);
  }

  #setAsideCollapsed(collapsed: boolean): void {
    this.#asideCollapsed = collapsed;
    const workbench = this.#racine.querySelector('.workbench');
    if (workbench instanceof HTMLElement) {
      workbench.dataset['aside'] = collapsed ? 'range' : 'deplie';
    }
    this.#asideToggle.setAttribute('aria-expanded', String(!collapsed));
    this.#asideToggle.textContent = collapsed
      ? tr(this.#locale, 'Déplier le volet', 'Expand panel')
      : tr(this.#locale, 'Ranger le volet', 'Collapse panel');
    this.#asideToggle.title = collapsed
      ? tr(this.#locale, 'Déplier le registre et les modules', 'Expand registry and modules')
      : tr(this.#locale, 'Ranger le registre sur le côté', 'Collapse side registry');
    this.#asideRail.hidden = !collapsed;
    if (this.#asideContent !== null) this.#asideContent.hidden = collapsed;
  }

  #updateAsideRail(snapshot: AppSnapshot): void {
    const locale = snapshot.prefs.locale;
    const referentiel = snapshot.entries.filter((e) => e.scope === 'reference').length;
    const favoris = snapshot.entries.filter((e) => e.scope === 'favorite').length;
    const temporaires = snapshot.entries.filter((e) => e.scope === 'temporary').length;
    const detail =
      referentiel > 0
        ? tr(
            locale,
            `${String(referentiel)} règles du référentiel, ${String(favoris)} favoris et ${String(temporaires)} temporaires`,
            `${String(referentiel)} reference rules, ${String(favoris)} favorites and ${String(temporaires)} temporary`,
          )
        : tr(
            locale,
            `${String(favoris)} favoris et ${String(temporaires)} temporaires`,
            `${String(favoris)} favorites and ${String(temporaires)} temporary`,
          );
    replaceChildren(
      this.#asideRail,
      el('span', { class: 'aside__rail-label', text: tr(locale, 'Registre', 'Registry') }),
      el('span', {
        class: 'aside__rail-count',
        text: String(snapshot.entries.length),
        attrs: {
          'aria-label': tr(
            locale,
            `${String(snapshot.entries.length)} entrées au registre, dont ${detail}`,
            `${String(snapshot.entries.length)} registry entries, including ${detail}`,
          ),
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
        this.#langGroup,
        this.#purgeButton,
        this.#auditButton,
        this.#contrastButton,
      ),
    );
  }

  async #probeHardware(): Promise<void> {
    this.#capabilities = await probeCapabilities();
    this.#ocrPanel.setCapabilities(this.#capabilities);
    this.#renderStatusbar(this.#app.snapshot());
  }

  // -- Pied ------------------------------------------------------------------

  #buildColophon(host: HTMLElement): void {
    const nav = host.querySelector('#colophon-nav');
    host.prepend(
      el(
        'span',
        {},
        this.#colophonLead,
        el('code', { text: REPOSITORY_PATH }),
        ' ',
        this.#copyRepoButton,
      ),
    );
    if (nav === null) return;
    replaceChildren(
      nav,
      el(
        'div',
        { class: 'colophon__links' },
        this.#tutorialLink,
        this.#rssiLink,
        this.#legalButton,
        this.#accessibilityButton,
      ),
    );
  }

  openLegalModal(returnFocus: HTMLElement | null = null): void {
    const locale = this.#app.snapshot().prefs.locale;
    this.#modals.show(
      {
        title: tr(locale, 'Mentions légales & Confidentialité', 'Legal & Privacy'),
        body: legalModalBody(this.#persistence, locale),
      },
      returnFocus,
    );
  }

  // -- Barre d'etat ----------------------------------------------------------

  #renderStatusbar(snapshot: AppSnapshot): void {
    const locale = snapshot.prefs.locale;
    const tokens = snapshot.entries.length;
    const foreign = this.#network.count;
    const gpu =
      this.#capabilities === null
        ? tr(locale, 'SONDE...', 'PROBING...')
        : this.#capabilities.webgpu
          ? 'READY'
          : 'UNAVAILABLE';

    const segments = [
      isDevServer() ? 'LOCAL ONLY · DEV' : 'LOCAL ONLY',
      `NET: ${foreign === 0 ? '0 B' : `${String(foreign)} ${tr(locale, 'APPEL(S)', 'CALL(S)')}`}`,
      `${String(tokens)} ${tr(locale, 'BALISES', 'TOKENS')}`,
      `WEBGPU: ${gpu}`,
      `${tr(locale, 'COFFRE', 'VAULT')}: ${snapshot.vault.toUpperCase()}`,
      ...(snapshot.reference === 'absent'
        ? []
        : [
            `${tr(locale, 'RSSI', 'CISO')}: ${
              snapshot.reference === 'locked'
                ? tr(locale, 'VERROUILLÉ', 'LOCKED')
                : tr(locale, 'ACTIF', 'ACTIVE')
            }`,
          ]),
    ];
    replaceChildren(
      this.#statusbar,
      ...segments.map((segment, index) =>
        el('span', { text: index === 0 ? segment : `· ${segment}` }),
      ),
    );
  }

  // -- Raccourcis ------------------------------------------------------------

  #installShortcuts(doc: Document): void {
    doc.addEventListener('keydown', (event) => {
      if (this.#modals.isOpen) return;

      if (matchesShortcut(event, 'KeyP')) {
        event.preventDefault();
        const next = !this.#app.snapshot().prefs.previewOn;
        this.#app.setPreferences({ previewOn: next });
        this.#announcer.announce(
          next
            ? tr(this.#locale, 'Aperçu affiché.', 'Preview shown.')
            : tr(this.#locale, 'Aperçu masqué.', 'Preview hidden.'),
        );
        return;
      }
      if (matchesShortcut(event, 'KeyB')) {
        event.preventDefault();
        this.#zoneSource.focusTagger();
      }
    });
  }

  // -- Correction d'une balise non reconnue -----------------------------------

  #askOrphanResolution(token: string): Promise<OrphanResolution | null> {
    const snapshot = this.#app.snapshot();
    const locale = snapshot.prefs.locale;
    const entries = snapshot.entries;
    const already = snapshot.orphanOverrides.has(token);

    return this.#modals.ask<OrphanResolution>((settle) => {
      const select = el('select', { class: 'select', attrs: { id: 'orphan-entry' } });
      select.append(
        el('option', {
          text: tr(locale, '— choisir une balise —', '— pick a token —'),
          attrs: { value: '' },
        }),
      );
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
          text: tr(
            locale,
            `Le modèle a produit ${token}, qui ne correspond à aucune balise active. Votre choix ne vaut que pour cette réponse : le registre n’est pas modifié, et toutes les occurrences de ${token} sont traitées d’un coup.`,
            `The model produced ${token}, which does not match any active token. Your choice applies only to this reply: the registry is unchanged, and every occurrence of ${token} is updated at once.`,
          ),
        }),
        el(
          'div',
          { class: 'field' },
          el('label', {
            class: 'field__label',
            text: tr(locale, 'Associer à une balise du registre', 'Map to a registry entry'),
            attrs: { for: 'orphan-entry' },
          }),
          select,
        ),
        el(
          'div',
          { class: 'field' },
          el('label', {
            class: 'field__label',
            text: tr(locale, 'Ou remplacer par un texte', 'Or replace with custom text'),
            attrs: { for: 'orphan-text' },
          }),
          freeText,
        ),
      ];

      if (already) {
        body.push(
          el('p', {
            class: 'note',
            text: tr(
              locale,
              'Cette balise porte déjà une correction. La remplacer écrase la précédente.',
              'This token already has a manual fix. Replacing it overwrites the previous one.',
            ),
          }),
        );
      }

      const actions: HTMLElement[] = [
        button(tr(locale, 'Associer', 'Map'), {
          class: 'btn btn--primary',
          onClick: () => {
            if (select.value === '') {
              this.#announcer.alert(
                tr(
                  locale,
                  'Choisissez une balise du registre, ou saisissez un texte.',
                  'Pick a registry entry, or type replacement text.',
                ),
              );
              return;
            }
            settle({ kind: 'entry', entryId: select.value });
          },
        }),
        button(tr(locale, 'Remplacer', 'Replace'), {
          class: 'btn',
          onClick: () => {
            if (freeText.value.trim() === '') {
              this.#announcer.alert(
                tr(locale, 'Saisissez le texte de remplacement.', 'Enter replacement text.'),
              );
              return;
            }
            settle({ kind: 'text', value: freeText.value });
          },
        }),
        button(tr(locale, 'Retirer la balise', 'Remove token'), {
          class: 'btn btn--danger',
          onClick: () => {
            settle({ kind: 'remove' });
          },
        }),
      ];

      if (already) {
        actions.push(
          button(tr(locale, 'Annuler la correction', 'Undo fix'), {
            class: 'btn btn--small',
            onClick: () => {
              settle({ kind: 'cancel-override' });
            },
          }),
        );
      }

      return { title: tr(locale, `Corriger ${token}`, `Fix ${token}`), body, actions };
    });
  }

  // -- Purge d'urgence --------------------------------------------------------

  async #purge(): Promise<void> {
    const locale = this.#app.snapshot().prefs.locale;
    const ok = await this.#modals.confirm(
      tr(locale, 'Purger la session ?', 'Purge session?'),
      tr(
        locale,
        'Les deux zones de texte et toutes les balises temporaires seront effacées immédiatement. Le coffre Favoris et le référentiel RSSI seront verrouillés, sans être détruits. Le presse-papiers sera écrasé.',
        'Both text fields and all temporary tokens will be cleared immediately. The Favorites vault and CISO reference will be locked (not deleted). The clipboard will be overwritten.',
      ),
      true,
    );
    if (!ok) return;

    this.#app.purgeSession();
    this.#purged = true;
    const clipboard = await overwriteClipboard(locale);
    this.#announcer.alert(
      clipboard.ok
        ? tr(
            locale,
            'Session purgée. Presse-papiers écrasé, coffre verrouillé.',
            'Session purged. Clipboard overwritten, vault locked.',
          )
        : tr(
            locale,
            `Session purgée, coffre verrouillé. Presse-papiers non écrasé : ${clipboard.reason}`,
            `Session purged, vault locked. Clipboard not overwritten: ${clipboard.reason}`,
          ),
    );
  }

  // -- Rendu -----------------------------------------------------------------

  #update(snapshot: AppSnapshot): void {
    const locale = snapshot.prefs.locale;
    this.#applyLocale(locale);

    if (snapshot.sourceText !== '' || snapshot.entries.length > 0) this.#purged = false;
    this.#zoneSource.update(snapshot);
    this.#zoneRestore.update(snapshot);
    this.#registryPanel.update(snapshot);
    this.#ocrPanel.syncSourceEmpty(snapshot.sourceText.trim() === '');
    this.#updateAsideRail(snapshot);
    this.#renderStatusbar(snapshot);

    document.body.classList.toggle('contrast-max', snapshot.prefs.maxContrast);
    this.#contrastButton.setAttribute('aria-pressed', String(snapshot.prefs.maxContrast));
    this.#langFrButton.setAttribute('aria-pressed', String(locale === 'fr'));
    this.#langEnButton.setAttribute('aria-pressed', String(locale === 'en'));

    this.#updateRita(snapshot);
  }

  #updateRita(snapshot: AppSnapshot): void {
    const locale = snapshot.prefs.locale;
    let name: keyof typeof RITA = 'default';
    let label = tr(locale, 'Anonymisation active', 'Anonymization ready');

    if (!navigator.onLine) {
      name = 'locked';
      label = tr(locale, 'Hors connexion — tout fonctionne', 'Offline — everything works');
    } else if (snapshot.vault === 'locked') {
      name = 'locked';
      label = tr(locale, 'Coffre verrouillé', 'Vault locked');
    } else if (this.#purged && snapshot.entries.length === 0 && snapshot.sourceText === '') {
      name = 'locked';
      label = tr(locale, 'Session purgée', 'Session purged');
    } else if (snapshot.suggestions.length > 0) {
      name = 'analyzing';
      label = tr(locale, 'Candidats à valider', 'Candidates to review');
    }

    for (const [key, image] of Object.entries(this.#ritaImages)) {
      image.hidden = key !== name;
    }
    this.#ritaState.textContent = label;
  }
}

export function preloadAssets(): void {
  if (!('fonts' in document)) return;
  for (const family of ['Inter', 'Newsreader', 'IBM Plex Mono']) {
    for (const weight of ['400', '600']) {
      void document.fonts.load(`${weight} 1rem "${family}"`);
    }
  }
}
