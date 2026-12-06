/**
 * Pre-detection locale heuristique : 100 % expressions regulieres, zero reseau,
 * zero dependance npm.
 *
 * Ce module ne remplace RIEN. Il alimente le bouton « Analyser (local) » qui
 * propose des candidats que l'utilisateur valide ou ignore un par un. Toute
 * sortie est donc une suggestion, jamais une decision.
 *
 * Parti pris central : un detecteur sans controle arithmetique est un
 * generateur de faux positifs. N'importe quelle suite de 9 ou 14 chiffres
 * ressemble a un SIREN ou a un SIRET ; n'importe quelle chaine « 2 lettres +
 * 2 chiffres + alphanumerique » ressemble a un IBAN. On n'emet donc une
 * suggestion IBAN / SIRET / SIREN / NIR que si la cle de controle passe. Les
 * detecteurs purement syntaxiques (e-mail, telephone, IPv4, URL) sortent en
 * `confidence: 'medium'`, les autres en `'high'`.
 */

import {
  DEFAULT_CATEGORIES,
  defaultCategoriesForLocale,
  type Category,
  type Locale,
} from './types.ts';
import { normalizeSpacesPreservingLength } from './text-utils.ts';

/**
 * Tous les types cherches par l'analyse locale, dans l'ordre d'affichage.
 *
 * La LISTE est la source, le TYPE en decoule. L'inverse -- un type union
 * d'un cote, une liste recopiee de l'autre -- laisserait les deux diverger
 * en silence, et c'est precisement le defaut que l'invariant 9 interdit :
 * l'interface affiche cette liste a l'utilisateur comme l'inventaire de ce
 * qui a ete cherche.
 */
export const DETECTOR_KINDS = [
  'EMAIL',
  'TELEPHONE',
  'IBAN',
  'SIRET',
  'SIREN',
  'NIR',
  'IPV4',
  'URL',
] as const;

export type DetectorKind = (typeof DETECTOR_KINDS)[number];

/** Detecteurs nationaux francais, debrayes lorsque l'interface est en anglais. */
export const FR_ONLY_DETECTOR_KINDS: ReadonlySet<DetectorKind> = new Set<DetectorKind>([
  'SIRET',
  'SIREN',
  'NIR',
]);

export type SuggestionKind = DetectorKind | 'NER';

export interface HeuristicSuggestion {
  readonly kind: DetectorKind;
  /** Borne de debut, incluse, dans le texte analyse. */
  readonly start: number;
  /** Borne de fin, exclue. */
  readonly end: number;
  /** Texte exact occupe dans la source, espaces exotiques d'origine compris. */
  readonly value: string;
  /** Categorie de balise proposee par defaut (PRENOM, EMAIL, TELEPHONE...). */
  readonly category: Category;
  /** 'high' si un controle arithmetique a valide la valeur, 'medium' sinon. */
  readonly confidence: 'high' | 'medium';
}

export interface NerSuggestion {
  readonly kind: 'NER';
  readonly start: number;
  readonly end: number;
  readonly value: string;
  readonly category: Category;
  readonly confidence: 'high' | 'medium';
  /** Score numerique (0..1) issu du modele NER local. */
  readonly score: number;
  /** Etiquette brute du modele NER (ex. PER, ORG, STREET_ADDRESS). */
  readonly nerLabel?: string;
}

export type Suggestion = HeuristicSuggestion | NerSuggestion;

/** Categorie de balise proposee par defaut pour chaque type detecte (FR). */
const CATEGORY_BY_KIND: Readonly<Record<DetectorKind, Category>> = {
  EMAIL: 'EMAIL',
  TELEPHONE: 'TELEPHONE',
  IBAN: 'IBAN',
  SIRET: 'SIRET',
  SIREN: 'SIREN',
  NIR: 'NIR',
  IPV4: 'IPV4',
  URL: 'URL',
};

