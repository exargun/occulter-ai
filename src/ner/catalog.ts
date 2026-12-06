/**
 * Catalogue des modeles NER locaux recommandes, validation d'un dossier modele
 * et correspondance des etiquettes BIO vers les categories Occulter (FR / EN).
 *
 * Contrainte absolue : aucune URL `http://` ou `https://` dans ce module
 * (`scripts/verify-dist.ts` garantit 0 URL externe dans `dist/`). Les chemins
 * Hugging Face affiches dans l'aide sont nus (`huggingface.co/...`), comme le
 * chemin du depot GitHub.
 */

import type { Category, Locale } from '../core/types.ts';

export interface NerModelProfile {
  readonly id: 'nym-q4' | 'mbert-q8';
  readonly name: string;
  readonly repoPath: string;
  readonly license: string;
  readonly approxSizeMb: number;
  readonly languagesFr: string;
  readonly languagesEn: string;
  readonly summaryFr: string;
  readonly summaryEn: string;
  readonly recommended: boolean;
  readonly files: readonly string[];
}

export const NER_WASM_FILENAME = 'ort-wasm-simd-threaded.asyncify.wasm';
/** Chemin nu (sans https://) pour le telechargement manuel du runtime WASM. */
export const NER_WASM_UNPKG_PATH =
  'unpkg.com/onnxruntime-web@1.31.1/dist/ort-wasm-simd-threaded.asyncify.wasm';

/** Modeles ouverts recommandes, valides pour WebGPU et WASM. */
export const NER_MODEL_PROFILES: readonly NerModelProfile[] = [
  {
    id: 'nym-q4',
    name: 'nym-pii-multilingual (q4)',
    repoPath: 'huggingface.co/onnx-community/nym-pii-multilingual-ONNX',
    license: 'MIT',
    approxSizeMb: 210,
    languagesFr: 'FR, EN + 21 langues (40 types PII)',
    languagesEn: 'EN, FR + 21 languages (40 PII types)',
    summaryFr:
      'Modèle ModernBERT conçu pour l’anonymisation PII (noms, sociétés, adresses, dates de naissance, identifiants), validé WebGPU et WASM.',
    summaryEn:
      'ModernBERT model purpose-built for PII anonymization (names, companies, addresses, birth dates, IDs), validated on WebGPU and WASM.',
    recommended: true,
    files: [
      'config.json',
      'tokenizer.json',
      'onnx/model_q4.onnx',
      'onnx/model_q4.onnx_data',
      NER_WASM_FILENAME,
    ],
  },
  {
    id: 'mbert-q8',
    name: 'bert-base-multilingual-ner (int8)',
    repoPath: 'huggingface.co/onnx-community/bert-base-multilingual-cased-ner-hrl-ONNX',
    license: 'Apache 2.0',
    approxSizeMb: 185,
    languagesFr: 'FR, EN + 8 langues (PER, ORG, LOC, DATE)',
    languagesEn: 'EN, FR + 8 languages (PER, ORG, LOC, DATE)',
    summaryFr:
      'Modèle BERT multilingue classique en un seul fichier ONNX (personnes, organisations, lieux, dates).',
    summaryEn:
      'Classic multilingual BERT model in a single ONNX file (persons, organizations, locations, dates).',
    recommended: false,
    files: [
      'config.json',
      'tokenizer.json',
      'onnx/model_quantized.onnx',
      NER_WASM_FILENAME,
    ],
  },
] as const;

export interface LocalFileLike {
  readonly name: string;
  readonly size: number;
  readonly webkitRelativePath?: string;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
}

export interface NerFolderInspectionOk {
  readonly ok: true;
  readonly modelName: string;
  readonly configFile: LocalFileLike;
  readonly tokenizerFile: LocalFileLike;
  readonly onnxFile: LocalFileLike;
  readonly externalDataFile: LocalFileLike | null;
  readonly wasmFile: LocalFileLike;
  readonly totalBytes: number;
}

export interface NerFolderInspectionError {
  readonly ok: false;
  readonly missing: readonly string[];
}

export type NerFolderInspection = NerFolderInspectionOk | NerFolderInspectionError;

function baseName(file: LocalFileLike): string {
  const path = file.webkitRelativePath !== undefined && file.webkitRelativePath !== ''
    ? file.webkitRelativePath
    : file.name;
  const parts = path.split(/[\\/]/u);
  return parts[parts.length - 1] ?? file.name;
}

