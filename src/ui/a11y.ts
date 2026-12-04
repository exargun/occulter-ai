/**
 * Accessibilite : region d'annonce et modales.
 *
 * ## Pourquoi pas `<dialog>.showModal()`
 *
 * L'element natif offrirait le piege de focus, Echap et la couche superieure
 * gratuitement. Mais jsdom ne l'implemente pas (verifie sous Vitest 5 :
 * `showModal` est `undefined`), si bien qu'un test de piege de focus
 * n'exercerait qu'un bouchon. On ecrit donc le piege, Echap et la restitution
 * du focus a la main : c'est exactement ce que le cahier des charges decrit,
 * et c'est testable.
 *
 * L'arriere-plan recoit `inert` ET `aria-hidden` : `aria-modal` seul ne
 * retire pas le contenu de l'ordre de tabulation sur tous les navigateurs.
 */

import { focusableWithin } from './dom.ts';

/**
 * Rectangle reduit a ce dont le placement du bandeau a besoin.
 *
 * On ne prend pas `DOMRect` : la decision est une affaire de nombres, et une
 * fonction pure se teste avec les coordonnees RELEVEES dans le navigateur
 * plutot qu'avec des rectangles tous nuls, ce que jsdom renvoie faute de
 * moteur de rendu.
 */
export interface Band {
  readonly top: number;
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
}

function overlaps(a: Band, b: Band): boolean {
  return !(a.right <= b.left || a.left >= b.right || a.bottom <= b.top || a.top >= b.bottom);
}

/**
 * Cote ou poser le bandeau de retour pour masquer le moins de controles.
 *
 * Mesure du 27 novembre 2026 : colle en bas, le bandeau recouvrait quatre
 * boutons d'action du panneau de candidats -- dont ceux de la ligne qu'il
 * venait d'annoncer. Un controle qui a le focus et que l'on masque, c'est le
 * critere WCAG 2.2 - 2.4.11.
 *
 * Le bas reste le defaut : il ne bascule que s'il y a strictement moins a
 * masquer en haut, pour qu'une egalite ne fasse pas sautiller le bandeau.
 */
export function chooseFeedbackAnchor(
  bottomBand: Band,
  topBand: Band,
  obstacles: readonly Band[],
  focused: Band | null = null,
): 'top' | 'bottom' {
  // Le controle qui a le FOCUS prime sur le simple decompte : c'est lui que
  // la norme protege, et un seul controle focalise masque en bas pese plus
  // lourd que trois controles inertes masques en haut.
  if (focused !== null) {
    const blocksBottom = overlaps(focused, bottomBand);
    const blocksTop = overlaps(focused, topBand);
    if (blocksBottom && !blocksTop) return 'top';
    if (blocksTop && !blocksBottom) return 'bottom';
  }

  const atBottom = obstacles.filter((obstacle) => overlaps(obstacle, bottomBand)).length;
  if (atBottom === 0) return 'bottom';
  const atTop = obstacles.filter((obstacle) => overlaps(obstacle, topBand)).length;
  return atTop < atBottom ? 'top' : 'bottom';
}

/**
 * Region d'annonce unique, presente des le chargement.
 *
 * Une region `aria-live` creee au moment de l'annonce n'est pas lue : les
 * technologies d'assistance doivent l'avoir observee avant qu'elle change.
 * Elle ne sert qu'aux RESULTATS d'action (copie, analyse, purge, coffre),
 * jamais aux compteurs mis a jour a chaque frappe, qui noieraient
 * l'utilisateur sous les annonces.
 */
