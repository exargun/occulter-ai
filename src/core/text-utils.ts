/**
 * Primitives de texte partagees par le moteur d'anonymisation.
 *
 * Deux problemes y sont resolus une fois pour toutes :
 *  1. le repliage casse/accents doit rester reversible -- on conserve une
 *     table d'offsets vers le texte d'origine pour que le texte non remplace
 *     ressorte identique au caractere pres ;
 *  2. les bornes de mots doivent etre Unicode et inclure `_`, sinon une entree
 *     `REF` viendrait mordre le jeton `[REF_1]` deja genere.
 */

/** Options de repliage appliquees a la fois au texte et au motif cherche. */
export interface FoldOptions {
  /** Ignorer la casse (actif par defaut cote registre). */
  readonly caseInsensitive: boolean;
  /** Ignorer les diacritiques via decomposition NFD. */
  readonly accentInsensitive: boolean;
}

/**
 * Texte replie + table d'offsets.
 * `offsets[k]` est l'index, dans le texte d'origine, du caractere replie `k`.
 * `offsets` contient une sentinelle finale egale a la longueur d'origine, ce
 * qui permet de convertir une borne de fin sans cas particulier.
 */
export interface FoldedText {
  readonly folded: string;
  readonly offsets: readonly number[];
  readonly source: string;
}

const COMBINING_MARKS = /\p{M}/gu;

/**
 * Replie `text` caractere par caractere en conservant l'alignement.
 *
 * Le repliage se fait par point de code et non sur la chaine entiere : un
 * `toLowerCase()` global peut changer la longueur (`ß` -> `ss`, `İ` -> `i̇`)
 * et detruirait l'alignement sans cette table.
 */
export function foldText(text: string, options: FoldOptions): FoldedText {
  if (!options.caseInsensitive && !options.accentInsensitive) {
    const offsets = new Array<number>(text.length + 1);
    for (let i = 0; i <= text.length; i += 1) offsets[i] = i;
    return { folded: text, offsets, source: text };
  }

  let folded = '';
  const offsets: number[] = [];

  for (let i = 0; i < text.length; ) {
    const codePoint = text.codePointAt(i);
    /* c8 ignore next */
    if (codePoint === undefined) break;
    const unit = String.fromCodePoint(codePoint);
    const width = unit.length;

    let piece = unit;
    if (options.caseInsensitive) piece = piece.toLowerCase();
    if (options.accentInsensitive) {
      piece = piece.normalize('NFD').replace(COMBINING_MARKS, '');
    }

    for (const char of piece) {
      folded += char;
      offsets.push(i);
    }
    i += width;
  }

  offsets.push(text.length);
  return { folded, offsets, source: text };
}

/** Convertit une borne exprimee dans l'espace replie vers le texte d'origine. */
export function toSourceOffset(folded: FoldedText, foldedIndex: number): number {
  return folded.offsets[foldedIndex] ?? folded.source.length;
}

/**
 * Caractere « de mot » au sens des bornes de remplacement.
 *
 * Inclut `_` volontairement : c'est ce qui empeche une entree de valeur `REF`
 * de matcher a l'interieur du jeton `[REF_1]`. Exclut l'apostrophe droite et
 * typographique, pour que `Orange` soit detecte dans l'elision `d'Orange`.
 */
const WORD_CHAR = /[\p{L}\p{N}_]/u;

export function isWordChar(char: string | undefined): boolean {
  return char !== undefined && WORD_CHAR.test(char);
}

/**
 * Vrai si l'intervalle `[start, end)` de `text` est delimite par des bornes de
 * mot de chaque cote. `require` permet de relacher une borne quand la valeur
 * cherchee commence ou finit elle-meme par un caractere non alphanumerique.
 */
export function hasWordBoundaries(
  text: string,
  start: number,
  end: number,
  require: { readonly start: boolean; readonly end: boolean } = {
    start: true,
    end: true,
  },
): boolean {
  if (require.start) {
    const before = start > 0 ? text[start - 1] : undefined;
    if (isWordChar(before)) return false;
  }
  if (require.end) {
    const after = end < text.length ? text[end] : undefined;
    if (isWordChar(after)) return false;
  }
  return true;
}

/**
 * Indique de quel cote une borne de mot a un sens pour cette valeur.
 *
 * Une valeur comme `+33 1 02 03 04 05` commence par `+` : exiger une borne de
 * mot avant elle est sans objet, et l'exiger quand meme ne changerait rien ;
 * mais une valeur comme `(Acme)` finirait par ne jamais matcher.
 */
export function boundaryRequirement(value: string): {
  readonly start: boolean;
  readonly end: boolean;
} {
  return {
    start: isWordChar(value[0]),
    end: isWordChar(value[value.length - 1]),
  };
}

/**
 * Marque combinante : un accent decompose, qui n'est pas un caractere « de mot »
 * mais qui ne doit jamais etre separe de la lettre qu'il decore.
 *
 * Sans cela, etendre une selection sur `Chloe` + U+0301 (forme NFD de
 * « Chloé ») s'arreterait apres le `e` et produirait une valeur amputee de son
 * accent.
 */