function folderLabel(files: readonly LocalFileLike[]): string {
  for (const file of files) {
    const rel = file.webkitRelativePath;
    if (rel?.includes('/') === true) {
      const root = rel.split('/')[0];
      if (root !== undefined && root !== '') return root;
    }
  }
  return 'local-ner';
}

/**
 * Choisit le fichier ONNX le plus adapte si plusieurs variantes coexistent dans
 * un meme dossier (`q4` prioritaire pour WebGPU/WASM, puis `quantized`/`int8`,
 * puis `fp16`, puis `model.onnx`).
 */
function pickBestOnnxFile(candidates: readonly LocalFileLike[]): LocalFileLike | null {
  if (candidates.length === 0) return null;
  const rank = (name: string): number => {
    const lower = name.toLocaleLowerCase();
    if (lower.includes('q4')) return 0;
    if (lower.includes('quantized') || lower.includes('int8') || lower.includes('uint8')) return 1;
    if (lower.includes('fp16')) return 2;
    if (lower === 'model.onnx') return 3;
    return 4;
  };
  const sorted = [...candidates].sort(
    (a, b) => rank(baseName(a)) - rank(baseName(b)) || a.size - b.size,
  );
  return sorted[0] ?? null;
}

/**
 * Inspecte une liste de fichiers locaux (issue d'un `<input webkitdirectory>`
 * ou d'un `FileList`) et identifie les artefacts requis pour l'inference locale.
 */
export function inspectNerFolderFiles(
  files: readonly LocalFileLike[],
): NerFolderInspection {
  let configFile: LocalFileLike | null = null;
  let tokenizerFile: LocalFileLike | null = null;
  let wasmFile: LocalFileLike | null = null;
  const onnxCandidates: LocalFileLike[] = [];
  const dataFiles = new Map<string, LocalFileLike>();

  for (const file of files) {
    const name = baseName(file);
    const lower = name.toLocaleLowerCase();
    if (lower === 'config.json' && configFile === null) {
      configFile = file;
    } else if (lower === 'tokenizer.json' && tokenizerFile === null) {
      tokenizerFile = file;
    } else if (lower.endsWith('.onnx')) {
      onnxCandidates.push(file);
    } else if (lower.endsWith('.onnx_data')) {
      dataFiles.set(lower, file);
    } else if (lower === NER_WASM_FILENAME || (lower.endsWith('.wasm') && wasmFile === null)) {
      wasmFile = file;
    }
  }

  const onnxFile = pickBestOnnxFile(onnxCandidates);
  const missing: string[] = [];
  if (configFile === null) missing.push('config.json');
  if (tokenizerFile === null) missing.push('tokenizer.json');
  if (onnxFile === null) missing.push('model*.onnx');
  if (wasmFile === null) missing.push(NER_WASM_FILENAME);

  if (missing.length > 0 || configFile === null || tokenizerFile === null || onnxFile === null || wasmFile === null) {
    return { ok: false, missing };
  }

  const onnxName = baseName(onnxFile).toLocaleLowerCase();
  const externalDataFile = dataFiles.get(`${onnxName}_data`) ?? null;

  const totalBytes =
    configFile.size +
    tokenizerFile.size +
    onnxFile.size +
    (externalDataFile?.size ?? 0) +
    wasmFile.size;

  return {
    ok: true,
    modelName: folderLabel(files),
    configFile,
    tokenizerFile,
    onnxFile,
    externalDataFile,
    wasmFile,
    totalBytes,
  };
}

// ---------------------------------------------------------------------------
// Correspondance des labels BIO vers les categories Occulter
// ---------------------------------------------------------------------------

/**
 * Convertit un label NER brut (ex. `B-PER`, `I-GIVENNAME`, `B-COMPANY`,
 * `B-STREET_ADDRESS`, `ORG`) en categorie Occulter adaptee a la locale.
 *
 * Retourne `null` pour le label hors-entite (`O`) ou les types non pertinents.
 */
