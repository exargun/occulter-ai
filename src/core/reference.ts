/**
 * Referentiel RSSI : lecture et validation du fichier, en clair.
 *
 * Specification : `docs/2026-11-27-spec-referentiel-rssi.md`.
 *
 * ## Ce que ce module fait, et ce qu'il ne fait pas
 *
 * Il ANALYSE un fichier deja dechiffre et rend soit un referentiel valide,
 * soit la liste des raisons de refus. Il ne dechiffre pas -- c'est
 * `crypto-vault.ts` -- et il n'attribue aucun jeton : l'allocation est une
 * decision du poste, pas du fichier (§ 7 de la specification).
 *
 * Aucune dependance npm, invariant 2 du depot.
 *
 * ## Le parti pris de refus
 *
 * Un fichier fourni par un tiers est hostile par defaut. Deux dangers
 * distincts, traites separement :
 *
 *  - **Epuiser le poste.** Memes bornes d'esprit que le plafond d'iterations
 *    PBKDF2 : un fichier de 2 Mio, 20 000 regles, 512 caracteres par valeur.
 *    Verifiees A L'ANALYSE, avant toute construction d'objet.
 *  - **Appliquer un referentiel ampute en croyant l'appliquer entier.** Un
 *    lecteur V1 qui rencontre `kind: "regex"` et l'ignore en silence protege
 *    moins que ce que l'usager croit, et rien a l'ecran ne le dit. On refuse
 *    le fichier et on NOMME les types non pris en charge.
 */

import { normalizeCategory } from './tokens.ts';

/** Etiquette de format. Un fichier sans elle n'est pas un referentiel. */
export const REFERENCE_FORMAT = 'occulter.reference';

/** Seule version de format emise et lue par cette implementation. */
export const REFERENCE_VERSION = 1;

/**
 * Seul `kind` admis en V1.
 *
 * Pas de regex, et les deux raisons ne sont pas de meme poids. ReDoS d'abord :
 * JavaScript n'a pas de moteur a temps lineaire, et un motif mal ecrit par un
 * RSSI non specialiste fige l'onglet de tous ses utilisateurs. Mais la plus
 * genante est l'autre : un motif reconnait PLUSIEURS valeurs, donc le modele
 * « une entree, un jeton » ne s'y applique pas.
 *
 * Le champ existe des la V1 pour qu'on puisse en ajouter sans changer de
 * version de format.
 */
export const SUPPORTED_KINDS: readonly string[] = ['literal'];

/**
 * Bornes de taille.
 *
 * NON MESUREES : ce sont les propositions de la specification, et c'est son
 * point le plus faible, ecrit comme tel. A caler sur un referentiel reel des
 * qu'il en existe un. Elles se changent sans toucher au format.
 */
export const REFERENCE_LIMITS = {
  /** Octets du fichier en clair. */
  maxBytes: 2 * 1024 * 1024,
  maxRules: 20_000,
  maxValueLength: 512,
  maxOrganisationLength: 200,
} as const;

/** Sensibilite d'une regle, reglee par entree et non globalement. */
export type ReferenceSensitivity = 'ignorer' | 'respecter';

export interface ReferenceRule {
  /** Identifiant technique ALEATOIRE, jamais derive de la valeur (§ 3.1). */
  readonly id: string;
  readonly kind: 'literal';
  readonly valeur: string;
  readonly categorie: string;
  readonly casse: ReferenceSensitivity;
  readonly accents: ReferenceSensitivity;
}

export interface Reference {
  readonly organisation: string;
  readonly emisLe: string;
  readonly valideJusquau: string;
  /** Si vrai, l'usager ne peut pas desactiver une regle ponctuellement. */
  readonly verrouillerDesactivation: boolean;
  readonly regles: readonly ReferenceRule[];
}

export type ReferenceParse =
  | { readonly ok: true; readonly reference: Reference }
  | { readonly ok: false; readonly reasons: readonly string[] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Date ISO `AAAA-MM-JJ`, et une vraie date : `2026-02-31` est refusee. */
function isIsoDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value);
}

function sensitivity(value: unknown, defaut: ReferenceSensitivity): ReferenceSensitivity | null {
  if (value === undefined) return defaut;
  if (value === 'ignorer' || value === 'respecter') return value;
  return null;
}

/**
 * Analyse une regle. Rend la regle, ou la raison du refus.
 *
 * Le rang sert aux messages : « regle 3 » est exploitable par un RSSI qui
 * doit corriger son fichier, « une regle » ne l'est pas.
 */
