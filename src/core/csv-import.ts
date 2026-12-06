/**
 * Import simplifie de regles au format CSV / TSV (Favoris et Constructeur RSSI).
 *
 * Module pur de `src/core/` : zero dependance npm, zero DOM.
 *
 * ## Format accepte
 *
 * - Encodage UTF-8 avec ou sans BOM (Excel « CSV UTF-8 » ajoute `\uFEFF`).
 * - Separateur auto-detecte sur la premiere ligne utile : `;` (Excel FR),
 *   `\t` (TSV / copier-coller tableur), ou `,` (CSV standard).
 * - Guillemets RFC 4180 (`"Acme, Inc."`, `""` pour un guillemet litteral).
 * - En-tete facultatif (FR ou EN) : `valeur`/`value`, `categorie`/`category`,
 *   `casse`/`case`, `accents`/`accent`. Si l'en-tete est reconnu, les colonnes
 *   sont lues par nom et toute colonne supplementaire est ignoree.
 * - Sans en-tete : `col 0 = valeur`, `col 1 = categorie` (facultative),
 *   `col 2 = casse` (facultative), `col 3 = accents` (facultative).
 * - Lignes vides et commentaires commencant par `#` ignores.
 *
 * ## Gestion des conflits
 *
 * - Doublons internes au CSV : fusionnes si identiques, signales si la meme
 *   valeur apparait avec des categories ou options differentes.
 * - Collision avec le referentiel RSSI (`scope === 'reference'`) : jamais
 *   ecrasee ni dupliquee silencieusement ; signalee a part.
 * - Collision avec un favori ou un temporaire existant :
 *   - valeur + categorie + options identiques : doublon ignore (ou promu en
 *     favori s'il etait temporaire, en conservant son jeton) ;
 *   - valeur identique mais categorie ou options differentes : conflit soumis
 *     au choix de l'utilisateur (`keep-existing` ou `overwrite-conflicts`).
 */

import type { Category, EntryScope, Locale } from './types.ts';
import type { Registry } from './registry.ts';
import type { ReferenceRule, ReferenceSensitivity } from './reference.ts';
import { formatToken, normalizeCategory } from './tokens.ts';
import { generateRuleId } from './reference-builder.ts';

export const CSV_MAX_BYTES = 2 * 1024 * 1024;
export const CSV_MAX_ROWS = 5_000;
export const CSV_MAX_VALUE_LENGTH = 512;

export type CsvDelimiter = ';' | ',' | '\t';

export interface CsvRuleRow {
  readonly line: number;
  readonly value: string;
  readonly category: Category;
  readonly caseInsensitive: boolean;
  readonly accentInsensitive: boolean;
}

export interface CsvParseIssue {
  readonly line: number;
  readonly reason: string;
}

export interface CsvInternalConflict {
  readonly value: string;
  readonly firstCategory: Category;
  readonly firstLine: number;
  readonly conflictingCategory: Category;
  readonly conflictingLine: number;
}

export interface CsvParseOptions {
  readonly defaultCategory?: Category;
  readonly defaultCaseInsensitive?: boolean;
  readonly defaultAccentInsensitive?: boolean;
  readonly locale?: Locale;
}

export interface CsvParseResult {
  readonly delimiter: CsvDelimiter;
  readonly hasHeader: boolean;
  readonly rows: readonly CsvRuleRow[];
  readonly internalDuplicates: number;
  readonly internalConflicts: readonly CsvInternalConflict[];
  readonly issues: readonly CsvParseIssue[];
}

export type CsvConflictKind = 'category' | 'options' | 'reference';

export interface CsvConflict {
  readonly incoming: CsvRuleRow;
  readonly existingId: string;
  readonly existingValue: string;
  readonly existingCategory: Category;
  readonly existingScope: EntryScope;
  readonly existingToken: string;
  readonly existingCaseInsensitive: boolean;
  readonly existingAccentInsensitive: boolean;
  readonly kind: CsvConflictKind;
}

export interface CsvPromotion {
  readonly incoming: CsvRuleRow;
  readonly existingId: string;
}

export interface CsvImportPlan {
  readonly fresh: readonly CsvRuleRow[];
  readonly exactDuplicates: readonly CsvRuleRow[];
  readonly promotions: readonly CsvPromotion[];
  readonly conflicts: readonly CsvConflict[];
  readonly referenceConflicts: readonly CsvConflict[];
}

