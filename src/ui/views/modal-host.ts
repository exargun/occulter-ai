/**
 * Hote unique des modales.
 *
 * Une seule boite, dont on remplace le contenu : le piege de focus, la
 * fermeture par Echap, la restitution du focus et la mise hors d'atteinte de
 * l'arriere-plan sont ainsi ecrits et testes une fois, pas six.
 */

import { Modal } from '../a11y.ts';
import { button, el, replaceChildren } from '../dom.ts';

export interface ModalHostOptions {
  readonly overlay: HTMLElement;
  readonly dialog: HTMLElement;
  readonly background: readonly HTMLElement[];
}

export interface ModalContent {
  readonly title: string;
  readonly body: readonly Node[];
  /** Boutons du pied, de gauche a droite. Le dernier recoit le focus initial. */
  readonly actions?: readonly HTMLElement[];
}

export class ModalHost {
  readonly #modal: Modal;
  readonly #dialog: HTMLElement;
  #titleId = 'modal-title';

  constructor(options: ModalHostOptions) {
    this.#dialog = options.dialog;
    this.#modal = new Modal(options);
  }

  get isOpen(): boolean {
    return this.#modal.isOpen;
  }

  close(): void {
    this.#modal.close();
  }

  /** Affiche un contenu informatif, avec un seul bouton de fermeture. */
  show(content: ModalContent, opener?: HTMLElement | null): void {
    this.#render(content);
    this.#modal.open(opener);
  }

  #render(content: ModalContent): void {
    const titleNode = el('h2', {
      class: 'modal__title',
      text: content.title,
      attrs: { id: this.#titleId },
    });
    this.#dialog.setAttribute('aria-labelledby', this.#titleId);

    const closeButton = button('Fermer', {
      class: 'btn btn--small',
      label: 'Fermer la fenêtre',
      onClick: () => {
        this.#modal.close();
      },
    });

    replaceChildren(
      this.#dialog,
      el('div', { class: 'modal__head' }, titleNode, closeButton),
      el('div', { class: 'modal__body' }, ...content.body),
      el('div', { class: 'modal__foot' }, ...(content.actions ?? [])),
    );
  }