function parseRule(raw: unknown, rang: number): ReferenceRule | string {
  const ou = `règle ${String(rang + 1)}`;
  if (!isRecord(raw)) return `${ou} : ce n'est pas un objet.`;

  const id = raw['id'];
  if (typeof id !== 'string' || id.trim() === '') return `${ou} : \`id\` manquant.`;

  const kind = raw['kind'];
  if (typeof kind !== 'string') return `${ou} : \`kind\` manquant.`;
  if (!SUPPORTED_KINDS.includes(kind)) return `${ou} : type « ${kind} » non pris en charge.`;

  const valeur = raw['valeur'];
  if (typeof valeur !== 'string' || valeur.trim() === '') {
    return `${ou} : \`valeur\` manquante.`;
  }
  if (valeur.length > REFERENCE_LIMITS.maxValueLength) {
    return `${ou} : valeur de ${String(valeur.length)} caractères, maximum ${String(
      REFERENCE_LIMITS.maxValueLength,
    )}.`;
  }

  const categorieBrute = raw['categorie'];
  if (typeof categorieBrute !== 'string') return `${ou} : \`categorie\` manquante.`;
  const categorie = normalizeCategory(categorieBrute);
  if (categorie === null) return `${ou} : catégorie « ${categorieBrute} » inexploitable.`;

  const casse = sensitivity(raw['casse'], 'ignorer');
  if (casse === null) return `${ou} : \`casse\` doit valoir « ignorer » ou « respecter ».`;
  const accents = sensitivity(raw['accents'], 'respecter');
  if (accents === null) return `${ou} : \`accents\` doit valoir « ignorer » ou « respecter ».`;

  return { id, kind: 'literal', valeur, categorie, casse, accents };
}

/**
 * Analyse un referentiel en clair.
 *
 * `rawBytes` est la taille du fichier d'origine, que l'appelant connait et
 * que cette fonction ne peut pas deviner : le texte lui arrive deja
 * dechiffre, donc plus long ou plus court que l'octet transmis.
 */
export function parseReference(text: string, rawBytes = text.length): ReferenceParse {
  const reasons: string[] = [];

  if (rawBytes > REFERENCE_LIMITS.maxBytes) {
    return {
      ok: false,
      reasons: [
        `Fichier de ${String(Math.round(rawBytes / 1024))} kio, maximum ${String(
          REFERENCE_LIMITS.maxBytes / 1024 / 1024,
        )} Mio.`,
      ],
    };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reasons: ['Le fichier n’est pas du JSON valide.'] };
  }

  if (!isRecord(parsed)) return { ok: false, reasons: ['Le fichier n’est pas un objet JSON.'] };

  if (parsed['format'] !== REFERENCE_FORMAT) {
    return {
      ok: false,
      reasons: [`Ce n’est pas un référentiel « ${REFERENCE_FORMAT} ».`],
    };
  }
  if (parsed['version'] !== REFERENCE_VERSION) {
    return {
      ok: false,
      reasons: [
        `Version de format ${String(parsed['version'])} non prise en charge, attendu ${String(
          REFERENCE_VERSION,
        )}.`,
      ],
    };
  }

  const organisation = parsed['organisation'];
  if (typeof organisation !== 'string' || organisation.trim() === '') {
    reasons.push('`organisation` manquante.');
  } else if (organisation.length > REFERENCE_LIMITS.maxOrganisationLength) {
    reasons.push('`organisation` trop longue.');
  }

  if (!isIsoDate(parsed['emisLe'])) reasons.push('`emisLe` doit être une date AAAA-MM-JJ.');
  if (!isIsoDate(parsed['valideJusquau'])) {
    reasons.push('`valideJusquau` doit être une date AAAA-MM-JJ.');
  }

  const verrou = parsed['verrouillerDesactivation'];
  if (verrou !== undefined && typeof verrou !== 'boolean') {
    reasons.push('`verrouillerDesactivation` doit être un booléen.');
  }

  const regles = parsed['regles'];
  if (!Array.isArray(regles)) {
    reasons.push('`regles` doit être une liste.');
    return { ok: false, reasons };
  }
  if (regles.length === 0) reasons.push('Le référentiel ne contient aucune règle.');
  if (regles.length > REFERENCE_LIMITS.maxRules) {
    return {
      ok: false,
      reasons: [
        `${String(regles.length)} règles, maximum ${String(REFERENCE_LIMITS.maxRules)}.`,
      ],
    };
  }

  const retenues: ReferenceRule[] = [];
  const vus = new Set<string>();
  for (const [rang, brute] of regles.entries()) {
    const issue = parseRule(brute, rang);
    if (typeof issue === 'string') {
      reasons.push(issue);
      continue;
    }
    if (vus.has(issue.id)) {
      reasons.push(`règle ${String(rang + 1)} : \`id\` « ${issue.id} » en double.`);
      continue;
    }
    vus.add(issue.id);
    retenues.push(issue);
  }

  if (reasons.length > 0) return { ok: false, reasons };

  return {
    ok: true,
    reference: {
      organisation: organisation as string,
      emisLe: parsed['emisLe'] as string,
      valideJusquau: parsed['valideJusquau'] as string,
      verrouillerDesactivation: verrou === true,
      regles: retenues,
    },
  };
}

/** Vrai si le referentiel a depasse sa date de validite, a la date donnee. */
export function isExpired(reference: Reference, now: Date): boolean {
  const limite = new Date(`${reference.valideJusquau}T23:59:59Z`);
  return now.getTime() > limite.getTime();
}
