/**
 * Identite legale de l'editeur et de l'hebergeur.
 *
 * ============================================================================
 * SEULE ZONE A TROUS AUTORISEE DU LOT 1, AVEC L'ADAPTATEUR OCR DU LOT 2.
 *
 * Les champs marques [A COMPLETER AVANT MISE EN PROD] doivent etre renseignes
 * avant toute mise en ligne publique : les mentions legales sont obligatoires
 * en France (LCEN art. 6-III) et l'absence de coordonnees de contact rend le
 * droit d'acces RGPD (art. 15) inexercable.
 *
 * `missingLegalFields()` liste ce qui reste a remplir ; l'interface affiche
 * l'avertissement tant que la liste n'est pas vide.
 * ============================================================================
 */

import { STORAGE_KEYS } from '../core/storage.ts';
import type { Locale } from '../core/types.ts';

/** Marqueur litteral des champs non renseignes. */
export const TODO = '[À COMPLÉTER AVANT MISE EN PROD]';

/**
 * Chemin public du depot open source, SANS schema `https://`.
 *
 * Conserver la forme nue preserve l'invariant « 0 URL externe dans dist/ »
 * verifie par `scripts/verify-dist.ts`, tout en donnant aux RSSI et
 * auditeurs un chemin directement copiable vers le code Apache 2.0.
 */
export const REPOSITORY_PATH = 'github.com/exargun/occulter-ai';

export interface LegalConfig {
  /** Raison sociale ou nom de l'editeur. */
  readonly publisherName: string;
  /** Forme juridique et capital, ou « personne physique ». */
  readonly publisherLegalForm: string;
  /** Adresse postale complete du siege. */
  readonly publisherAddress: string;
  /** Adresse e-mail de contact, y compris pour les demandes RGPD. */
  readonly publisherEmail: string;
  /** Telephone, facultatif mais recommande (LCEN). */
  readonly publisherPhone: string;
  /** Directeur ou directrice de la publication. */
  readonly publicationDirector: string;
  /** SIRET / RCS, le cas echeant. */
  readonly publisherRegistration: string;

  /** Raison sociale de l'hebergeur. */
  readonly hostName: string;
  /** Adresse postale de l'hebergeur. */
  readonly hostAddress: string;
  /** Telephone de l'hebergeur. */
  readonly hostPhone: string;

  /** Adresse de signalement d'un defaut d'accessibilite. */
  readonly accessibilityContact: string;
  /** Date de la derniere evaluation d'accessibilite (AAAA-MM-JJ). */
  readonly accessibilityAuditDate: string;
}

/*
 * Renseigne le 28 novembre 2026 par le proprietaire.
 *
 * ## Regime retenu : editeur NON PROFESSIONNEL
 *
 * L'outil est mis a disposition gratuitement, sans facturation d'aucune
 * sorte. La LCEN dispense alors l'editeur personne physique de publier son
 * adresse postale et son telephone : il lui suffit de publier l'identite de
 * l'hebergeur et d'avoir communique la sienne a cet hebergeur, ce que fait
 * l'ouverture d'un compte Cloudflare.
 *
 * Le nom et le role de directeur de la publication sont, eux, publies
 * volontairement : le regime autorisait aussi l'anonymat vis-a-vis du
 * public. C'est un choix du proprietaire, pas une obligation.
 *
 * CE REGIME CESSE DES LA PREMIERE FACTURE. S'il y a un jour une offre
 * payante, ou si le produit est presente comme un service professionnel, les
 * sept champs editeur deviennent obligatoires au complet -- adresse postale
 * et telephone compris -- et une immatriculation est requise.
 */
export const LEGAL: LegalConfig = {
  publisherName: 'Charles HERBELIN',
  publisherLegalForm: 'Particulier — édition à titre non professionnel',
  publisherAddress:
    'Non publiée — éditeur non professionnel ; identité communiquée à l’hébergeur (LCEN)',
  publisherEmail: 'my.rooster.fr@gmail.com',
  publisherPhone: 'Non communiqué — contact par e-mail',
  publicationDirector: 'Charles HERBELIN',
  publisherRegistration: 'Sans objet — éditeur non professionnel, non immatriculé',

  // Releve le 28 novembre 2026 sur les documents de Cloudflare eux-memes, et
  // non de memoire : l'adresse est celle de la clause de notification du
  // Self-Serve Subscription Agreement, qui couvre l'offre Pages utilisee ;
  // le telephone est celui depose comme numero du declarant dans le rapport
  // annuel de la societe. Un numero plausible mais inverifiable avait ete
  // ecarte a cette occasion.
  hostName: 'Cloudflare, Inc.',
  hostAddress: '101 Townsend Street, San Francisco, CA 94107, États-Unis',
  hostPhone: '+1 888 993 5273',

  accessibilityContact: 'my.rooster.fr@gmail.com',
  // Auto-evaluation, pas un audit RGAA : axe-core sur l'interface vide,
  // peuplee et chaque fenetre, mesures de contraste, parcours clavier reel.
  // La modale Accessibilite dit elle-meme ce qui manque -- l'ecoute au
  // lecteur d'ecran. Dater cette evaluation d'un jour ou elle n'a pas eu
  // lieu serait exactement le genre de copie perimee que l'invariant 9
  // interdit ailleurs.
  accessibilityAuditDate: '2026-11-27',
};