export function mapNerLabelToCategory(rawLabel: string, locale: Locale): Category | null {
  const trimmed = rawLabel.trim();
  if (trimmed === '' || trimmed === 'O' || trimmed === '0') return null;

  // Retire le prefixe BIO / BILOU (`B-`, `I-`, `L-`, `U-`, `E-`, `S-`).
  const stripped = trimmed.replace(/^[BILUES]-/iu, '').toUpperCase();
  if (stripped === '' || stripped === 'O') return null;

  const en = locale === 'en';

  // Prenoms
  if (
    stripped === 'FIRST_NAME' ||
    stripped === 'FIRSTNAME' ||
    stripped === 'GIVENNAME' ||
    stripped === 'GIVEN_NAME'
  ) {
    return en ? 'FIRST_NAME' : 'PRENOM';
  }

  // Noms de famille
  if (
    stripped === 'LAST_NAME' ||
    stripped === 'LASTNAME' ||
    stripped === 'SURNAME' ||
    stripped === 'FAMILY_NAME'
  ) {
    return en ? 'LAST_NAME' : 'NOM';
  }

  // Personnes (nom complet ou generique)
  if (
    stripped === 'PER' ||
    stripped === 'PERSON' ||
    stripped === 'NAME' ||
    stripped === 'FULL_NAME' ||
    stripped === 'PATIENT' ||
    stripped === 'DOCTOR' ||
    stripped === 'USERNAME' ||
    stripped === 'USER_NAME'
  ) {
    return en ? 'PERSON' : 'PERSONNE';
  }

  // Organisations / entreprises
  if (
    stripped === 'ORG' ||
    stripped === 'ORGANIZATION' ||
    stripped === 'ORGANISATION' ||
    stripped === 'COMPANY' ||
    stripped === 'COMPANY_NAME' ||
    stripped === 'EMPLOYER' ||
    stripped === 'HOSPITAL' ||
    stripped === 'BANK'
  ) {
    return en ? 'COMPANY' : 'ENTREPRISE';
  }

  // Adresses et lieux (couvre les 8 labels d'adresse de nym-pii-multilingual + CoNLL)
  if (
    stripped === 'LOC' ||
    stripped === 'LOCATION' ||
    stripped === 'GPE' ||
    stripped === 'ADDRESS' ||
    stripped === 'STREET' ||
    stripped === 'STREET_NAME' ||
    stripped === 'STREETNAME' ||
    stripped === 'STREET_ADDRESS' ||
    stripped === 'SECONDARY_ADDRESS' ||
    stripped === 'BUILDINGNUM' ||
    stripped === 'BUILDING_NUMBER' ||
    stripped === 'HOUSE_NUMBER' ||
    stripped === 'STREET_NUMBER' ||
    stripped === 'CITY' ||
    stripped === 'ZIP' ||
    stripped === 'ZIPCODE' ||
    stripped === 'ZIP_CODE' ||
    stripped === 'POSTCODE' ||
    stripped === 'POSTAL_CODE' ||
    stripped === 'STATE' ||
    stripped === 'COUNTRY' ||
    stripped === 'GEO'
  ) {
    return en ? 'ADDRESS' : 'ADRESSE';
  }

  // Coordonnees et identifiants techniques
  if (stripped === 'EMAIL' || stripped === 'EMAIL_ADDRESS') return 'EMAIL';
  if (
    stripped === 'PHONE' ||
    stripped === 'PHONE_NUMBER' ||
    stripped === 'TELEPHONE' ||
    stripped === 'TELEPHONENUM' ||
    stripped === 'FAX' ||
    stripped === 'FAX_NUMBER'
  ) {
    return en ? 'PHONE' : 'TELEPHONE';
  }
  if (stripped === 'IBAN') return 'IBAN';
  if (
    stripped === 'IP' ||
    stripped === 'IPV4' ||
    stripped === 'IP_ADDRESS' ||
    stripped === 'IPV6' ||
    stripped === 'MAC_ADDRESS'
  ) {
    return 'IPV4';
  }
  if (stripped === 'URL' || stripped === 'WEBSITE') return 'URL';

  // Identifiants sensibles, dates de naissance, cles, numeros de dossier, banque
  if (
    stripped.includes('ID') ||
    stripped.includes('SSN') ||
    stripped.includes('PASSPORT') ||
    stripped.includes('LICENSE') ||
    stripped.includes('LICENCE') ||
    stripped.includes('CARD') ||
    stripped.includes('ACCOUNT') ||
    stripped.includes('ROUTING') ||
    stripped.includes('SWIFT') ||
    stripped.includes('BIC') ||
    stripped === 'CVV' ||
    stripped === 'PIN' ||
    stripped.includes('TAX') ||
    stripped.includes('TIN') ||
    stripped.includes('MEDICAL') ||
    stripped.includes('SECRET') ||
    stripped.includes('PASSWORD') ||
    stripped.includes('KEY') ||
    stripped.includes('TOKEN') ||
    stripped.includes('DOB') ||
    stripped.includes('BIRTH') ||
    stripped === 'DATE' ||
    stripped === 'TIME' ||
    stripped === 'AGE' ||
    stripped === 'REF'
  ) {
    return 'REF';
  }

  return en ? 'OTHER' : 'AUTRE';
}