/** Categorie de balise proposee pour un type detecte selon la langue (Option B). */
export function categoryForDetectorKind(kind: DetectorKind, locale: Locale = 'fr'): Category {
  if (locale === 'en' && kind === 'TELEPHONE') return 'PHONE';
  return CATEGORY_BY_KIND[kind];
}

/** Libelle affiche pour un type de detecteur selon la langue. */
export function detectorKindLabel(kind: DetectorKind, locale: Locale = 'fr'): string {
  return categoryForDetectorKind(kind, locale);
}

/** Types de detecteurs actifs pour une langue donnee. */
export function detectorKindsForLocale(locale: Locale = 'fr'): readonly DetectorKind[] {
  if (locale === 'en') {
    return DETECTOR_KINDS.filter((kind) => !FR_ONLY_DETECTOR_KINDS.has(kind));
  }
  return DETECTOR_KINDS;
}

/**
 * Categories qu'AUCUN detecteur ne produit : elles se balisent a la main.
 *
 * ## Pourquoi cette constante existe
 *
 * L'absence de detecteur de patronyme est une decision assumee -- un
 * detecteur sans controle arithmetique est un generateur de faux positifs,
 * c'est le parti pris en tete de ce fichier. Mais cette decision ne vivait
 * que dans deux commentaires de code source, la ou l'utilisateur ne la lira
 * jamais. A l'ecran, une analyse sans resultat affichait « aucun candidat
 * detecte » et se taisait.
 *
 * Mesure du 27 novembre 2026, au navigateur, sur « Dossier suivi par Camille
 * Roy, transmis a Mme Vanneste pour avis. » : bandeau « aucun candidat
 * detecte », panneau masque, compteur a 0. Sur un outil d'anonymisation,
 * cette phrase se lit « il n'y a rien a anonymiser ici ». Deux personnes y
 * sont nommees.
 *
 * ## Pourquoi elle est CALCULEE
 *
 * Invariant 9 : ce que l'interface affiche sur elle-meme vient du code, pas
 * d'une copie. Recopier « PERSONNE, PRENOM, NOM... » dans la vue survivrait
 * mal a l'ajout d'un detecteur : l'ecran continuerait d'annoncer qu'on ne
 * cherche pas les personnes alors qu'on les chercherait. Le depot s'est deja
 * fait prendre une fois, sur la table des finalites de stockage.
 *
 * Le complement se calcule donc, et il se vide tout seul le jour ou un
 * detecteur couvre une categorie de plus.
 */
export const UNDETECTED_CATEGORIES: readonly Category[] = DEFAULT_CATEGORIES.filter(
  (category) => !Object.values(CATEGORY_BY_KIND).includes(category),
);

/** Complement calcule des categories non couvertes pour une langue donnee. */
export function undetectedCategoriesForLocale(locale: Locale = 'fr'): readonly Category[] {
  const covered = new Set(
    detectorKindsForLocale(locale).map((kind) => categoryForDetectorKind(kind, locale)),
  );
  return defaultCategoriesForLocale(locale).filter((category) => !covered.has(category));
}

/**
 * Ordre d'arbitrage a longueur egale : IBAN > NIR > SIRET > SIREN >
 * TELEPHONE > EMAIL > IPV4 > URL. Les types valides par une cle de controle
 * passent devant les types purement syntaxiques, parce qu'une collision de
 * longueur entre les deux signifie presque toujours que le syntaxique s'est
 * trompe.
 */
const RANK_BY_KIND: Readonly<Record<DetectorKind, number>> = {
  IBAN: 0,
  NIR: 1,
  SIRET: 2,
  SIREN: 3,
  TELEPHONE: 4,
  EMAIL: 5,
  IPV4: 6,
  URL: 7,
};

/** Types dont la valeur a franchi un controle arithmetique. */
const ARITHMETICALLY_CHECKED: ReadonlySet<DetectorKind> = new Set<DetectorKind>([
  'IBAN',
  'NIR',
  'SIRET',
  'SIREN',
]);

