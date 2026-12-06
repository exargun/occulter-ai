/**
 * Zone 2 — retour du LLM et restitution des valeurs d'origine.
 *
 * Meme principe que la Zone 1 : construction unique, mises a jour ciblees,
 * pour ne jamais faire perdre le curseur ni le focus clavier.
 */

import type { AppController, AppSnapshot } from '../app-controller.ts';
import type { Announcer } from '../a11y.ts';
import type { Locale } from '../../core/types.ts';
import { copyToClipboard } from '../../core/clipboard-payload.ts';
import { storageLifetime } from '../../config/legal.ts';
import { STORAGE_KEYS } from '../../core/storage.ts';
import { button, el, labelledField, replaceChildren } from '../dom.ts';
import { tr } from '../i18n.ts';
import { renderAnnotatedRestored, renderRaw, restoreCounters } from '../preview.ts';

export interface ZoneRestoreDeps {
  readonly app: AppController;
  readonly announcer: Announcer;
  /** Ouvre la boite de correction d'une balise non reconnue. */
  readonly resolveOrphan: (token: string) => Promise<OrphanResolution | null>;
}

/** Choix de l'utilisateur pour une balise non reconnue. */
export type OrphanResolution =
  | { readonly kind: 'entry'; readonly entryId: string }
  | { readonly kind: 'text'; readonly value: string }
  | { readonly kind: 'remove' }
  | { readonly kind: 'cancel-override' };

function diagnosticDesOrphelines(snapshot: AppSnapshot): string {
  const locale = snapshot.prefs.locale;
  if (snapshot.vault === 'locked' && snapshot.reference === 'locked') {
    return tr(
      locale,
      'le coffre Favoris et le référentiel RSSI sont verrouillés, donc leurs entrées ne sont pas dans le registre. Déverrouillez-les : les valeurs reviendront et les balises se résoudront d’elles-mêmes.',
      'both the Favorites vault and the CISO reference are locked, so their entries are not loaded. Unlock them and matching tokens will resolve automatically.',
    );
  }
  if (snapshot.vault === 'locked') {
    return tr(
      locale,
      'le coffre Favoris est verrouillé, donc ses entrées ne sont pas dans le registre. Déverrouillez-le : si vous aviez mis ces valeurs en favori, elles reviendront et les balises se résoudront d’elles-mêmes.',
      'the Favorites vault is locked, so its entries are not loaded. Unlock it to restore any favorited values.',
    );
  }
  if (snapshot.reference === 'locked') {
    return tr(
      locale,
      'le référentiel RSSI est verrouillé, donc ses règles ne sont pas dans le registre. Déverrouillez-le : si ces balises en provenaient, elles se résoudront d’elles-mêmes.',
      'the CISO reference is locked, so its rules are not loaded. Unlock it to resolve tokens coming from it.',
    );
  }
  if (snapshot.entries.length === 0) {
    return tr(
      locale,
      `le registre est vide. Si vous aviez balisé ce texte dans un autre onglet, les balises temporaires sont perdues — « ${storageLifetime(STORAGE_KEYS.session, locale)} » Les valeurs d’origine ne sont plus récupérables ici. Pour un prochain aller-retour, « Tout mettre en favori » les conserve : les favoris, eux, survivent à l’onglet.`,
      `the registry is empty. If you tagged this text in another tab, temporary tokens were cleared — “${storageLifetime(STORAGE_KEYS.session, locale)}” Original values can no longer be recovered here. Next time, use “Save all as favorites” so entries survive closing the tab.`,
    );
  }
  return tr(
    locale,
    'absentes du registre, ou issues d’une entrée désactivée. Choisissez quoi en faire, ou laissez-les telles quelles.',
    'missing from the registry or coming from a disabled entry. Choose how to resolve them, or leave them as-is.',
  );
}

export class ZoneRestoreView {
  readonly root: HTMLElement;
  readonly #app: AppController;
  readonly #announcer: Announcer;
  readonly #resolveOrphan: ZoneRestoreDeps['resolveOrphan'];