export type CsvConflictResolution = 'keep-existing' | 'overwrite-conflicts';

export interface CsvApplyReport {
  readonly added: number;
  readonly promoted: number;
  readonly updated: number;
  readonly skippedDuplicates: number;
  readonly skippedConflicts: number;
  readonly skippedReferenceConflicts: number;
}

export interface CsvReferenceConflict {
  readonly incoming: CsvRuleRow;
  readonly existing: ReferenceRule;
  readonly kind: 'category' | 'options';
}

export interface CsvReferenceImportPlan {
  readonly fresh: readonly CsvRuleRow[];
  readonly exactDuplicates: readonly CsvRuleRow[];
  readonly conflicts: readonly CsvReferenceConflict[];
}

export interface CsvReferenceApplyResult {
  readonly rules: readonly ReferenceRule[];
  readonly added: number;
  readonly updated: number;
  readonly skippedDuplicates: number;
  readonly skippedConflicts: number;
}

// ---------------------------------------------------------------------------
// Detection rapide de fichier CSV vs JSON
// ---------------------------------------------------------------------------

/** Indique si un nom de fichier ou son contenu releve du CSV/TSV plutot que JSON. */
export function isLikelyCsvFile(fileName: string, rawText: string): boolean {
  const lowerName = fileName.trim().toLocaleLowerCase();
  if (lowerName.endsWith('.csv') || lowerName.endsWith('.tsv')) return true;
  if (lowerName.endsWith('.json')) return false;
  const trimmed = stripBom(rawText).trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) return false;
  return trimmed.length > 0;
}

// ---------------------------------------------------------------------------
// Analyse RFC 4180 + tolerances tableurs
// ---------------------------------------------------------------------------

function stripBom(text: string): string {
  return text.startsWith('\uFEFF') ? text.slice(1) : text;
}

function normalizeHeaderKey(raw: string): string {
  return raw
    .trim()
    .toLocaleLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/gu, '')
    .replace(/[\s_-]+/gu, '');
}

const VALUE_HEADERS = new Set([
  'valeur',
  'value',
  'terme',
  'term',
  'mot',
  'word',
  'texte',
  'text',
  'nom',
  'name',
  'entree',
  'entry',
  'expression',
]);

const CATEGORY_HEADERS = new Set([
  'categorie',
  'category',
  'type',
  'tag',
  'balise',
  'classe',
  'class',
  'label',
  'etiquette',
]);

const CASE_HEADERS = new Set([
  'casse',
  'case',
  'caseinsensitive',
  'insensiblecasse',
  'ignorerlacasse',
  'ignorecase',
]);

const ACCENT_HEADERS = new Set([
  'accents',
  'accent',
  'accentinsensitive',
  'insensibleaccents',
  'ignorerlesaccents',
  'ignoreaccents',
]);

/** Choisit le separateur dominant sur la premiere ligne non vide et non commentaire. */
function detectDelimiter(text: string): CsvDelimiter {
  const lines = text.split(/\r?\n/u);
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '' || trimmed.startsWith('#')) continue;

    let inQuotes = false;
    let semicolons = 0;
    let tabs = 0;
    let commas = 0;

    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          i += 1;
        } else {
          inQuotes = !inQuotes;
        }
        continue;
      }
      if (inQuotes) continue;
      if (ch === ';') semicolons += 1;
      else if (ch === '\t') tabs += 1;
      else if (ch === ',') commas += 1;
    }

    if (semicolons > 0 && semicolons >= tabs && semicolons >= commas) return ';';
    if (tabs > 0 && tabs >= commas) return '\t';
    if (commas > 0) return ',';
    return ';';
  }
  return ';';
}

interface RawCsvRecord {
  readonly line: number;
  readonly fields: readonly string[];
}

/**
 * Decoupe un texte CSV selon RFC 4180 tout en conservant le numero de ligne
 * physique de debut de chaque enregistrement pour les diagnostics.
 */