/**
 * Les deux moities de `DETECTOR_KINDS`, pour que l'interface puisse les
 * nommer sans les recopier.
 *
 * Premiere version de l'inventaire a l'ecran : « les quatre derniers portent
 * une cle de controle ». C'etait faux -- les types a cle occupent les rangs 3
 * a 6 de la liste, pas les quatre derniers -- et c'etait faux des la
 * redaction. Une phrase qui decrit une liste par la position de ses elements
 * est une copie deguisee : elle perime au premier reordonnancement. D'ou ces
 * deux constantes, filtrees depuis la meme source.
 */
export const CHECKED_DETECTOR_KINDS: readonly DetectorKind[] = DETECTOR_KINDS.filter((kind) =>
  ARITHMETICALLY_CHECKED.has(kind),
);

export const UNCHECKED_DETECTOR_KINDS: readonly DetectorKind[] = DETECTOR_KINDS.filter(
  (kind) => !ARITHMETICALLY_CHECKED.has(kind),
);

export function checkedDetectorKindsForLocale(locale: Locale = 'fr'): readonly DetectorKind[] {
  return detectorKindsForLocale(locale).filter((kind) => ARITHMETICALLY_CHECKED.has(kind));
}

export function uncheckedDetectorKindsForLocale(locale: Locale = 'fr'): readonly DetectorKind[] {
  return detectorKindsForLocale(locale).filter((kind) => !ARITHMETICALLY_CHECKED.has(kind));
}

// ---------------------------------------------------------------------------
// Controles arithmetiques
// ---------------------------------------------------------------------------

const ASCII_ZERO = 0x30;
const ASCII_UPPER_A = 0x41;

function digitValue(char: string): number {
  return char.charCodeAt(0) - ASCII_ZERO;
}

/**
 * Controle de Luhn. Somme les chiffres en doublant un chiffre sur deux en
 * partant de la droite (le dernier, la cle, n'est jamais double) ; un double
 * superieur a 9 est reduit en lui retirant 9, ce qui equivaut a sommer ses
 * deux chiffres. Valide si la somme est un multiple de 10.
 *
 * Exporte pour etre testable seul : c'est le seul moyen de verifier le
 * controle sans passer par la detection, donc d'attribuer un echec de test au
 * controle plutot qu'a une expression reguliere.
 */
export function luhnCheck(digits: string): boolean {
  // Une chaine vide ou non numerique n'a pas de cle de Luhn : refuser plutot
  // que de calculer un NaN qui ressortirait faussement comme invalide.
  if (!/^[0-9]+$/.test(digits)) return false;

  let sum = 0;
  let position = 0;
  for (const char of digits) {
    const fromRight = digits.length - 1 - position;
    let value = digitValue(char);
    if (fromRight % 2 === 1) {
      value *= 2;
      if (value > 9) value -= 9;
    }
    sum += value;
    position += 1;
  }
  return sum % 10 === 0;
}

/**
 * Longueur officielle de l'IBAN par pays.
 *
 * Epingler la longueur attendue au code pays n'est pas un raffinement : c'est
 * ce qui empeche le motif de deborder sur le texte qui suit. Un motif glouton
 * sur « FR76 3000 ... 189 BIC AGRIFRPP » avalerait le BIC, le modulo 97
 * echouerait, et un IBAN parfaitement valide serait perdu. On refuse aussi de
 * reessayer des prefixes plus courts jusqu'a ce que le modulo tombe juste :
 * chaque essai a une chance sur 97 de passer par hasard, ce qui ferait sortir
 * un IBAN a cle fausse en `confidence: 'high'`.
 *
 * Chaque longueur de cette table a ete verifiee contre un IBAN d'exemple dont
 * le modulo 97 vaut 1. Un code pays absent n'est pas detecte du tout : mieux
 * vaut une suggestion manquante qu'une longueur inventee.
 */