const LEGAL_EN: LegalConfig = {
  ...LEGAL,
  publisherLegalForm: 'Individual — non-commercial personal publisher',
  publisherAddress:
    'Not published — non-commercial individual publisher; identity provided to host (French LCEN)',
  publisherPhone: 'Not provided — contact by email',
  publisherRegistration: 'Not applicable — non-commercial individual publisher',
  hostAddress: '101 Townsend Street, San Francisco, CA 94107, United States',
};

/** Identite legale dans la langue d'affichage courante. */
export function legalForLocale(locale: Locale = 'fr'): LegalConfig {
  return locale === 'en' ? LEGAL_EN : LEGAL;
}

/** Libelles lisibles, pour l'avertissement affiche dans l'interface. */
const FIELD_LABELS: Readonly<Record<keyof LegalConfig, string>> = {
  publisherName: "Nom de l'éditeur",
  publisherLegalForm: 'Forme juridique',
  publisherAddress: 'Adresse postale de l’éditeur',
  publisherEmail: 'E-mail de contact (dont demandes RGPD)',
  publisherPhone: 'Téléphone de l’éditeur',
  publicationDirector: 'Directeur ou directrice de la publication',
  publisherRegistration: 'SIRET / RCS',
  hostName: "Nom de l'hébergeur",
  hostAddress: "Adresse de l'hébergeur",
  hostPhone: "Téléphone de l'hébergeur",
  accessibilityContact: "Contact pour signaler un défaut d'accessibilité",
  accessibilityAuditDate: "Date de la dernière évaluation d'accessibilité",
};

/** Champs restant a renseigner, sous forme de libelles lisibles. */
export function missingLegalFields(config: LegalConfig = LEGAL): string[] {
  const missing: string[] = [];
  for (const [key, label] of Object.entries(FIELD_LABELS)) {
    const value = config[key as keyof LegalConfig];
    if (value === TODO || value.trim() === '') missing.push(label);
  }
  return missing;
}

/** Vrai si l'application peut etre mise en ligne sans manquement legal. */
export function isLegallyComplete(config: LegalConfig = LEGAL): boolean {
  return missingLegalFields(config).length === 0;
}

/**
 * Inventaire des finalites de stockage, affiche dans la modale
 * « Mentions legales & Confidentialite ».
 *
 * LES CLES VIENNENT DE `STORAGE_KEYS`, ELLES NE SONT PAS RECOPIEES.
 *
 * Elles l'etaient, et le proprietaire a vu le resultat : apres le renommage du
 * produit en « Occulter », la modale affichait encore quatre cles
 * `fastainonym.*`. Les cles avaient bien ete renommees dans `core/storage.ts` ;
 * c'est cette table-ci qui en gardait une copie perimee. Une promesse
 * verifiable affichee depuis une seconde source de verite ne vaut rien : ce que
 * la modale montre doit etre ce que le code ecrit.
 *
 * La direction d'import respecte la regle du depot : `src/config` -> `src/core`.
 */
export interface StoragePurpose {
  readonly key: string;
  readonly support: 'sessionStorage' | 'localStorage';
  readonly purpose: string;
  readonly lifetime: string;
}