function tokenizeCsv(
  text: string,
  delimiter: CsvDelimiter,
): { readonly records: readonly RawCsvRecord[]; readonly issues: readonly CsvParseIssue[] } {
  const records: RawCsvRecord[] = [];
  const issues: CsvParseIssue[] = [];

  let fields: string[] = [];
  let field = '';
  let inQuotes = false;
  let fieldStart = true;
  let recordStartLine = 1;
  let line = 1;

  const pushRecord = (): void => {
    fields.push(field);
    field = '';
    const allEmpty = fields.every((cell) => cell.trim() === '');
    const isComment =
      fields.length >= 1 && (fields[0] ?? '').trimStart().startsWith('#');
    if (!allEmpty && !isComment) {
      records.push({ line: recordStartLine, fields });
    }
    fields = [];
    fieldStart = true;
  };

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i] ?? '';

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        if (ch === '\n') line += 1;
        field += ch;
      }
      continue;
    }

    if (fieldStart && ch === '"' && field === '') {
      if (fields.length === 0) recordStartLine = line;
      inQuotes = true;
      fieldStart = false;
      continue;
    }

    if (ch === delimiter) {
      if (fields.length === 0 && field === '') recordStartLine = line;
      fields.push(field);
      field = '';
      fieldStart = true;
      continue;
    }

    if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      pushRecord();
      line += 1;
      recordStartLine = line;
      continue;
    }

    if (fields.length === 0 && field === '') recordStartLine = line;
    field += ch;
    fieldStart = false;
  }

  if (inQuotes) {
    issues.push({
      line: recordStartLine,
      reason: 'Guillemet non fermé en fin de fichier.',
    });
  }

  if (field !== '' || fields.length > 0) {
    pushRecord();
  }

  return { records, issues };
}

function parseSensitivityFlag(raw: string): boolean | null {
  const key = normalizeHeaderKey(raw);
  if (key === '') return null;
  if (
    key === 'ignorer' ||
    key === 'insensible' ||
    key === 'insensitive' ||
    key === 'ignore' ||
    key === 'ignoree' ||
    key === 'ignores' ||
    key === 'oui' ||
    key === 'yes' ||
    key === 'true' ||
    key === '1' ||
    key === 'vrai'
  ) {
    return true;
  }
  if (
    key === 'respecter' ||
    key === 'sensible' ||
    key === 'sensitive' ||
    key === 'strict' ||
    key === 'stricte' ||
    key === 'non' ||
    key === 'no' ||
    key === 'false' ||
    key === '0' ||
    key === 'faux'
  ) {
    return false;
  }
  return null;
}

interface ColumnMap {
  readonly valueIndex: number;
  readonly categoryIndex: number | null;
  readonly caseIndex: number | null;
  readonly accentIndex: number | null;
}

function detectHeader(firstRecord: RawCsvRecord): ColumnMap | null {
  let valueIndex = -1;
  let categoryIndex: number | null = null;
  let caseIndex: number | null = null;
  let accentIndex: number | null = null;

  for (let i = 0; i < firstRecord.fields.length; i += 1) {
    const key = normalizeHeaderKey(firstRecord.fields[i] ?? '');
    if (key === '') continue;
    if (valueIndex === -1 && VALUE_HEADERS.has(key)) valueIndex = i;
    else if (categoryIndex === null && CATEGORY_HEADERS.has(key)) categoryIndex = i;
    else if (caseIndex === null && CASE_HEADERS.has(key)) caseIndex = i;
    else if (accentIndex === null && ACCENT_HEADERS.has(key)) accentIndex = i;
  }

  if (valueIndex === -1) return null;
  return { valueIndex, categoryIndex, caseIndex, accentIndex };
}

function msg(locale: Locale, fr: string, en: string): string {
  return locale === 'en' ? en : fr;
}

/**
 * Analyse un fichier CSV/TSV en liste de regles normalisees, avec detection
 * des erreurs de format et des doublons/conflits internes au fichier.
 */
