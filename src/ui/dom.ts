/**
 * Construction de noeuds DOM sans injection HTML.
 *
 * Tout passe par `createElement` et `createTextNode`. Il n'y a donc aucun
 * chemin par lequel du texte colle par l'utilisateur, ou une valeur relue du
 * stockage, puisse etre interprete comme du balisage. ESLint refuse par
 * ailleurs `innerHTML`, `outerHTML` et `insertAdjacentHTML` dans tout le
 * depot ; ce module est la raison pour laquelle on n'en a jamais besoin.
 */

/** Valeur d'attribut ; `false` et `undefined` retirent l'attribut. */
export type AttrValue = string | number | boolean | undefined;

export interface ElementOptions {
  readonly class?: string;
  readonly text?: string;
  readonly attrs?: Readonly<Record<string, AttrValue>>;
  readonly dataset?: Readonly<Record<string, string>>;
  /** Proprietes CSS posees via CSSOM : autorise sous `style-src 'self'`. */
  readonly css?: Readonly<Record<string, string>>;
}

export type Child = Node | string | null | undefined | false;

function appendChildren(parent: Node, children: readonly Child[]): void {
  for (const child of children) {
    if (child === null || child === undefined || child === false) continue;
    parent.appendChild(typeof child === 'string' ? document.createTextNode(child) : child);
  }
}

/** Cree un element, pose ses attributs, et y ajoute des enfants surs. */
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  options: ElementOptions = {},
  ...children: readonly Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);

  if (options.class !== undefined) node.className = options.class;
  if (options.text !== undefined) node.appendChild(document.createTextNode(options.text));

  for (const [name, value] of Object.entries(options.attrs ?? {})) {
    setAttr(node, name, value);
  }
  for (const [name, value] of Object.entries(options.dataset ?? {})) {
    node.dataset[name] = value;
  }
  // `setProperty` est une ecriture CSSOM, pas un attribut `style="..."` :
  // elle ne viole pas `style-src 'self'` sans `'unsafe-inline'`.
  for (const [property, value] of Object.entries(options.css ?? {})) {
    node.style.setProperty(property, value);
  }

  appendChildren(node, children);
  return node;
}

/** Pose ou retire un attribut selon la valeur. */
export function setAttr(node: Element, name: string, value: AttrValue): void {
  if (value === undefined || value === false) {
    node.removeAttribute(name);
    return;
  }
  node.setAttribute(name, value === true ? '' : String(value));
}

/** Remplace tout le contenu d'un element par de nouveaux enfants. */
export function replaceChildren(parent: Element, ...children: readonly Child[]): void {
  parent.replaceChildren();
  appendChildren(parent, children);
}

/** Raccourci de creation de bouton, avec ses attributs ARIA usuels. */
export interface ButtonOptions extends ElementOptions {
  readonly onClick?: (event: MouseEvent) => void;
  readonly pressed?: boolean;
  readonly label?: string;
}

export function button(text: string, options: ButtonOptions = {}): HTMLButtonElement {
  const node = el('button', {
    class: options.class ?? 'btn',
    text,
    ...(options.attrs === undefined ? {} : { attrs: options.attrs }),
    ...(options.dataset === undefined ? {} : { dataset: options.dataset }),
  });
  node.type = 'button';
  if (options.pressed !== undefined) node.setAttribute('aria-pressed', String(options.pressed));
  if (options.label !== undefined) node.setAttribute('aria-label', options.label);
  if (options.onClick !== undefined) node.addEventListener('click', options.onClick);
  return node;
}

/** Champ etiquete : `<label for>` explicite, jamais un placeholder seul. */
export function labelledField(
  id: string,
  labelText: string,
  control: HTMLElement,
  hint?: string,
  /**
   * Noeud reellement insere, quand le controle est enveloppe (editeur a
   * calque de surlignage, par exemple). L'identifiant et `aria-describedby`
   * restent poses sur le CONTROLE : un `<label for>` qui designerait le
   * conteneur ne serait associe a rien, celui-ci n'etant pas labelisable.
   */
  wrapper?: HTMLElement,
): HTMLElement {
  control.id = id;
  const children: Child[] = [
    el('label', { class: 'field__label', text: labelText, attrs: { for: id } }),
    wrapper ?? control,
  ];

  if (hint !== undefined) {
    const hintId = `${id}-hint`;
    control.setAttribute('aria-describedby', hintId);
    children.push(el('p', { class: 'muted', text: hint, attrs: { id: hintId } }));
  }
  return el('div', { class: 'field' }, ...children);
}

/** Selecteurs des elements susceptibles de recevoir le focus. */
const FOCUSABLE = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/** Elements focusables et visibles contenus dans `root`, dans l'ordre du DOM. */
export function focusableWithin(root: ParentNode): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter(
    (node) => node.getAttribute('aria-hidden') !== 'true' && !node.hasAttribute('hidden'),
  );
}
