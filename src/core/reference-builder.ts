/**
 * Construction et validation d'un referentiel RSSI en clair (`occulter.reference` v1).
 *
 * Module pur de `src/core/` : zero dependance npm, zero DOM. Sert le
 * constructeur local `rssi.html` et reste directement testable sous Node.
 *
 * Respecte la specification § 3.1 : les identifiants de regles sont tires au
 * sort (`crypto.getRandomValues`), jamais derives de la valeur en clair.
 */

import {
  parseReference,
  REFERENCE_FORMAT,
  REFERENCE_VERSION,
  type Reference,
  type ReferenceRule,
  type ReferenceSensitivity,
} from './reference.ts';
import { normalizeCategory } from './tokens.ts';

/** Genere un identifiant technique aleatoire (12 caracteres hex prefixes par `r`). */
export function generateRuleId(): string {
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  let hex = '';
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return `r${hex}`;
}

/** Dates par defaut : aujourd'hui et +1 an, au format ISO `AAAA-MM-JJ`. */
export function defaultReferenceDates(now: Date = new Date()): {
  readonly emisLe: string;
  readonly valideJusquau: string;
} {
  const toIso = (date: Date): string => date.toISOString().slice(0, 10);
  const nextYear = new Date(
    Date.UTC(now.getUTCFullYear() + 1, now.getUTCMonth(), now.getUTCDate()),
  );
  return {
    emisLe: toIso(now),
    valideJusquau: toIso(nextYear),
  };
}

export interface BulkRuleDefaults {
  readonly categorie: string;
  readonly casse: ReferenceSensitivity;
  readonly accents: ReferenceSensitivity;
}

export interface BulkParseResult {
  readonly rules: readonly ReferenceRule[];
  readonly errors: readonly string[];
}

/**
 * Analyse une saisie multi-lignes de regles.
 *
 * Formats acceptes par ligne :
 *  - `Boréal Outillage` (utilise la categorie par defaut)
 *  - `Boréal Outillage;ENTREPRISE` (ou separateur tabulation / virgule)
 *
 * Les lignes vides et les commentaires commencant par `#` sont ignores.
 */
export function parseBulkRules(
  rawText: string,
  defaults: BulkRuleDefaults,
  newId: () => string = generateRuleId,
): BulkParseResult {
  const defaultCategory = normalizeCategory(defaults.categorie);
  if (defaultCategory === null) {
    return { rules: [], errors: [`Catégorie par défaut invalide : « ${defaults.categorie} ».`] };
  }

  const rules: ReferenceRule[] = [];
  const errors: string[] = [];
  const lines = rawText.split(/\r?\n/u);

  for (const [index, rawLine] of lines.entries()) {
    const trimmed = rawLine.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;

    // On choisit le premier separateur explicite present : `;`, `\t`, sinon `,`.
    const sep = trimmed.includes(';')
      ? ';'
      : trimmed.includes('\t')
        ? '\t'
        : trimmed.includes(',')
          ? ','
          : null;

    let valeur = trimmed;
    let categorie = defaultCategory;

    if (sep !== null) {
      const sepIndex = trimmed.lastIndexOf(sep);
      const left = trimmed.slice(0, sepIndex).trim();
      const right = trimmed.slice(sepIndex + 1).trim();
      if (left === '') {
        errors.push(`Ligne ${String(index + 1)} : valeur manquante avant « ${sep} ».`);
        continue;
      }
      valeur = left;
      if (right !== '') {
        const normalized = normalizeCategory(right);
        if (normalized === null) {
          errors.push(`Ligne ${String(index + 1)} : catégorie « ${right} » inexploitable.`);
          continue;
        }
        categorie = normalized;
      }
    }

    rules.push({
      id: newId(),
      kind: 'literal',
      valeur,
      categorie,
      casse: defaults.casse,
      accents: defaults.accents,
    });
  }

  return { rules, errors };
}

export interface ReferenceDraft {
  readonly organisation: string;
  readonly emisLe: string;
  readonly valideJusquau: string;
  readonly verrouillerDesactivation: boolean;
  readonly regles: readonly ReferenceRule[];
}

export type BuildReferenceOutcome =
  | { readonly ok: true; readonly json: string; readonly reference: Reference }
  | { readonly ok: false; readonly reasons: readonly string[] };

/**
 * Serialise un brouillon en JSON `occulter.reference` v1 et le passe par
 * `parseReference` (source de verite unique de validation).
 */
export function buildReferenceJson(draft: ReferenceDraft): BuildReferenceOutcome {
  const payload = {
    format: REFERENCE_FORMAT,
    version: REFERENCE_VERSION,
    organisation: draft.organisation.trim(),
    emisLe: draft.emisLe.trim(),
    valideJusquau: draft.valideJusquau.trim(),
    verrouillerDesactivation: draft.verrouillerDesactivation,
    regles: draft.regles.map((r) => ({
      id: r.id,
      kind: r.kind,
      valeur: r.valeur,
      categorie: r.categorie,
      casse: r.casse,
      accents: r.accents,
    })),
  };

  const json = `${JSON.stringify(payload, null, 2)}\n`;
  const rawBytes = new TextEncoder().encode(json).byteLength;
  const parsed = parseReference(json, rawBytes);
  if (!parsed.ok) {
    return { ok: false, reasons: parsed.reasons };
  }
  return { ok: true, json, reference: parsed.reference };
}