export class Announcer {
  readonly #polite: HTMLElement;
  readonly #assertive: HTMLElement;
  /**
   * Relais VISIBLE du meme message.
   *
   * Les regions `aria-live` sont masquees visuellement : sans ce relais, un
   * utilisateur voyant n'a aucun retour quand une copie reussit, quand une
   * phrase de passe est refusee ou quand un import est rejete. Il n'a PAS
   * d'attribut `aria-live` : la region cachee s'en charge deja, et doubler
   * provoquerait une double lecture.
   */
  readonly #visible: HTMLElement | null;
  #lastMessage = '';
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(polite: HTMLElement, assertive: HTMLElement, visible: HTMLElement | null = null) {
    this.#polite = polite;
    this.#assertive = assertive;
    this.#visible = visible;

    // Le bandeau se replace quand le focus se deplace : c'est le controle qui
    // a le focus qu'il ne doit surtout pas masquer.
    if (visible !== null) {
      visible.ownerDocument.addEventListener('focusin', () => {
        this.place();
      });
    }
  }

  /** Annonce sans interrompre la lecture en cours. */
  announce(message: string): void {
    this.#write(this.#polite, message, false);
  }

  /** Annonce une erreur ou une action destructrice : interrompt la lecture. */
  alert(message: string): void {
    this.#write(this.#assertive, message, true);
  }

