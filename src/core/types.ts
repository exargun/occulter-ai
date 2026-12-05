/**
 * Contrats de donnees du coeur metier. Aucun import, aucune dependance :
 * ce fichier est la reference partagee par `src/core/`, `src/ocr/` et `src/ui/`.
 */

/** Langue d'interface prise en charge. */
export type Locale = 'fr' | 'en';

/** Categorie de balise, normalisee en MAJUSCULES_ASCII. */
export type Category = string;

/** Categories proposees par defaut dans l'interface (francais). */
export const DEFAULT_CATEGORIES: readonly Category[] = [
  // En tete parce que c'est le cas le plus frequent : on balise « Clotilde
  // Vanneste » d'un bloc, pas un prenom et un nom separes. Sans elle, une
  // identite complete se rangeait sous PRENOM ou NOM, ce qui est faux, ou
  // obligeait a deux entrees pour une seule personne.
  'PERSONNE',
  'PRENOM',
  'NOM',
  'ENTREPRISE',
  'ADRESSE',
  'TELEPHONE',
  'EMAIL',
  'IBAN',
  'SIRET',
  'SIREN',
  'NIR',
  'IPV4',
  'URL',
  'REF',
  'AUTRE',
] as const;

/**
 * Categories universelles en anglais (Option B).
 *
 * Les identifiants nationaux francais (SIRET, SIREN, NIR) sont volontairement
 * exclus en mode anglais : les detecteurs correspondants y sont debrayes.
 */
export const DEFAULT_CATEGORIES_EN: readonly Category[] = [
  'PERSON',
  'FIRST_NAME',
  'LAST_NAME',
  'COMPANY',
  'ADDRESS',
  'PHONE',
  'EMAIL',
  'IBAN',
  'IPV4',
  'URL',
  'REF',
  'OTHER',
] as const;

/** Categories par defaut pour une langue donnee. */
export function defaultCategoriesForLocale(locale: Locale): readonly Category[] {
  return locale === 'en' ? DEFAULT_CATEGORIES_EN : DEFAULT_CATEGORIES;
}

/** Categorie de repli lors d'un ajout rapide sans choix explicite. */
export function defaultFallbackCategory(locale: Locale): Category {
  return locale === 'en' ? 'OTHER' : 'AUTRE';
}

/**
 * Niveau de persistance d'une entree. Trois couches depuis le referentiel.
 * - `reference` : regle du referentiel de l'organisation, importee, non
 *   modifiable par l'usager. Vit tant que le fichier est importe.
 * - `favorite`  : localStorage, rechargee a chaque ouverture.
 * - `temporary` : sessionStorage, effacee a la fermeture de l'onglet.
 */
export type EntryScope = 'temporary' | 'favorite' | 'reference';

/**
 * Rang d'une couche, pour departager DEUX CORRESPONDANCES DE MEME LONGUEUR.
 *
 * Le rang ne remplace pas la priorite au plus long intervalle, et l'ordre des
 * deux criteres n'est pas interchangeable. Si une regle du referentiel `ACME`
 * et un favori `ACME Industries` se chevauchent, c'est le PLUS LONG qui
 * gagne. Inverser produirait `[CLIENT_1] Industries` -- une fuite presentee
 * comme une protection.
 */
export const SCOPE_RANK: Readonly<Record<EntryScope, number>> = {
  reference: 0,
  favorite: 1,
  temporary: 2,
};

/** Une correspondance valeur <-> jeton dans le registre. */
export interface RegistryEntry {
  /** Identifiant stable, independant du jeton. */
  readonly id: string;
  /** Valeur en clair a masquer. */
  readonly value: string;
  readonly category: Category;
  /** N dans `[CATEGORIE_N]`. Strictement monotone par categorie. */
  readonly index: number;
  readonly scope: EntryScope;
  /** Une entree desactivee reste dans le registre mais ne remplace plus rien. */
  readonly active: boolean;
  /** Insensible a la casse. Actif par defaut. */
  readonly caseInsensitive: boolean;
  /** Insensible aux accents (normalisation NFD). Inactif par defaut. */
  readonly accentInsensitive: boolean;
  /** Horodatage de creation, en millisecondes epoch. */
  readonly createdAt: number;
}

/** Entree en cours de creation : le registre attribue `id`, `index`, `createdAt`. */
export interface NewEntryInput {
  readonly value: string;
  readonly category: Category;
  readonly scope?: EntryScope;
  readonly active?: boolean;
  readonly caseInsensitive?: boolean;
  readonly accentInsensitive?: boolean;
}

/**
 * Boite englobante normalisee, utilisee par le modele documentaire du Lot 2.
 * Toutes les valeurs sont dans [0, 1], relatives a la page.
 */
export interface BoundingBox {
  /** Index de page, base 0. */
  readonly page: number;
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

/** Une correspondance retenue dans le texte source. */
export interface MatchSpan {
  /** Borne de debut, incluse, dans le texte source. */
  readonly start: number;
  /** Borne de fin, exclue, dans le texte source. */
  readonly end: number;
  readonly entryId: string;
  readonly token: string;
  /** Texte effectivement present dans la source (casse/accents d'origine). */
  readonly matchedText: string;
  /**
   * Boites englobantes couvertes par la correspondance. Vide pour une entree
   * texte pure ; renseigne par `anonymizeDocument` (Lot 2).
   */
  readonly boxes: readonly BoundingBox[];
}

/** Resultat d'une anonymisation de texte. */
export interface AnonymizationResult {
  /** Texte avec les valeurs remplacees par leurs jetons. */
  readonly text: string;
  /** Correspondances retenues, triees par `start` croissant. */
  readonly spans: readonly MatchSpan[];
  /** Nombre de remplacements par identifiant d'entree. */
  readonly countsByEntryId: ReadonlyMap<string, number>;
}

// ---------------------------------------------------------------------------
// Modele documentaire (prepare le Lot 2 : OCR local WebGPU)
// ---------------------------------------------------------------------------

/** Fragment de texte reconnu, porteur de sa geometrie. */
export interface TextSpan {
  readonly text: string;
  readonly box: BoundingBox;
  /** Confiance de reconnaissance dans [0, 1], si l'origine en fournit une. */
  readonly confidence?: number;
}

/** Bloc logique : paragraphe, cellule, ligne. */
export interface TextBlock {
  readonly id: string;
  readonly spans: readonly TextSpan[];
  readonly box: BoundingBox;
}

export interface DocumentPage {
  /** Index de page, base 0. */
  readonly page: number;
  readonly widthPx: number;
  readonly heightPx: number;
  readonly blocks: readonly TextBlock[];
}

/** Document structure, source unique pour l'anonymisation spatiale. */
export interface StructuredDocument {
  readonly pages: readonly DocumentPage[];
  /** Origine du document, a titre documentaire. */
  readonly source?: 'ocr' | 'pdf-text' | 'manual';
}

/** Correspondance projetee sur un span du document. */
export interface DocumentMatch {
  readonly span: MatchSpan;
  readonly pageIndex: number;
  readonly blockId: string;
}

export interface AnonymizedDocumentResult {
  /** Texte a plat du document, valeurs remplacees par leurs jetons. */
  readonly text: string;
  readonly matches: readonly DocumentMatch[];
  /**
   * Boites a caviarder, regroupees par page. Alimente le futur aplatissement
   * rasterise (PDF / image) du Lot 2.
   */
  readonly redactionBoxesByPage: ReadonlyMap<number, readonly BoundingBox[]>;
}
