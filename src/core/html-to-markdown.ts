/**
 * Conversion d'un collage HTML enrichi (Word, Outlook, Excel, page web) en
 * Markdown structure.
 *
 * C'est autant un module de securite qu'un module de confort : le HTML du
 * presse-papiers ne doit JAMAIS atteindre le DOM de l'application. Il est
 * analyse par `DOMParser.parseFromString(html, 'text/html')`, qui construit un
 * document inerte -- aucun script n'y est execute, aucune ressource n'y est
 * chargee -- et seule une CHAINE DE TEXTE en ressort. Aucun attribut n'est
 * recopie dans la sortie : les seuls lus sont `style` et `class` (pour
 * reconnaitre les pseudo-listes Word) et `href` (filtre par liste blanche de
 * schemes).
 *
 * Trois phases, volontairement separees :
 *  1. `prepare` elague l'arbre (commentaires, balises hors contenu, faux
 *     marqueurs de puce Word) et releve les metadonnees de liste Word ;
 *  2. `convert*` produit une liste de blocs abstraits ;
 *  3. `renderBlocks` ecrit le Markdown.
 *
 * La separation 2/3 est ce qui permet de traiter de la meme facon une vraie
 * liste `<ul>` et la pseudo-liste de paragraphes que Word emet a sa place : les
 * deux produisent des blocs `item`, et l'indentation comme la numerotation sont
 * calculees au rendu, sur la sequence complete.
 */

/** Options de conversion. */
export interface HtmlToMarkdownOptions {
  /** Parseur injectable, pour tester hors navigateur. Defaut : new DOMParser(). */
  readonly parser?: DOMParser;
}

/* ------------------------------------------------------------------ */
/* Constantes                                                          */
/* ------------------------------------------------------------------ */

const NODE_ELEMENT = 1;
const NODE_TEXT = 3;

/**
 * Espace insecable declare par point de code : le depot interdit tout
 * caractere invisible litteral dans le source (il rendrait le diff illisible).
 */
const NBSP = String.fromCodePoint(0x00a0);

/** Indentation Markdown d'un niveau de liste. */
const INDENT = '  ';

/**
 * Elements supprimes avec leur contenu. Deux familles :
 *  - hors contenu par nature (`script`, `style`, `meta`, `link`, `head`...) ;
 *  - interactif ou binaire, qui n'a aucune traduction Markdown (`input`,
 *    `canvas`, `svg`...). Les laisser produirait du texte parasite (libelles
 *    de boutons, valeurs de champs) sans rapport avec ce que l'utilisateur
 *    croit avoir copie.
 *
 * `form` n'y figure pas, volontairement : certaines pages enveloppent tout
 * leur corps dans un formulaire, et le supprimer effacerait le collage entier.
 * Il est traverse comme un bloc ordinaire ; seuls ses controles disparaissent.
 */
const DROPPED_TAGS = new Set([
  'script',
  'style',
  'meta',
  'link',
  'head',
  'title',
  'base',
  'noscript',
  'template',
  'iframe',
  'object',
  'embed',
  'param',
  'source',
  'track',
  'video',
  'audio',
  'canvas',
  'svg',
  'math',
  'input',
  'select',
  'option',
  'textarea',
  'button',
  'frame',
  'frameset',
  'applet',
  'col',
  'colgroup',
  'wbr',
  'xml',
]);

/**
 * Prefixes de pseudo-namespaces Office supprimes avec leur contenu : ilots XML
 * (`<o:OfficeDocumentSettings>`, `<w:WordDocument>`), VML (`<v:shape>`),
 * et surtout les `<o:p>` vides que Word insere dans chaque paragraphe.
 *
 * Les autres prefixes (`st1:`, les « smart tags » qui enveloppent un nom de
 * ville ou de personne) ne sont PAS dans cette liste : ils portent du vrai
 * texte. Ils sont simplement traverses, comme n'importe quel element inconnu.
 */
const DROPPED_NS_PREFIXES = ['o:', 'w:', 'v:', 'm:', 'x:'];

/** Elements qui ouvrent un bloc : ils interrompent le paragraphe courant. */
const BLOCK_TAGS = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'body',
  'caption',
  'center',
  'dd',
  'div',
  'dl',
  'dt',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hr',
  'html',
  'li',
  'main',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'tbody',
  'td',
  'tfoot',
  'th',
  'thead',
  'tr',
  'ul',
]);

/** Schemes autorises dans un lien. Tout le reste degrade en texte simple. */
const SAFE_SCHEMES = new Set(['http', 'https', 'mailto', 'tel', 'ftp']);

/**
 * Metadonnees d'une pseudo-liste Word relevees sur un paragraphe.
 * `level` est deja ramene a une base 0.
 */