export function parseCsvRules(
  rawText: string,
  options: CsvParseOptions = {},
): CsvParseResult {
  const locale: Locale = options.locale ?? 'fr';
  const defaultCategory =
    normalizeCategory(options.defaultCategory ?? (locale === 'en' ? 'OTHER' : 'AUTRE')) ??
    (locale === 'en' ? 'OTHER' : 'AUTRE');
  const defaultCase = options.defaultCaseInsensitive ?? true;
  const defaultAccent = options.defaultAccentInsensitive ?? false;

  const byteLength = new TextEncoder().encode(rawText).byteLength;
  if (byteLength > CSV_MAX_BYTES) {
    return {
      delimiter: ';',
      hasHeader: false,
      rows: [],
      internalDuplicates: 0,
      internalConflicts: [],
      issues: [
        {
          line: 1,
          reason: msg(
            locale,
            'Fichier CSV trop volumineux (limite : 2 Mio).',
            'CSV file too large (limit: 2 MiB).',
          ),
        },
      ],
    };
  }

  const clean = stripBom(rawText);
  const delimiter = detectDelimiter(clean);
  const { records, issues: tokenIssues } = tokenizeCsv(clean, delimiter);
  const issues: CsvParseIssue[] = [...tokenIssues];

  if (records.length === 0) {
    return {
      delimiter,
      hasHeader: false,
      rows: [],
      internalDuplicates: 0,
      internalConflicts: [],
      issues,
    };
  }

  const firstRecord = records[0];
  const headerMap = firstRecord === undefined ? null : detectHeader(firstRecord);
  const hasHeader = headerMap !== null;
  const colMap: ColumnMap = headerMap ?? {
    valueIndex: 0,
    categoryIndex: 1,
    caseIndex: 2,
    accentIndex: 3,
  };
  const dataRecords = hasHeader ? records.slice(1) : records;

  if (dataRecords.length > CSV_MAX_ROWS) {
    issues.push({
      line: dataRecords[CSV_MAX_ROWS]?.line ?? CSV_MAX_ROWS + 1,
      reason: msg(
        locale,
        `Limite atteinte : seules les ${String(CSV_MAX_ROWS)} premières lignes sont analysées.`,
        `Limit reached: only the first ${String(CSV_MAX_ROWS)} rows are parsed.`,
      ),
    });
  }

  const rows: CsvRuleRow[] = [];
  const seen = new Map<string, CsvRuleRow>();
  let internalDuplicates = 0;
  const internalConflicts: CsvInternalConflict[] = [];

  for (const record of dataRecords.slice(0, CSV_MAX_ROWS)) {
    const rawValue = (record.fields[colMap.valueIndex] ?? '').trim();
    if (rawValue === '') {
      issues.push({
        line: record.line,
        reason: msg(locale, 'Valeur vide ignorée.', 'Empty value skipped.'),
      });
      continue;
    }
    if (rawValue.length > CSV_MAX_VALUE_LENGTH) {
      issues.push({
        line: record.line,
        reason: msg(
          locale,
          `Valeur trop longue (> ${String(CSV_MAX_VALUE_LENGTH)} caractères).`,
          `Value too long (> ${String(CSV_MAX_VALUE_LENGTH)} characters).`,
        ),
      });
      continue;
    }

    let category = defaultCategory;
    if (colMap.categoryIndex !== null) {
      const rawCat = (record.fields[colMap.categoryIndex] ?? '').trim();
      if (rawCat !== '') {
        const normalized = normalizeCategory(rawCat);
        if (normalized === null) {
          issues.push({
            line: record.line,
            reason: msg(
              locale,
              `Catégorie « ${rawCat} » inexploitable.`,
              `Invalid category “${rawCat}”.`,
            ),
          });
          continue;
        }
        category = normalized;
      }
    }

    let caseInsensitive = defaultCase;
    if (colMap.caseIndex !== null) {
      const rawCase = (record.fields[colMap.caseIndex] ?? '').trim();
      if (rawCase !== '') {
        const parsed = parseSensitivityFlag(rawCase);
        if (parsed === null) {
          issues.push({
            line: record.line,
            reason: msg(
              locale,
              `Option de casse « ${rawCase} » non reconnue (attendu : insensible/sensible ou oui/non).`,
              `Unrecognized case option “${rawCase}” (expected: insensitive/sensitive or yes/no).`,
            ),
          });
          continue;
        }
        caseInsensitive = parsed;
      }
    }

    let accentInsensitive = defaultAccent;
    if (colMap.accentIndex !== null) {
      const rawAccent = (record.fields[colMap.accentIndex] ?? '').trim();
      if (rawAccent !== '') {
        const parsed = parseSensitivityFlag(rawAccent);
        if (parsed === null) {
          issues.push({
            line: record.line,
            reason: msg(
              locale,
              `Option d’accents « ${rawAccent} » non reconnue (attendu : insensible/sensible ou oui/non).`,
              `Unrecognized accent option “${rawAccent}” (expected: insensitive/sensitive or yes/no).`,
            ),
          });
          continue;
        }
        accentInsensitive = parsed;
      }
    }

    const dedupKey = rawValue.toLocaleLowerCase();
    const prev = seen.get(dedupKey);
    if (prev !== undefined) {
      if (
        prev.category === category &&
        prev.caseInsensitive === caseInsensitive &&
        prev.accentInsensitive === accentInsensitive
      ) {
        internalDuplicates += 1;
      } else {
        internalConflicts.push({
          value: rawValue,
          firstCategory: prev.category,
          firstLine: prev.line,
          conflictingCategory: category,
          conflictingLine: record.line,
        });
      }
      continue;
    }

    const row: CsvRuleRow = {
      line: record.line,
      value: rawValue,
      category,
      caseInsensitive,
      accentInsensitive,
    };
    seen.set(dedupKey, row);
    rows.push(row);
  }

  return {
    delimiter,
    hasHeader,
    rows,
    internalDuplicates,
    internalConflicts,
    issues,
  };
}

