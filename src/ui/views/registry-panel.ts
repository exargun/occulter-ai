/**
 * Registre dual (Temporaire / Favoris), coffre chiffre, import et export.
 *
 * ## Conservation du focus
 *
 * La liste est reconstruite a chaque changement. Sans precaution, basculer
 * une entree en inactif renverrait le focus sur `<body>` et obligerait un
 * utilisateur au clavier a re-tabuler depuis le debut. Chaque controle porte
 * donc `data-entry` et `data-action` ; on releve le couple avant la
 * reconstruction et on rend le focus au meme controle apres. Aucun test axe
 * ne detecte ce defaut.
 */

import type { AppController, AppSnapshot } from '../app-controller.ts';
import type { Announcer } from '../a11y.ts';
import {
  defaultCategoriesForLocale,
  defaultFallbackCategory,
  type Locale,
  type RegistryEntry,
} from '../../core/types.ts';
import type { Persistence } from '../../core/storage.ts';
import { formatToken } from '../../core/tokens.ts';
import { isExpired, parseReference } from '../../core/reference.ts';
import { isReferenceEnvelope, openReference } from '../../core/reference-envelope.ts';
import { installReference } from '../../core/reference-install.ts';
import { storageLifetime } from '../../config/legal.ts';
import { STORAGE_KEYS } from '../../core/storage.ts';
import {
  exportFavoritesClear,
  exportFavoritesEncrypted,
  importFavorites,
  openEncryptedExport,
  parseFavoritesExport,
} from '../../core/portability.ts';
import {
  applyCsvRegistryImport,
  isLikelyCsvFile,
  parseCsvRules,
  planCsvRegistryImport,
  type CsvConflictResolution,
  type CsvImportPlan,
  type CsvParseResult,
} from '../../core/csv-import.ts';
import type { VaultEnvelope } from '../../core/crypto-vault.ts';
import { button, el, replaceChildren } from '../dom.ts';
import { tr } from '../i18n.ts';
import type { ModalContent } from './modal-host.ts';

export interface RegistryPanelDeps {
  readonly app: AppController;
  readonly announcer: Announcer;
  readonly confirm: (title: string, message: string, danger?: boolean) => Promise<boolean>;
  readonly persistence: Persistence;
  readonly askPassphrase: (
    title: string,
    message: string,
    options?: { readonly confirm?: boolean },
  ) => Promise<string | null>;
  readonly askText: (
    title: string,
    message: string,
    options: { readonly label: string; readonly value?: string },
  ) => Promise<string | null>;
  readonly askModal: <T>(build: (settle: (value: T) => void) => ModalContent) => Promise<T | null>;
}

function vaultLabel(vault: AppSnapshot['vault'], locale: Locale): string {
  switch (vault) {
    case 'clear':
      return tr(locale, 'Favoris : clair', 'Favorites: plain');
    case 'unlocked':
      return tr(locale, 'Coffre : déchiffré', 'Vault: unlocked');
    case 'locked':
      return tr(locale, 'Coffre : verrouillé', 'Vault: locked');
  }
}

export class RegistryPanelView {
  readonly root: HTMLElement;
  readonly #deps: RegistryPanelDeps;

