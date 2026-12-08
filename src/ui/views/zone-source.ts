/**
 * Zone 1 — texte source, balisage, apercu et copie vers l'IA.
 *
 * La vue est construite UNE FOIS puis mise a jour par mutation ciblee. Une
 * reconstruction complete a chaque frappe ferait perdre le curseur du
 * `textarea` et le focus clavier, ce qu'aucun test axe ne detecte et qui rend
 * l'outil inutilisable sans souris.
 */

import type { AppController, AppSnapshot } from '../app-controller.ts';
import type { Announcer } from '../a11y.ts';
import {
  DEFAULT_CATEGORIES,
  defaultCategoriesForLocale,
  defaultFallbackCategory,
  type Locale,
} from '../../core/types.ts';
import { normalizeCategory } from '../../core/tokens.ts';
import {
  checkedDetectorKindsForLocale,
  detectorKindLabel,
  uncheckedDetectorKindsForLocale,
  undetectedCategoriesForLocale,
} from '../../core/detectors.ts';
import { snapToWords } from '../../core/text-utils.ts';
import { htmlToMarkdown, shouldConvertHtml } from '../../core/html-to-markdown.ts';
import {
  AI_INSTRUCTION_PRESETS,
  aiInstructionForLocale,
  copyToClipboard,
  isAiInstructionPresetId,
  resolveAiInstruction,
  type AiInstructionPresetId,
} from '../../core/clipboard-payload.ts';
import { button, el, labelledField, replaceChildren } from '../dom.ts';
import { tr } from '../i18n.ts';
import { renderAnnotatedSource, renderRaw, sourceCounters } from '../preview.ts';
import type { NerEngine } from '../../ner/ner-engine.ts';

/** Zone marquee derriere le texte source. */
interface BackdropMark {
  readonly start: number;
  readonly end: number;
  readonly kind: 'tagged' | 'candidate';
}

export interface ZoneSourceDeps {
  readonly app: AppController;
  readonly announcer: Announcer;
  /** Saisie texte modale ; resout a `null` si l'utilisateur annule. */
  readonly askText: (
    title: string,
    message: string,
    options: { readonly label: string; readonly value?: string },
  ) => Promise<string | null>;
  /** Confirmation modale ; resout a `false` si l'utilisateur renonce. */
  readonly confirm: (title: string, message: string, danger?: boolean) => Promise<boolean>;
  /** Moteur NER local optionnel (100 % debrayable). */
  readonly ner?: NerEngine;
  /** Ouvre la modale de configuration du NER local. */
  readonly openNer?: (opener: HTMLElement) => void;
}

function abridge(text: string, max = 60): string {
  if (text.length <= max) return text;
  const tete = Math.ceil((max - 1) / 2);
  const queue = max - 1 - tete;
  return `${text.slice(0, tete)}\u2026${text.slice(text.length - queue)}`;
}

export class ZoneSourceView {
  readonly root: HTMLElement;
  readonly #app: AppController;
  readonly #announcer: Announcer;
  readonly #askText: ZoneSourceDeps['askText'];
  readonly #confirm: ZoneSourceDeps['confirm'];
  readonly #ner: NerEngine | undefined;
  readonly #openNer: ((opener: HTMLElement) => void) | undefined;