interface WordListInfo {
  readonly level: number;
  readonly ordered: boolean;
}

type WordListMap = Map<Element, WordListInfo>;

/* ------------------------------------------------------------------ */
/* Blocs abstraits                                                     */
/* ------------------------------------------------------------------ */

interface HeadingBlock {
  readonly kind: 'heading';
  readonly level: number;
  readonly text: string;
}
interface ParagraphBlock {
  readonly kind: 'paragraph';
  readonly text: string;
}
interface ItemBlock {
  readonly kind: 'item';
  readonly level: number;
  readonly ordered: boolean;
  readonly text: string;
}
interface CodeBlock {
  readonly kind: 'code';
  readonly text: string;
}
interface QuoteBlock {
  readonly kind: 'quote';
  /** Markdown deja rendu du contenu cite ; le prefixe `>` est pose au rendu. */
  readonly text: string;
}
interface TableBlock {
  readonly kind: 'table';
  readonly rows: readonly (readonly string[])[];
}
interface RuleBlock {
  readonly kind: 'hr';
}

type Block =
  | HeadingBlock
  | ParagraphBlock
  | ItemBlock
  | CodeBlock
  | QuoteBlock
  | TableBlock
  | RuleBlock;

/* ------------------------------------------------------------------ */
/* API publique                                                        */
/* ------------------------------------------------------------------ */

/** Convertit un fragment HTML colle en Markdown. Ne renvoie jamais de HTML. */
export function htmlToMarkdown(html: string, options?: HtmlToMarkdownOptions): string {
  return renderBlocks(buildBlocks(html, options?.parser)).trim();
}

/**
 * Vrai si le presse-papiers contient un HTML qui vaut la peine d'etre converti.
 *
 * Deux sorties rapides avant tout parsing : une chaine vide, et une chaine sans
 * `<`, qui est du texte brut -- le presse-papiers porte alors deja une saveur
 * `text/plain` identique, et la convertir n'apporterait rien.
 *
 * Au-dela, on reutilise EXACTEMENT le meme moteur que `htmlToMarkdown` plutot
 * qu'un second analyseur a base d'expressions regulieres : deux chemins
 * distincts finiraient par diverger, et cette fonction mentirait sur ce que
 * la conversion produit reellement.
 *
 * La decision porte sur les blocs qui PORTENT du texte, et non sur le fait que
 * la sortie soit non vide : un `<hr>` seul rend `---`, et un tableau de
 * cellules vides rendrait une carcasse. Ni l'un ni l'autre ne justifie de
 * preferer le HTML a la saveur texte du presse-papiers.
 */
export function shouldConvertHtml(html: string): boolean {
  if (html.trim() === '') return false;
  if (!html.includes('<')) return false;
  return buildBlocks(html, undefined).some(carriesText);
}

/** Phases 0 a 2 : du HTML aux blocs abstraits. Partage par les deux exports. */
function buildBlocks(html: string, parser: DOMParser | undefined): Block[] {
  if (html === '') return [];

  const root = parseToRoot(html, parser);
  const wordLists: WordListMap = new Map();
  prepare(root, wordLists);

  const blocks: Block[] = [];
  convertContainer(root, wordLists, blocks);
  return blocks;
}

function carriesText(block: Block): boolean {
  switch (block.kind) {
    case 'heading':
    case 'paragraph':
    case 'item':
    case 'code':
    case 'quote':
      return block.text !== '';
    case 'table':
      // `convertTable` n'emet rien quand toutes les cellules sont vides.
      return true;
    case 'hr':
      return false;
  }
}

/* ------------------------------------------------------------------ */
/* Phase 0 : parsing                                                   */
/* ------------------------------------------------------------------ */

/**
 * Renvoie la racine a convertir.
 *
 * Un collage web peut etre un fragment sans `<html>` ni `<body>` : le parseur
 * en fabrique un, mais le `<body>` peut aussi rester vide (contenu entierement
 * place dans le `<head>`, par exemple un collage reduit a un `<style>`). On
 * retombe alors sur `documentElement`, qui existe toujours.
 */
function parseToRoot(html: string, parser: DOMParser | undefined): Element {
  const engine = parser ?? new DOMParser();
  const doc = engine.parseFromString(html, 'text/html');
  const body = doc.body;
  if (body.childNodes.length > 0) return body;
  return doc.documentElement;
}

/* ------------------------------------------------------------------ */
/* Phase 1 : elagage                                                   */
/* ------------------------------------------------------------------ */

const MSO_LIST_LEVEL = /mso-list\s*:\s*l\d+\s+level(\d+)/i;
const MSO_LIST_ANY = /mso-list\s*:/i;
const MSO_LIST_IGNORE = /mso-list\s*:\s*ignore/i;
const MSO_LIST_CLASS = /(?:^|\s)msolistparagraph/i;