// ---------------------------------------------------------------------------
// Planification et application sur le Registre (Favoris personnels)
// ---------------------------------------------------------------------------

/**
 * Compare les lignes CSV au registre local et classe chaque ligne :
 *  - `fresh` : nouvelle entree a creer ;
 *  - `exactDuplicates` : deja en favori a l'identique ;
 *  - `promotions` : deja en temporaire a l'identique (sera promue en favori) ;
 *  - `conflicts` : meme valeur dans l'espace personnel mais categorie ou
 *    options differentes ;
 *  - `referenceConflicts` : deja gouvernee par le referentiel RSSI actif
 *    (jamais ecrasee par un CSV personnel).
 */
export function planCsvRegistryImport(
  registry: Registry,
  rows: readonly CsvRuleRow[],
): CsvImportPlan {
  const fresh: CsvRuleRow[] = [];
  const exactDuplicates: CsvRuleRow[] = [];
  const promotions: CsvPromotion[] = [];
  const conflicts: CsvConflict[] = [];
  const referenceConflicts: CsvConflict[] = [];

  for (const row of rows) {
    const refMatch = registry.findByValue(row.value, 'reference');
    if (refMatch !== undefined) {
      referenceConflicts.push({
        incoming: row,
        existingId: refMatch.id,
        existingValue: refMatch.value,
        existingCategory: refMatch.category,
        existingScope: refMatch.scope,
        existingToken: formatToken(refMatch.category, refMatch.index),
        existingCaseInsensitive: refMatch.caseInsensitive,
        existingAccentInsensitive: refMatch.accentInsensitive,
        kind: 'reference',
      });
      continue;
    }

    const existing = registry.findByValue(row.value, 'favorite');
    if (existing === undefined) {
      fresh.push(row);
      continue;
    }

    const sameCategory = existing.category === row.category;
    const sameOptions =
      existing.caseInsensitive === row.caseInsensitive &&
      existing.accentInsensitive === row.accentInsensitive;

    if (sameCategory && sameOptions) {
      if (existing.scope === 'favorite') {
        exactDuplicates.push(row);
      } else {
        promotions.push({ incoming: row, existingId: existing.id });
      }
      continue;
    }

    conflicts.push({
      incoming: row,
      existingId: existing.id,
      existingValue: existing.value,
      existingCategory: existing.category,
      existingScope: existing.scope,
      existingToken: formatToken(existing.category, existing.index),
      existingCaseInsensitive: existing.caseInsensitive,
      existingAccentInsensitive: existing.accentInsensitive,
      kind: sameCategory ? 'options' : 'category',
    });
  }

  return {
    fresh,
    exactDuplicates,
    promotions,
    conflicts,
    referenceConflicts,
  };
}

/**
 * Applique un plan d'import CSV au registre selon la strategie de resolution
 * choisie par l'utilisateur. Ne touche jamais au referentiel RSSI.
 */