  /**
   * Question generique : l'appelant construit le corps et les actions, et
   * decide lui-meme avec quelle valeur la promesse se resout.
   *
   * Fermer par Echap, par la croix ou par le fond resout a `null` : une
   * boite fermee sans choix n'est jamais un choix.
   */
  ask<T>(build: (settle: (value: T) => void) => ModalContent): Promise<T | null> {
    return new Promise<T | null>((resolve) => {
      let settled = false;
      const settle = (value: T | null): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      const content = build((value) => {
        settle(value);
        this.#modal.close();
      });

      this.#render({
        ...content,
        actions: [
          ...(content.actions ?? []),
          button('Annuler', {
            class: 'btn',
            onClick: () => {
              settle(null);
              this.#modal.close();
            },
          }),
        ],
      });
      this.#modal.open();
      this.#onCloseOnce(() => {
        settle(null);
      });
    });
  }

  /**
   * Confirmation bloquante.
   *
   * Resout a `false` si l'utilisateur ferme par Echap ou par la croix : une
   * action destructrice ne doit jamais etre validee par defaut.
   */
  confirm(title: string, message: string, danger = false): Promise<boolean> {
    return new Promise<boolean>((resolve) => {
      let settled = false;
      const settle = (value: boolean): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      const cancel = button('Annuler', {
        class: 'btn',
        onClick: () => {
          settle(false);
          this.#modal.close();
        },
      });
      const accept = button(danger ? 'Confirmer la suppression' : 'Confirmer', {
        class: danger ? 'btn btn--danger' : 'btn btn--primary',
        onClick: () => {
          settle(true);
          this.#modal.close();
        },
      });

      this.#render({
        title,
        body: [el('p', { text: message })],
        actions: [cancel, accept],
      });
      this.#modal.open();
      // Le focus part sur « Annuler » : l'option sure est celle qu'on atteint
      // sans rien lire, et Entree ne doit jamais detruire par inadvertance.
      cancel.focus();
      this.#onCloseOnce(() => {
        settle(false);
      });
    });
  }

  /**
   * Demande une phrase de passe. Resout a `null` en cas d'annulation.
   *
   * `confirm` ajoute une seconde saisie. A n'activer qu'a la CREATION du
   * coffre : une faute de frappe y est irrecuperable, puisque la phrase n'est
   * stockee nulle part et qu'aucune entree en clair ne subsiste pour la
   * verifier. Au deverrouillage, au contraire, une erreur est simplement
   * refusee et l'utilisateur recommence : une confirmation n'y protegerait
   * rien et doublerait la saisie.
   */
  askPassphrase(
    title: string,
    message: string,
    options: { readonly confirm?: boolean } = {},
  ): Promise<string | null> {
    if (options.confirm !== true) {
      return this.#askInput({ title, message, label: 'Phrase de passe', secret: true });
    }
    return this.#askNewPassphrase(title, message);
  }

  /**
   * Creation de phrase de passe : deux saisies qui doivent concorder.
   *
   * La validation est faite ICI et non par `required` / `pattern` : la CSP
   * interdit `form-action`, il n'y a donc aucun `<form>` dans l'application
   * et la validation native du navigateur ne se declenche jamais.
   */
  #askNewPassphrase(title: string, message: string): Promise<string | null> {
    return new Promise<string | null>((resolve) => {
      let settled = false;
      const settle = (value: string | null): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      const field = (
        labelText: string,
        id: string,
      ): { readonly node: HTMLElement; readonly input: HTMLInputElement } => {
        const input = el('input', {
          class: 'input',
          attrs: { type: 'password', autocomplete: 'new-password', id },
        });
        const node = el(
          'div',
          { class: 'field' },
          el('label', { class: 'field__label', text: labelText, attrs: { for: id } }),
          input,
        );
        return { node, input };
      };

      const first = field('Phrase de passe', 'vault-passphrase');
      const second = field('Saisissez-la une seconde fois', 'vault-passphrase-confirm');

      // `role="alert"` et non `aria-live` sur un noeud deja present : le
      // message n'existe pas tant qu'il n'y a pas d'erreur, et un `alert`
      // insere est annonce, contrairement a une region creee a la volee.
      const error = el('p', { class: 'note note--warning', attrs: { role: 'alert' } });
      error.hidden = true;

      const fail = (text: string, focusOn: HTMLInputElement): void => {
        error.textContent = text;
        error.hidden = false;
        focusOn.focus();
      };

      const submit = (): void => {
        if (first.input.value === '') {
          fail('La phrase de passe ne peut pas être vide.', first.input);
          return;
        }
        if (first.input.value !== second.input.value) {
          // On vide la SECONDE seulement : retaper les deux a chaque faute de
          // frappe pousse a choisir une phrase courte.
          second.input.value = '';
          fail('Les deux saisies ne correspondent pas.', second.input);
          return;
        }
        settle(first.input.value);
        this.#modal.close();
      };

      for (const input of [first.input, second.input]) {
        input.addEventListener('keydown', (event) => {
          if (event.key !== 'Enter') return;
          event.preventDefault();
          submit();
        });
      }

      this.#render({
        title,
        body: [el('p', { text: message }), first.node, second.node, error],
        actions: [
          button('Annuler', {
            class: 'btn',
            onClick: () => {
              settle(null);
              this.#modal.close();
            },
          }),
          button('Valider', { class: 'btn btn--primary', onClick: submit }),
        ],
      });
      this.#modal.open();
      first.input.focus();
      this.#onCloseOnce(() => {
        settle(null);
      });
    });
  }

  /**
   * Demande une valeur texte. Remplace `window.prompt`, qui ne se met pas au
   * style de l'application, que certains contextes d'affichage desactivent, et
   * dont on ne maitrise ni l'etiquetage ni la restitution du focus.
   */
  askText(
    title: string,
    message: string,
    options: { readonly label: string; readonly value?: string } = { label: 'Valeur' },
  ): Promise<string | null> {
    return this.#askInput({
      title,
      message,
      label: options.label,
      secret: false,
      ...(options.value === undefined ? {} : { value: options.value }),
    });
  }

  #askInput(options: {
    readonly title: string;
    readonly message: string;
    readonly label: string;
    readonly secret: boolean;
    readonly value?: string;
  }): Promise<string | null> {
    const { title, message, label: labelText, secret } = options;
    return new Promise<string | null>((resolve) => {
      let settled = false;
      const settle = (value: string | null): void => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      const inputId = secret ? 'vault-passphrase' : 'modal-text-input';
      const input = el('input', {
        class: 'input',
        attrs: secret
          ? { type: 'password', autocomplete: 'current-password', id: inputId }
          : { type: 'text', autocomplete: 'off', id: inputId },
      });
      if (options.value !== undefined) input.value = options.value;
      const label = el('label', {
        class: 'field__label',
        text: labelText,
        attrs: { for: inputId },
      });

      const cancel = button('Annuler', {
        class: 'btn',
        onClick: () => {
          settle(null);
          this.#modal.close();
        },
      });
      const accept = button('Valider', {
        class: 'btn btn--primary',
        onClick: () => {
          settle(input.value);
          this.#modal.close();
        },
      });

      input.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter') return;
        event.preventDefault();
        settle(input.value);
        this.#modal.close();
      });

      this.#render({
        title,
        body: [el('p', { text: message }), el('div', { class: 'field' }, label, input)],
        actions: [cancel, accept],
      });
      this.#modal.open();
      input.focus();
      this.#onCloseOnce(() => {
        settle(null);
      });
    });
  }

  /**
   * Execute un rappel la prochaine fois que la boite se ferme, quelle que
   * soit la voie (Echap, croix, clic sur le fond).
   */
  #onCloseOnce(callback: () => void): void {
    const observer = new MutationObserver(() => {
      if (!this.#modal.isOpen) {
        observer.disconnect();
        callback();
      }
    });
    const overlay = this.#dialog.parentElement;
    if (overlay === null) return;
    observer.observe(overlay, { attributes: true, attributeFilter: ['hidden'] });
  }
}