// Volontairement distincte de `COMBINING_MARKS` plus haut, qui porte le drapeau
// global : `.test()` sur une regex globale avance `lastIndex` entre les appels
// et renvoie alternativement vrai et faux sur la meme entree.
const COMBINING_MARK = /\p{M}/u;

function continuesWord(char: string | undefined): boolean {
  return char !== undefined && (isWordChar(char) || COMBINING_MARK.test(char));
}

/**
 * Etend une selection aux mots entiers qu'elle entame.
 *
 * ## Le defaut que cette fonction repare
 *
 * Un surlignage a la souris rate facilement une lettre. Mesure du 28 novembre
 * 2026, sur « Dossier de Camille Roy » : selectionner `amille Ro` cree une
 * entree au registre, annonce « amille Ro balise en [PRENOM_1] », CONSOMME
 * definitivement l'indice 1 de la categorie -- et ne masque RIEN. Le moteur
 * exige des bornes de mot (`hasWordBoundaries`), donc une valeur qui commence
 * ou finit au milieu d'un mot ne peut pas matcher sa propre occurrence.
 *
 * Les signaux existent : le compteur de la zone reste a `0 balise` et la carte
 * affiche `0 occ.`. Ils sont faibles, et l'annonce les contredit. Pour un outil
 * dont la promesse est qu'aucune donnee ne parte, une balise qui ne masque pas
 * est le pire mode de defaillance.
 *
 * ## Ce qu'elle fait, et ce qu'elle ne fait pas
 *
 * Elle n'etend QUE les bords qui tombent a l'interieur d'un mot. Un bord deja
 * sur une frontiere n'est pas touche : selectionner exactement `Camille Roy`
 * ne doit rien changer, sinon la fonction mangerait la ponctuation voisine.
 *
 * La definition du mot est celle du MOTEUR (`isWordChar`) : suite de lettres,
 * chiffres et `_`, l'apostrophe droite et typographique faisant frontiere. Elle
 * doit le rester : une selection etendue selon une autre regle que celle du
 * remplacement produirait a nouveau des valeurs qui ne matchent pas.
 *
 * Les espaces de bordure sont d'abord retires, pour qu'une selection
 * ` Camille ` ne soit pas etendue au mot precedent.
 */
export function snapToWords(
  text: string,
  start: number,
  end: number,
): { readonly start: number; readonly end: number } {
  let a = Math.max(0, Math.min(start, text.length));
  let b = Math.max(0, Math.min(end, text.length));
  if (a > b) [a, b] = [b, a];

  // 1. Retirer les espaces de bordure.
  while (a < b && /\s/u.test(text[a] ?? '')) a += 1;
  while (b > a && /\s/u.test(text[b - 1] ?? '')) b -= 1;
  if (a === b) return { start: a, end: b };

  /*
   * 2. Le bord gauche tombe-t-il sur un caractere de mot ? Si oui, remonter au
   *    debut de ce mot.
   *
   *    La garde porte sur `text[a]` et PAS sur `text[a - 1]` : tester aussi le
   *    caractere precedent serait redondant avec la boucle, qui ne fait rien
   *    quand il n'est pas un caractere de mot. Verifie par mutation -- la
   *    retirer ne faisait echouer aucun test, parce qu'elle ne servait a rien.
   *
   *    `text[a]` en revanche porte : selectionner `, 42` dans `Roy, 42` doit
   *    rester `42`, pas remonter dans `Roy`.
   */
  if (continuesWord(text[a])) {
    while (a > 0 && continuesWord(text[a - 1])) a -= 1;
  }

  // 3. Idem a droite, meme raisonnement.
  if (continuesWord(text[b - 1])) {
    while (b < text.length && continuesWord(text[b])) b += 1;
  }

  return { start: a, end: b };
}

/** Echappe une chaine pour insertion litterale dans une expression reguliere. */
export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`);
}

/**
 * Table des espaces exotiques normalises par les detecteurs heuristiques.
 * Declaree par point de code : aucun caractere invisible ne figure dans le
 * source, ce qui le garde diffable et relisible.
 */
const EXOTIC_SPACE_CODE_POINTS = [0x00a0, 0x202f, 0x2007, 0x2009, 0x200a, 0x2060] as const;

const EXOTIC_SPACES = new RegExp(
  `[${EXOTIC_SPACE_CODE_POINTS.map((cp) => String.fromCodePoint(cp)).join('')}]`,
  'gu',
);

/**
 * Remplace les espaces exotiques (insecable, fine insecable, etc.) par un
 * espace simple SANS changer la longueur de la chaine : les offsets restent
 * valides dans le texte d'origine. Utilise par les detecteurs heuristiques,
 * jamais par le moteur de remplacement.
 */
export function normalizeSpacesPreservingLength(text: string): string {
  return text.replace(EXOTIC_SPACES, ' ');
}