  #write(region: HTMLElement, message: string, isError: boolean): void {
    // Un message identique au precedent ne declenche aucune annonce : on
    // vide d'abord la region pour forcer une mutation observable.
    if (message === this.#lastMessage) region.textContent = '';
    region.textContent = message;
    this.#lastMessage = message;

    const visible = this.#visible;
    if (visible === null) return;
    visible.textContent = message;
    visible.hidden = false;
    visible.dataset['tone'] = isError ? 'error' : 'info';
    // Une seule passe suffit : `place()` lit `getBoundingClientRect()`, ce
    // qui force le recalcul de la mise en page. Une deuxieme passe a la
    // frame suivante a ete essayee puis retiree -- sur deux actions qui
    // changent la mise en page (masquer l'apercu, « Tout baliser »), elle
    // donnait exactement le meme ancrage.
    this.place();

    // Une erreur reste affichee : elle demande une decision. Une
    // confirmation s'efface, pour ne pas laisser croire qu'elle vaut encore
    // pour l'action suivante.
    clearTimeout(this.#timer);
    if (!isError) {
      this.#timer = setTimeout(() => {
        visible.hidden = true;
      }, 6000);
    }
  }

  /**
   * Repose le bandeau du cote qui masque le moins de controles.
   *
   * On remet d'abord l'ancrage bas pour mesurer toujours depuis le meme
   * etat, sinon la bascule precedente fausserait la suivante. Aucune peinture
   * n'a lieu entre les deux ecritures : pas de clignotement.
   */
  place(): void {
    const visible = this.#visible;
    if (visible === null || visible.hidden) return;

    delete visible.dataset['anchor'];
    const own = visible.getBoundingClientRect();
    // Sans moteur de rendu, tous les rectangles valent zero : il n'y a rien a
    // arbitrer et l'ancrage bas, celui du style, reste en place.
    if (own.height === 0) return;

    const view = visible.ownerDocument.defaultView;
    if (view === null) return;
    const gutter = Math.max(0, view.innerHeight - own.bottom);
    const bottomBand: Band = {
      top: own.top,
      bottom: own.bottom,
      left: own.left,
      right: own.right,
    };
    const topBand: Band = {
      top: gutter,
      bottom: gutter + own.height,
      left: own.left,
      right: own.right,
    };

    const obstacles = focusableWithin(visible.ownerDocument)
      .filter((node) => !visible.contains(node))
      .map((node) => node.getBoundingClientRect())
      .filter((rect) => rect.height > 0);

    const active = visible.ownerDocument.activeElement;
    const focused =
      active instanceof HTMLElement &&
      active !== visible.ownerDocument.body &&
      !visible.contains(active)
        ? active.getBoundingClientRect()
        : null;
    const focusedBand =
      focused === null || focused.height === 0
        ? null
        : { top: focused.top, bottom: focused.bottom, left: focused.left, right: focused.right };

    if (chooseFeedbackAnchor(bottomBand, topBand, obstacles, focusedBand) === 'top') {
      visible.dataset['anchor'] = 'top';
    }
  }

  /** Efface le retour visible. L'historique vocal, lui, n'a pas a l'etre. */
  clearVisible(): void {
    clearTimeout(this.#timer);
    if (this.#visible !== null) this.#visible.hidden = true;
  }

  /** Dernier message annonce, pour les tests. */
  get lastMessage(): string {
    return this.#lastMessage;
  }
}

export interface ModalOptions {
  readonly overlay: HTMLElement;
  readonly dialog: HTMLElement;
  /** Elements mis hors d'atteinte pendant l'ouverture (header, main, footer). */
  readonly background: readonly HTMLElement[];
}

/**
 * Modale accessible : `role="dialog"`, `aria-modal`, piege de focus, Echap,
 * restitution du focus sur le declencheur.
 */
export class Modal {
  readonly #overlay: HTMLElement;
  readonly #dialog: HTMLElement;
  readonly #background: readonly HTMLElement[];
  #opener: HTMLElement | null = null;
  #open = false;

  readonly #onKeydown = (event: KeyboardEvent): void => {
    if (!this.#open) return;

    if (event.key === 'Escape') {
      event.preventDefault();
      this.close();
      return;
    }
    if (event.key !== 'Tab') return;

    const focusable = focusableWithin(this.#dialog);
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (first === undefined || last === undefined) {
      // Modale sans element focusable : on garde le focus sur le conteneur
      // plutot que de laisser Tab rendre la main a l'arriere-plan.
      event.preventDefault();
      this.#dialog.focus();
      return;
    }

    const active = document.activeElement;
    if (event.shiftKey && (active === first || !this.#dialog.contains(active))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  constructor(options: ModalOptions) {
    this.#overlay = options.overlay;
    this.#dialog = options.dialog;
    this.#background = options.background;

    this.#dialog.setAttribute('role', 'dialog');
    this.#dialog.setAttribute('aria-modal', 'true');
    this.#dialog.tabIndex = -1;
    this.#overlay.hidden = true;

    // Un clic sur le fond ferme, mais pas un clic dans la boite.
    this.#overlay.addEventListener('mousedown', (event) => {
      if (event.target === this.#overlay) this.close();
    });
    document.addEventListener('keydown', this.#onKeydown);
  }

  get isOpen(): boolean {
    return this.#open;
  }

  /** Ouvre la modale et memorise le declencheur pour lui rendre le focus. */
  open(opener?: HTMLElement | null): void {
    if (this.#open) return;
    this.#opener =
      opener ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);

    this.#overlay.hidden = false;
    this.#open = true;
    for (const node of this.#background) {
      node.setAttribute('inert', '');
      node.setAttribute('aria-hidden', 'true');
    }

    const first = focusableWithin(this.#dialog)[0];
    (first ?? this.#dialog).focus();
  }

  close(): void {
    if (!this.#open) return;
    this.#overlay.hidden = true;
    this.#open = false;
    for (const node of this.#background) {
      node.removeAttribute('inert');
      node.removeAttribute('aria-hidden');
    }
    this.#opener?.focus();
    this.#opener = null;
  }

  /** Detache les ecouteurs globaux. Utilise par les tests. */
  destroy(): void {
    document.removeEventListener('keydown', this.#onKeydown);
  }
}

/**
 * Raccourci clavier avec modificateurs.
 *
 * On compare `event.code` et non `event.key` : avec Alt enfonce, certaines
 * dispositions (AZERTY, QWERTZ) produisent un `key` different de la lettre
 * imprimee sur la touche, et le raccourci deviendrait injoignable.
 *
 * Aucun raccourci sur touche unique : WCAG 2.1.4 l'interdit sans mecanisme
 * de desactivation.
 */
export function matchesShortcut(event: KeyboardEvent, code: string): boolean {
  return event.altKey && event.shiftKey && !event.ctrlKey && !event.metaKey && event.code === code;
}