export const STORAGE_PURPOSES: readonly StoragePurpose[] = [
  {
    key: STORAGE_KEYS.session,
    support: 'sessionStorage',
    purpose:
      'Registre temporaire des balises du document en cours, pour que la ré-identification fonctionne après un rechargement accidentel.',
    lifetime: "Effacé par le navigateur à la fermeture de l'onglet.",
  },
  {
    key: STORAGE_KEYS.favorites,
    support: 'localStorage',
    purpose:
      'Entités récurrentes que vous avez choisi de conserver, en clair ou chiffrées par votre phrase de passe.',
    lifetime: "Conservé jusqu’à effacement explicite de votre part.",
  },
  {
    key: STORAGE_KEYS.favoriteCounters,
    support: 'localStorage',
    purpose:
      "Un entier par catégorie de balise, pour qu'un nouveau jeton n'entre jamais en collision avec un favori existant. Ne contient aucune donnée personnelle.",
    lifetime: 'Effacé en même temps que les favoris.',
  },
  {
    key: STORAGE_KEYS.prefs,
    support: 'localStorage',
    purpose:
      "Vos préférences d'affichage : aperçu activé ou non, mode annoté ou brut, consigne IA, contraste maximal, langue.",
    lifetime: "Conservé jusqu’à effacement explicite de votre part.",
  },
  {
    key: STORAGE_KEYS.referenceVault,
    support: 'localStorage',
    purpose:
      'Le référentiel de votre organisation, tel qu’il vous a été remis : chiffré, et conservé chiffré. Aucune de ses règles n’est stockée en clair. La clé qui l’ouvre vit uniquement en mémoire vive et disparaît à la fermeture de l’onglet, ce qui vous oblige à la ressaisir — c’est voulu.',
    lifetime: 'Conservé jusqu’à ce que vous oubliiez le référentiel.',
  },
  {
    key: STORAGE_KEYS.referenceTokens,
    support: 'localStorage',
    purpose:
      'Correspondance entre les règles du référentiel de votre organisation et les balises que ce poste leur a attribuées. Elle ne contient ni les valeurs masquées ni leurs libellés : un identifiant technique tiré au hasard, une catégorie et un numéro. Elle laisse voir COMBIEN de règles ce poste a rencontrées, par catégorie — pas lesquelles, ni combien en compte le référentiel.',
    lifetime: 'Effacé quand vous oubliez le référentiel.',
  },
  {
    key: STORAGE_KEYS.referenceCounters,
    support: 'localStorage',
    purpose:
      "Un entier par catégorie, pour qu'une balise déjà employée par une règle du référentiel ne soit jamais réattribuée à une autre valeur. Ne contient aucune donnée personnelle. Volontairement distinct du compteur des favoris : effacer vos favoris ne doit pas pouvoir faire redescendre ce plancher-là.",
    lifetime: 'Conservé même après oubli du référentiel, pour la raison ci-dessus.',
  },
];

const STORAGE_PURPOSES_EN: readonly StoragePurpose[] = [
  {
    key: STORAGE_KEYS.session,
    support: 'sessionStorage',
    purpose:
      'Temporary token registry for the active document, so re-identification still works after an accidental reload.',
    lifetime: 'Cleared by the browser when the tab is closed.',
  },
  {
    key: STORAGE_KEYS.favorites,
    support: 'localStorage',
    purpose:
      'Recurring entities you chose to keep, stored in plaintext or encrypted with your passphrase.',
    lifetime: 'Kept until you explicitly erase them.',
  },
  {
    key: STORAGE_KEYS.favoriteCounters,
    support: 'localStorage',
    purpose:
      'One integer per category so a new token never collides with an existing favorite. Contains no personal data.',
    lifetime: 'Cleared together with favorites.',
  },
  {
    key: STORAGE_KEYS.prefs,
    support: 'localStorage',
    purpose:
      'Display preferences: preview toggle, annotated/raw mode, AI instruction prefix, max contrast, language.',
    lifetime: 'Kept until you explicitly erase them.',
  },
  {
    key: STORAGE_KEYS.referenceVault,
    support: 'localStorage',
    purpose:
      'Your organization reference file, kept encrypted at rest. No rule is stored in plaintext. The decryption key lives in RAM only and disappears when the tab closes — by design.',
    lifetime: 'Kept until you forget the reference.',
  },
  {
    key: STORAGE_KEYS.referenceTokens,
    support: 'localStorage',
    purpose:
      'Mapping between organization reference rule IDs and tokens assigned on this workstation. Holds no masked values or labels: only a random technical ID, a category, and a number.',
    lifetime: 'Cleared when you forget the reference.',
  },
  {
    key: STORAGE_KEYS.referenceCounters,
    support: 'localStorage',
    purpose:
      'One integer per category so a token previously used by a reference rule is never reassigned to another value. Separate from favorite counters.',
    lifetime: 'Kept even after forgetting the reference, for token monotonicity.',
  },
];

export function storagePurposesForLocale(locale: Locale = 'fr'): readonly StoragePurpose[] {
  return locale === 'en' ? STORAGE_PURPOSES_EN : STORAGE_PURPOSES;
}

/**
 * Durée de vie d'un support de stockage, pour les écrans qui doivent la dire.
 */
export function storageLifetime(key: string, locale: Locale = 'fr'): string {
  const table = storagePurposesForLocale(locale);
  const entry = table.find((purpose) => purpose.key === key);
  if (entry === undefined) throw new Error(`finalité de stockage inconnue : ${key}`);
  return entry.lifetime;
}