/**
 * Elague `root` en place et releve les pseudo-listes Word.
 *
 * C'est l'UNIQUE endroit ou disparaissent les commentaires, et c'est
 * volontaire : le marcheur de la phase 2 renvoie le `textContent` de tout noeud
 * qui n'est ni texte ni element. Si cet elagage sautait, la charge d'un
 * commentaire conditionnel Office ressortirait telle quelle dans le Markdown.
 *
 * Les deux formes Office sont couvertes par la meme regle, parce que les deux
 * sont des noeuds commentaire apres analyse `text/html` :
 *  - « downlevel-hidden » `<!--[if gte mso 9]><xml>...</xml><![endif]-->` : un
 *    commentaire normal, dont la charge `<xml>` est le texte du commentaire ;
 *  - « downlevel-revealed » `<![if !supportLists]>...<![endif]>` : chaque
 *    marqueur devient un « bogus comment » (`<!` non suivi de `--` est consomme
 *    jusqu'au `>`), tandis que le contenu entre les deux reste du vrai DOM.
 */
function prepare(root: Element, wordLists: WordListMap): void {
  // Instantane : on retire des noeuds pendant l'iteration.
  for (const child of Array.from(root.childNodes)) {
    if (child.nodeType === NODE_TEXT) continue;

    const el = toElement(child);
    if (el === undefined) {
      // Commentaires (y compris conditionnels Office), sections CDATA,
      // instructions de traitement : rien de tout cela n'est du contenu.
      root.removeChild(child);
      continue;
    }

    const tag = el.localName;
    const style = el.getAttribute('style') ?? '';

    if (isDroppedTag(tag)) {
      root.removeChild(el);
      continue;
    }

    // Faux marqueur de puce Word : le `<span style='mso-list:Ignore'>` porte la
    // puce ou le numero que Word a dessine lui-meme. On le retire, mais pas
    // avant que `readWordList` l'ait lu pour deduire le type de liste.
    if (MSO_LIST_IGNORE.test(style)) {
      root.removeChild(el);
      continue;
    }

    if (tag === 'p' || tag === 'div') {
      const info = readWordList(el, style);
      if (info !== undefined) wordLists.set(el, info);
    }

    prepare(el, wordLists);

    // Plus personne n'a besoin de `style` : la sortie est du texte, et le
    // depot interdit toute remontee de style inline.
    el.removeAttribute('style');
  }
}

function isDroppedTag(tag: string): boolean {
  if (DROPPED_TAGS.has(tag)) return true;
  return DROPPED_NS_PREFIXES.some((prefix) => tag.startsWith(prefix));
}

/**
 * Reconnait un paragraphe de pseudo-liste Word.
 *
 * Word n'emet pas de `<ul>` / `<ol>` : il emet des paragraphes portant
 * `mso-list: lN levelM lfoK` dans leur style, la puce etant dessinee dans un
 * span `mso-list:Ignore` en tete. Le style est la source primaire ; la classe
 * `MsoListParagraph*` n'est qu'un repli, car toutes les listes Word ne la
 * portent pas (un paragraphe a puces peut rester `MsoNormal`).
 *
 * Le type de liste se deduit du marqueur retire : `1.`, `a.`, `i.` sont
 * ordonnes, `·`, `o`, `§`, `-` ne le sont pas. Le `o` de Word (puce en Courier
 * New) est ce qui impose d'exiger un delimiteur pour la forme alphabetique :
 * sans cela, `o` passerait pour la lettre « o » d'une liste ordonnee.
 */
function readWordList(el: Element, style: string): WordListInfo | undefined {
  const hasListStyle = MSO_LIST_ANY.test(style);
  const hasListClass = MSO_LIST_CLASS.test(el.getAttribute('class') ?? '');
  if (!hasListStyle && !hasListClass) return undefined;

  const matched = MSO_LIST_LEVEL.exec(style);
  const rawLevel = matched?.[1];
  // `levelM` est en base 1 ; en son absence on suppose le premier niveau.
  const level = rawLevel === undefined ? 0 : Number.parseInt(rawLevel, 10) - 1;

  return {
    level: Number.isFinite(level) && level > 0 ? level : 0,
    ordered: isOrderedMarker(findIgnoredMarker(el)),
  };
}

/** Texte du premier faux marqueur de puce trouve sous `el`, sinon `''`. */
function findIgnoredMarker(el: Element): string {
  for (const child of el.childNodes) {
    const candidate = toElement(child);
    if (candidate === undefined) continue;
    if (MSO_LIST_IGNORE.test(candidate.getAttribute('style') ?? '')) {
      return candidate.textContent;
    }
    const nested = findIgnoredMarker(candidate);
    if (nested !== '') return nested;
  }
  return '';
}

