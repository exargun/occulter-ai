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
import { DEFAULT_CATEGORIES, type RegistryEntry } from '../../core/types.ts';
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
import type { VaultEnvelope } from '../../core/crypto-vault.ts';
import { button, el, replaceChildren } from '../dom.ts';

export interface RegistryPanelDeps {
  readonly app: AppController;
  readonly announcer: Announcer;
  /** Demande une confirmation modale ; resout a `true` si l'action est validee. */
  readonly confirm: (title: string, message: string, danger?: boolean) => Promise<boolean>;
  /**
   * Demande une phrase de passe ; resout a `null` si l'utilisateur annule.
   * `confirm` exige une seconde saisie concordante : a la creation du coffre
   * seulement, ou une faute de frappe est irrecuperable.
   */
  /** La persistance, pour la table de jetons du referentiel. */
  readonly persistence: Persistence;
  readonly askPassphrase: (
    title: string,
    message: string,
    options?: { readonly confirm?: boolean },
  ) => Promise<string | null>;
  /** Demande une valeur texte ; resout a `null` si l'utilisateur annule. */
  readonly askText: (
    title: string,
    message: string,
    options: { readonly label: string; readonly value?: string },
  ) => Promise<string | null>;
}

const VAULT_LABELS: Readonly<Record<AppSnapshot['vault'], string>> = {
  clear: 'Favoris : clair',
  unlocked: 'Coffre : déchiffré',
  locked: 'Coffre : verrouillé',
};

export class RegistryPanelView {
  readonly root: HTMLElement;
  readonly #deps: RegistryPanelDeps;