const IBAN_LENGTH_BY_COUNTRY: ReadonlyMap<string, number> = new Map([
  ['AT', 20],
  ['BE', 16],
  ['BG', 22],
  ['CH', 21],
  ['CY', 28],
  ['CZ', 24],
  ['DE', 22],
  ['DK', 18],
  ['EE', 20],
  ['ES', 24],
  ['FI', 18],
  ['FR', 27],
  ['GB', 22],
  ['GR', 27],
  ['HR', 21],
  ['HU', 28],
  ['IE', 22],
  ['IS', 26],
  ['IT', 27],
  ['LI', 21],
  ['LT', 20],
  ['LU', 20],
  ['LV', 21],
  ['MC', 27],
  ['MT', 31],
  ['NL', 18],
  ['NO', 15],
  ['PL', 28],
  ['PT', 25],
  ['RO', 24],
  ['SE', 24],
  ['SI', 19],
  ['SK', 24],
]);

/** Retire les espaces simples d'une chaine deja normalisee. */
function stripSpaces(value: string): string {
  return value.replace(/ /g, '');
}

/**
 * Retire les separateurs de GROUPEMENT d'un identifiant : espaces et tirets.
 *
 * Reserve a l'IBAN. La norme ISO 13616 ne connait que la forme compacte pour
 * le calcul de la cle ; le groupement par quatre est une commodite
 * d'affichage, et certains systemes le posent avec des tirets plutot qu'avec
 * des espaces. Le modulo 97 se calcule donc apres retrait.
 *
 * N'est PAS applique aux autres types. Un SIRET ou un NIR a tirets n'est pas
 * une presentation usuelle, et le tiret y separe bien plus souvent deux
 * nombres distincts -- une plage de references, une date. L'elargir sans
 * besoin avere echangerait des faux negatifs contre des faux positifs.
 */
function stripGroupSeparators(value: string): string {
  return value.replace(/[ -]/g, '');
}

/** Normalise les espaces exotiques puis les retire, et passe en majuscules. */
function compact(value: string): string {
  return stripSpaces(normalizeSpacesPreservingLength(value)).toUpperCase();
}

/**
 * Cle de controle d'un IBAN (modulo 97).
 *
 * Procedure ISO 13616 : deplacer les 4 premiers caracteres en fin, convertir
 * chaque lettre en nombre (A = 10 ... Z = 35), lire le resultat comme un
 * entier et verifier que son reste modulo 97 vaut 1. L'entier depasse
 * largement `Number.MAX_SAFE_INTEGER`, donc le reste se calcule chiffre par
 * chiffre : c'est le seul calcul exact possible sans BigInt.
 */
export function ibanCheck(iban: string): boolean {
  // Espaces ET tirets : voir `stripGroupSeparators`.
  const normalized = stripGroupSeparators(
    normalizeSpacesPreservingLength(iban),
  ).toUpperCase();
  // Gabarit ISO : 2 lettres de pays, 2 chiffres de cle, 11 a 30 caracteres
  // alphanumeriques (soit 15 a 34 au total).
  if (!/^[A-Z]{2}[0-9]{2}[A-Z0-9]{11,30}$/.test(normalized)) return false;

  const rearranged = normalized.slice(4) + normalized.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const code = char.charCodeAt(0);
    // A = 10, B = 11, ... Z = 35 : le code ASCII moins 55.
    const piece = code >= ASCII_UPPER_A ? String(code - 55) : char;
    for (const digit of piece) {
      remainder = (remainder * 10 + digitValue(digit)) % 97;
    }
  }
  return remainder === 1;
}

/**
 * Departements de Corse : le NIR y porte « 2A » ou « 2B », qui ne sont pas
 * numeriques. La convention INSEE leur substitue 19 et 18 avant le calcul de
 * la cle ; la substitution conserve deux caracteres, donc les 13 chiffres et
 * la cle restent alignes.
 */
const CORSICA_DEPARTMENTS: ReadonlyMap<string, string> = new Map([
  ['2A', '19'],
  ['2B', '18'],
]);

/**
 * Cle de controle d'un NIR francais (numero de securite sociale).
 *
 * 13 chiffres de corps (sexe, annee, mois, departement, commune, ordre) suivis
 * d'une cle de 2 chiffres valant `97 - (corps mod 97)`. Le reste se calcule
 * chiffre par chiffre pour la meme raison que l'IBAN : 13 chiffres depassent
 * la precision exacte des entiers flottants.
 */