function isOrderedMarker(marker: string): boolean {
  const compact = stripSpaces(marker);
  if (compact === '') return false;
  // Chiffres : le delimiteur est optionnel (`1.`, `1)`, `1`), et la numerotation
  // multiniveau de Word est acceptee telle quelle (`1.1.`, `2.3.1`).
  if (/^\(?\d+(?:\.\d+)*[.)]?$/.test(compact)) return true;
  // Lettres et chiffres romains : delimiteur obligatoire, cf. la puce `o`.
  if (/^\(?[a-z]+[.)]$/i.test(compact)) return true;
  return false;
}

/** Retire espaces, insecables et tabulations d'une chaine. */
function stripSpaces(value: string): string {
  let out = '';
  for (const char of value) {
    if (char === ' ' || char === NBSP || char === '\t' || char === '\n' || char === '\r') continue;
    out += char;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Phase 2 : blocs                                                     */
/* ------------------------------------------------------------------ */

/**
 * Parcourt les enfants de `parent` en accumulant le contenu en ligne dans un
 * tampon, vide a chaque bloc rencontre.
 *
 * C'est ce tampon qui regle le cas Outlook : une cascade de `<div>` vides ne
 * produit aucun paragraphe, puisqu'un tampon vide n'est jamais emis.
 */
function convertContainer(parent: Node, wordLists: WordListMap, out: Block[]): void {
  let buffer = '';

  const flush = (): void => {
    const text = tidyBreaks(buffer.trim());
    buffer = '';
    if (text !== '') out.push({ kind: 'paragraph', text });
  };

  for (const child of parent.childNodes) {
    const el = toElement(child);
    if (el !== undefined) {
      if (BLOCK_TAGS.has(el.localName)) {
        flush();
        convertBlockElement(el, wordLists, out);
        continue;
      }
      // Enveloppe en ligne contenant des blocs : on la traverse sans rien en
      // faire. Google Docs enrobe tout un collage dans un
      // `<b style="font-weight:normal" id="docs-internal-guid-...">`, et Word
      // dans des `<span>` ; sans ce cas, `inline()` aplatirait titres, listes
      // et tableaux en un seul paragraphe gras, et les pseudo-listes Word
      // n'y seraient meme pas reconnues.
      if (hasBlockDescendant(el)) {
        flush();
        convertContainer(el, wordLists, out);
        continue;
      }
    }
    buffer = appendInline(buffer, inline(child, wordLists));
  }

  flush();
}

function hasBlockDescendant(el: Element): boolean {
  for (const child of el.childNodes) {
    const candidate = toElement(child);
    if (candidate === undefined) continue;
    if (BLOCK_TAGS.has(candidate.localName)) return true;
    if (hasBlockDescendant(candidate)) return true;
  }
  return false;
}

function convertBlockElement(el: Element, wordLists: WordListMap, out: Block[]): void {
  const tag = el.localName;

  switch (tag) {
    case 'h1':
    case 'h2':
    case 'h3':
    case 'h4':
    case 'h5':
    case 'h6': {
      const text = oneLine(inlineChildren(el, wordLists).trim());
      if (text !== '') {
        out.push({ kind: 'heading', level: Number.parseInt(tag.slice(1), 10), text });
      }
      return;
    }

    case 'ul':
    case 'ol':
      convertList(el, tag === 'ol', 0, wordLists, out);
      return;

    case 'li':
      // `<li>` orphelin (fragment colle au milieu d'une liste).
      convertListItem(el, false, 0, wordLists, out);
      return;

    case 'pre': {
      const text = codeText(el);
      if (text !== '') out.push({ kind: 'code', text });
      return;
    }

    case 'blockquote': {
      const inner: Block[] = [];
      convertContainer(el, wordLists, inner);
      const text = renderBlocks(inner).trim();
      if (text !== '') out.push({ kind: 'quote', text });
      return;
    }

    case 'table': {
      const table = convertTable(el, wordLists);
      if (table !== undefined) out.push(table);
      return;
    }

    case 'hr':
      out.push({ kind: 'hr' });
      return;

    case 'p':
    case 'div': {
      const info = wordLists.get(el);
      if (info !== undefined) {
        const text = oneLine(inlineChildren(el, wordLists).trim());
        if (text !== '') {
          out.push({ kind: 'item', level: info.level, ordered: info.ordered, text });
        }
        return;
      }
      convertContainer(el, wordLists, out);
      return;
    }

    default:
      convertContainer(el, wordLists, out);
      return;
  }
}

function convertList(
  listEl: Element,
  ordered: boolean,
  level: number,
  wordLists: WordListMap,
  out: Block[],
): void {
  for (const child of listEl.childNodes) {
    const el = toElement(child);
    if (el === undefined) continue;
    const tag = el.localName;
    if (tag === 'li') {
      convertListItem(el, ordered, level, wordLists, out);
    } else if (tag === 'ul' || tag === 'ol') {
      // Imbrication mal formee : `<ul>` enfant direct d'un `<ul>`.
      convertList(el, tag === 'ol', level + 1, wordLists, out);
    }
  }
}

function convertListItem(
  li: Element,
  ordered: boolean,
  level: number,
  wordLists: WordListMap,
  out: Block[],
): void {
  let buffer = '';
  const nested: Element[] = [];

  for (const child of li.childNodes) {
    const el = toElement(child);
    if (el !== undefined && (el.localName === 'ul' || el.localName === 'ol')) {
      nested.push(el);
      continue;
    }
    buffer = appendInline(buffer, inline(child, wordLists));
  }

  const text = oneLine(buffer.trim());
  if (text !== '') {
    out.push({ kind: 'item', level, ordered, text });
  }

  // Une puce vide ne doit pas consommer un niveau d'indentation : sans texte,
  // la sous-liste reste au niveau de son parent.
  const childLevel = text === '' ? level : level + 1;
  for (const sub of nested) {
    convertList(sub, sub.localName === 'ol', childLevel, wordLists, out);
  }
}

/**
 * Convertit un `<table>`. Excel colle des styles sur chaque cellule et n'emet
 * aucun `<th>` : la premiere ligne sert donc d'en-tete par defaut.
 */
function convertTable(tableEl: Element, wordLists: WordListMap): TableBlock | undefined {
  const rows: string[][] = [];
  let hasContent = false;

  for (const tr of collectRows(tableEl)) {
    const cells: string[] = [];
    for (const child of tr.childNodes) {
      const cell = toElement(child);
      if (cell === undefined) continue;
      if (cell.localName !== 'td' && cell.localName !== 'th') continue;
      const text = cellText(cell, wordLists);
      if (text !== '') hasContent = true;
      cells.push(text);
    }
    if (cells.length > 0) rows.push(cells);
  }

  // Une carcasse de cellules vides n'est pas du contenu : Outlook et Word en
  // emettent pour la mise en page.
  if (!hasContent) return undefined;
  return { kind: 'table', rows };
}

/**
 * Collecte les `<tr>` dans l'ordre du document sans descendre dans un tableau
 * imbrique : Word et Outlook emboitent des tableaux pour la mise en page, et
 * leurs lignes n'appartiennent pas a la table courante.
 */
function collectRows(node: Element): Element[] {
  const rows: Element[] = [];
  for (const child of node.childNodes) {
    const el = toElement(child);
    if (el === undefined) continue;
    const tag = el.localName;
    if (tag === 'tr') {
      rows.push(el);
    } else if (tag === 'thead' || tag === 'tbody' || tag === 'tfoot') {
      rows.push(...collectRows(el));
    }
  }
  return rows;
}

function cellText(cell: Element, wordLists: WordListMap): string {
  const raw = oneLine(inlineChildren(cell, wordLists).trim());
  // Un `|` litteral couperait la cellule en deux.
  return raw.split('|').join('\\|');
}

/* ------------------------------------------------------------------ */
/* Contenu en ligne                                                    */
/* ------------------------------------------------------------------ */

function inlineChildren(el: Element, wordLists: WordListMap): string {
  let out = '';
  for (const child of el.childNodes) out = appendInline(out, inline(child, wordLists));
  return out;
}

/**
 * Concatene deux fragments en ligne en fusionnant deux emphases adjacentes de
 * meme type.
 *
 * Word decoupe ses runs sans arret (`<b>Bon</b><b>jour</b>`), et `**Bon****jour**`
 * n'est pas une emphase valide en Markdown. `**Bonjour**` rend exactement ce
 * que l'auteur voyait.
 *
 * Deux garde-fous : un marqueur double ne fusionne qu'avec un marqueur double
 * (sinon `**gras**` suivi de `*italique*` se melangeraient), et un `*` precede
 * d'un antislash est un asterisque echappe du texte, pas un marqueur.
 */
function appendInline(out: string, piece: string): string {
  const endsBold = out.endsWith('**');
  const startsBold = piece.startsWith('**');

  if (endsBold && startsBold && !isEscapedMarker(out, 2)) {
    return out.slice(0, -2) + piece.slice(2);
  }
  if (
    !endsBold &&
    !startsBold &&
    out.endsWith('*') &&
    piece.startsWith('*') &&
    !isEscapedMarker(out, 1)
  ) {
    return out.slice(0, -1) + piece.slice(1);
  }
  return out + piece;
}

function isEscapedMarker(out: string, markerLength: number): boolean {
  return out[out.length - markerLength - 1] === '\\';
}

function inline(node: Node, wordLists: WordListMap): string {
  if (node.nodeType === NODE_TEXT) {
    return escapeMarkdown(normalizeText(node.textContent ?? ''));
  }

  const el = toElement(node);
  if (el === undefined) {
    // Seul garde-fou des noeuds non elements : la phase 1 les a retires. Si
    // elle sautait, la charge d'un commentaire conditionnel Office ressortirait
    // ici -- c'est exactement ce que le test de mutation verifie.
    return node.textContent ?? '';
  }

  switch (el.localName) {
    case 'br':
      return '\n';

    case 'b':
    case 'strong':
      return emphasize(inlineChildren(el, wordLists), '**');

    case 'i':
    case 'em':
    case 'cite':
    case 'dfn':
      return emphasize(inlineChildren(el, wordLists), '*');

    case 'code':
    case 'tt':
    case 'kbd':
    case 'samp':
    case 'var':
      return inlineCode(oneLine(normalizeText(el.textContent)).trim());

    case 'a':
      return link(el, wordLists);

    case 'img':
      return '';

    default: {
      const content = inlineChildren(el, wordLists);
      // Un bloc rencontre en contexte en ligne (un `<p>` ou un tableau de mise
      // en page dans une cellule Word) ne doit se souder ni a ce qui le precede
      // ni a ce qui le suit. Les espaces en trop sont replies par l'appelant.
      return BLOCK_TAGS.has(el.localName) ? ' ' + content + ' ' : content;
    }
  }
}

/**
 * Pose les marqueurs d'emphase en rejetant les blancs de bord a l'exterieur.
 *
 * Word emet constamment `<b>mot </b>suite` et `<b><span> </span></b>` :
 * `**mot **suite` n'est pas une emphase valide en Markdown, et `****` est du
 * bruit pur. On ne pose donc des marqueurs que s'il reste quelque chose entre.
 */
function emphasize(content: string, marker: string): string {
  const matched = /^(\s*)([\s\S]*?)(\s*)$/.exec(content);
  const lead = matched?.[1] ?? '';
  const core = matched?.[2] ?? '';
  const trail = matched?.[3] ?? '';
  if (core === '') return content === '' ? '' : ' ';
  return lead + marker + core + marker + trail;
}

/**
 * Code en ligne. Le delimiteur est plus long que la plus longue suite
 * d'accents graves du contenu, sinon le code se refermerait sur lui-meme.
 * Aucun echappement a l'interieur : c'est du code.
 */
function inlineCode(text: string): string {
  if (text === '') return '';
  const fence = '`'.repeat(longestBacktickRun(text) + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return fence + pad + text + pad + fence;
}

function longestBacktickRun(text: string): number {
  let longest = 0;
  let current = 0;
  for (const char of text) {
    if (char === '`') {
      current += 1;
      if (current > longest) longest = current;
    } else {
      current = 0;
    }
  }
  return longest;
}

function link(el: Element, wordLists: WordListMap): string {
  const text = inlineChildren(el, wordLists).trim();
  const href = safeUrl(el.getAttribute('href'));
  if (href === undefined || text === '') return text;
  // Parentheses ou blancs dans la cible : la forme `<...>` les autorise.
  const target = /[\s()]/.test(href) ? '<' + href + '>' : href;
  return '[' + oneLine(text) + '](' + target + ')';
}

/**
 * Filtre une cible de lien par liste blanche de schemes. Un `javascript:` ou un
 * `data:` colle depuis une page hostile ne doit pas survivre dans un Markdown
 * que l'utilisateur recopiera ailleurs.
 *
 * Les caracteres de controle sont retires avant l'examen du scheme, comme le
 * fait le navigateur : sans cela, un `java&#9;script:` passerait pour un scheme
 * inconnu ici et redeviendrait un `javascript:` a l'usage. Le filtrage se fait
 * par code de caractere : une classe `\x00-\x1f` declencherait
 * `no-control-regex`.
 *
 * Seuls les controles sautent, pas les espaces : une cible comme
 * `/mon fichier.pdf` est legitime, et `link()` l'encadre alors de `<...>`.
 */
function safeUrl(raw: string | null): string | undefined {
  if (raw === null) return undefined;

  let cleaned = '';
  for (const char of raw) {
    const code = char.codePointAt(0) ?? 0;
    if (code < 0x20 || code === 0x7f) continue;
    cleaned += char;
  }
  cleaned = cleaned.trim();
  if (cleaned === '') return undefined;

  const colon = cleaned.indexOf(':');
  if (colon < 0) return cleaned; // relatif, ancre, chemin
  const slash = cleaned.indexOf('/');
  const query = cleaned.indexOf('?');
  const hash = cleaned.indexOf('#');
  // Un `:` apparu apres un `/`, un `?` ou un `#` fait partie du chemin.
  if (
    (slash >= 0 && slash < colon) ||
    (query >= 0 && query < colon) ||
    (hash >= 0 && hash < colon)
  ) {
    return cleaned;
  }

  const scheme = cleaned.slice(0, colon).toLowerCase();
  return SAFE_SCHEMES.has(scheme) ? cleaned : undefined;
}

/* ------------------------------------------------------------------ */
/* Normalisation du texte                                              */
/* ------------------------------------------------------------------ */

/**
 * Normalise un noeud texte : insecables puis blancs ASCII.
 *
 * Word et Outlook coupent leurs lignes a l'interieur des paragraphes et entre
 * les balises en ligne ; sans repliage des suites de blancs, le Markdown
 * heriterait de ces retours a la ligne arbitraires. Le `\n` que produit un
 * `<br>` est ajoute APRES cette normalisation : il survit.
 */
function normalizeText(raw: string): string {
  return collapseAsciiSpaces(normalizeNbsp(raw));
}

/**
 * Replie les suites d'insecables en un espace simple, mais CONSERVE une
 * insecable isolee entre deux mots : c'est une intention typographique
 * francaise (« 10 h », « Mme Dupont »), pas du remplissage Word.
 *
 * Les rafales, elles, sont du remplissage : Word indente ses faux retraits avec
 * des `&nbsp;` en serie, et Outlook en seme entre les mots.
 */
function normalizeNbsp(raw: string): string {
  let out = '';
  let i = 0;
  while (i < raw.length) {
    const char = raw[i] ?? '';
    if (char !== NBSP) {
      out += char;
      i += 1;
      continue;
    }
    let end = i;
    while (end < raw.length && raw[end] === NBSP) end += 1;
    const isolated = end - i === 1;
    const before = i > 0 ? raw[i - 1] : undefined;
    const after = end < raw.length ? raw[end] : undefined;
    out += isolated && isWordLike(before) && isWordLike(after) ? NBSP : ' ';
    i = end;
  }
  return out;
}

const WORD_LIKE = /[\p{L}\p{N}]/u;

function isWordLike(char: string | undefined): boolean {
  return char !== undefined && WORD_LIKE.test(char);
}

/** Replie les suites de blancs ASCII en un espace simple. */
function collapseAsciiSpaces(raw: string): string {
  let out = '';
  let pending = false;
  for (const char of raw) {
    if (char === ' ' || char === '\t' || char === '\n' || char === '\r' || char === '\f') {
      pending = true;
      continue;
    }
    if (pending) out += ' ';
    pending = false;
    out += char;
  }
  if (pending) out += ' ';
  return out;
}

/** Ecrase les retours a la ligne : une puce, un titre ou une cellule tient sur une ligne. */
function oneLine(text: string): string {
  return collapseAsciiSpaces(text).trim();
}

/**
 * Nettoie les bords de chaque ligne d'un paragraphe.
 *
 * Un `<br>` suivi d'un retour a la ligne du source (`<br>\nMarie`, systematique
 * chez Outlook) laisserait sinon un espace en tete de la ligne suivante.
 */
function tidyBreaks(text: string): string {
  return text
    .split('\n')
    .map((line) => collapseAsciiSpaces(line).trim())
    .join('\n');
}

/**
 * Echappe les caracteres actifs en Markdown pour qu'un collage ne fabrique pas
 * de faux formatage. Jamais appele dans un bloc de code.
 *
 * `<` est echappe quand il ouvre ce qui ressemble a une balise : un collage
 * contenant `&lt;script&gt;` ressort en texte `<script>`, qui redeviendrait du
 * HTML actif si ce Markdown etait un jour rendu ailleurs. `a < b` n'est pas
 * touche, pour ne pas abimer un texte ordinaire.
 */
function escapeMarkdown(text: string): string {
  let out = '';
  let index = 0;
  for (const char of text) {
    if (char === '\\' || char === '`' || char === '*' || char === '_' || char === '[' || char === ']') {
      out += '\\';
    } else if (char === '<' && looksLikeTagStart(text, index)) {
      out += '\\';
    }
    out += char;
    index += char.length;
  }
  return out;
}

function looksLikeTagStart(text: string, index: number): boolean {
  const next = text[index + 1];
  if (next === undefined) return false;
  return next === '/' || next === '!' || next === '?' || /[a-z]/i.test(next);
}

/* ------------------------------------------------------------------ */
/* Phase 3 : rendu                                                     */
/* ------------------------------------------------------------------ */

function renderBlocks(blocks: readonly Block[]): string {
  const chunks: string[] = [];
  let i = 0;

  while (i < blocks.length) {
    const block = blocks[i];
    if (block === undefined) break;

    if (block.kind === 'item') {
      // Une sequence de puces contigues forme une seule liste : c'est au niveau
      // de la sequence que l'indentation et la numerotation ont un sens.
      const run: ItemBlock[] = [];
      while (i < blocks.length) {
        const next = blocks[i];
        if (next?.kind !== 'item') break;
        run.push(next);
        i += 1;
      }
      chunks.push(renderItems(run));
      continue;
    }

    chunks.push(renderBlock(block));
    i += 1;
  }

  return chunks.join('\n\n');
}

/**
 * Rend une liste.
 *
 * Deux normalisations indispensables sur les niveaux Word :
 *  - on soustrait le minimum de la sequence, car une selection partielle peut
 *    commencer a `level3` ; une indentation de 4 espaces serait lue par
 *    Markdown comme un bloc de code ;
 *  - on interdit de sauter plus d'un niveau a la fois, pour la meme raison.
 *
 * Les compteurs sont tronques a chaque remontee de niveau : une sous-liste
 * recommence a 1 lorsqu'on y entre de nouveau. Un changement de type a un
 * niveau donne le remet aussi a zero -- c'est ce qui fait repartir de 1 une
 * liste numerotee qui suit une liste a puces.
 *
 * Limite assumee : deux listes numerotees Word distinctes (`lfo1` puis `lfo2`)
 * collees l'une derriere l'autre sans changement de type continuent la meme
 * numerotation. Il faudrait suivre l'identifiant de liste pour les separer, ce
 * que ne justifie pas le gain.
 */
function renderItems(run: readonly ItemBlock[]): string {
  let base = Number.MAX_SAFE_INTEGER;
  for (const item of run) if (item.level < base) base = item.level;

  const counters: number[] = [];
  const kinds: boolean[] = [];
  const lines: string[] = [];
  let previous = -1;

  for (const item of run) {
    const level = Math.min(Math.max(item.level - base, 0), previous + 1);
    counters.length = level + 1;
    kinds.length = level + 1;

    const switched = kinds[level] !== item.ordered;
    if (switched) {
      counters[level] = 0;
      kinds[level] = item.ordered;
    }
    // Au niveau de base, un changement de type ouvre une autre liste : la ligne
    // vide empeche Markdown de recoller les deux en une seule.
    if (switched && level === 0 && lines.length > 0) lines.push('');

    const index = (counters[level] ?? 0) + 1;
    counters[level] = index;
    const marker = item.ordered ? String(index) + '.' : '-';
    lines.push(INDENT.repeat(level) + marker + ' ' + item.text);
    previous = level;
  }

  return lines.join('\n');
}

function renderBlock(block: Block): string {
  switch (block.kind) {
    case 'heading':
      return '#'.repeat(Math.min(Math.max(block.level, 1), 6)) + ' ' + block.text;

    case 'paragraph':
      return block.text;

    case 'item':
      return renderItems([block]);

    case 'code': {
      const fence = '`'.repeat(Math.max(longestBacktickRun(block.text) + 1, 3));
      return fence + '\n' + block.text + '\n' + fence;
    }

    case 'quote':
      return block.text
        .split('\n')
        .map((line) => (line === '' ? '>' : '> ' + line))
        .join('\n');

    case 'table':
      return renderTable(block.rows);

    case 'hr':
      return '---';
  }
}

function renderTable(rows: readonly (readonly string[])[]): string {
  let columns = 0;
  for (const row of rows) if (row.length > columns) columns = row.length;

  const lines: string[] = [];
  rows.forEach((row, rowIndex) => {
    const cells: string[] = [];
    for (let column = 0; column < columns; column += 1) cells.push(row[column] ?? '');
    lines.push('| ' + cells.join(' | ') + ' |');
    if (rowIndex === 0) {
      // Excel n'emet aucun `<th>` : la premiere ligne devient l'en-tete.
      lines.push('| ' + new Array<string>(columns).fill('---').join(' | ') + ' |');
    }
  });

  return lines.join('\n');
}

/** Contenu brut d'un `<pre>` : ni echappement, ni repliage des blancs. */
function codeText(el: Element): string {
  const raw = el.textContent;
  let out = '';
  for (const char of raw) {
    if (char === '\r') continue;
    out += char === NBSP ? ' ' : char;
  }
  // On ne retire que les lignes vides de bord, pas l'indentation.
  return out.replace(/^\n+/, '').replace(/\s+$/, '');
}

/* ------------------------------------------------------------------ */
/* Utilitaires                                                         */
/* ------------------------------------------------------------------ */

/**
 * Narrowing vers `Element` par `nodeType` et non par `instanceof` : un parseur
 * injecte peut venir d'un autre realm, ou `instanceof Element` serait faux.
 */
function toElement(node: Node): Element | undefined {
  if (node.nodeType !== NODE_ELEMENT) return undefined;
  return node as Element;
}