  readonly #search = el('input', {
    class: 'input',
    attrs: { type: 'search', placeholder: 'Filtrer le registre', 'aria-label': 'Filtrer le registre' },
  });
  readonly #vaultBadge = el('span', { class: 'vault-state' });
  readonly #vaultActions = el('div', { class: 'masthead__tools' });
  readonly #listHost = el('div', {});
  readonly #fileInput = el('input', {
    class: 'sr-only',
    attrs: { type: 'file', accept: 'application/json,.json', 'aria-label': 'Importer des favoris' },
  });

  /*
   * Champ fichier DISTINCT de celui des favoris.
   *
   * Un seul champ partage obligerait a deviner, au moment du `change`, lequel
   * des deux imports l'usager voulait. On devinerait d'apres le contenu du
   * fichier -- donc on lirait un referentiel chiffre comme un coffre de
   * favoris avant de s'apercevoir de l'erreur, et le message d'echec
   * parlerait du mauvais format.
   */
  readonly #referenceInput = el('input', {
    class: 'sr-only',
    attrs: {
      type: 'file',
      accept: 'application/json,.json',
      'aria-label': 'Importer un référentiel',
    },
  });

  #filter = '';
  /**
   * Entrees depliees et groupes ouverts.
   *
   * La liste est reconstruite a chaque changement : sans memoire explicite,
   * replier/deplier serait perdu des qu'on coche une case.
   */
  readonly #expanded = new Set<string>();
  readonly #openGroups = new Set<string>(['temporary']);
  /**
   * Rang a qui rendre le focus apres une suppression, et dans quel groupe.
   *
   * Une suppression est la seule action du registre qui fait disparaitre sa
   * propre cible : on ne peut pas rendre le focus a l'element d'origine, il
   * faut le rendre a la POSITION qu'il occupait.
   */
  #pendingRemoval: { readonly scope: RegistryEntry['scope']; readonly position: number } | null =
    null;

  constructor(deps: RegistryPanelDeps) {
    this.#deps = deps;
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
      el(
        'div',
        { class: 'panel__head' },
        el('h2', { class: 'panel__title', text: 'Registre', attrs: { id: 'registry-title' } }),
        button('Ajouter une entrée', {
          class: 'btn btn--small',
          onClick: () => {
            void this.#addEntry();
          },
        }),
        this.#vaultBadge,
      ),
      body,
    );
  }

  // -- Mise a jour ---------------------------------------------------------

  update(snapshot: AppSnapshot): void {
    this.#vaultBadge.textContent = VAULT_LABELS[snapshot.vault];
    this.#vaultBadge.dataset['state'] = snapshot.vault;
    // Filtrer zero entree n'a pas de sens. Le champ reste si un filtre est
    // actif, sinon on ne pourrait plus l'effacer.
    this.#search.hidden = snapshot.entries.length === 0 && this.#filter === '';
    this.#renderVaultActions(snapshot);
    this.#renderList(snapshot);
  }

  /**
   * Boutons du coffre, reduits a ceux qui ont une prise.
   *
   * Sur un registre vierge l'application affichait « Chiffrer les favoris »,
   * « Exporter » et un « Effacer les favoris » rouge, pour zero entree. Un
   * bouton destructif propose dans le vide est pire qu'inutile : il apprend
   * a ne plus lire les boutons. « Importer » reste, c'est par la qu'on
   * remplit un registre vide.
   */
  #renderVaultActions(snapshot: AppSnapshot): void {
    const actions: HTMLElement[] = [];
    const hasFavorites = snapshot.entries.some((entry) => entry.scope === 'favorite');
    // Un coffre verrouille cache son contenu : on ne peut pas conclure qu'il
    // est vide, donc ses actions restent offertes.
    const vaultHasContent = hasFavorites || snapshot.vault === 'locked';

    if (snapshot.vault === 'clear' && hasFavorites) {
      actions.push(
        button('Chiffrer les favoris', {
          dataset: { vault: 'encrypt' },
          class: 'btn btn--small',
          onClick: this.#vaultAction('encrypt', () => this.#enableEncryption()),
        }),
      );
    }
    if (snapshot.vault === 'locked') {
      actions.push(
        button('Déverrouiller', {
          dataset: { vault: 'unlock' },
          class: 'btn btn--small btn--primary',
          onClick: this.#vaultAction('unlock', () => this.#unlock()),
        }),
        button('Réinitialiser le coffre', {
          dataset: { vault: 'reset' },
          class: 'btn btn--small btn--danger',
          onClick: this.#vaultAction('reset', () => this.#resetVault()),
        }),
      );
    }
    if (snapshot.vault === 'unlocked') {
      actions.push(
        button('Verrouiller', {
          dataset: { vault: 'lock' },
          class: 'btn btn--small',
          onClick: this.#vaultAction('lock', () => {
            this.#deps.app.lockVault();
            this.#deps.announcer.announce('Coffre verrouillé.');
          }),
        }),
        button('Repasser en clair', {
          dataset: { vault: 'clear' },
          class: 'btn btn--small',
          onClick: this.#vaultAction('clear', () => this.#disableEncryption()),
        }),
      );
    }

    if (vaultHasContent) {
      actions.push(
        button('Exporter', {
          dataset: { vault: 'export' },
          class: 'btn btn--small',
          onClick: this.#vaultAction('export', () => this.#exportFavorites()),
        }),
      );
    }
    actions.push(
      button('Importer', {
          dataset: { vault: 'import' },
          class: 'btn btn--small',
        onClick: () => {
          this.#fileInput.click();
        },
      }),
      button(snapshot.reference === 'absent' ? 'Référentiel…' : 'Remplacer le référentiel…', {
        dataset: { vault: 'reference' },
        class: 'btn btn--small',
        label: 'Importer un référentiel de votre organisation',
        onClick: () => {
          this.#referenceInput.click();
        },
      }),
    );
    if (snapshot.reference === 'locked') {
      // L'action PRINCIPALE quand il est verrouille : c'est l'etat frequent,
      // pas l'exception, puisque la cle vit en RAM seule.
      actions.push(
        button('Déverrouiller le référentiel', {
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
        button('Oublier le référentiel', {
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
        button('Effacer les favoris', {
          dataset: { vault: 'erase' },
          class: 'btn btn--small btn--danger',
          onClick: this.#vaultAction('erase', () => this.#deleteFavorites()),
        }),
      );
    }

    replaceChildren(this.#vaultActions, ...actions);
  }

  /**
   * Rend le focus au bouton de coffre, une fois l'action terminee.
   *
   * Deux pieges, mesures au navigateur le 27 novembre 2026 :
   *
   *  - une action de coffre qui REUSSIT reconstruit la rangee, donc detruit
   *    le bouton qui avait le focus ;
   *  - une qui ECHOUE -- phrase de passe refusee -- ne change aucun etat,
   *    donc ne declenche aucun rendu. Accrocher la restitution au rendu ne
   *    couvrait que le premier cas, et le focus repartait sur le champ
   *    source, a l'autre bout de la page, alors que l'utilisateur voulait
   *    reessayer.
   *
   * On l'accroche donc a la fin de l'action elle-meme, succes ou echec. Si
   * le bouton a disparu parce que l'etat a change (« Verrouiller » remplace
   * « Deverrouiller »), on prend le premier de la rangee : celui de l'etat
   * atteint.
   */
  #focusVaultButton(name: string): void {
    const same = this.#vaultActions.querySelector<HTMLElement>(`[data-vault="${name}"]`);
    const target = same ?? this.#vaultActions.querySelector<HTMLElement>('[data-vault]');
    target?.focus();
  }

  /** Enveloppe une action de coffre : elle rendra le focus a son bouton. */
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

  /**
   * Entrees d'un groupe effectivement affichees, filtre courant compris.
   *
   * Source unique : le rang retenu pour rendre le focus apres une suppression
   * doit etre compte sur la MEME liste que celle qui est rendue, sinon un
   * filtre actif le decale.
   */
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
    const focused = this.#captureFocus();

    const temporary = this.#visibleIn('temporary', snapshot);
    const favorites = this.#visibleIn('favorite', snapshot);
    const reference = this.#visibleIn('reference', snapshot);

    replaceChildren(
      this.#listHost,
      /*
       * Le referentiel EN PREMIER, et pas par courtoisie : c'est la couche
       * de plus haut rang, celle qui l'emporte a longueur egale. L'afficher
       * sous les entrees personnelles laisserait croire l'inverse.
       *
       * Le groupe ne s'affiche que s'il y a des regles -- un groupe vide
       * permanent occuperait la place et suggererait une fonction absente a
       * qui n'a pas de referentiel.
       */
      ...(reference.length === 0
        ? []
        : [
            this.#renderGroup(
              'reference',
              'Référentiel',
              'Règles de votre organisation. Non modifiables ici.',
              reference,
              snapshot,
            ),
          ]),
      this.#renderGroup(
        'temporary',
        'Temporaires',
        // Phrase LUE, pas recopiee : voir `storageLifetime`. Celle qui vivait
        // ici disait « a la fermeture du navigateur », ce qui est faux -- et
        // faux dans le sens qui rassure a tort.
        storageLifetime(STORAGE_KEYS.session),
        temporary,
        snapshot,
      ),
      this.#renderGroup(
        'favorite',
        'Favoris',
        snapshot.vault === 'locked'
          ? 'Coffre verrouillé : déverrouillez pour les afficher.'
          : storageLifetime(STORAGE_KEYS.favorites),
        favorites,
        snapshot,
      ),
    );

    const removal = this.#pendingRemoval;
    this.#pendingRemoval = null;
    if (removal === null) this.#restoreFocus(focused);
    else this.#focusAfterRemoval(removal);
  }

  /**
   * Rend le focus apres une suppression : au resume de la ligne qui a pris la
   * place, sinon au titre du groupe.
   *
   * On vise le `<summary>` et non un bouton d'action : un bouton d'action vit
   * dans le volet DEPLIE de la ligne, qui peut etre replie, et le focus sur
   * un element non rendu est perdu sans bruit. Le resume, lui, est toujours
   * visible des que le groupe est ouvert.
   */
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

  /**
   * Groupe repliable.
   *
   * Sur un document reel le registre depasse vite la trentaine d'entrees :
   * en cartes depliees, le panneau devient illisible. `<details>` natif plutot
   * qu'un repli maison : clavier, lecteur d'ecran et etat `open` gratuits.
   */
  #renderGroup(
    key: string,
    title: string,
    hint: string,
    entries: readonly RegistryEntry[],
    snapshot: AppSnapshot,
  ): HTMLElement {
    const list = el('ul', { class: 'registry-list' });
    for (const entry of entries) list.append(this.#renderEntry(entry, snapshot));

    const head: (Node | string)[] = [
      el('span', { class: 'registry-group__name', text: title }),
      el('span', { class: 'counter', text: String(entries.length) }),
    ];

    const group = el('details', { class: 'registry-group', dataset: { group: key } });
    group.open = this.#openGroups.has(key);
    group.addEventListener('toggle', () => {
      if (group.open) this.#openGroups.add(key);
      else this.#openGroups.delete(key);
    });

    const body: (Node | string)[] = [el('p', { class: 'muted', text: hint })];

    // Passage groupe en favori : sur un document deja balise, promouvoir
    // trente entites une par une n'est pas une interface, c'est une corvee.
    if (key === 'temporary' && entries.length > 0) {
      const bulk = button(`Tout mettre en favori (${String(entries.length)})`, {
        class: 'btn btn--small',
        onClick: () => {
          void this.#promoteAll(entries);
        },
      });
      bulk.disabled = !this.#deps.app.canWriteFavorites();
      if (bulk.disabled) {
        bulk.title = 'Coffre verrouillé : déverrouillez-le pour enregistrer des favoris.';
      }
      body.push(bulk);
    }

    body.push(entries.length === 0 ? el('p', { class: 'muted', text: 'Aucune entrée.' }) : list);

    group.append(el('summary', { class: 'registry-group__title' }, ...head), ...body);
    return group;
  }

  /** Promeut en favori toutes les entrées temporaires affichées. */
  async #promoteAll(entries: readonly RegistryEntry[]): Promise<void> {
    if (!this.#deps.app.canWriteFavorites()) {
      this.#deps.announcer.alert(
        'Coffre verrouillé : déverrouillez-le avant d’enregistrer des favoris.',
      );
      return;
    }
    const ok = await this.#deps.confirm(
      'Tout mettre en favori ?',
      `${String(entries.length)} entrée(s) temporaire(s) seront conservées entre les sessions. Les jetons ne changent pas.`,
    );
    if (!ok) return;

    let moved = 0;
    for (const entry of entries) {
      if (this.#deps.app.setEntryScope(entry.id, 'favorite')) moved += 1;
    }
    await this.#deps.app.flush();
    this.#deps.announcer.announce(`${String(moved)} entrée(s) ajoutée(s) aux favoris.`);
  }

  #renderEntry(entry: RegistryEntry, snapshot: AppSnapshot): HTMLElement {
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
        label: `${label} : ${entry.value}`,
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

    // Changement de catégorie : le jeton est réattribué dans la nouvelle
    // catégorie, jamais réutilisé tel quel. Un [NOM_3] devenu PRENOM serait
    // incohérent, et reprendre l'indice casserait la monotonie.
    const categorySelect = el('select', {
      class: 'select',
      dataset: { entry: entry.id, action: 'category' },
      attrs: { 'aria-label': `Catégorie de ${entry.value}` },
    });
    for (const category of this.#categories(snapshot)) {
      const option = el('option', { text: category, attrs: { value: category } });
      if (category === entry.category) option.selected = true;
      categorySelect.append(option);
    }
    /*
     * Les reglages d'une regle du referentiel viennent du fichier : categorie,
     * casse et accents sont decides par le RSSI, par regle -- un acronyme de
     * trois lettres ne tolere pas le meme laxisme qu'un patronyme. On desactive
     * les controles plutot que de les laisser repondre dans le vide.
     */
    const verrouille = entry.scope === 'reference';
    categorySelect.disabled = verrouille;
    caseBox.disabled = verrouille;
    accentBox.disabled = verrouille;

    categorySelect.addEventListener('change', () => {
      app.updateEntry(entry.id, { category: categorySelect.value });
      this.#deps.announcer.announce(`${entry.value} déplacé dans ${categorySelect.value}.`);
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
          attrs: { 'aria-label': `${String(occurrences)} occurrences dans le texte source` },
        }),
      ),
      el(
        'div',
        { class: 'field' },
        el('span', { class: 'field__label', text: 'Catégorie' }),
        categorySelect,
      ),
      el(
        'div',
        { class: 'entry__options' },
        el('label', { class: 'checkbox' }, caseBox, 'Casse ignorée'),
        el('label', { class: 'checkbox' }, accentBox, 'Accents ignorés'),
      ),
      el(
        'div',
        { class: 'entry__actions' },
        ...(entry.scope === 'reference' && snapshot.referenceLockDeactivation
          ? [el('span', { class: 'muted', text: 'Verrouillé par le référentiel.' })]
          : [
              control(
                entry.active ? 'Désactiver' : 'Activer',
                'toggle',
                () => {
                  app.toggleEntryActive(entry.id);
                  this.#deps.announcer.announce(
                    entry.active ? `${token} désactivé.` : `${token} réactivé.`,
                  );
                },
                { pressed: !entry.active },
              ),
            ]),
        /*
         * Une regle du referentiel n'expose ni promotion, ni renommage, ni
         * suppression. Le controleur les refuse deja -- c'est la garde qui
         * compte -- mais afficher des boutons qui ne font rien est pire que
         * de ne pas les afficher : l'usager clique, rien ne bouge, et il
         * n'apprend pas pourquoi.
         *
         * La DESACTIVATION, elle, reste offerte sauf si le RSSI l'a verrouillee
         * par `verrouillerDesactivation: true` dans le fichier.
         */
        ...(entry.scope === 'reference'
          ? []
          : [
              control(
                entry.scope === 'favorite' ? 'Rendre temporaire' : 'Mettre en favori',
                'scope',
                () => {
                  const next = entry.scope === 'favorite' ? 'temporary' : 'favorite';
                  if (!app.setEntryScope(entry.id, next)) {
                    this.#deps.announcer.alert(
                      'Coffre verrouillé : déverrouillez-le avant d’enregistrer des favoris.',
                    );
                    return;
                  }
                  this.#deps.announcer.announce(
                    next === 'favorite'
                      ? `${token} ajouté aux favoris.`
                      : `${token} redevenu temporaire.`,
                  );
                },
              ),
              control('Renommer', 'rename', () => {
                void this.#renameEntry(entry);
              }),
              control(
                'Supprimer',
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

  /** Catégories proposées : celles par défaut, plus celles déjà en usage. */
  #categories(snapshot: AppSnapshot): string[] {
    const known = new Set<string>(DEFAULT_CATEGORIES);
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

  /**
   * Crée une entrée sans passer par une sélection dans le texte.
   *
   * Nécessaire : on connaît souvent les valeurs à masquer avant d'avoir le
   * document sous les yeux, et une entité peut devoir être balisée alors
   * qu'elle n'apparaît pas encore dans la zone source.
   */
  async #addEntry(): Promise<void> {
    const value = await this.#deps.askText(
      'Ajouter une entrée au registre',
      'La valeur sera masquée partout où elle apparaît, aujourd’hui comme dans les textes suivants.',
      { label: 'Valeur à masquer' },
    );
    if (value === null || value.trim() === '') return;

    const created = this.#deps.app.addEntry({ value, category: 'AUTRE' });
    if (created === null) {
      this.#deps.announcer.alert('Entrée non créée : valeur vide.');
      return;
    }
    // On déplie l'entrée neuve : la catégorie par défaut est rarement la
    // bonne, et c'est dans le volet déplié qu'on la change.
    this.#expanded.add(created.id);
    this.#renderList(this.#deps.app.snapshot());
    this.#deps.announcer.announce(
      `${created.value} ajouté au registre en ${formatToken(created.category, created.index)}. Choisissez sa catégorie.`,
    );
  }

  async #renameEntry(entry: RegistryEntry): Promise<void> {
    const next = await this.#deps.askText(
      'Modifier la valeur',
      `Cette balise reste ${formatToken(entry.category, entry.index)} : seule la valeur masquée change.`,
      { label: 'Valeur à masquer', value: entry.value },
    );
    if (next === null || next.trim() === '') return;
    this.#deps.app.updateEntry(entry.id, { value: next });
    this.#deps.announcer.announce(`Valeur mise à jour pour ${formatToken(entry.category, entry.index)}.`);
  }

  async #removeEntry(entry: RegistryEntry, token: string): Promise<void> {
    const ok = await this.#deps.confirm(
      'Supprimer cette balise ?',
      `${token} correspond à « ${entry.value} ». Le jeton ne sera jamais réattribué à une autre valeur.`,
      true,
    );
    if (!ok) return;

    // Rang de l'entree DANS SON GROUPE, filtre courant compris : apres le
    // rendu, son identifiant n'existe plus, donc `#restoreFocus` ne trouve
    // rien et le focus retombe sur `<body>`. On retient donc une position et
    // non une cible, pour la rendre a la ligne qui prend la place.
    const siblings = this.#visibleIn(entry.scope);
    const position = siblings.findIndex((candidate) => candidate.id === entry.id);
    this.#pendingRemoval = position < 0 ? null : { scope: entry.scope, position };

    this.#deps.app.removeEntry(entry.id);
    // L'identifiant disparait : le laisser dans les ensembles ferait grossir
    // la memoire au fil des suppressions.
    this.#expanded.delete(entry.id);
    this.#deps.announcer.announce(`${token} supprimé du registre.`);
  }

  async #enableEncryption(): Promise<void> {
    const passphrase = await this.#deps.askPassphrase(
      'Chiffrer les favoris',
      'La phrase de passe ne quitte jamais cet appareil et n’est stockée nulle part. Si vous la perdez, les favoris chiffrés sont irrécupérables.',
      { confirm: true },
    );
    if (passphrase === null) return;

    const outcome = await this.#deps.app.enableEncryption(passphrase);
    await this.#deps.app.flush();
    if (outcome.ok) this.#deps.announcer.announce(outcome.message);
    else this.#deps.announcer.alert(outcome.message);
  }

  async #unlock(): Promise<void> {
    const passphrase = await this.#deps.askPassphrase(
      'Déverrouiller le coffre',
      'Saisissez la phrase de passe des favoris.',
    );
    if (passphrase === null) return;

    const outcome = await this.#deps.app.unlockVault(passphrase);
    if (outcome.ok) this.#deps.announcer.announce(outcome.message);
    else this.#deps.announcer.alert(outcome.message);
  }

  async #disableEncryption(): Promise<void> {
    const ok = await this.#deps.confirm(
      'Repasser les favoris en clair ?',
      'Les favoris seront réécrits lisibles dans le stockage local de ce navigateur.',
      true,
    );
    if (!ok) return;
    this.#deps.app.disableEncryption();
    this.#deps.announcer.announce('Favoris repassés en clair.');
  }

  async #resetVault(): Promise<void> {
    const first = await this.#deps.confirm(
      'Réinitialiser le coffre chiffré ?',
      'Sans la phrase de passe, les favoris chiffrés sont illisibles. Les réinitialiser les détruit définitivement.',
      true,
    );
    if (!first) return;
    const second = await this.#deps.confirm(
      'Confirmer la destruction',
      'Cette action est irréversible. Vos favoris chiffrés seront effacés de ce navigateur.',
      true,
    );
    if (!second) return;

    this.#deps.app.resetVault();
    this.#deps.announcer.alert('Coffre réinitialisé. Les favoris chiffrés ont été détruits.');
  }

  async #deleteFavorites(): Promise<void> {
    const ok = await this.#deps.confirm(
      'Effacer définitivement les favoris ?',
      'Toutes les entités récurrentes enregistrées seront supprimées de ce navigateur. Cette action est irréversible.',
      true,
    );
    if (!ok) return;
    this.#deps.app.deleteAllFavorites();
    this.#deps.announcer.alert('Favoris effacés.');
  }

  // -- Portabilite ---------------------------------------------------------

  /**
   * Export local : Blob + URL d'objet, aucun reseau. L'URL est revoquee
   * immediatement apres le clic pour ne pas retenir le contenu en memoire.
   */
  async #exportFavorites(): Promise<void> {
    // On attend la fin des chiffrements en cours : sans cela, l'enveloppe en
    // memoire peut dater d'avant la derniere modification et l'export
    // exporterait un etat perime. L'instantane est relu APRES l'attente,
    // pour la meme raison.
    await this.#deps.app.flush();
    const snapshot = this.#deps.app.snapshot();

    // Des qu'un coffre existe, l'export porte l'enveloppe, meme coffre
    // DEVERROUILLE. L'etat « deverrouille » decrit cette session, pas le
    // fichier : exporter en clair parce que la phrase de passe vient d'etre
    // saisie deposerait sur le disque, sans le dire, ce que l'utilisateur a
    // justement demande de chiffrer. Pour un export en clair, il faut
    // remettre le coffre en clair -- une action nommee, confirmee.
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
        ? 'Favoris exportés, toujours chiffrés.'
        : 'Favoris exportés en clair : le coffre est en mode clair.',
    );
  }

  /**
   * Demande la phrase de passe d'un export chiffre et en extrait les entrees.
   * Le dechiffrement lui-meme vit dans `src/core/portability.ts`, ou il est
   * testable sans DOM.
   */
  async #decryptImport(vault: VaultEnvelope): Promise<readonly RegistryEntry[] | null> {
    const passphrase = await this.#deps.askPassphrase(
      'Import chiffré',
      "Ce fichier a été exporté chiffré. Saisissez la phrase de passe utilisée à l'export, qui n'est pas forcément celle du coffre de ce poste.",
    );
    if (passphrase === null) return null;

    const opened = await openEncryptedExport(vault, passphrase);
    if (!opened.ok) {
      this.#deps.announcer.alert(`Import refusé : ${opened.reason}`);
      return null;
    }
    return opened.entries;
  }

  /**
   * Import d'un referentiel : fichier, cle, installation.
   *
   * Les echecs sont distingues les uns des autres, et c'est le point
   * important. « Import refuse » tout court laisse l'usager devant trois
   * hypotheses -- mauvais fichier, mauvaise cle, fichier abime -- sans
   * moyen de choisir. Le RSSI qui l'aide au telephone non plus.
   */
  /**
   * Deverrouille l'enveloppe deja au repos.
   *
   * Pas de nouvel import : le fichier est la, chiffre, et seule la cle
   * manque. C'est l'etat FREQUENT -- la cle vit en RAM, donc elle se
   * ressaisit a chaque onglet -- et obliger a retrouver le fichier a chaque
   * fois pousserait l'usager a renoncer au referentiel.
   */
  async #unlockReference(): Promise<void> {
    const enveloppe = this.#deps.persistence.readReferenceVault();
    if (!isReferenceEnvelope(enveloppe)) {
      this.#deps.announcer.alert('Aucun référentiel au repos sur ce poste.');
      return;
    }
    const secret = await this.#deps.askPassphrase(
      'Déverrouiller le référentiel',
      enveloppe.mode === 'phrase'
        ? 'Saisissez la phrase de passe fournie par votre RSSI.'
        : 'Saisissez la clé fournie par votre RSSI, tirets compris.',
    );
    if (secret === null) return;

    let clair: string;
    try {
      clair = await openReference(enveloppe, secret);
    } catch {
      this.#deps.announcer.alert('Clé incorrecte, ou référentiel altéré.');
      return;
    }
    const lu = parseReference(clair, new TextEncoder().encode(clair).byteLength);
    if (!lu.ok) {
      this.#deps.announcer.alert(`Référentiel refusé — ${lu.reasons.join(' ')}`);
      return;
    }

    if (isExpired(lu.reference, new Date())) {
      this.#deps.announcer.alert(
        `Référentiel expiré le ${lu.reference.valideJusquau}. Il est appliqué, mais demandez-en une version à jour.`,
      );
    }

    const issue = installReference(this.#deps.app.registry, this.#deps.persistence, lu.reference);
    this.#deps.app.markReferenceUnlocked(lu.reference.verrouillerDesactivation);
    await this.#deps.app.flush();
    this.#deps.announcer.announce(
      `Référentiel déverrouillé : ${String(issue.installed)} règles appliquées.`,
    );
  }

  /** Oubli complet, avec confirmation : c'est irreversible sans le fichier. */
  async #forgetReference(): Promise<void> {
    const ok = await this.#deps.confirm(
      'Oublier le référentiel ?',
      'Les règles de votre organisation quitteront ce poste, et le fichier chiffré sera effacé. ' +
        'Il faudra le réimporter pour les retrouver. Les numéros de balises déjà attribués ' +
        'restent réservés : un texte anonymisé plus tôt reste lisible.',
      true,
    );
    if (!ok) return;
    const retirees = this.#deps.app.forgetReferenceEntirely();
    await this.#deps.app.flush();
    this.#deps.announcer.announce(`Référentiel oublié : ${String(retirees)} règles retirées.`);
  }

  async #importReference(): Promise<void> {
    const file = this.#referenceInput.files?.[0];
    if (file === undefined) return;
    this.#referenceInput.value = '';

    const brut = await file.text();
    let enveloppe: unknown;
    try {
      enveloppe = JSON.parse(brut);
    } catch {
      this.#deps.announcer.alert('Ce fichier n’est pas du JSON.');
      return;
    }
    if (!isReferenceEnvelope(enveloppe)) {
      this.#deps.announcer.alert(
        'Ce n’est pas un référentiel chiffré. Un coffre de favoris s’importe avec « Importer ».',
      );
      return;
    }

    const parPhrase = enveloppe.mode === 'phrase';
    const secret = await this.#deps.askPassphrase(
      'Ouvrir le référentiel',
      parPhrase
        ? 'Saisissez la phrase de passe fournie par votre RSSI.'
        : 'Saisissez la clé fournie par votre RSSI, tirets compris.',
    );
    if (secret === null) return;

    let clair: string;
    try {
      clair = await openReference(enveloppe, secret);
    } catch {
      this.#deps.announcer.alert('Clé incorrecte, ou référentiel altéré.');
      return;
    }

    const lu = parseReference(clair, new TextEncoder().encode(clair).byteLength);
    if (!lu.ok) {
      // Toutes les raisons, pas la premiere : un RSSI qui corrige son
      // fichier une erreur a la fois y passe la journee.
      this.#deps.announcer.alert(`Référentiel refusé — ${lu.reasons.join(' ')}`);
      return;
    }

    if (isExpired(lu.reference, new Date())) {
      /*
       * Peremption : on AVERTIT, on n'interdit pas. Un referentiel expire
       * reste meilleur que pas de referentiel du tout, et bloquer pousserait
       * l'usager a copier son texte ailleurs -- exactement ce qu'on veut
       * eviter. La meme logique que la friction du referentiel verrouille.
       */
      this.#deps.announcer.alert(
        `Référentiel expiré le ${lu.reference.valideJusquau}. Il est appliqué, mais demandez-en une version à jour.`,
      );
    }

    const issue = installReference(this.#deps.app.registry, this.#deps.persistence, lu.reference);
    // L'enveloppe CHIFFREE est conservee, jamais le clair : au prochain
    // onglet, l'usager ne ressaisit que la cle au lieu de rouvrir son
    // fichier. Specification § 5.
    this.#deps.persistence.writeReferenceVault(enveloppe);
    this.#deps.app.markReferenceUnlocked(lu.reference.verrouillerDesactivation);
    await this.#deps.app.flush();
    this.#deps.announcer.announce(
      `Référentiel de ${lu.reference.organisation} appliqué : ${String(issue.installed)} règles, ` +
        `dont ${String(issue.reused)} qui gardent leur balise.`,
    );
  }

  async #importFile(): Promise<void> {
    const file = this.#fileInput.files?.[0];
    if (file === undefined) return;
    this.#fileInput.value = '';

    const parsed = parseFavoritesExport(await file.text());
    if (parsed.kind === 'invalid') {
      this.#deps.announcer.alert(`Import refusé : ${parsed.reason}`);
      return;
    }
    const entries =
      parsed.kind === 'encrypted' ? await this.#decryptImport(parsed.vault) : parsed.entries;
    if (entries === null) return;

    const report = importFavorites(this.#deps.app.registry, entries);
    // L'import ecrit directement dans le registre : il faut declencher la
    // persistance et le rendu, que les methodes du controleur font d'ordinaire.
    this.#deps.app.commitExternalRegistryChange();
    await this.#deps.app.flush();
    this.#deps.announcer.announce(
      `Import terminé : ${String(report.added)} ajoutés, ${String(report.merged)} fusionnés, ` +
        `${String(report.reindexed)} réindexés, ${String(report.rejected)} rejetés.`,
    );
  }
}