export function nirCheck(nir: string): boolean {
  const normalized = compact(nir);
  // 5 chiffres (sexe + annee + mois), 2 caracteres de departement pouvant
  // valoir 2A / 2B, puis 6 chiffres (commune + ordre) et 2 de cle.
  if (!/^[0-9]{5}(?:[0-9]{2}|2[AB])[0-9]{8}$/.test(normalized)) return false;

  const department = normalized.slice(5, 7);
  const body =
    normalized.slice(0, 5) +
    (CORSICA_DEPARTMENTS.get(department) ?? department) +
    normalized.slice(7, 13);
  const key = normalized.slice(13);

  let remainder = 0;
  for (const char of body) {
    remainder = (remainder * 10 + digitValue(char)) % 97;
  }
  return key === String(97 - remainder).padStart(2, '0');
}

/**
 * SIREN de La Poste. Ses etablissements ne satisfont pas Luhn : INSEE leur
 * applique a la place la regle « somme des 14 chiffres multiple de 5 ».
 */
const LA_POSTE_SIREN = '356000000';

/**
 * Controle d'un SIRET (14 chiffres).
 *
 * La regle La Poste s'ajoute a Luhn, elle ne le remplace pas : 35600000000048
 * passe Luhn (somme des chiffres 26, non multiple de 5) alors que
 * 35600000009075 echoue a Luhn mais a une somme de 35. Un SIRET La Poste doit
 * donc etre accepte par l'une OU l'autre des deux regles.
 *
 * Passe volontairement par `luhnCheck` exporte : si le controle de Luhn est
 * neutralise, la detection de SIRET doit tomber avec lui.
 */
function siretCheck(digits: string): boolean {
  if (!/^[0-9]{14}$/.test(digits)) return false;

  /*
   * Le SIREN de tete doit passer Luhn INDEPENDAMMENT des 14 chiffres.
   *
   * Ce n'est pas une redondance : dans un SIRET, le doublement un sur deux
   * depuis la droite tombe sur les rangs IMPAIRS du SIREN ; dans le SIREN
   * isole, il tombe sur les rangs PAIRS. Les deux sommes ne portent pas sur
   * les memes chiffres, et l'une ne garantit pas l'autre.
   *
   * Mesure du 29 novembre 2026, 200 000 tirages de 14 chiffres : 20 171
   * passaient Luhn, dont 2 090 seulement -- 10,4 % -- avaient aussi un SIREN
   * Luhn-valide. Exiger les deux divise les faux positifs par pres de dix, a
   * cout nul pour un vrai SIRET, dont le SIREN est valide par construction.
   *
   * La regle La Poste s'y ajoute sans conflit : son SIREN 356000000 passe
   * Luhn, donc ses etablissements franchissent cette porte comme les autres.
   */
  if (!sirenCheck(digits.slice(0, 9))) return false;

  if (luhnCheck(digits)) return true;
  if (!digits.startsWith(LA_POSTE_SIREN)) return false;

  let sum = 0;
  for (const char of digits) sum += digitValue(char);
  return sum % 5 === 0;
}

/** Controle d'un SIREN (9 chiffres) : Luhn seul. */
function sirenCheck(digits: string): boolean {
  if (!/^[0-9]{9}$/.test(digits)) return false;
  return luhnCheck(digits);
}

// ---------------------------------------------------------------------------
// Motifs
// ---------------------------------------------------------------------------

/**
 * E-mail.
 *
 * Le domaine exige au moins un point et un TLD de 2 lettres minimum : sans
 * cela `a@b` et `a@b.c` passeraient. Les deux anticipations negatives de fin
 * sont distinctes a dessein : interdire le point tout court rejetterait
 * `contact@acme.fr.` en fin de phrase, alors qu'il faut seulement refuser un
 * point SUIVI d'un alphanumerique, c'est-a-dire un vrai sous-domaine.
 */