  readonly #title = el('h2', {
    class: 'zone__title',
    text: '2. Réponse de l’IA',
    attrs: { id: 'zone2-title' },
  });
  readonly #modeGroup = el('div', {
    class: 'masthead__tools',
    attrs: { role: 'group', 'aria-label': "Mode d'aperçu" },
  });
  readonly #textarea = el('textarea', {
    class: 'textarea',
    attrs: { spellcheck: 'false', rows: 14 },
  });
  readonly #counters = el('span', { class: 'counter' });
  readonly #previewBody = el('pre', { class: 'preview__content' });
  readonly #previewPane = el('div', { class: 'preview' });
  readonly #body = el('div', { class: 'zone__body' });
  readonly #orphanNote = el('p', { class: 'note note--warning' });
  #inputLabel: HTMLElement | null = null;
  #inputHint: HTMLElement | null = null;
  #locale: Locale = 'fr';

  readonly #previewToggle: HTMLButtonElement;
  readonly #modeAnnotated: HTMLButtonElement;
  readonly #modeRaw: HTMLButtonElement;

  /** Sans reponse collee, copier et vider n'ont aucune prise. */
  readonly #copyButton: HTMLButtonElement;
  readonly #clearButton: HTMLButtonElement;

  constructor(deps: ZoneRestoreDeps) {
    this.#app = deps.app;
    this.#announcer = deps.announcer;
    this.#resolveOrphan = deps.resolveOrphan;

    this.#previewToggle = button('Aperçu', {
      class: 'btn btn--small',
      pressed: true,
      onClick: () => {
        const next = !this.#app.snapshot().prefs.previewOn;
        this.#app.setPreferences({ previewOn: next });
      },
    });
    this.#modeAnnotated = button('Annoté', {
      class: 'btn btn--small',
      pressed: true,
      onClick: () => {
        this.#app.setPreferences({ previewMode: 'annotated' });
      },
    });
    this.#modeRaw = button('Brut', {
      class: 'btn btn--small',
      pressed: false,
      onClick: () => {
        this.#app.setPreferences({ previewMode: 'raw' });
      },
    });

    this.#copyButton = button('Copier le texte restauré', {
      class: 'btn btn--small btn--primary',
      onClick: () => {
        void this.#copy();
      },
    });
    this.#clearButton = button('Vider le texte', {
      class: 'btn btn--small',
      onClick: () => {
        this.#app.clearLlmText();
        this.#textarea.value = '';
        this.#announcer.announce(
          tr(this.#locale, 'Zone de réponse vidée.', 'AI reply field cleared.'),
        );
        this.#textarea.focus();
      },
    });

    this.root = this.#build();
    this.#textarea.addEventListener('input', () => {
      this.#app.setLlmText(this.#textarea.value);
    });
  }

  #build(): HTMLElement {
    this.#modeGroup.append(this.#modeAnnotated, this.#modeRaw);
    const head = el(
      'div',
      { class: 'zone__head' },
      this.#title,
      this.#counters,
      this.#previewToggle,
      this.#modeGroup,
      this.#copyButton,
      this.#clearButton,
    );

    const field = labelledField(
      'llm-input',
      'Réponse générée par l’IA',
      this.#textarea,
      'Les balises sont reconnues même en minuscules, espacées ou échappées.',
    );
    this.#inputLabel = field.querySelector('label');
    this.#inputHint = field.querySelector('.field__hint');

    this.#previewPane.append(this.#previewBody);
    this.#body.append(field, this.#previewPane);

    this.#orphanNote.hidden = true;

    return el(
      'section',
      { class: 'zone', attrs: { 'aria-labelledby': 'zone2-title' } },
      head,
      this.#body,
      el('div', { class: 'panel__body' }, this.#orphanNote),
    );
  }

  #applyLocale(locale: Locale): void {
    if (this.#locale === locale) return;
    this.#locale = locale;
    this.#title.textContent = tr(locale, '2. Réponse de l’IA', '2. AI reply');
    this.#previewToggle.textContent = tr(locale, 'Aperçu', 'Preview');
    this.#modeGroup.setAttribute('aria-label', tr(locale, "Mode d'aperçu", 'Preview mode'));
    this.#modeAnnotated.textContent = tr(locale, 'Annoté', 'Annotated');
    this.#modeRaw.textContent = tr(locale, 'Brut', 'Raw');
    this.#copyButton.textContent = tr(locale, 'Copier le texte restauré', 'Copy restored text');
    this.#clearButton.textContent = tr(locale, 'Vider le texte', 'Clear text');
    if (this.#inputLabel !== null) {
      this.#inputLabel.textContent = tr(locale, 'Réponse générée par l’IA', 'AI-generated reply');
    }
    if (this.#inputHint !== null) {
      this.#inputHint.textContent = tr(
        locale,
        'Les balises sont reconnues même en minuscules, espacées ou échappées.',
        'Tokens are matched even if lowercased, spaced, or Markdown-escaped.',
      );
    }
  }

  async #copy(): Promise<void> {
    const locale = this.#app.snapshot().prefs.locale;
    const outcome = await copyToClipboard(this.#app.snapshot().reidentified.text, locale);
    if (outcome.ok) {
      this.#announcer.announce(
        tr(
          locale,
          `Texte restauré copié : ${String(outcome.characters)} caractères.`,
          `Restored text copied: ${String(outcome.characters)} characters.`,
        ),
      );
    } else {
      this.#announcer.alert(outcome.reason);
    }
  }

  update(snapshot: AppSnapshot): void {
    const locale = snapshot.prefs.locale;
    this.#applyLocale(locale);
    if (this.#textarea.value !== snapshot.llmText) this.#textarea.value = snapshot.llmText;

    const result = snapshot.reidentified;
    this.#counters.textContent = restoreCounters(result, locale);

    const empty = snapshot.llmText === '';
    this.#copyButton.disabled = empty;
    this.#clearButton.disabled = empty;

    const { previewOn, previewMode } = snapshot.prefs;
    this.#body.dataset['preview'] = previewOn ? 'on' : 'off';
    this.#previewPane.hidden = !previewOn;
    this.#previewToggle.setAttribute('aria-pressed', String(previewOn));
    this.#modeAnnotated.setAttribute('aria-pressed', String(previewMode === 'annotated'));
    this.#modeRaw.setAttribute('aria-pressed', String(previewMode === 'raw'));

    this.#renderOrphanNote(snapshot);

    if (previewOn) this.#renderPreview(snapshot);
  }

  #renderOrphanNote(snapshot: AppSnapshot): void {
    const locale = snapshot.prefs.locale;
    const result = snapshot.reidentified;
    const overrides = [...snapshot.orphanOverrides.keys()];
    const hasContent = result.unknownTokens.length > 0 || overrides.length > 0;
    this.#orphanNote.hidden = !hasContent;
    if (!hasContent) return;

    const children: (Node | string)[] = [];

    if (result.unknownTokens.length > 0) {
      children.push(
        el('strong', { text: tr(locale, 'Balises non reconnues : ', 'Unrecognized tokens: ') }),
      );
      for (const token of result.unknownTokens) {
        const trigger = button(token, {
          class: 'btn btn--small btn--danger mono',
          label: tr(
            locale,
            `Corriger la balise non reconnue ${token}`,
            `Fix unrecognized token ${token}`,
          ),
          onClick: () => {
            void this.#correctOrphan(token);
          },
        });
        children.push(trigger, ' ');
      }
      children.push(el('span', { text: `— ${diagnosticDesOrphelines(snapshot)}` }));
    }

    if (overrides.length > 0) {
      children.push(el('br', {}));
      children.push(
        el('strong', { text: tr(locale, 'Corrigées manuellement : ', 'Manually fixed: ') }),
      );
      for (const token of overrides) {
        children.push(
          button(token, {
            class: 'btn btn--small mono',
            label: tr(
              locale,
              `Revenir sur la correction de ${token}`,
              `Undo manual fix for ${token}`,
            ),
            onClick: () => {
              this.#app.clearOrphanOverride(token);
              this.#announcer.announce(
                tr(locale, `Correction de ${token} annulée.`, `Fix for ${token} undone.`),
              );
            },
          }),
          ' ',
        );
      }
      children.push(
        el('span', {
          text: tr(locale, '— cliquez pour revenir en arrière.', '— click to undo.'),
        }),
      );
    }

    replaceChildren(this.#orphanNote, ...children);
  }

  async #correctOrphan(token: string): Promise<void> {
    const locale = this.#app.snapshot().prefs.locale;
    const choice = await this.#resolveOrphan(token);
    if (choice === null) return;

    switch (choice.kind) {
      case 'entry':
        this.#app.setOrphanOverride(token, { kind: 'entry', entryId: choice.entryId });
        this.#announcer.announce(
          tr(
            locale,
            `${token} associée à une balise du registre.`,
            `${token} mapped to a registry entry.`,
          ),
        );
        break;
      case 'text':
        this.#app.setOrphanOverride(token, { kind: 'text', value: choice.value });
        this.#announcer.announce(
          tr(
            locale,
            `${token} remplacée par le texte saisi.`,
            `${token} replaced with custom text.`,
          ),
        );
        break;
      case 'remove':
        this.#app.setOrphanOverride(token, { kind: 'remove' });
        this.#announcer.announce(
          tr(
            locale,
            `${token} retirée du texte restauré.`,
            `${token} removed from restored text.`,
          ),
        );
        break;
      case 'cancel-override':
        this.#app.clearOrphanOverride(token);
        this.#announcer.announce(
          tr(locale, `Correction de ${token} annulée.`, `Fix for ${token} undone.`),
        );
        break;
    }
  }

  #renderPreview(snapshot: AppSnapshot): void {
    const locale = snapshot.prefs.locale;
    const raw = snapshot.prefs.previewMode === 'raw';
    this.#previewBody.className = `preview__content${raw ? ' preview__content--raw' : ''}`;
    this.#previewBody.setAttribute(
      'aria-label',
      raw
        ? tr(locale, 'Aperçu brut du texte restauré', 'Raw preview of restored text')
        : tr(locale, 'Aperçu annoté du texte restauré', 'Annotated preview of restored text'),
    );

    if (snapshot.llmText === '') {
      replaceChildren(
        this.#previewBody,
        el('span', {
          class: 'preview__empty',
          text: tr(
            locale,
            'Collez ici la réponse du modèle pour retrouver vos valeurs.',
            'Paste the AI reply here to restore your original values.',
          ),
        }),
      );
      return;
    }
    replaceChildren(
      this.#previewBody,
      raw
        ? renderRaw(snapshot.reidentified.text)
        : renderAnnotatedRestored(
            snapshot.reidentified,
            (token) => {
              void this.#correctOrphan(token);
            },
            locale,
          ),
    );
  }
}