  readonly #title = el('h2', {
    class: 'panel__title',
    text: 'Registre',
    attrs: { id: 'registry-title' },
  });
  readonly #addButton: HTMLButtonElement;
  readonly #search = el('input', {
    class: 'input',
    attrs: { type: 'search', placeholder: 'Filtrer le registre', 'aria-label': 'Filtrer le registre' },
  });
  readonly #vaultBadge = el('span', { class: 'vault-state' });
  readonly #vaultActions = el('div', { class: 'masthead__tools' });
  readonly #listHost = el('div', {});
  readonly #fileInput = el('input', {
    class: 'sr-only',
    attrs: {
      type: 'file',
      accept: 'application/json,.json,text/csv,.csv,text/tab-separated-values,.tsv',
      'aria-label': 'Importer des favoris',
    },
  });
  readonly #referenceInput = el('input', {
    class: 'sr-only',
    attrs: {
      type: 'file',
      accept: 'application/json,.json',
      'aria-label': 'Importer un référentiel',
    },
  });

  #locale: Locale = 'fr';
  #filter = '';
  readonly #expanded = new Set<string>();
  readonly #openGroups = new Set<string>(['temporary']);
  #pendingRemoval: { readonly scope: RegistryEntry['scope']; readonly position: number } | null =
    null;

  constructor(deps: RegistryPanelDeps) {
    this.#deps = deps;
    this.#addButton = button('Ajouter une entrée', {
      class: 'btn btn--small',
      onClick: () => {
        void this.#addEntry();
      },
    });
    this.root = this.#build();

    this.#search.addEventListener('input', () => {
      this.#filter = this.#search.value.trim().toLocaleLowerCase();
      this.#renderList(this.#deps.app.snapshot());
    });
    this.#referenceInput.addEventListener('change', () => {
      void this.#importReference();
    });
    this.#fileInput.addEventListener('change', () => {
      void this.#importFile();
    });
  }

  #build(): HTMLElement {
    const body = el(
      'div',
      { class: 'panel__body', attrs: { id: 'registry-body' } },
      this.#search,
      this.#vaultActions,
      this.#listHost,
      this.#fileInput,
      this.#referenceInput,
    );

    return el(
      'section',
      { class: 'panel', attrs: { 'aria-labelledby': 'registry-title' } },
      el('div', { class: 'panel__head' }, this.#title, this.#addButton, this.#vaultBadge),
      body,
    );
  }

  #applyLocale(locale: Locale): void {
    if (this.#locale === locale) return;
    this.#locale = locale;
    this.#title.textContent = tr(locale, 'Registre', 'Registry');
    this.#addButton.textContent = tr(locale, 'Ajouter une entrée', 'Add entry');
    const filterLabel = tr(locale, 'Filtrer le registre', 'Filter registry');
    this.#search.setAttribute('placeholder', filterLabel);
    this.#search.setAttribute('aria-label', filterLabel);
    this.#fileInput.setAttribute(
      'aria-label',
      tr(locale, 'Importer des favoris', 'Import favorites'),
    );
    this.#referenceInput.setAttribute(
      'aria-label',
      tr(locale, 'Importer un référentiel', 'Import organization reference'),
    );
  }

  // -- Mise a jour ---------------------------------------------------------

  update(snapshot: AppSnapshot): void {
    const locale = snapshot.prefs.locale;
    this.#applyLocale(locale);
    this.#vaultBadge.textContent = vaultLabel(snapshot.vault, locale);
    this.#vaultBadge.dataset['state'] = snapshot.vault;
    this.#search.hidden = snapshot.entries.length === 0 && this.#filter === '';
    this.#renderVaultActions(snapshot);
    this.#renderList(snapshot);
  }

  #renderVaultActions(snapshot: AppSnapshot): void {
    const locale = snapshot.prefs.locale;
    const actions: HTMLElement[] = [];
    const hasFavorites = snapshot.entries.some((entry) => entry.scope === 'favorite');
    const vaultHasContent = hasFavorites || snapshot.vault === 'locked';

    if (snapshot.vault === 'clear' && hasFavorites) {
      actions.push(
        button(tr(locale, 'Chiffrer les favoris', 'Encrypt favorites'), {
          dataset: { vault: 'encrypt' },
          class: 'btn btn--small',
          onClick: this.#vaultAction('encrypt', () => this.#enableEncryption()),
        }),
      );
    }
    if (snapshot.vault === 'locked') {
      actions.push(
        button(tr(locale, 'Déverrouiller', 'Unlock'), {
          dataset: { vault: 'unlock' },
          class: 'btn btn--small btn--primary',
          onClick: this.#vaultAction('unlock', () => this.#unlock()),
        }),
        button(tr(locale, 'Réinitialiser le coffre', 'Reset vault'), {
          dataset: { vault: 'reset' },
          class: 'btn btn--small btn--danger',
          onClick: this.#vaultAction('reset', () => this.#resetVault()),
        }),
      );
    }
    if (snapshot.vault === 'unlocked') {
      actions.push(
        button(tr(locale, 'Verrouiller', 'Lock'), {
          dataset: { vault: 'lock' },
          class: 'btn btn--small',
          onClick: this.#vaultAction('lock', () => {
            this.#deps.app.lockVault();
            this.#deps.announcer.announce(tr(locale, 'Coffre verrouillé.', 'Vault locked.'));
          }),
        }),
        button(tr(locale, 'Repasser en clair', 'Switch to plaintext'), {
          dataset: { vault: 'clear' },
          class: 'btn btn--small',
          onClick: this.#vaultAction('clear', () => this.#disableEncryption()),
        }),
      );
    }

    if (vaultHasContent) {
      actions.push(
        button(tr(locale, 'Exporter', 'Export'), {
          dataset: { vault: 'export' },
          class: 'btn btn--small',
          onClick: this.#vaultAction('export', () => this.#exportFavorites()),
        }),
      );
    }
    actions.push(
      button(tr(locale, 'Importer', 'Import'), {
        dataset: { vault: 'import' },
        class: 'btn btn--small',
        attrs: {
          title: tr(
            locale,
            'Importer des favoris (fichier JSON ou CSV)',
            'Import favorites (JSON or CSV file)',
          ),
        },
        onClick: () => {
          this.#fileInput.click();
        },
      }),
      button(
        snapshot.reference === 'absent'
          ? tr(locale, 'Référentiel…', 'Reference…')
          : tr(locale, 'Remplacer le référentiel…', 'Replace reference…'),
        {
          dataset: { vault: 'reference' },
          class: 'btn btn--small',
          label: tr(
            locale,
            'Importer un référentiel de votre organisation',
            'Import an organization reference file',
          ),
          onClick: () => {
            this.#referenceInput.click();
          },
        },
      ),
    );
    if (snapshot.reference === 'locked') {
      actions.push(
        button(tr(locale, 'Déverrouiller le référentiel', 'Unlock reference'), {
          dataset: { vault: 'reference-unlock' },
          class: 'btn btn--small btn--primary',
          onClick: () => {
            void this.#unlockReference();
          },
        }),
      );
    }
    if (snapshot.reference !== 'absent') {
      actions.push(
        button(tr(locale, 'Oublier le référentiel', 'Forget reference'), {
          dataset: { vault: 'reference-forget' },
          class: 'btn btn--small btn--danger',
          onClick: () => {
            void this.#forgetReference();
          },
        }),
      );
    }
    if (vaultHasContent) {
      actions.push(
        button(tr(locale, 'Effacer les favoris', 'Erase favorites'), {
          dataset: { vault: 'erase' },
          class: 'btn btn--small btn--danger',
          onClick: this.#vaultAction('erase', () => this.#deleteFavorites()),
        }),
      );
    }

    replaceChildren(this.#vaultActions, ...actions);
  }

  #focusVaultButton(name: string): void {
    const same = this.#vaultActions.querySelector<HTMLElement>(`[data-vault="${name}"]`);
    const target = same ?? this.#vaultActions.querySelector<HTMLElement>('[data-vault]');
    target?.focus();
  }

  #vaultAction(name: string, run: () => void | Promise<void>): () => void {
    return () => {
      void (async () => {
        try {
          await run();
        } finally {
          this.#focusVaultButton(name);
        }
      })();
    };
  }

  #visibleIn(
    scope: RegistryEntry['scope'],
    snapshot: AppSnapshot = this.#deps.app.snapshot(),
  ): readonly RegistryEntry[] {
    const matches = (entry: RegistryEntry): boolean =>
      this.#filter === '' ||
      entry.value.toLocaleLowerCase().includes(this.#filter) ||
      entry.category.toLocaleLowerCase().includes(this.#filter);
    return snapshot.entries.filter((entry) => entry.scope === scope && matches(entry));
  }

  #renderList(snapshot: AppSnapshot): void {
    const locale = snapshot.prefs.locale;
    const focused = this.#captureFocus();

    const temporary = this.#visibleIn('temporary', snapshot);
    const favorites = this.#visibleIn('favorite', snapshot);
    const reference = this.#visibleIn('reference', snapshot);

    replaceChildren(
      this.#listHost,
      ...(reference.length === 0
        ? []
        : [
            this.#renderGroup(
              'reference',
              tr(locale, 'Référentiel', 'Reference'),
              tr(
                locale,
                'Règles de votre organisation. Non modifiables ici.',
                'Organization rules. Read-only here.',
              ),
              reference,
              snapshot,
            ),
          ]),
      this.#renderGroup(
        'temporary',
        tr(locale, 'Temporaires', 'Temporary'),
        storageLifetime(STORAGE_KEYS.session, locale),
        temporary,
        snapshot,
      ),
      this.#renderGroup(
        'favorite',
        tr(locale, 'Favoris', 'Favorites'),
        snapshot.vault === 'locked'
          ? tr(
              locale,
              'Coffre verrouillé : déverrouillez pour les afficher.',
              'Vault locked: unlock to display saved favorites.',
            )
          : storageLifetime(STORAGE_KEYS.favorites, locale),
        favorites,
        snapshot,
      ),
    );

    const removal = this.#pendingRemoval;
    this.#pendingRemoval = null;
    if (removal === null) this.#restoreFocus(focused);
    else this.#focusAfterRemoval(removal);
  }

  #focusAfterRemoval(removal: {
    readonly scope: RegistryEntry['scope'];
    readonly position: number;
  }): void {
    const group = this.#listHost.querySelector<HTMLDetailsElement>(
      `[data-group="${CSS.escape(removal.scope)}"]`,
    );
    if (group === null) return;

    const title = group.querySelector<HTMLElement>('.registry-group__title');
    if (!group.open) {
      title?.focus();
      return;
    }

    const heads = group.querySelectorAll<HTMLElement>('.entry__head');
    const target = heads[Math.min(removal.position, heads.length - 1)];
    (target ?? title)?.focus();
  }

  #renderGroup(
    key: string,
    title: string,
    hint: string,
    entries: readonly RegistryEntry[],
    snapshot: AppSnapshot,
  ): HTMLElement {
    const locale = snapshot.prefs.locale;
    const list = el('ul', { class: 'registry-list' });
    for (const entry of entries) list.append(this.#renderEntry(entry, snapshot));

    const shortTag =
      key === 'temporary'
        ? tr(locale, 'cet onglet', 'this tab')
        : key === 'favorite'
          ? tr(locale, 'conservés', 'saved')
          : tr(locale, 'organisation', 'org rules');

    const head: (Node | string)[] = [
      el('span', { class: 'registry-group__name', text: title }),
      el('span', { class: 'registry-group__tag', text: shortTag }),
      el('span', { class: 'counter', text: String(entries.length) }),
    ];

    const group = el('details', { class: 'registry-group', dataset: { group: key } });
    group.open = this.#openGroups.has(key);
    group.addEventListener('toggle', () => {
      if (group.open) this.#openGroups.add(key);
      else this.#openGroups.delete(key);
    });

    const body: (Node | string)[] = [el('p', { class: 'muted', text: hint })];

    if (key === 'temporary' && entries.length > 0) {
      const bulk = button(
        tr(
          locale,
          `Tout mettre en favori (${String(entries.length)})`,
          `Save all as favorites (${String(entries.length)})`,
        ),
        {
          class: 'btn btn--small',
          onClick: () => {
            void this.#promoteAll(entries);
          },
        },
      );
      bulk.disabled = !this.#deps.app.canWriteFavorites();
      if (bulk.disabled) {
        bulk.title = tr(
          locale,
          'Coffre verrouillé : déverrouillez-le pour enregistrer des favoris.',
          'Vault locked: unlock it to save favorites.',
        );
      }
      body.push(bulk);
    }

    body.push(
      entries.length === 0
        ? el('p', { class: 'muted', text: tr(locale, 'Aucune entrée.', 'No entries.') })
        : list,
    );

    group.append(el('summary', { class: 'registry-group__title' }, ...head), ...body);
    return group;
  }

  async #promoteAll(entries: readonly RegistryEntry[]): Promise<void> {
    const locale = this.#deps.app.snapshot().prefs.locale;
    if (!this.#deps.app.canWriteFavorites()) {
      this.#deps.announcer.alert(
        tr(
          locale,
          'Coffre verrouillé : déverrouillez-le avant d’enregistrer des favoris.',
          'Vault locked: unlock it before saving favorites.',
        ),
      );
      return;
    }
    const ok = await this.#deps.confirm(
      tr(locale, 'Tout mettre en favori ?', 'Save all as favorites?'),
      tr(
        locale,
        `${String(entries.length)} entrée(s) temporaire(s) seront conservées entre les sessions. Les jetons ne changent pas.`,
        `${String(entries.length)} temporary entry(ies) will be kept across sessions. Tokens do not change.`,
      ),
    );
    if (!ok) return;

    let moved = 0;
    for (const entry of entries) {
      if (this.#deps.app.setEntryScope(entry.id, 'favorite')) moved += 1;
    }
    await this.#deps.app.flush();
    this.#deps.announcer.announce(
      tr(
        locale,
        `${String(moved)} entrée(s) ajoutée(s) aux favoris.`,
        `${String(moved)} entry(ies) saved to favorites.`,
      ),
    );
  }

  #renderEntry(entry: RegistryEntry, snapshot: AppSnapshot): HTMLElement {
    const locale = snapshot.prefs.locale;
    const app = this.#deps.app;
    const token = formatToken(entry.category, entry.index);
    const occurrences = snapshot.anonymized.countsByEntryId.get(entry.id) ?? 0;

    const control = (
      label: string,
      action: string,
      onClick: () => void,
      extra: { danger?: boolean; pressed?: boolean } = {},
    ): HTMLButtonElement =>
      button(label, {
        class: `btn btn--small${extra.danger === true ? ' btn--danger' : ''}`,
        label: `${label}: ${entry.value}`,
        dataset: { entry: entry.id, action },
        ...(extra.pressed === undefined ? {} : { pressed: extra.pressed }),
        onClick,
      });

    const caseBox = el('input', {
      attrs: { type: 'checkbox', checked: entry.caseInsensitive },
      dataset: { entry: entry.id, action: 'case' },
    });
    caseBox.addEventListener('change', () => {
      app.updateEntry(entry.id, { caseInsensitive: caseBox.checked });
    });

    const accentBox = el('input', {
      attrs: { type: 'checkbox', checked: entry.accentInsensitive },
      dataset: { entry: entry.id, action: 'accent' },
    });
    accentBox.addEventListener('change', () => {
      app.updateEntry(entry.id, { accentInsensitive: accentBox.checked });
    });

    const categorySelect = el('select', {
      class: 'select',
      dataset: { entry: entry.id, action: 'category' },
      attrs: { 'aria-label': tr(locale, `Catégorie de ${entry.value}`, `Category for ${entry.value}`) },
    });
    for (const category of this.#categories(snapshot)) {
      const option = el('option', { text: category, attrs: { value: category } });
      if (category === entry.category) option.selected = true;
      categorySelect.append(option);
    }
    const verrouille = entry.scope === 'reference';
    categorySelect.disabled = verrouille;
    caseBox.disabled = verrouille;
    accentBox.disabled = verrouille;

    categorySelect.addEventListener('change', () => {
      app.updateEntry(entry.id, { category: categorySelect.value });
      this.#deps.announcer.announce(
        tr(
          locale,
          `${entry.value} déplacé dans ${categorySelect.value}.`,
          `${entry.value} moved to ${categorySelect.value}.`,
        ),
      );
    });

    const details = el('details', {
      class: 'entry',
      dataset: { active: String(entry.active) },
    });
    details.open = this.#expanded.has(entry.id);
    details.addEventListener('toggle', () => {
      if (details.open) this.#expanded.add(entry.id);
      else this.#expanded.delete(entry.id);
    });

    details.append(
      el(
        'summary',
        { class: 'entry__head' },
        el('span', { class: 'entry__token', text: token }),
        el('span', { class: 'entry__value', text: entry.value }),
        el('span', {
          class: 'entry__count',
          text: `${String(occurrences)} occ.`,
          attrs: {
            'aria-label': tr(
              locale,
              `${String(occurrences)} occurrences dans le texte source`,
              `${String(occurrences)} occurrences in source text`,
            ),
          },
        }),
      ),
      el(
        'div',
        { class: 'field' },
        el('span', { class: 'field__label', text: tr(locale, 'Catégorie', 'Category') }),
        categorySelect,
      ),
      el(
        'div',
        { class: 'entry__options' },
        el('label', { class: 'checkbox' }, caseBox, tr(locale, 'Casse ignorée', 'Ignore case')),
        el('label', { class: 'checkbox' }, accentBox, tr(locale, 'Accents ignorés', 'Ignore accents')),
      ),
      el(
        'div',
        { class: 'entry__actions' },
        ...(entry.scope === 'reference' && snapshot.referenceLockDeactivation
          ? [
              el('span', {
                class: 'muted',
                text: tr(locale, 'Verrouillé par le référentiel.', 'Locked by organization reference.'),
              }),
            ]
          : [
              control(
                entry.active
                  ? tr(locale, 'Désactiver', 'Disable')
                  : tr(locale, 'Activer', 'Enable'),
                'toggle',
                () => {
                  app.toggleEntryActive(entry.id);
                  this.#deps.announcer.announce(
                    entry.active
                      ? tr(locale, `${token} désactivé.`, `${token} disabled.`)
                      : tr(locale, `${token} réactivé.`, `${token} enabled.`),
                  );
                },
                { pressed: !entry.active },
              ),
            ]),
        ...(entry.scope === 'reference'
          ? []
          : [
              control(
                entry.scope === 'favorite'
                  ? tr(locale, 'Rendre temporaire', 'Make temporary')
                  : tr(locale, 'Mettre en favori', 'Save as favorite'),
                'scope',
                () => {
                  const next = entry.scope === 'favorite' ? 'temporary' : 'favorite';
                  if (!app.setEntryScope(entry.id, next)) {
                    this.#deps.announcer.alert(
                      tr(
                        locale,
                        'Coffre verrouillé : déverrouillez-le avant d’enregistrer des favoris.',
                        'Vault locked: unlock it before saving favorites.',
                      ),
                    );
                    return;
                  }
                  this.#deps.announcer.announce(
                    next === 'favorite'
                      ? tr(locale, `${token} ajouté aux favoris.`, `${token} saved to favorites.`)
                      : tr(locale, `${token} redevenu temporaire.`, `${token} set back to temporary.`),
                  );
                },
              ),
              control(tr(locale, 'Renommer', 'Rename'), 'rename', () => {
                void this.#renameEntry(entry);
              }),
              control(
                tr(locale, 'Supprimer', 'Delete'),
                'remove',
                () => {
                  void this.#removeEntry(entry, token);
                },
                { danger: true },
              ),
            ]),
      ),
    );
    return el('li', {}, details);
  }

  #categories(snapshot: AppSnapshot): string[] {
    const known = new Set<string>(defaultCategoriesForLocale(snapshot.prefs.locale));
    for (const entry of snapshot.entries) known.add(entry.category);
    return [...known].sort((a, b) => a.localeCompare(b));
  }

  // -- Focus ---------------------------------------------------------------

  #captureFocus(): { entry: string; action: string } | null {
    const active = document.activeElement;
    if (!(active instanceof HTMLElement)) return null;
    const entry = active.dataset['entry'];
    const action = active.dataset['action'];
    if (entry === undefined || action === undefined) return null;
    return { entry, action };
  }

  #restoreFocus(target: { entry: string; action: string } | null): void {
    if (target === null) return;
    const selector = `[data-entry="${CSS.escape(target.entry)}"][data-action="${CSS.escape(target.action)}"]`;
    const node = this.#listHost.querySelector<HTMLElement>(selector);
    node?.focus();
  }

  // -- Actions -------------------------------------------------------------

  async #addEntry(): Promise<void> {
    const locale = this.#deps.app.snapshot().prefs.locale;
    const value = await this.#deps.askText(
      tr(locale, 'Ajouter une entrée au registre', 'Add registry entry'),
      tr(
        locale,
        'La valeur sera masquée partout où elle apparaît, aujourd’hui comme dans les textes suivants.',
        'The value will be masked wherever it appears, both now and in subsequent texts.',
      ),
      { label: tr(locale, 'Valeur à masquer', 'Value to mask') },
    );
    if (value === null || value.trim() === '') return;

    const created = this.#deps.app.addEntry({
      value,
      category: defaultFallbackCategory(locale),
    });
    if (created === null) {
      this.#deps.announcer.alert(
        tr(locale, 'Entrée non créée : valeur vide.', 'Entry not created: empty value.'),
      );
      return;
    }
    this.#expanded.add(created.id);
    this.#renderList(this.#deps.app.snapshot());
    this.#deps.announcer.announce(
      tr(
        locale,
        `${created.value} ajouté au registre en ${formatToken(created.category, created.index)}. Choisissez sa catégorie.`,
        `${created.value} added as ${formatToken(created.category, created.index)}. Choose its category.`,
      ),
    );
  }

  async #renameEntry(entry: RegistryEntry): Promise<void> {
    const locale = this.#deps.app.snapshot().prefs.locale;
    const next = await this.#deps.askText(
      tr(locale, 'Modifier la valeur', 'Edit value'),
      tr(
        locale,
        `Cette balise reste ${formatToken(entry.category, entry.index)} : seule la valeur masquée change.`,
        `This token stays ${formatToken(entry.category, entry.index)}: only the masked value changes.`,
      ),
      { label: tr(locale, 'Valeur à masquer', 'Value to mask'), value: entry.value },
    );
    if (next === null || next.trim() === '') return;
    this.#deps.app.updateEntry(entry.id, { value: next });
    this.#deps.announcer.announce(
      tr(
        locale,
        `Valeur mise à jour pour ${formatToken(entry.category, entry.index)}.`,
        `Value updated for ${formatToken(entry.category, entry.index)}.`,
      ),
    );
  }

  async #removeEntry(entry: RegistryEntry, token: string): Promise<void> {
    const locale = this.#deps.app.snapshot().prefs.locale;
    const ok = await this.#deps.confirm(
      tr(locale, 'Supprimer cette balise ?', 'Delete this token?'),
      tr(
        locale,
        `${token} correspond à « ${entry.value} ». Le jeton ne sera jamais réattribué à une autre valeur.`,
        `${token} maps to “${entry.value}”. The token will never be reassigned to another value.`,
      ),
      true,
    );
    if (!ok) return;

    const siblings = this.#visibleIn(entry.scope);
    const position = siblings.findIndex((candidate) => candidate.id === entry.id);
    this.#pendingRemoval = position < 0 ? null : { scope: entry.scope, position };

    this.#deps.app.removeEntry(entry.id);
    this.#expanded.delete(entry.id);
    this.#deps.announcer.announce(
      tr(locale, `${token} supprimé du registre.`, `${token} deleted from registry.`),
    );
  }

  async #enableEncryption(): Promise<void> {
    const locale = this.#deps.app.snapshot().prefs.locale;
    const passphrase = await this.#deps.askPassphrase(
      tr(locale, 'Chiffrer les favoris', 'Encrypt favorites'),
      tr(
        locale,
        'La phrase de passe ne quitte jamais cet appareil et n’est stockée nulle part. Si vous la perdez, les favoris chiffrés sont irrécupérables.',
        'The passphrase never leaves this device and is stored nowhere. If lost, encrypted favorites cannot be recovered.',
      ),
      { confirm: true },
    );
    if (passphrase === null) return;

    const outcome = await this.#deps.app.enableEncryption(passphrase);
    await this.#deps.app.flush();
    if (outcome.ok) this.#deps.announcer.announce(outcome.message);
    else this.#deps.announcer.alert(outcome.message);
  }

  async #unlock(): Promise<void> {
    const locale = this.#deps.app.snapshot().prefs.locale;
    const passphrase = await this.#deps.askPassphrase(
      tr(locale, 'Déverrouiller le coffre', 'Unlock vault'),
      tr(locale, 'Saisissez la phrase de passe des favoris.', 'Enter your favorites passphrase.'),
    );
    if (passphrase === null) return;

    const outcome = await this.#deps.app.unlockVault(passphrase);
    if (outcome.ok) this.#deps.announcer.announce(outcome.message);
    else this.#deps.announcer.alert(outcome.message);
  }

  async #disableEncryption(): Promise<void> {
    const locale = this.#deps.app.snapshot().prefs.locale;
    const ok = await this.#deps.confirm(
      tr(locale, 'Repasser les favoris en clair ?', 'Switch favorites back to plaintext?'),
      tr(
        locale,
        'Les favoris seront réécrits lisibles dans le stockage local de ce navigateur.',
        'Favorites will be rewritten in plaintext in this browser’s local storage.',
      ),
      true,
    );
    if (!ok) return;
    this.#deps.app.disableEncryption();
    this.#deps.announcer.announce(
      tr(locale, 'Favoris repassés en clair.', 'Favorites switched to plaintext.'),
    );
  }

  async #resetVault(): Promise<void> {
    const locale = this.#deps.app.snapshot().prefs.locale;
    const first = await this.#deps.confirm(
      tr(locale, 'Réinitialiser le coffre chiffré ?', 'Reset encrypted vault?'),
      tr(
        locale,
        'Sans la phrase de passe, les favoris chiffrés sont illisibles. Les réinitialiser les détruit définitivement.',
        'Without the passphrase, encrypted favorites cannot be read. Resetting permanently destroys them.',
      ),
      true,
    );
    if (!first) return;
    const second = await this.#deps.confirm(
      tr(locale, 'Confirmer la destruction', 'Confirm permanent deletion'),
      tr(
        locale,
        'Cette action est irréversible. Vos favoris chiffrés seront effacés de ce navigateur.',
        'This action is irreversible. Your encrypted favorites will be erased from this browser.',
      ),
      true,
    );
    if (!second) return;

    this.#deps.app.resetVault();
    this.#deps.announcer.alert(
      tr(
        locale,
        'Coffre réinitialisé. Les favoris chiffrés ont été détruits.',
        'Vault reset. Encrypted favorites were deleted.',
      ),
    );
  }

  async #deleteFavorites(): Promise<void> {
    const locale = this.#deps.app.snapshot().prefs.locale;
    const ok = await this.#deps.confirm(
      tr(locale, 'Effacer définitivement les favoris ?', 'Permanently erase favorites?'),
      tr(
        locale,
        'Toutes les entités récurrentes enregistrées seront supprimées de ce navigateur. Cette action est irréversible.',
        'All saved recurring entities will be removed from this browser. This action cannot be undone.',
      ),
      true,
    );
    if (!ok) return;
    this.#deps.app.deleteAllFavorites();
    this.#deps.announcer.alert(tr(locale, 'Favoris effacés.', 'Favorites erased.'));
  }

  // -- Portabilite ---------------------------------------------------------

  async #exportFavorites(): Promise<void> {
    const locale = this.#deps.app.snapshot().prefs.locale;
    await this.#deps.app.flush();
    const snapshot = this.#deps.app.snapshot();

    const envelope = this.#deps.app.lockedEnvelope();
    const encrypted = snapshot.vault !== 'clear' && envelope !== null;
    const json = encrypted
      ? exportFavoritesEncrypted(envelope)
      : exportFavoritesClear(snapshot.entries.filter((entry) => entry.scope === 'favorite'));

    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const anchor = el('a', {
      attrs: { href: url, download: 'occulter-favoris.json' },
    });
    anchor.click();
    URL.revokeObjectURL(url);
    this.#deps.announcer.announce(
      encrypted
        ? tr(locale, 'Favoris exportés, toujours chiffrés.', 'Favorites exported (still encrypted).')
        : tr(
            locale,
            'Favoris exportés en clair : le coffre est en mode clair.',
            'Favorites exported in plaintext: vault is in plaintext mode.',
          ),
    );
  }

  async #decryptImport(vault: VaultEnvelope): Promise<readonly RegistryEntry[] | null> {
    const locale = this.#deps.app.snapshot().prefs.locale;
    const passphrase = await this.#deps.askPassphrase(
      tr(locale, 'Import chiffré', 'Encrypted import'),
      tr(
        locale,
        "Ce fichier a été exporté chiffré. Saisissez la phrase de passe utilisée à l'export, qui n'est pas forcément celle du coffre de ce poste.",
        'This file was exported encrypted. Enter the export passphrase (which may differ from this device’s vault passphrase).',
      ),
    );
    if (passphrase === null) return null;

    const opened = await openEncryptedExport(vault, passphrase);
    if (!opened.ok) {
      this.#deps.announcer.alert(
        tr(locale, `Import refusé : ${opened.reason}`, `Import rejected: ${opened.reason}`),
      );
      return null;
    }
    return opened.entries;
  }

  async #unlockReference(): Promise<void> {
    const locale = this.#deps.app.snapshot().prefs.locale;
    const enveloppe = this.#deps.persistence.readReferenceVault();
    if (!isReferenceEnvelope(enveloppe)) {
      this.#deps.announcer.alert(
        tr(
          locale,
          'Aucun référentiel au repos sur ce poste.',
          'No encrypted reference is stored on this device.',
        ),
      );
      return;
    }
    const secret = await this.#deps.askPassphrase(
      tr(locale, 'Déverrouiller le référentiel', 'Unlock reference'),
      enveloppe.mode === 'phrase'
        ? tr(
            locale,
            'Saisissez la phrase de passe fournie par votre RSSI.',
            'Enter the passphrase provided by your security team.',
          )
        : tr(
            locale,
            'Saisissez la clé fournie par votre RSSI, tirets compris.',
            'Enter the key provided by your security team, including dashes.',
          ),
    );
    if (secret === null) return;

    let clair: string;
    try {
      clair = await openReference(enveloppe, secret);
    } catch {
      this.#deps.announcer.alert(
        tr(
          locale,
          'Clé incorrecte, ou référentiel altéré.',
          'Incorrect key, or altered reference file.',
        ),
      );
      return;
    }
    const lu = parseReference(clair, new TextEncoder().encode(clair).byteLength);
    if (!lu.ok) {
      this.#deps.announcer.alert(
        tr(
          locale,
          `Référentiel refusé — ${lu.reasons.join(' ')}`,
          `Reference rejected — ${lu.reasons.join(' ')}`,
        ),
      );
      return;
    }

    if (isExpired(lu.reference, new Date())) {
      this.#deps.announcer.alert(
        tr(
          locale,
          `Référentiel expiré le ${lu.reference.valideJusquau}. Il est appliqué, mais demandez-en une version à jour.`,
          `Reference expired on ${lu.reference.valideJusquau}. It is applied, but please request an updated version.`,
        ),
      );
    }

    const issue = installReference(this.#deps.app.registry, this.#deps.persistence, lu.reference);
    this.#deps.app.markReferenceUnlocked(lu.reference.verrouillerDesactivation);
    await this.#deps.app.flush();
    this.#deps.announcer.announce(
      tr(
        locale,
        `Référentiel déverrouillé : ${String(issue.installed)} règles appliquées.`,
        `Reference unlocked: ${String(issue.installed)} rules applied.`,
      ),
    );
  }

  async #forgetReference(): Promise<void> {
    const locale = this.#deps.app.snapshot().prefs.locale;
    const ok = await this.#deps.confirm(
      tr(locale, 'Oublier le référentiel ?', 'Forget organization reference?'),
      tr(
        locale,
        'Les règles de votre organisation quitteront ce poste, et le fichier chiffré sera effacé. Il faudra le réimporter pour les retrouver. Les numéros de balises déjà attribués restent réservés : un texte anonymisé plus tôt reste lisible.',
        'Organization rules will be removed from this workstation and the encrypted file deleted. You will need to re-import it to restore them. Already assigned token numbers remain reserved.',
      ),
      true,
    );
    if (!ok) return;
    const retirees = this.#deps.app.forgetReferenceEntirely();
    await this.#deps.app.flush();
    this.#deps.announcer.announce(
      tr(
        locale,
        `Référentiel oublié : ${String(retirees)} règles retirées.`,
        `Reference forgotten: ${String(retirees)} rules removed.`,
      ),
    );
  }

  async #importReference(): Promise<void> {
    const locale = this.#deps.app.snapshot().prefs.locale;
    const file = this.#referenceInput.files?.[0];
    if (file === undefined) return;
    this.#referenceInput.value = '';

    const brut = await file.text();
    let enveloppe: unknown;
    try {
      enveloppe = JSON.parse(brut);
    } catch {
      this.#deps.announcer.alert(tr(locale, 'Ce fichier n’est pas du JSON.', 'This file is not valid JSON.'));
      return;
    }
    if (!isReferenceEnvelope(enveloppe)) {
      this.#deps.announcer.alert(
        tr(
          locale,
          'Ce n’est pas un référentiel chiffré. Un coffre de favoris s’importe avec « Importer ».',
          'This is not an encrypted reference file. Import a favorites vault with “Import” instead.',
        ),
      );
      return;
    }

    const parPhrase = enveloppe.mode === 'phrase';
    const secret = await this.#deps.askPassphrase(
      tr(locale, 'Ouvrir le référentiel', 'Open organization reference'),
      parPhrase
        ? tr(
            locale,
            'Saisissez la phrase de passe fournie par votre RSSI.',
            'Enter the passphrase provided by your security team.',
          )
        : tr(
            locale,
            'Saisissez la clé fournie par votre RSSI, tirets compris.',
            'Enter the key provided by your security team, including dashes.',
          ),
    );
    if (secret === null) return;

    let clair: string;
    try {
      clair = await openReference(enveloppe, secret);
    } catch {
      this.#deps.announcer.alert(
        tr(
          locale,
          'Clé incorrecte, ou référentiel altéré.',
          'Incorrect key, or altered reference file.',
        ),
      );
      return;
    }

    const lu = parseReference(clair, new TextEncoder().encode(clair).byteLength);
    if (!lu.ok) {
      this.#deps.announcer.alert(
        tr(
          locale,
          `Référentiel refusé — ${lu.reasons.join(' ')}`,
          `Reference rejected — ${lu.reasons.join(' ')}`,
        ),
      );
      return;
    }

    if (isExpired(lu.reference, new Date())) {
      this.#deps.announcer.alert(
        tr(
          locale,
          `Référentiel expiré le ${lu.reference.valideJusquau}. Il est appliqué, mais demandez-en une version à jour.`,
          `Reference expired on ${lu.reference.valideJusquau}. It is applied, but please request an updated version.`,
        ),
      );
    }

    const issue = installReference(this.#deps.app.registry, this.#deps.persistence, lu.reference);
    this.#deps.persistence.writeReferenceVault(enveloppe);
    this.#deps.app.markReferenceUnlocked(lu.reference.verrouillerDesactivation);
    await this.#deps.app.flush();
    this.#deps.announcer.announce(
      tr(
        locale,
        `Référentiel de ${lu.reference.organisation} appliqué : ${String(issue.installed)} règles, dont ${String(issue.reused)} qui gardent leur balise.`,
        `${lu.reference.organisation} reference applied: ${String(issue.installed)} rules (${String(issue.reused)} keeping their previous token).`,
      ),
    );
  }

  async #importFile(): Promise<void> {
    const locale = this.#deps.app.snapshot().prefs.locale;
    const file = this.#fileInput.files?.[0];
    if (file === undefined) return;
    this.#fileInput.value = '';

    const rawText = await file.text();
    if (isLikelyCsvFile(file.name, rawText)) {
      await this.#importCsvFile(rawText, locale);
      return;
    }

    const parsed = parseFavoritesExport(rawText);
    if (parsed.kind === 'invalid') {
      this.#deps.announcer.alert(
        tr(locale, `Import refusé : ${parsed.reason}`, `Import rejected: ${parsed.reason}`),
      );
      return;
    }
    const entries =
      parsed.kind === 'encrypted' ? await this.#decryptImport(parsed.vault) : parsed.entries;
    if (entries === null) return;

    const report = importFavorites(this.#deps.app.registry, entries);
    this.#deps.app.commitExternalRegistryChange();
    await this.#deps.app.flush();
    this.#deps.announcer.announce(
      tr(
        locale,
        `Import terminé : ${String(report.added)} ajoutés, ${String(report.merged)} fusionnés, ${String(report.reindexed)} réindexés, ${String(report.rejected)} rejetés.`,
        `Import complete: ${String(report.added)} added, ${String(report.merged)} merged, ${String(report.reindexed)} reindexed, ${String(report.rejected)} rejected.`,
      ),
    );
  }

  async #importCsvFile(rawText: string, locale: Locale): Promise<void> {
    if (!this.#deps.app.canWriteFavorites()) {
      this.#deps.announcer.alert(
        tr(
          locale,
          'Déverrouillez le coffre Favoris avant d’importer un fichier CSV.',
          'Unlock the Favorites vault before importing a CSV file.',
        ),
      );
      return;
    }

    const parsed = parseCsvRules(rawText, {
      defaultCategory: locale === 'en' ? 'OTHER' : 'AUTRE',
      locale,
    });

    if (parsed.rows.length === 0) {
      const detail =
        parsed.issues[0] !== undefined
          ? ` (${parsed.issues[0].reason})`
          : '';
      this.#deps.announcer.alert(
        tr(
          locale,
          `Aucune règle exploitable dans ce fichier CSV${detail}.`,
          `No valid rules found in this CSV file${detail}.`,
        ),
      );
      return;
    }

    const plan = planCsvRegistryImport(this.#deps.app.registry, parsed.rows);
    const resolution = await this.#confirmCsvImport(parsed, plan, locale);
    if (resolution === null) return;

    const report = applyCsvRegistryImport(this.#deps.app.registry, plan, resolution);
    this.#deps.app.commitExternalRegistryChange();
    await this.#deps.app.flush();

    const parts: string[] = [
      tr(locale, `${String(report.added)} ajoutés`, `${String(report.added)} added`),
    ];
    if (report.promoted > 0) {
      parts.push(
        tr(locale, `${String(report.promoted)} promus en favoris`, `${String(report.promoted)} promoted`),
      );
    }
    if (report.updated > 0) {
      parts.push(
        tr(locale, `${String(report.updated)} mis à jour`, `${String(report.updated)} updated`),
      );
    }
    if (report.skippedDuplicates > 0) {
      parts.push(
        tr(
          locale,
          `${String(report.skippedDuplicates)} doublons ignorés`,
          `${String(report.skippedDuplicates)} duplicates skipped`,
        ),
      );
    }
    if (report.skippedConflicts > 0) {
      parts.push(
        tr(
          locale,
          `${String(report.skippedConflicts)} conflits conservés`,
          `${String(report.skippedConflicts)} conflicts kept as-is`,
        ),
      );
    }
    if (report.skippedReferenceConflicts > 0) {
      parts.push(
        tr(
          locale,
          `${String(report.skippedReferenceConflicts)} couverts par le référentiel RSSI`,
          `${String(report.skippedReferenceConflicts)} governed by CISO reference`,
        ),
      );
    }

    this.#deps.announcer.announce(
      tr(locale, `Import CSV terminé : ${parts.join(', ')}.`, `CSV import complete: ${parts.join(', ')}.`),
    );
  }

  #confirmCsvImport(
    parsed: CsvParseResult,
    plan: CsvImportPlan,
    locale: Locale,
  ): Promise<CsvConflictResolution | null> {
    const MAX_PREVIEW = 8;

    return this.#deps.askModal<CsvConflictResolution>((settle) => {
      const body: Node[] = [];

      const summaryItems: string[] = [
        tr(
          locale,
          `Nouvelles entrées à ajouter : ${String(plan.fresh.length)}`,
          `New entries to add: ${String(plan.fresh.length)}`,
        ),
      ];
      if (plan.promotions.length > 0) {
        summaryItems.push(
          tr(
            locale,
            `Entrées temporaires promues en favoris (jeton conservé) : ${String(plan.promotions.length)}`,
            `Temporary entries promoted to favorites (token preserved): ${String(plan.promotions.length)}`,
          ),
        );
      }
      if (plan.exactDuplicates.length > 0) {
        summaryItems.push(
          tr(
            locale,
            `Doublons exacts déjà présents (ignorés) : ${String(plan.exactDuplicates.length)}`,
            `Exact duplicates already present (skipped): ${String(plan.exactDuplicates.length)}`,
          ),
        );
      }
      if (parsed.internalDuplicates > 0) {
        summaryItems.push(
          tr(
            locale,
            `Doublons internes au CSV fusionnés : ${String(parsed.internalDuplicates)}`,
            `Internal CSV duplicates merged: ${String(parsed.internalDuplicates)}`,
          ),
        );
      }

      body.push(
        el(
          'ul',
          { class: 'csv-list' },
          ...summaryItems.map((text) => el('li', { text })),
        ),
      );

      if (plan.referenceConflicts.length > 0) {
        const refList = el(
          'ul',
          { class: 'csv-list' },
          ...plan.referenceConflicts.slice(0, MAX_PREVIEW).map((item) =>
            el('li', {
              text: tr(
                locale,
                `« ${item.incoming.value} » — déjà régi par le référentiel RSSI (${item.existingToken}), ignoré.`,
                `“${item.incoming.value}” — already governed by the CISO reference (${item.existingToken}), skipped.`,
              ),
            }),
          ),
        );
        body.push(
          el(
            'div',
            { class: 'note' },
            el('strong', {
              text: tr(
                locale,
                `Référentiel RSSI prioritaire (${String(plan.referenceConflicts.length)})`,
                `CISO reference takes precedence (${String(plan.referenceConflicts.length)})`,
              ),
            }),
            refList,
          ),
        );
      }

      if (parsed.internalConflicts.length > 0) {
        body.push(
          el(
            'div',
            { class: 'note note--warning' },
            el('strong', {
              text: tr(
                locale,
                `Conflits internes au fichier CSV (${String(parsed.internalConflicts.length)}) — première occurrence retenue`,
                `Conflicts inside the CSV file (${String(parsed.internalConflicts.length)}) — first occurrence kept`,
              ),
            }),
            el(
              'ul',
              { class: 'csv-list' },
              ...parsed.internalConflicts.slice(0, MAX_PREVIEW).map((c) =>
                el('li', {
                  text: tr(
                    locale,
                    `« ${c.value} » : ${c.firstCategory} (ligne ${String(c.firstLine)}) vs ${c.conflictingCategory} (ligne ${String(c.conflictingLine)})`,
                    `“${c.value}”: ${c.firstCategory} (line ${String(c.firstLine)}) vs ${c.conflictingCategory} (line ${String(c.conflictingLine)})`,
                  ),
                }),
              ),
            ),
          ),
        );
      }

      if (parsed.issues.length > 0) {
        body.push(
          el(
            'div',
            { class: 'note note--warning' },
            el('strong', {
              text: tr(
                locale,
                `Lignes ignorées (${String(parsed.issues.length)})`,
                `Skipped lines (${String(parsed.issues.length)})`,
              ),
            }),
            el(
              'ul',
              { class: 'csv-list' },
              ...parsed.issues.slice(0, MAX_PREVIEW).map((issue) =>
                el('li', {
                  text: tr(
                    locale,
                    `Ligne ${String(issue.line)} : ${issue.reason}`,
                    `Line ${String(issue.line)}: ${issue.reason}`,
                  ),
                }),
              ),
            ),
          ),
        );
      }

      let resolution: CsvConflictResolution = 'keep-existing';

      if (plan.conflicts.length > 0) {
        const conflictList = el(
          'ul',
          { class: 'csv-list' },
          ...plan.conflicts.slice(0, MAX_PREVIEW).map((conflict) =>
            el('li', {
              text:
                conflict.kind === 'category'
                  ? tr(
                      locale,
                      `« ${conflict.incoming.value} » : existant ${conflict.existingToken} → CSV ${conflict.incoming.category}`,
                      `“${conflict.incoming.value}”: existing ${conflict.existingToken} → CSV ${conflict.incoming.category}`,
                    )
                  : tr(
                      locale,
                      `« ${conflict.incoming.value} » (${conflict.existingToken}) : options casse/accents différentes dans le CSV`,
                      `“${conflict.incoming.value}” (${conflict.existingToken}): different case/accent options in CSV`,
                    ),
            }),
          ),
        );
        if (plan.conflicts.length > MAX_PREVIEW) {
          conflictList.append(
            el('li', {
              class: 'muted',
              text: tr(
                locale,
                `… et ${String(plan.conflicts.length - MAX_PREVIEW)} autre(s) conflit(s).`,
                `… and ${String(plan.conflicts.length - MAX_PREVIEW)} more conflict(s).`,
              ),
            }),
          );
        }

        const keepRadio = el('input', {
          attrs: { type: 'radio', name: 'csv-conflict-resolution', value: 'keep-existing' },
        });
        keepRadio.checked = true;
        const overwriteRadio = el('input', {
          attrs: { type: 'radio', name: 'csv-conflict-resolution', value: 'overwrite-conflicts' },
        });

        keepRadio.addEventListener('change', () => {
          if (keepRadio.checked) resolution = 'keep-existing';
        });
        overwriteRadio.addEventListener('change', () => {
          if (overwriteRadio.checked) resolution = 'overwrite-conflicts';
        });

        body.push(
          el(
            'div',
            { class: 'note note--warning' },
            el('strong', {
              text: tr(
                locale,
                `${String(plan.conflicts.length)} conflit(s) avec vos entrées existantes`,
                `${String(plan.conflicts.length)} conflict(s) with existing entries`,
              ),
            }),
            conflictList,
          ),
          el(
            'fieldset',
            { class: 'csv-choice' },
            el('legend', {
              text: tr(locale, 'Stratégie de résolution', 'Conflict resolution'),
            }),
            el(
              'label',
              { class: 'checkbox' },
              keepRadio,
              tr(
                locale,
                'Conserver les entrées existantes (recommandé : préserve les balises déjà utilisées)',
                'Keep existing entries (recommended: preserves tokens already in use)',
              ),
            ),
            el(
              'label',
              { class: 'checkbox' },
              overwriteRadio,
              tr(
                locale,
                'Mettre à jour les entrées en conflit selon le CSV (un changement de catégorie attribue un nouvel indice)',
                'Update conflicting entries from CSV (changing category allocates a fresh index)',
              ),
            ),
          ),
        );
      }

      const confirmBtn = button(
        tr(locale, 'Appliquer l’import CSV', 'Apply CSV import'),
        {
          class: 'btn btn--primary',
          dataset: { csvConfirm: 'apply' },
          onClick: () => {
            settle(resolution);
          },
        },
      );

      return {
        title: tr(locale, 'Aperçu de l’import CSV', 'CSV import preview'),
        body,
        actions: [confirmBtn],
      };
    });
  }
}