const EMAIL_RE =
  /(?<![A-Za-z0-9._%+-])[A-Za-z0-9](?:[A-Za-z0-9._%+-]*[A-Za-z0-9])?@(?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)+[A-Za-z]{2,24}(?![A-Za-z0-9-])(?!\.[A-Za-z0-9])/g;

/**
 * Telephone.
 *
 * Deux formes, et seulement deux :
 *  - international : `+` indicatif de 1 a 3 chiffres, un groupe entre
 *    parentheses facultatif, puis 6 a 11 chiffres a groupement libre. Le
 *    groupement libre n'est tolere qu'ici parce que le `+` initial est un
 *    signal fort. Le groupe parenthese couvrait seulement `(0)`, la notation
 *    francaise `+33 (0)1 ...` ; il accepte desormais 1 a 4 chiffres, ce qui
 *    rend aussi l'indicatif regional nord-americain `+1 (415) 555-0192` ;
 *  - national francais : `0` suivi de 9 chiffres en 1 + 4 groupes de 2.
 *
 *    Le prefixe est `0[1-9]`, pas `0[0-9]` : le plan de numerotation de
 *    l'Arcep organise les numeros a dix chiffres en 01 a 05 geographiques,
 *    06 et 07 mobiles, 08 services a valeur ajoutee, 09 polyvalents. `00`
 *    n'y figure pas, c'est le prefixe d'acces international. Avant le 29
 *    novembre 2026, « 00 12 34 56 78 » sortait comme un telephone.
 *
 *    ATTENTION, ce commentaire disait le contraire de la verite : il
 *    affirmait que le groupement national est strict, « sinon toute suite de
 *    10 chiffres passerait ». Les separateurs sont FACULTATIFS, donc
 *    `0612345678` colle est bien reconnu -- et c'est voulu, un numero
 *    francais s'ecrivant couramment sans espaces. Le prix est qu'une suite
 *    de dix chiffres commencant par 01 a 09 ressemble a un telephone : c'est
 *    pourquoi TELEPHONE sort en confiance `medium`, affichee « a verifier »,
 *    et jamais en `high`.
 *
 * Les separateurs sont l'espace simple, le point et le tiret. Jamais `\s` :
 * un numero ne traverse pas un retour a la ligne. Les espaces insecables et
 * fines insecables sont ramenes a l'espace simple en amont par
 * `normalizeSpacesPreservingLength`, sans changer la longueur du texte.
 *
 * Les deux gardes `(?<![0-9])` / `(?![0-9])` sont ce qui empeche un SIRET de
 * 14 chiffres ou un IBAN a cle fausse de livrer un faux telephone pris dans
 * leur milieu.
 */
const PHONE_RE =
  /(?<![0-9])(?:\+[0-9]{1,3}[ .-]?(?:\([0-9]{1,4}\)[ .-]?)?[0-9](?:[ .-]?[0-9]){5,10}|0[1-9](?:[ .-]?[0-9]{2}){4})(?![0-9])/g;

/**
 * IPv4 : chaque octet dans 0-255, sans zero de tete.
 *
 * Les gardes vont par paires. En amont, `(?<![0-9])` evite de demarrer au
 * milieu d'un nombre et `(?<![0-9]\.)` evite de demarrer apres un octet, ce
 * qui ecarte `2.3.4.5` dans `1.2.3.4.5`. En aval, `(?![0-9])` evite de
 * s'arreter au milieu d'un nombre et `(?!\.[0-9])` ecarte `1.2.3.4` dans
 * `1.2.3.4.5`. C'est bien `\.[0-9]` et non `\.` : un point final de phrase,
 * dans `192.168.1.1.`, ne doit pas invalider l'adresse.
 *
 * `10.15.2` ne produit rien : il manque un quatrieme octet.
 */