  readonly #title = el('h2', {
    class: 'zone__title',
    text: '1. Texte source',
    attrs: { id: 'zone1-title' },
  });
  readonly #modeGroup = el('div', {
    class: 'masthead__tools',
    attrs: { role: 'group', 'aria-label': "Mode d'aperçu" },
  });
  readonly #instructionText = document.createTextNode('Préfixer la consigne IA');
  #instructionLabel!: HTMLLabelElement;
  readonly #caseText = document.createTextNode('Ignorer la casse');
  readonly #accentText = document.createTextNode('Ignorer les accents');
  readonly #textarea = el('textarea', {
    class: 'textarea editor__input',
    attrs: { spellcheck: 'false', rows: 14 },
  });
  readonly #backdrop = el('div', { class: 'editor__backdrop', attrs: { 'aria-hidden': 'true' } });
  readonly #editor = el('div', { class: 'editor' });
  readonly #counters = el('span', { class: 'counter' });
  readonly #previewInstruction = el('div', {
    class: 'preview__instruction',
    attrs: { hidden: true },
  });
  readonly #previewGuide = el('div', {
    class: 'preview__guide',
    attrs: { hidden: true },
  });
  readonly #previewBody = el('pre', { class: 'preview__content' });
  readonly #previewPane = el('div', { class: 'preview' });
  readonly #body = el('div', { class: 'zone__body' });
  readonly #optionsBar = el('div', {
    class: 'zone__options',
    attrs: { id: 'zone1-options', hidden: true },
  });
  readonly #selectionBar = el('div', {
    class: 'selection-bar',
    attrs: { role: 'group', 'aria-label': 'Baliser la sélection' },
  });
  readonly #selectionExcerpt = el('span', { class: 'selection-bar__excerpt' });
  readonly #selectionLead = el('span', { class: 'mono', text: 'Balisage :' });
  #selectionControls: (HTMLSelectElement | HTMLInputElement | HTMLButtonElement)[] = [];
  readonly #categorySelect = el('select', { class: 'select' });
  readonly #suggestionsPane = el('section', {
    class: 'suggestions',
    attrs: { 'aria-label': 'Suggestions de la détection locale', tabindex: '-1' },
  });
  #inputLabel: HTMLElement | null = null;
  #inputHint: HTMLElement | null = null;
  #analyzeButton!: HTMLButtonElement;
  #nerButton: HTMLButtonElement | null = null;
  #optionsToggle!: HTMLButtonElement;
  #optionsOpen = false;
  #copyButton!: HTMLButtonElement;
  #clearButton!: HTMLButtonElement;
  #addSelectionButton!: HTMLButtonElement;
  #cancelSelectionButton!: HTMLButtonElement;
  #locale: Locale = 'fr';
  #pendingSuggestionFocus: number | null = null;
  #analyzedText: string | null = null;
  #analyzedFound: number | null = null;

  readonly #previewToggle: HTMLButtonElement;
  readonly #modeAnnotated: HTMLButtonElement;
  readonly #modeRaw: HTMLButtonElement;
  readonly #instructionCheckbox = el('input', { attrs: { type: 'checkbox' } });
  readonly #instructionEditor = el('div', {
    class: 'zone__instruction-editor',
    attrs: { hidden: true },
  });
  readonly #instructionPresetLabel = el('label', {
    class: 'muted',
    text: 'Préréglage :',
    attrs: { for: 'zone1-ai-preset' },
  });
  readonly #instructionPresetSelect = el('select', {
    class: 'select',
    attrs: { id: 'zone1-ai-preset' },
  });
  #instructionResetButton!: HTMLButtonElement;
  readonly #instructionInput = el('textarea', {
    class: 'textarea zone__instruction-input',
    attrs: {
      id: 'zone1-ai-custom',
      rows: 2,
      maxlength: 600,
      'aria-label': 'Texte de la consigne IA préfixée',
    },
  });
  readonly #pasteToggle: HTMLButtonElement;

  readonly #needsText: HTMLButtonElement[] = [];

  #selection: { start: number; end: number; text: string } = { start: 0, end: 0, text: '' };

  constructor(deps: ZoneSourceDeps) {
    this.#app = deps.app;
    this.#announcer = deps.announcer;
    this.#askText = deps.askText;
    this.#confirm = deps.confirm;
    this.#ner = deps.ner;
    this.#openNer = deps.openNer;

    this.#previewToggle = button('Aperçu', {
      class: 'btn btn--small',
      pressed: true,
      onClick: () => {
        const next = !this.#app.snapshot().prefs.previewOn;
        this.#app.setPreferences({ previewOn: next });
        this.#announcer.announce(
          next
            ? tr(this.#locale, 'Aperçu affiché.', 'Preview shown.')
            : tr(this.#locale, 'Aperçu masqué.', 'Preview hidden.'),
        );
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

    this.#pasteToggle = button('Collage : Markdown', {
      class: 'btn btn--small',
      onClick: () => {
        const next = this.#app.snapshot().prefs.pasteMode === 'markdown' ? 'plain' : 'markdown';
        this.#app.setPreferences({ pasteMode: next });
        this.#announcer.announce(
          next === 'markdown'
            ? tr(this.#locale, 'Collage converti en Markdown structuré.', 'Paste converted to structured Markdown.')
            : tr(this.#locale, 'Collage inséré en texte brut.', 'Paste inserted as plain text.'),
        );
      },
    });

    this.root = this.#build();
    this.#wire();
  }

  // -- Construction --------------------------------------------------------

  #build(): HTMLElement {
    this.#instructionLabel = el(
      'label',
      {
        class: 'checkbox',
        attrs: { title: aiInstructionForLocale('fr') },
      },
      this.#instructionCheckbox,
      this.#instructionText,
    );

    this.#analyzeButton = button('Analyser (local)', {
      class: 'btn btn--small',
      onClick: () => {
        this.#analyze();
      },
    });
    if (this.#openNer !== undefined) {
      const openNer = this.#openNer;
      this.#nerButton = button('NER : inactif', {
        class: 'btn btn--small',
        dataset: { nerTrigger: 'open' },
        pressed: false,
        onClick: (event) => {
          const opener =
            event.currentTarget instanceof HTMLElement ? event.currentTarget : this.#nerButton;
          if (opener !== null) openNer(opener);
        },
      });
    }
    this.#optionsToggle = button('Options', {
      class: 'btn btn--small',
      dataset: { zoneOptionsToggle: 'true' },
      attrs: { 'aria-expanded': 'false', 'aria-controls': 'zone1-options' },
      onClick: () => {
        this.#optionsOpen = !this.#optionsOpen;
        this.#optionsBar.hidden = !this.#optionsOpen;
        this.#optionsToggle.setAttribute('aria-expanded', String(this.#optionsOpen));
        this.#announcer.announce(
          this.#optionsOpen
            ? tr(this.#locale, 'Options avancées affichées.', 'Advanced options shown.')
            : tr(this.#locale, 'Options avancées masquées.', 'Advanced options hidden.'),
        );
      },
    });
    this.#copyButton = button('Copier pour IA', {
      class: 'btn btn--small btn--primary',
      onClick: () => {
        void this.#copy();
      },
    });
    this.#clearButton = button('Vider le texte', {
      class: 'btn btn--small',
      onClick: () => {
        this.#app.clearSourceText();
        this.#textarea.value = '';
        this.#announcer.announce(
          tr(
            this.#locale,
            'Zone source vidée. Le registre est inchangé.',
            'Source field cleared. Registry unchanged.',
          ),
        );
        this.#textarea.focus();
      },
    });
    this.#needsText.push(this.#analyzeButton, this.#copyButton, this.#clearButton);

    this.#instructionResetButton = button('Réinitialiser', {
      class: 'btn btn--small',
      dataset: { aiInstructionReset: 'true' },
      attrs: { hidden: true },
      onClick: () => {
        const current = this.#app.snapshot().prefs;
        const targetPreset: AiInstructionPresetId =
          current.aiInstructionPreset === 'custom' ? 'standard' : current.aiInstructionPreset;
        this.#app.setPreferences({
          aiInstructionPreset: targetPreset,
          aiInstructionCustom: '',
        });
        this.#announcer.announce(
          tr(
            this.#locale,
            'Consigne IA réinitialisée au préréglage.',
            'AI instruction reset to preset.',
          ),
        );
      },
    });
    this.#populateInstructionPresets('fr');
    this.#instructionEditor.append(
      el(
        'div',
        { class: 'zone__instruction-row' },
        this.#instructionPresetLabel,
        this.#instructionPresetSelect,
        this.#instructionResetButton,
      ),
      this.#instructionInput,
    );

    this.#modeGroup.append(this.#modeAnnotated, this.#modeRaw);
    const optionsChildren: HTMLElement[] = [this.#pasteToggle];
    if (this.#nerButton !== null) optionsChildren.push(this.#nerButton);
    optionsChildren.push(this.#modeGroup, this.#instructionLabel, this.#instructionEditor);
    this.#optionsBar.append(...optionsChildren);

    const head = el(
      'div',
      { class: 'zone__head' },
      this.#title,
      this.#counters,
      this.#analyzeButton,
      this.#previewToggle,
      this.#optionsToggle,
      this.#copyButton,
      this.#clearButton,
    );

    this.#buildSelectionBar();

    this.#editor.append(this.#backdrop, this.#textarea);

    const field = labelledField(
      'source-input',
      'Texte à anonymiser',
      this.#textarea,
      'Les valeurs déjà balisées sont surlignées et soulignées dans le texte. Sélectionnez un mot puis utilisez la barre de balisage, ou Alt+Maj+B.',
      this.#editor,
    );
    this.#inputLabel = field.querySelector('label');
    this.#inputHint = field.querySelector('.field__hint');

    this.#previewPane.append(this.#previewInstruction, this.#previewGuide, this.#previewBody);
    this.#body.append(field, this.#previewPane);

    this.#suggestionsPane.hidden = true;

    return el(
      'section',
      { class: 'zone', attrs: { 'aria-labelledby': 'zone1-title' } },
      head,
      this.#optionsBar,
      this.#selectionBar,
      this.#body,
      this.#suggestionsPane,
    );
  }

  #buildSelectionBar(): void {
    this.#selectionBar.dataset['state'] = 'idle';
    for (const category of DEFAULT_CATEGORIES) {
      this.#categorySelect.append(el('option', { text: category, attrs: { value: category } }));
    }
    this.#categorySelect.append(
      el('option', { text: 'Nouvelle catégorie...', attrs: { value: '__new__' } }),
    );
    this.#categorySelect.setAttribute('aria-label', 'Catégorie de la balise');

    const caseInsensitive = el('input', { attrs: { type: 'checkbox', checked: true } });
    const accentInsensitive = el('input', { attrs: { type: 'checkbox' } });
    this.#addSelectionButton = button('Ajouter au registre', {
      class: 'btn btn--small btn--primary',
      onClick: () => {
        this.#tagSelection(caseInsensitive.checked, accentInsensitive.checked);
      },
    });
    this.#cancelSelectionButton = button('Annuler', {
      class: 'btn btn--small',
      onClick: () => {
        this.#clearSelection();
      },
    });

    this.#selectionControls = [
      this.#categorySelect,
      caseInsensitive,
      accentInsensitive,
      this.#addSelectionButton,
      this.#cancelSelectionButton,
    ];

    this.#selectionBar.append(
      this.#selectionLead,
      this.#selectionExcerpt,
      this.#categorySelect,
      el('label', { class: 'checkbox' }, caseInsensitive, this.#caseText),
      el('label', { class: 'checkbox' }, accentInsensitive, this.#accentText),
      this.#addSelectionButton,
      this.#cancelSelectionButton,
    );
    this.#hideSelectionBar();
  }

  #applyLocale(locale: Locale, snapshot: AppSnapshot): void {
    if (this.#locale === locale) return;
    this.#locale = locale;

    this.#title.textContent = tr(locale, '1. Texte source', '1. Source text');
    this.#analyzeButton.textContent = tr(locale, 'Analyser (local)', 'Scan (local)');
    this.#previewToggle.textContent = tr(locale, 'Aperçu', 'Preview');
    this.#modeGroup.setAttribute('aria-label', tr(locale, "Mode d'aperçu", 'Preview mode'));
    this.#modeAnnotated.textContent = tr(locale, 'Annoté', 'Annotated');
    this.#modeRaw.textContent = tr(locale, 'Brut', 'Raw');
    this.#instructionText.textContent = tr(
      locale,
      'Préfixer la consigne IA',
      'Prefix AI instruction',
    );
    this.#instructionPresetLabel.textContent = tr(locale, 'Préréglage :', 'Preset:');
    this.#instructionResetButton.textContent = tr(locale, 'Réinitialiser', 'Reset');
    this.#instructionInput.setAttribute(
      'aria-label',
      tr(locale, 'Texte de la consigne IA préfixée', 'Prefixed AI instruction text'),
    );
    this.#populateInstructionPresets(locale);
    this.#instructionLabel.title = resolveAiInstruction({
      locale,
      preset: snapshot.prefs.aiInstructionPreset,
      customInstruction: snapshot.prefs.aiInstructionCustom,
    });
    this.#copyButton.textContent = tr(locale, 'Copier pour IA', 'Copy for AI');
    this.#clearButton.textContent = tr(locale, 'Vider le texte', 'Clear text');
    this.#selectionBar.setAttribute(
      'aria-label',
      tr(locale, 'Baliser la sélection', 'Tag selection'),
    );
    this.#categorySelect.setAttribute(
      'aria-label',
      tr(locale, 'Catégorie de la balise', 'Token category'),
    );
    this.#caseText.textContent = tr(locale, 'Ignorer la casse', 'Ignore case');
    this.#accentText.textContent = tr(locale, 'Ignorer les accents', 'Ignore accents');
    this.#addSelectionButton.textContent = tr(locale, 'Ajouter au registre', 'Add to registry');
    this.#cancelSelectionButton.textContent = tr(locale, 'Annuler', 'Cancel');
    this.#suggestionsPane.setAttribute(
      'aria-label',
      tr(locale, 'Suggestions de la détection locale', 'Local scan suggestions'),
    );

    if (this.#inputLabel !== null) {
      this.#inputLabel.textContent = tr(locale, 'Texte à anonymiser', 'Text to anonymize');
    }
    if (this.#inputHint !== null) {
      this.#inputHint.textContent = tr(
        locale,
        'Les valeurs déjà balisées sont surlignées et soulignées dans le texte. Sélectionnez un mot puis utilisez la barre de balisage, ou Alt+Maj+B.',
        'Already tagged values are highlighted and underlined. Select a word then use the tagging bar, or press Alt+Shift+B.',
      );
    }

    const active = this.#selectionBar.dataset['state'] === 'active';
    this.#selectionLead.textContent = active
      ? tr(locale, 'Baliser :', 'Tag:')
      : tr(locale, 'Balisage :', 'Tagging:');
    if (!active) {
      this.#selectionExcerpt.textContent = tr(
        locale,
        'sélectionnez un mot ou un groupe de mots (Alt+Maj+B)',
        'select a word or phrase (Alt+Shift+B)',
      );
    }

    this.#rebuildCategorySelect(snapshot);
  }

  #rebuildCategorySelect(snapshot: AppSnapshot): void {
    const locale = snapshot.prefs.locale;
    const defaults = defaultCategoriesForLocale(locale);
    const wanted = new Set<string>(defaults);
    for (const entry of snapshot.entries) wanted.add(entry.category);

    const ordered = [
      ...defaults,
      ...[...wanted].filter((c) => !defaults.includes(c)).sort((a, b) => a.localeCompare(b)),
    ];
    const current = this.#categorySelect.value;

    replaceChildren(
      this.#categorySelect,
      ...ordered.map((category) => el('option', { text: category, attrs: { value: category } })),
      el('option', {
        text: tr(locale, 'Nouvelle catégorie...', 'New category…'),
        attrs: { value: '__new__' },
      }),
    );

    if (ordered.includes(current)) {
      this.#categorySelect.value = current;
    } else if (ordered[0] !== undefined) {
      this.#categorySelect.value = ordered[0];
    }
  }

  #setSelectionBarActive(active: boolean): void {
    this.#selectionBar.dataset['state'] = active ? 'active' : 'idle';
    this.#selectionLead.textContent = active
      ? tr(this.#locale, 'Baliser :', 'Tag:')
      : tr(this.#locale, 'Balisage :', 'Tagging:');
    for (const control of this.#selectionControls) control.disabled = !active;
  }

  // -- Interactions --------------------------------------------------------

  #wire(): void {
    this.#textarea.addEventListener('input', () => {
      this.#app.setSourceText(this.#textarea.value);
    });

    for (const event of ['select', 'keyup', 'mouseup', 'focus'] as const) {
      this.#textarea.addEventListener(event, () => {
        this.#syncSelection();
      });
    }

    this.#textarea.addEventListener('paste', (event) => {
      this.#handlePaste(event);
    });

    this.#textarea.addEventListener('scroll', () => {
      this.#backdrop.scrollTop = this.#textarea.scrollTop;
      this.#backdrop.scrollLeft = this.#textarea.scrollLeft;
    });

    this.#instructionCheckbox.addEventListener('change', () => {
      this.#app.setPreferences({ aiInstruction: this.#instructionCheckbox.checked });
    });

    this.#instructionPresetSelect.addEventListener('change', () => {
      const val = this.#instructionPresetSelect.value;
      if (!isAiInstructionPresetId(val)) return;
      if (val === 'custom') {
        const current = this.#app.snapshot().prefs;
        const seed = resolveAiInstruction({
          locale: current.locale,
          preset: current.aiInstructionPreset,
          customInstruction: current.aiInstructionCustom,
        });
        this.#app.setPreferences({
          aiInstructionPreset: 'custom',
          aiInstructionCustom: seed,
        });
        this.#instructionInput.focus();
        return;
      }
      this.#app.setPreferences({
        aiInstructionPreset: val,
        aiInstructionCustom: '',
      });
    });

    this.#instructionInput.addEventListener('input', () => {
      const raw = this.#instructionInput.value.slice(0, 600);
      const current = this.#app.snapshot().prefs;
      const baseText = aiInstructionForLocale(current.locale, current.aiInstructionPreset);
      if (raw.trim() === '' || raw.trim() === baseText.trim()) {
        this.#app.setPreferences({ aiInstructionCustom: '' });
      } else {
        this.#app.setPreferences({
          aiInstructionPreset: 'custom',
          aiInstructionCustom: raw,
        });
      }
    });

    let lastCategory = this.#categorySelect.value;
    this.#categorySelect.addEventListener('change', () => {
      if (this.#categorySelect.value !== '__new__') {
        lastCategory = this.#categorySelect.value;
        return;
      }
      this.#categorySelect.value = lastCategory;
      void this.#createCategory();
    });
  }

  async #createCategory(): Promise<void> {
    const locale = this.#app.snapshot().prefs.locale;
    const raw = await this.#askText(
      tr(locale, 'Nouvelle catégorie de balise', 'New token category'),
      tr(
        locale,
        'Le libellé est normalisé en majuscules ASCII : « Numéro de dossier » devient NUMERO_DE_DOSSIER.',
        'The label is normalized to ASCII uppercase: “Case number” becomes CASE_NUMBER.',
      ),
      { label: tr(locale, 'Libellé de la catégorie', 'Category label') },
    );
    if (raw === null) return;

    const normalized = normalizeCategory(raw);
    if (normalized === null) {
      this.#announcer.alert(
        tr(
          locale,
          'Libellé inexploitable : il doit contenir au moins une lettre et ne pas commencer par un chiffre.',
          'Invalid label: it must contain at least one letter and cannot start with a digit.',
        ),
      );
      return;
    }
    if (![...this.#categorySelect.options].some((option) => option.value === normalized)) {
      this.#categorySelect.add(
        el('option', { text: normalized, attrs: { value: normalized } }),
        this.#categorySelect.options.length - 1,
      );
    }
    this.#categorySelect.value = normalized;
    this.#categorySelect.focus();
    this.#announcer.announce(
      tr(locale, `Catégorie ${normalized} disponible.`, `Category ${normalized} added.`),
    );
  }

  #handlePaste(event: ClipboardEvent): void {
    const data = event.clipboardData;
    if (data === null) return;

    const plain = data.getData('text/plain');
    const html = data.getData('text/html');
    if (this.#app.snapshot().prefs.pasteMode === 'plain' || html === '') return;
    if (!shouldConvertHtml(html)) return;

    const markdown = htmlToMarkdown(html);
    if (markdown === '') return;
    if (unescapeMarkdown(markdown).trim() === plain.trim()) return;

    event.preventDefault();
    this.#insertAtCursor(markdown);
    this.#announcer.announce(
      tr(
        this.#locale,
        'Collage converti en Markdown structuré.',
        'Paste converted to structured Markdown.',
      ),
    );
  }

  #insertAtCursor(text: string): void {
    const start = this.#textarea.selectionStart;
    const end = this.#textarea.selectionEnd;
    const value = this.#textarea.value;
    this.#textarea.value = value.slice(0, start) + text + value.slice(end);
    const caret = start + text.length;
    this.#textarea.setSelectionRange(caret, caret);
    this.#app.setSourceText(this.#textarea.value);
  }

  #syncSelection(): void {
    const brut = snapToWords(
      this.#textarea.value,
      this.#textarea.selectionStart,
      this.#textarea.selectionEnd,
    );
    const start = brut.start;
    const end = brut.end;
    const text = this.#textarea.value.slice(start, end).trim();
    this.#selection = { start, end, text };
    if (text === '') {
      if (this.#selectionBar.dataset['state'] === 'active') this.#hideSelectionBar();
    } else {
      this.#showSelectionBar(text);
    }
  }

  #showSelectionBar(text: string): void {
    this.#selectionExcerpt.textContent = abridge(text);
    this.#setSelectionBarActive(true);
  }

  #hideSelectionBar(): void {
    this.#selectionExcerpt.textContent = tr(
      this.#locale,
      'sélectionnez un mot ou un groupe de mots (Alt+Maj+B)',
      'select a word or phrase (Alt+Shift+B)',
    );
    this.#setSelectionBarActive(false);
  }

  #clearSelection(): void {
    const caret = this.#textarea.selectionEnd;
    this.#textarea.setSelectionRange(caret, caret);
    this.#hideSelectionBar();
    this.#textarea.focus();
  }

  focusTagger(): void {
    this.#syncSelection();
    if (this.#selection.text === '') {
      this.#announcer.alert(
        tr(
          this.#locale,
          'Sélectionnez d’abord un mot ou un groupe de mots.',
          'Select a word or phrase first.',
        ),
      );
      this.#textarea.focus();
      return;
    }
    this.#categorySelect.focus();
  }

  #tagSelection(caseInsensitive: boolean, accentInsensitive: boolean): void {
    const value = this.#selection.text;
    if (value === '') return;

    const locale = this.#app.snapshot().prefs.locale;
    const category =
      this.#categorySelect.value === '__new__'
        ? defaultFallbackCategory(locale)
        : this.#categorySelect.value;
    const entry = this.#app.addEntry({ value, category, caseInsensitive, accentInsensitive });
    if (entry === null) return;

    this.#announcer.announce(
      tr(
        locale,
        `${entry.value} balisé en [${entry.category}_${String(entry.index)}].`,
        `${entry.value} tagged as [${entry.category}_${String(entry.index)}].`,
      ),
    );
    this.#hideSelectionBar();
    this.#textarea.focus();
  }

  /** Lance l’analyse locale (déterministe + NER si actif) sur le texte source courant. */
  runLocalAnalysis(): void {
    if (this.#app.snapshot().sourceText.trim() === '') return;
    this.#analyze();
  }

  #analyze(): void {
    const snapshotBefore = this.#app.snapshot();
    const locale = snapshotBefore.prefs.locale;
    const analyse = snapshotBefore.sourceText;
    const found = this.#app.analyze();
    this.#analyzedText = analyse;
    this.#analyzedFound = found.length;
    this.#renderSuggestions(this.#app.snapshot());

    const nerReady = snapshotBefore.prefs.nerEnabled && this.#ner?.status().phase === 'ready';
    const jamaisCherche = undetectedCategoriesForLocale(locale).join(', ');
    this.#announcer.announce(
      nerReady
        ? found.length === 0
          ? tr(
              locale,
              'Analyse déterministe terminée (0 candidat) ; analyse NER locale en cours (probabiliste, relecture indispensable).',
              'Deterministic scan finished (0 candidates); local NER pass running (probabilistic, human review required).',
            )
          : tr(
              locale,
              `Analyse déterministe terminée : ${String(found.length)} candidat${found.length > 1 ? 's' : ''} à valider ; analyse NER locale en cours.`,
              `Deterministic scan finished: ${String(found.length)} candidate${found.length === 1 ? '' : 's'} to review; local NER pass running.`,
            )
        : found.length === 0
          ? tr(
              locale,
              `Analyse locale terminée : aucun candidat détecté. Elle ne cherche pas ${jamaisCherche} : ces balises restent à poser à la main.`,
              `Local scan finished: no candidates detected. It does not scan for ${jamaisCherche}: tag those manually.`,
            )
          : tr(
              locale,
              `Analyse locale terminée : ${String(found.length)} candidat${found.length > 1 ? 's' : ''} à valider. Elle ne cherche pas ${jamaisCherche}.`,
              `Local scan finished: ${String(found.length)} candidate${found.length === 1 ? '' : 's'} to review. It does not scan for ${jamaisCherche}.`,
            ),
    );

    if (snapshotBefore.prefs.nerEnabled && this.#ner !== undefined && analyse.trim() !== '') {
      void this.#runNerPass(analyse, locale);
    }

    if (found.length > 0) {
      this.#suggestionsPane.focus();
      return;
    }
    if (typeof this.#suggestionsPane.scrollIntoView === 'function') {
      this.#suggestionsPane.scrollIntoView({ block: 'nearest' });
    }
  }

  async #runNerPass(sourceText: string, locale: Locale): Promise<void> {
    const ner = this.#ner;
    if (ner === undefined) return;

    try {
      if (ner.status().phase === 'unloaded') {
        const hasCache = await ner.hasCachedModel();
        if (hasCache) {
          await ner.tryLoadFromCache();
        }
      }
      if (ner.status().phase !== 'ready') return;

      const beforeCount = this.#app.snapshot().suggestions.length;
      const nerCandidates = await ner.analyze(sourceText, locale);
      if (this.#app.snapshot().sourceText !== sourceText) return;

      const merged = this.#app.mergeExternalSuggestions(nerCandidates, sourceText);
      const added = merged.length - beforeCount;
      this.#analyzedText = sourceText;
      this.#analyzedFound = merged.length;
      this.#renderSuggestions(this.#app.snapshot());

      if (added > 0) {
        this.#announcer.announce(
          tr(
            locale,
            `NER local : ${String(added)} suggestion${added > 1 ? 's' : ''} supplémentaire${added > 1 ? 's' : ''} à valider.`,
            `Local NER: ${String(added)} additional suggestion${added === 1 ? '' : 's'} to review.`,
          ),
        );
      }
    } catch (err: unknown) {
      const detail = err instanceof Error ? err.message : String(err);
      this.#announcer.alert(
        tr(locale, `NER local indisponible : ${detail}`, `Local NER unavailable: ${detail}`),
      );
    }
  }

  #buildCoverageNotice(locale: Locale, nerActive: boolean): HTMLElement {
    const undetected = undetectedCategoriesForLocale(locale);
    const checked = checkedDetectorKindsForLocale(locale).map((k) => detectorKindLabel(k, locale));
    const unchecked = uncheckedDetectorKindsForLocale(locale).map((k) =>
      detectorKindLabel(k, locale),
    );

    if (nerActive) {
      return el(
        'details',
        { class: 'coverage' },
        el('summary', {
          class: 'coverage__summary',
          text: tr(
            locale,
            'Couverture : clés vérifiées + NER local actif (probabiliste — relecture indispensable)',
            'Coverage: deterministic scan + local NER active (probabilistic — human review required)',
          ),
        }),
        el('p', {
          class: 'muted',
          text: tr(
            locale,
            `Vérifiés par une clé de contrôle : ${checked.join(', ')}. Reconnus à leur seule forme, donc à relire : ${unchecked.join(', ')}.`,
            `Checksum-verified: ${checked.join(', ')}. Pattern-matched (review required): ${unchecked.join(', ')}. French national IDs (SIRET, SIREN, NIR) are disabled in English mode.`,
          ),
        }),
        el('p', {
          class: 'muted',
          text: tr(
            locale,
            `Le modèle NER local complète l’analyse en proposant des candidats probables pour ${undetected.join(', ')}. Comme tout modèle statistique, il peut manquer des entités ou proposer des faux positifs : aucune valeur n’est remplacée sans votre validation, et la relecture finale reste indispensable.`,
            `The local NER model supplements the scan by suggesting likely candidates for ${undetected.join(', ')}. Like any statistical model, it can miss entities or flag false positives: nothing is replaced without your approval, and final human review remains essential.`,
          ),
        }),
      );
    }

    return el(
      'details',
      { class: 'coverage' },
      el('summary', {
        class: 'coverage__summary',
        text: tr(
          locale,
          `Ce que l’analyse ne cherche pas : ${undetected.join(', ')}`,
          `What local scan does not look for: ${undetected.join(', ')}`,
        ),
      }),
      el('p', {
        class: 'muted',
        text: tr(
          locale,
          `Vérifiés par une clé de contrôle : ${checked.join(', ')}. Reconnus à leur seule forme, donc à relire : ${unchecked.join(', ')}.`,
          `Checksum-verified: ${checked.join(', ')}. Pattern-matched (review required): ${unchecked.join(', ')}. French national IDs (SIRET, SIREN, NIR) are disabled in English mode.`,
        ),
      }),
      el('p', {
        class: 'muted',
        text: tr(
          locale,
          `L’analyse ne cherche ni ${undetected.join(', ni ')} : ces valeurs n’ont aucune clé vérifiable, et les deviner produirait surtout de fausses alertes. Elles se balisent à la main, en les sélectionnant dans le texte. « Aucun candidat détecté » ne veut donc pas dire « rien à anonymiser ».`,
          `Local scan never looks for ${undetected.join(', ')}: these have no verifiable checksum, and guessing them creates false alarms. Tag them manually by selecting text. “No candidates detected” does not mean “nothing left to anonymize”.`,
        ),
      }),
    );
  }

  async #copy(): Promise<void> {
    const locale = this.#app.snapshot().prefs.locale;
    if (this.#app.copyWouldSkipReference()) {
      const continuer = await this.#confirm(
        tr(locale, 'Référentiel verrouillé', 'Reference locked'),
        tr(
          locale,
          'Les règles de votre organisation ne sont pas appliquées : le référentiel est verrouillé sur cet onglet. Le texte copié ne contiendra que vos propres balises. Déverrouillez-le dans le registre, ou copiez sans lui.',
          'Your organization reference rules are not applied because the reference is locked in this tab. Copied text will only include your own tags. Unlock it in the registry, or copy without it.',
        ),
        true,
      );
      if (!continuer) return;
    }

    const outcome = await copyToClipboard(this.#app.snapshot().payload, locale);
    if (outcome.ok) {
      this.#announcer.announce(
        tr(
          locale,
          `Texte anonymisé copié : ${String(outcome.characters)} caractères.`,
          `Anonymized text copied: ${String(outcome.characters)} characters.`,
        ),
      );
    } else {
      this.#announcer.alert(outcome.reason);
    }
  }

  // -- Mise a jour ---------------------------------------------------------

  update(snapshot: AppSnapshot): void {
    const locale = snapshot.prefs.locale;
    this.#applyLocale(locale, snapshot);

    if (this.#textarea.value !== snapshot.sourceText) {
      this.#textarea.value = snapshot.sourceText;
    }
    this.#counters.textContent = sourceCounters(snapshot.anonymized, snapshot.sourceText, locale);

    const empty = snapshot.sourceText === '';
    for (const control of this.#needsText) control.disabled = empty;

    const { previewOn, previewMode, aiInstruction, pasteMode } = snapshot.prefs;
    this.#body.dataset['preview'] = previewOn ? 'on' : 'off';
    this.#previewPane.hidden = !previewOn;
    this.#previewToggle.setAttribute('aria-pressed', String(previewOn));
    this.#modeAnnotated.setAttribute('aria-pressed', String(previewMode === 'annotated'));
    this.#modeRaw.setAttribute('aria-pressed', String(previewMode === 'raw'));
    this.#instructionCheckbox.checked = aiInstruction;
    this.#syncInstructionEditor(snapshot);
    this.#pasteToggle.textContent =
      locale === 'en'
        ? `Paste: ${pasteMode === 'markdown' ? 'Markdown' : 'Plain'}`
        : `Collage : ${pasteMode === 'markdown' ? 'Markdown' : 'Brut'}`;
    this.#syncNerButton(snapshot.prefs.nerEnabled, locale);
    this.#syncOptionsButton(snapshot);

    this.#syncCategories(snapshot);
    this.#renderBackdrop(snapshot);
    if (previewOn) this.#renderPreview(snapshot);
    this.#renderSuggestions(snapshot);
  }

  #populateInstructionPresets(locale: Locale): void {
    const current = this.#instructionPresetSelect.value;
    const options = AI_INSTRUCTION_PRESETS.map((preset) =>
      el('option', {
        text: locale === 'en' ? preset.labelEn : preset.labelFr,
        attrs: { value: preset.id },
      }),
    );
    options.push(
      el('option', {
        text: tr(locale, 'Personnalisée…', 'Custom…'),
        attrs: { value: 'custom' },
      }),
    );
    replaceChildren(this.#instructionPresetSelect, ...options);
    if (current !== '') this.#instructionPresetSelect.value = current;
  }

  #syncInstructionEditor(snapshot: AppSnapshot): void {
    const { aiInstruction, aiInstructionPreset, aiInstructionCustom, locale } = snapshot.prefs;
    this.#instructionEditor.hidden = !aiInstruction;
    const resolved = resolveAiInstruction({
      locale,
      preset: aiInstructionPreset,
      customInstruction: aiInstructionCustom,
    });
    this.#instructionLabel.title = resolved;
    const hasCustom = aiInstructionCustom.trim() !== '';
    this.#instructionPresetSelect.value = hasCustom ? 'custom' : aiInstructionPreset;
    this.#instructionResetButton.hidden = !hasCustom && aiInstructionPreset === 'standard';
    if (document.activeElement !== this.#instructionInput && this.#instructionInput.value !== resolved) {
      this.#instructionInput.value = resolved;
    }
  }

  #syncOptionsButton(snapshot: AppSnapshot): void {
    const { nerEnabled, aiInstruction, previewMode, pasteMode } = snapshot.prefs;
    let activeCount = 0;
    if (nerEnabled) activeCount += 1;
    if (aiInstruction) activeCount += 1;
    if (previewMode === 'raw') activeCount += 1;
    if (pasteMode === 'plain') activeCount += 1;

    if (activeCount === 0) {
      this.#optionsToggle.textContent = 'Options';
      return;
    }
    if (nerEnabled && activeCount === 1) {
      this.#optionsToggle.textContent = 'Options · NER';
      return;
    }
    this.#optionsToggle.textContent = `Options (${String(activeCount)})`;
  }

  #syncNerButton(enabled: boolean, locale: Locale): void {
    if (this.#nerButton === null) return;
    const status = this.#ner?.status();
    this.#nerButton.setAttribute('aria-pressed', String(enabled));
    if (!enabled) {
      this.#nerButton.textContent = tr(locale, 'NER : inactif', 'NER: off');
      return;
    }
    if (status?.phase === 'loading') {
      this.#nerButton.textContent = tr(locale, 'NER : chargement…', 'NER: loading…');
      return;
    }
    if (status?.phase === 'ready') {
      const backend = status.backend === 'webgpu' ? 'WebGPU' : 'WASM';
      this.#nerButton.textContent = `NER : ${backend}`;
      return;
    }
    if (status?.phase === 'error') {
      this.#nerButton.textContent = tr(locale, 'NER : erreur', 'NER: error');
      return;
    }
    this.#nerButton.textContent = tr(locale, 'NER : dossier requis', 'NER: link folder');
  }

  #syncCategories(snapshot: AppSnapshot): void {
    const wanted = new Set<string>(defaultCategoriesForLocale(snapshot.prefs.locale));
    for (const entry of snapshot.entries) wanted.add(entry.category);

    const present = new Set(
      [...this.#categorySelect.options]
        .map((option) => option.value)
        .filter((value) => value !== '__new__'),
    );
    const missing = [...wanted].filter((category) => !present.has(category));
    if (missing.length === 0) return;

    const current = this.#categorySelect.value;
    for (const category of missing.sort((a, b) => a.localeCompare(b))) {
      this.#categorySelect.add(
        el('option', { text: category, attrs: { value: category } }),
        this.#categorySelect.options.length - 1,
      );
    }
    if (current !== '') this.#categorySelect.value = current;
  }

  #renderBackdrop(snapshot: AppSnapshot): void {
    const source = snapshot.sourceText;
    const marks: BackdropMark[] = snapshot.anonymized.spans.map((span) => ({
      start: span.start,
      end: span.end,
      kind: 'tagged' as const,
    }));
    for (const suggestion of snapshot.suggestions) {
      const overlaps = marks.some(
        (mark) => suggestion.start < mark.end && suggestion.end > mark.start,
      );
      if (!overlaps) marks.push({ start: suggestion.start, end: suggestion.end, kind: 'candidate' });
    }
    marks.sort((a, b) => a.start - b.start);

    const fragment = document.createDocumentFragment();
    let cursor = 0;
    for (const mark of marks) {
      if (mark.start > cursor) {
        fragment.appendChild(document.createTextNode(source.slice(cursor, mark.start)));
      }
      fragment.appendChild(
        el('mark', {
          class: mark.kind === 'tagged' ? 'mark mark--tagged' : 'mark mark--candidate',
          text: source.slice(mark.start, mark.end),
        }),
      );
      cursor = mark.end;
    }
    fragment.appendChild(document.createTextNode(`${source.slice(cursor)}
`));

    replaceChildren(this.#backdrop, fragment);
    this.#backdrop.scrollTop = this.#textarea.scrollTop;
    this.#backdrop.scrollLeft = this.#textarea.scrollLeft;
  }

  #renderPreview(snapshot: AppSnapshot): void {
    const locale = snapshot.prefs.locale;
    const raw = snapshot.prefs.previewMode === 'raw';
    const withInstruction = snapshot.prefs.aiInstruction;
    this.#previewBody.className = `preview__content${raw ? ' preview__content--raw' : ''}`;
    this.#previewBody.setAttribute(
      'aria-label',
      raw
        ? tr(locale, 'Aperçu brut, tel que copié', 'Raw preview, exactly as copied')
        : tr(locale, 'Aperçu annoté du texte anonymisé', 'Annotated preview of anonymized text'),
    );

    if (!raw && withInstruction) {
      this.#previewInstruction.hidden = false;
      replaceChildren(
        this.#previewInstruction,
        el('span', {
          class: 'preview__instruction-label',
          text: tr(locale, 'Consigne IA préfixée', 'Prefixed AI instruction'),
        }),
        resolveAiInstruction({
          locale,
          preset: snapshot.prefs.aiInstructionPreset,
          customInstruction: snapshot.prefs.aiInstructionCustom,
        }),
      );
    } else {
      this.#previewInstruction.hidden = true;
    }

    const emptyHint = el('span', {
      class: 'preview__empty',
      text: tr(
        locale,
        'Collez ou saisissez un texte à gauche.',
        'Paste or type text on the left.',
      ),
    });

    if (snapshot.sourceText === '') {
      if (raw) {
        this.#previewGuide.hidden = true;
        this.#previewBody.hidden = false;
        if (withInstruction) {
          replaceChildren(this.#previewBody, renderRaw(snapshot.payload), '\n\n', emptyHint);
          return;
        }
        replaceChildren(this.#previewBody, emptyHint);
        return;
      }

      this.#previewBody.hidden = true;
      this.#previewGuide.hidden = false;
      const guideHref = locale === 'en' ? './how-it-works.html' : './tutoriel.html';
      replaceChildren(
        this.#previewGuide,
        el('p', {
          class: 'preview__guide-title',
          text: tr(locale, 'Prise en main rapide (3 étapes)', 'Quick start (3 steps)'),
        }),
        el(
          'ol',
          { class: 'preview__steps' },
          el(
            'li',
            {},
            el('strong', { text: tr(locale, 'Collez votre texte', 'Paste your text') }),
            tr(
              locale,
              ' à gauche (ou déposez un PDF dans Document / OCR).',
              ' on the left (or drop a PDF in Document / OCR).',
            ),
          ),
          el(
            'li',
            {},
            tr(locale, 'Cliquez sur ', 'Click '),
            el('strong', { text: tr(locale, 'Analyser (local)', 'Scan (local)') }),
            tr(
              locale,
              ' ou sélectionnez un nom à la souris pour le baliser.',
              ' or highlight a name with your mouse to tag it.',
            ),
          ),
          el(
            'li',
            {},
            tr(locale, 'Cliquez sur ', 'Click '),
            el('strong', { text: tr(locale, 'Copier pour IA', 'Copy for AI') }),
            tr(
              locale,
              ', puis collez la réponse du modèle en Zone 2 pour retrouver vos valeurs.',
              ', then paste the model’s reply into Zone 2 to restore your values.',
            ),
          ),
        ),
        el(
          'p',
          { class: 'preview__guide-foot' },
          tr(locale, 'Première visite ? Consultez ', 'First visit? Read '),
          el('a', {
            class: 'preview__guide-link',
            text: tr(locale, 'Comment ça marche', 'How it works'),
            attrs: { href: guideHref },
          }),
          tr(locale, ' (ou essayez un exemple).', ' (or try a sample).'),
        ),
      );
      return;
    }

    this.#previewGuide.hidden = true;
    this.#previewBody.hidden = false;
    replaceChildren(
      this.#previewBody,
      raw
        ? renderRaw(snapshot.payload)
        : renderAnnotatedSource(snapshot.sourceText, snapshot.anonymized, snapshot.entries, locale),
    );
  }

  #renderSuggestions(snapshot: AppSnapshot): void {
    const locale = snapshot.prefs.locale;
    const nerActive = snapshot.prefs.nerEnabled && this.#ner?.status().phase === 'ready';
    const suggestions = snapshot.suggestions;
    if (this.#analyzedText !== snapshot.sourceText) {
      this.#analyzedText = null;
      this.#analyzedFound = null;
    }
    const inventairePertinent = this.#analyzedText !== null;

    if (suggestions.length === 0) {
      this.#suggestionsPane.hidden = !inventairePertinent;
      replaceChildren(
        this.#suggestionsPane,
        ...(inventairePertinent
          ? [
              el('h3', {
                class: 'panel__title',
                text:
                  this.#analyzedFound === 0
                    ? tr(locale, 'Aucun candidat détecté', 'No candidates detected')
                    : tr(locale, 'Tous les candidats ont été traités', 'All candidates reviewed'),
              }),
              this.#buildCoverageNotice(locale, nerActive),
            ]
          : []),
      );
      if (this.#pendingSuggestionFocus !== null) {
        this.#pendingSuggestionFocus = null;
        this.#textarea.focus();
      }
      return;
    }
    this.#suggestionsPane.hidden = false;

    const previous = this.#suggestionsPane.querySelector('.suggestions__list');
    const keptScroll = previous === null ? 0 : previous.scrollTop;

    const list = el('ul', { class: 'suggestions__list' });
    let rank = 0;
    for (const suggestion of suggestions) {
      const position = rank;
      rank += 1;
      const kindLabel =
        suggestion.kind === 'NER'
          ? suggestion.category
          : detectorKindLabel(suggestion.kind, locale);
      const confidenceLabel =
        suggestion.kind === 'NER'
          ? `NER · ${String(Math.round(suggestion.score * 100))} %`
          : suggestion.confidence === 'high'
            ? tr(locale, 'clé vérifiée', 'checksum verified')
            : tr(locale, 'à vérifier', 'review');
      list.append(
        el(
          'li',
          { class: 'suggestion', dataset: { rank: String(position) } },
          el('span', { class: 'suggestion__kind', text: kindLabel }),
          el('span', { class: 'suggestion__value', text: suggestion.value }),
          el('span', { class: 'counter', text: confidenceLabel }),
          button(tr(locale, 'Baliser', 'Tag'), {
            class: 'btn btn--small btn--primary',
            label: tr(
              locale,
              `Baliser ${suggestion.value} en ${suggestion.category}`,
              `Tag ${suggestion.value} as ${suggestion.category}`,
            ),
            onClick: () => {
              this.#pendingSuggestionFocus = position;
              this.#app.acceptSuggestion(suggestion);
              this.#announcer.announce(
                tr(
                  locale,
                  `${suggestion.value} ajouté au registre.`,
                  `${suggestion.value} added to registry.`,
                ),
              );
            },
          }),
          button(tr(locale, 'Ignorer', 'Ignore'), {
            class: 'btn btn--small',
            label: tr(locale, `Ignorer ${suggestion.value}`, `Ignore ${suggestion.value}`),
            onClick: () => {
              this.#pendingSuggestionFocus = position;
              this.#app.dismissSuggestion(suggestion);
            },
          }),
        ),
      );
    }

    replaceChildren(
      this.#suggestionsPane,
      el(
        'div',
        { class: 'panel__head' },
        el('h3', {
          class: 'panel__title',
          text: tr(
            locale,
            `Candidats détectés localement (${String(suggestions.length)})`,
            `Locally detected candidates (${String(suggestions.length)})`,
          ),
        }),
        button(tr(locale, 'Tout baliser', 'Tag all'), {
          class: 'btn btn--small',
          onClick: () => {
            this.#pendingSuggestionFocus = 0;
            const count = this.#app.acceptAllSuggestions();
            this.#announcer.announce(
              tr(
                locale,
                `${String(count)} candidats ajoutés au registre.`,
                `${String(count)} candidate${count === 1 ? '' : 's'} added to registry.`,
              ),
            );
          },
        }),
        button(tr(locale, 'Tout ignorer', 'Ignore all'), {
          class: 'btn btn--small',
          onClick: () => {
            this.#pendingSuggestionFocus = 0;
            this.#app.dismissAllSuggestions();
          },
        }),
      ),
      el(
        'p',
        { class: 'muted' },
        tr(
          locale,
          'Aucun remplacement n’a eu lieu : validez chaque candidat pour le baliser.',
          'Nothing has been replaced yet: approve each candidate to tag it.',
        ),
      ),
      list,
      this.#buildCoverageNotice(locale, nerActive),
    );

    list.scrollTop = keptScroll;
    this.#restoreSuggestionFocus(list, suggestions.length);
  }

  /**
   * Rend le focus a la ligne qui a pris la place de celle qu'on vient de
   * traiter -- la suivante, ou la derniere si on etait en bas de liste.
   */
  #restoreSuggestionFocus(list: HTMLElement, remaining: number): void {
    const wanted = this.#pendingSuggestionFocus;
    if (wanted === null) return;
    this.#pendingSuggestionFocus = null;

    const rank = Math.min(wanted, remaining - 1);
    const row = list.querySelector<HTMLElement>(`[data-rank="${String(rank)}"]`);
    const target = row === null ? null : row.querySelector('button');
    if (target === null) {
      this.#suggestionsPane.focus();
      return;
    }
    target.focus();
  }
}

/** Retire les antislashs d'echappement Markdown, pour comparer deux textes. */
function unescapeMarkdown(text: string): string {
  return text.replace(/\\([\\`*_[\]<>])/g, '$1');
}