export function applyCsvRegistryImport(
  registry: Registry,
  plan: CsvImportPlan,
  resolution: CsvConflictResolution = 'keep-existing',
): CsvApplyReport {
  let added = 0;
  let promoted = 0;
  let updated = 0;
  let skippedConflicts = 0;

  for (const row of plan.fresh) {
    registry.add({
      value: row.value,
      category: row.category,
      scope: 'favorite',
      active: true,
      caseInsensitive: row.caseInsensitive,
      accentInsensitive: row.accentInsensitive,
    });
    added += 1;
  }

  for (const item of plan.promotions) {
    registry.setScope(item.existingId, 'favorite');
    promoted += 1;
  }

  for (const conflict of plan.conflicts) {
    if (resolution === 'keep-existing') {
      skippedConflicts += 1;
      continue;
    }
    const existing = registry.get(conflict.existingId);
    if (existing === undefined || existing.scope === 'reference') {
      skippedConflicts += 1;
      continue;
    }
    registry.update(conflict.existingId, {
      category: conflict.incoming.category,
      caseInsensitive: conflict.incoming.caseInsensitive,
      accentInsensitive: conflict.incoming.accentInsensitive,
    });
    if (existing.scope !== 'favorite') {
      registry.setScope(conflict.existingId, 'favorite');
    }
    updated += 1;
  }

  return {
    added,
    promoted,
    updated,
    skippedDuplicates: plan.exactDuplicates.length,
    skippedConflicts,
    skippedReferenceConflicts: plan.referenceConflicts.length,
  };
}

// ---------------------------------------------------------------------------
// Planification et application sur un brouillon de Referentiel RSSI
// ---------------------------------------------------------------------------

function toSensitivity(insensitive: boolean): ReferenceSensitivity {
  return insensitive ? 'ignorer' : 'respecter';
}

/** Compare des lignes CSV aux regles deja presentes dans le constructeur RSSI. */
export function planCsvReferenceImport(
  existingRules: readonly ReferenceRule[],
  rows: readonly CsvRuleRow[],
): CsvReferenceImportPlan {
  const byExact = new Map<string, ReferenceRule>();
  const byLower = new Map<string, ReferenceRule>();
  for (const rule of existingRules) {
    byExact.set(rule.valeur, rule);
    if (rule.casse === 'ignorer') {
      byLower.set(rule.valeur.toLocaleLowerCase(), rule);
    }
  }

  const fresh: CsvRuleRow[] = [];
  const exactDuplicates: CsvRuleRow[] = [];
  const conflicts: CsvReferenceConflict[] = [];

  for (const row of rows) {
    const existing =
      byExact.get(row.value) ?? byLower.get(row.value.toLocaleLowerCase());
    if (existing === undefined) {
      fresh.push(row);
      continue;
    }

    const nextCasse = toSensitivity(row.caseInsensitive);
    const nextAccents = toSensitivity(row.accentInsensitive);
    const sameCategory = existing.categorie === row.category;
    const sameOptions = existing.casse === nextCasse && existing.accents === nextAccents;

    if (sameCategory && sameOptions) {
      exactDuplicates.push(row);
    } else {
      conflicts.push({
        incoming: row,
        existing,
        kind: sameCategory ? 'options' : 'category',
      });
    }
  }

  return { fresh, exactDuplicates, conflicts };
}

/**
 * Applique un import CSV sur un brouillon RSSI.
 *
 * En mode `overwrite-conflicts`, l'identifiant technique `rule.id` de la regle
 * existante est conserve (spec § 3.1 : stabilite des jetons sur les postes).
 */
export function applyCsvReferenceImport(
  existingRules: readonly ReferenceRule[],
  plan: CsvReferenceImportPlan,
  resolution: CsvConflictResolution = 'keep-existing',
  newId: () => string = generateRuleId,
): CsvReferenceApplyResult {
  const next = [...existingRules];
  let updated = 0;
  let skippedConflicts = 0;

  for (const conflict of plan.conflicts) {
    if (resolution === 'keep-existing') {
      skippedConflicts += 1;
      continue;
    }
    const idx = next.findIndex((r) => r.id === conflict.existing.id);
    if (idx === -1) {
      skippedConflicts += 1;
      continue;
    }
    next[idx] = {
      id: conflict.existing.id,
      kind: 'literal',
      valeur: conflict.incoming.value,
      categorie: conflict.incoming.category,
      casse: toSensitivity(conflict.incoming.caseInsensitive),
      accents: toSensitivity(conflict.incoming.accentInsensitive),
    };
    updated += 1;
  }

  for (const row of plan.fresh) {
    next.push({
      id: newId(),
      kind: 'literal',
      valeur: row.value,
      categorie: row.category,
      casse: toSensitivity(row.caseInsensitive),
      accents: toSensitivity(row.accentInsensitive),
    });
  }

  return {
    rules: next,
    added: plan.fresh.length,
    updated,
    skippedDuplicates: plan.exactDuplicates.length,
    skippedConflicts,
  };
}