const IPV4_OCTET = '(?:25[0-5]|2[0-4][0-9]|1[0-9]{2}|[1-9]?[0-9])';
const IPV4_RE = new RegExp(
  `(?<![0-9])(?<![0-9]\\.)(?:${IPV4_OCTET}\\.){3}${IPV4_OCTET}(?![0-9])(?!\\.[0-9])`,
  'g',
);

/**
 * URL.
 *
 * Le schema est ecrit par classes de caracteres, `[/][/]` et non `//`, pour
 * qu'aucune chaine de la forme « schema deux-points double-barre » litterale
 * et resoluble n'apparaisse dans le bundle : `scripts/verify-dist.ts` echoue
 * sur une URL externe dans `dist/`, et un commentaire est retire a la
 * minification alors qu'un motif ne l'est pas.
 */
const URL_RE =
  /(?<![A-Za-z0-9@.-])(?:https?:[/][/]|www\.)[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)*(?::[0-9]{2,5})?(?:[/][^\s"'<>]*)?/g;

/** Ponctuation de fin de phrase a ne pas inclure dans une URL. */
const URL_TRAILING_PUNCTUATION = /[.,;:!?)\]}'"»]+$/;

/**
 * SIRET et SIREN.
 *
 * Groupement explicite 3-3-3 et 3-3-3-5, et non « des chiffres et des
 * espaces » : une suite libre laisserait un SIREN se decouper n'importe ou
 * dans un nombre plus long. Les gardes de chiffre font le reste :
 * 40483304800016 est un SIRET invalide dont les 9 premiers chiffres forment
 * un SIREN valide, et `(?![0-9])` est ce qui l'empeche de ressortir en SIREN.
 */
const SIRET_RE = /(?<![0-9])[0-9]{3} ?[0-9]{3} ?[0-9]{3} ?[0-9]{5}(?![0-9])/g;
const SIREN_RE = /(?<![0-9])[0-9]{3} ?[0-9]{3} ?[0-9]{3}(?![0-9])/g;

/**
 * Motif IBAN construit depuis la table des longueurs : une alternative par
 * pays, chacune ancree sur son code et figee a sa longueur officielle.
 */
function buildIbanRegExp(): RegExp {
  const alternatives = [...IBAN_LENGTH_BY_COUNTRY].map(
    // `(?:[ -]?[A-Z0-9])` tolere un espace OU un tiret simple avant chaque
    // caractere, ce qui couvre le groupement par 4 sous ses deux formes
    // usuelles comme la forme compacte, sans jamais laisser le motif
    // deborder d'un caractere : la longueur reste epinglee au code pays.
    ([code, length]) => `${code}[0-9]{2}(?:[ -]?[A-Z0-9]){${String(length - 4)}}`,
  );
  return new RegExp(`(?<![A-Za-z0-9])(?:${alternatives.join('|')})(?![A-Za-z0-9])`, 'g');
}

/**
 * Volontairement sensible a la casse : accepter les minuscules obligerait a
 * laisser `[A-Z0-9]` matcher des lettres minuscules, et une suite de mots
 * ordinaires suffirait alors a remplir la longueur attendue.
 */
const IBAN_RE = buildIbanRegExp();

/**
 * NIR : sexe, annee, mois, departement, commune, ordre, cle.
 *
 * Le code mois reste large (01 a 99) : INSEE emet des pseudo-mois quand l'etat
 * civil est incomplet, et les exclure ferait manquer de vrais numeros. C'est
 * la cle modulo 97 qui filtre, pas le gabarit.
 */
const NIR_RE =
  /(?<![0-9])[12] ?[0-9]{2} ?(?:0[1-9]|[1-9][0-9]) ?(?:[0-9]{2}|2[AB]) ?[0-9]{3} ?[0-9]{3} ?[0-9]{2}(?![0-9])/g;

// ---------------------------------------------------------------------------
// Collecte et arbitrage
// ---------------------------------------------------------------------------

interface RawMatch {
  readonly kind: DetectorKind;
  readonly start: number;
  readonly end: number;
}

