/**
 * Grammaire des jetons `[CATEGORIE_N]`.
 *
 * Le format est volontairement court et deterministe : les LLM recopient
 * fidelement `[PRENOM_1]`, beaucoup moins fidelement un UUID de 36 caracteres.
 *
 * Ce module est la seule autorite sur :
 *  - la normalisation d'un libelle de categorie saisi par l'utilisateur ;
 *  - la serialisation d'un jeton ;
 *  - la reconnaissance d'un jeton dans un texte, y compris apres les derives
 *    classiques d'un LLM (casse, espaces internes, echappements Markdown).
 */

import type { Category } from './types.ts';

/** Categorie valide : MAJUSCULES ASCII, chiffres et `_`, commencant par une lettre. */
const VALID_CATEGORY = /^[A-Z][A-Z0-9_]*$/;

/** Longueur maximale d'un libelle de categorie, pour garder les jetons lisibles. */
export const MAX_CATEGORY_LENGTH = 24;

/**
 * Normalise un libelle libre en categorie canonique.
 *
 * `  Numéro de dossier ` -> `NUMERO_DE_DOSSIER`
 *
 * Retourne `null` si rien d'exploitable ne subsiste (chaine vide, uniquement
 * de la ponctuation, ou commencant par un chiffre apres nettoyage).
 */
export function normalizeCategory(raw: string): Category | null {
  const ascii = raw
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, MAX_CATEGORY_LENGTH)
    .replace(/_+$/g, '');

  if (ascii === '' || !VALID_CATEGORY.test(ascii)) return null;
  return ascii;
}

export function isValidCategory(value: string): boolean {
  return value.length <= MAX_CATEGORY_LENGTH && VALID_CATEGORY.test(value);
}

/** Serialise un jeton canonique. */
export function formatToken(category: Category, index: number): string {
  return `[${category}_${String(index)}]`;
}

/** Jeton canonique, tel que produit par `formatToken`. */
export interface ParsedToken {
  readonly category: Category;
  readonly index: number;
}

/**
 * Motif tolerant de reconnaissance d'un jeton dans une sortie de LLM.
 *
 * On capture d'abord tout `[...]` plausible, puis on valide le contenu : c'est
 * plus sur qu'une expression monolithique qui tenterait d'absorber a la fois
 * les echappements Markdown, les espaces internes et la casse.
 *
 * Le `\\?` initial couvre `\[PRENOM\_1\]` (echappement Markdown). Le contenu
 * exclut les crochets et les sauts de ligne pour ne jamais traverser un lien
 * `[texte](url)` ni avaler un paragraphe entier.
 */
const CANDIDATE_TOKEN = /\\?\[([^[\]\n]{1,64}?)\\?\]/g;

/**
 * Valide le contenu interieur d'un candidat.
 *
 * Exige explicitement le suffixe `_<chiffres>` : sans cela, une note de bas de
 * page `[1]`, une reference bibliographique `[Dupont]` ou un lien Markdown
 * `[texte](url)` seraient signales comme des balises orphelines.
 */
export function parseTokenBody(body: string): ParsedToken | null {
  const cleaned = body
    .replace(/\\/g, '')
    .replace(/\s+/g, '')
    .toUpperCase();

  const match = /^([A-Z][A-Z0-9_]*?)_(\d{1,6})$/.exec(cleaned);
  if (match === null) return null;

  const category = match[1];
  const digits = match[2];
  if (category === undefined || digits === undefined) return null;
  if (!isValidCategory(category)) return null;

  const index = Number.parseInt(digits, 10);
  if (!Number.isSafeInteger(index) || index < 1) return null;

  return { category, index };
}

/** Occurrence d'un jeton reperee dans un texte. */
export interface TokenOccurrence {
  /** Borne de debut, incluse, dans le texte analyse. */
  readonly start: number;
  /** Borne de fin, exclue. */
  readonly end: number;
  /** Texte exact occupe, echappements et espaces compris. */
  readonly raw: string;
  readonly token: ParsedToken;
  /** Jeton canonique correspondant, utile comme cle de registre. */
  readonly canonical: string;
}

/**
 * Repere toutes les occurrences de jetons dans `text`, en tolerant les derives
 * de LLM. Les occurrences ne se chevauchent jamais : une seule passe.
 */
export function findTokenOccurrences(text: string): TokenOccurrence[] {
  const found: TokenOccurrence[] = [];
  CANDIDATE_TOKEN.lastIndex = 0;

  let match: RegExpExecArray | null = CANDIDATE_TOKEN.exec(text);
  while (match !== null) {
    const body = match[1];
    if (body !== undefined) {
      const parsed = parseTokenBody(body);
      if (parsed !== null) {
        found.push({
          start: match.index,
          end: match.index + match[0].length,
          raw: match[0],
          token: parsed,
          canonical: formatToken(parsed.category, parsed.index),
        });
      }
    }
    match = CANDIDATE_TOKEN.exec(text);
  }

  return found;
}

/**
 * Intervalles occupes par des jetons deja presents dans un texte source.
 *
 * Le moteur d'anonymisation les verrouille : meme si une entree porte la
 * valeur `REF` ou `PRENOM`, elle ne peut pas mordre a l'interieur d'un jeton
 * deja ecrit. Les bornes de mot couvrent deja le cas usuel ; ce verrou couvre
 * les valeurs contenant elles-memes un `_` ou un chiffre.
 */
export function lockedTokenRanges(text: string): { start: number; end: number }[] {
  return findTokenOccurrences(text).map(({ start, end }) => ({ start, end }));
}