/**
 * Affine une correspondance brute : rend la longueur retenue, ou `null` pour
 * rejeter. C'est le point d'entree des controles arithmetiques et du rognage
 * de la ponctuation finale des URL.
 */
type Refine = (matched: string) => number | null;

const KEEP_WHOLE: Refine = (matched) => matched.length;

function collect(probe: string, pattern: RegExp, kind: DetectorKind, refine: Refine): RawMatch[] {
  const found: RawMatch[] = [];
  for (const match of probe.matchAll(pattern)) {
    // `match[0]` est type `string` et non `string | undefined` : `matchAll`
    // rend des `RegExpExecArray`, dont le groupe 0 est obligatoire. Aucune
    // garde n'est donc necessaire malgre `noUncheckedIndexedAccess`.
    const length = refine(match[0]);
    if (length === null || length <= 0) continue;
    found.push({ kind, start: match.index, end: match.index + length });
  }
  return found;
}

/**
 * Garde le plus long intervalle en cas de chevauchement ; a longueur egale,
 * l'ordre de `RANK_BY_KIND` tranche. Acceptation gloutonne sur une liste triee,
 * puis remise en ordre de lecture.
 */
function resolveOverlaps(matches: readonly RawMatch[]): RawMatch[] {
  const ordered = [...matches].sort((a, b) => {
    const byLength = b.end - b.start - (a.end - a.start);
    if (byLength !== 0) return byLength;
    const byRank = RANK_BY_KIND[a.kind] - RANK_BY_KIND[b.kind];
    if (byRank !== 0) return byRank;
    return a.start - b.start;
  });

  const kept: RawMatch[] = [];
  for (const candidate of ordered) {
    const overlaps = kept.some((k) => candidate.start < k.end && k.start < candidate.end);
    if (!overlaps) kept.push(candidate);
  }
  kept.sort((a, b) => a.start - b.start);
  return kept;
}

export interface DetectOptions {
  /** Langue d'analyse : en anglais, les identifiants nationaux FR (SIRET, SIREN, NIR) sont debrayes. */
  readonly locale?: Locale;
}

/** Detecte tous les candidats, tries par `start`, sans chevauchement. */
export function detectAll(text: string, options: DetectOptions = {}): HeuristicSuggestion[] {
  const locale: Locale = options.locale ?? 'fr';
  // Les espaces exotiques sont ramenes a l'espace simple SANS changer la
  // longueur : les offsets rendus sont donc ceux du texte d'origine, et
  // `value` est toujours tranche dans `text`, insecables compris.
  const probe = normalizeSpacesPreservingLength(text);

  const raw: RawMatch[] = [
    ...collect(probe, IBAN_RE, 'IBAN', (m) => (ibanCheck(m) ? m.length : null)),
    ...(locale === 'fr'
      ? [
          ...collect(probe, NIR_RE, 'NIR', (m) => (nirCheck(m) ? m.length : null)),
          ...collect(probe, SIRET_RE, 'SIRET', (m) =>
            siretCheck(stripSpaces(m)) ? m.length : null,
          ),
          ...collect(probe, SIREN_RE, 'SIREN', (m) =>
            sirenCheck(stripSpaces(m)) ? m.length : null,
          ),
        ]
      : []),
    ...collect(probe, PHONE_RE, 'TELEPHONE', KEEP_WHOLE),
    ...collect(probe, EMAIL_RE, 'EMAIL', KEEP_WHOLE),
    ...collect(probe, IPV4_RE, 'IPV4', KEEP_WHOLE),
    ...collect(probe, URL_RE, 'URL', (m) => {
      const trimmed = m.replace(URL_TRAILING_PUNCTUATION, '');
      return trimmed.length > 0 ? trimmed.length : null;
    }),
  ];

  return resolveOverlaps(raw).map((match) => ({
    kind: match.kind,
    start: match.start,
    end: match.end,
    value: text.slice(match.start, match.end),
    category: categoryForDetectorKind(match.kind, locale),
    confidence: ARITHMETICALLY_CHECKED.has(match.kind) ? 'high' : 'medium',
  }));
}
