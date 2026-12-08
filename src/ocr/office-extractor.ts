/**
 * Extraction 100 % locale des documents bureautiques ZIP/XML :
 * `.docx` (Word), `.xlsx` (Excel), `.pptx` (PowerPoint) et `.odt` (LibreOffice).
 *
 * Zero dependance npm, zero requete reseau (`connect-src 'none'`), zero `innerHTML` :
 *  - Lecture de l'archive ZIP (STORED + DEFLATE via `DecompressionStream('deflate-raw')`
 *    natif des navigateurs modernes et de Node.js 22).
 *  - Bornes strictes anti-ZIP-bomb (taille archive, nombre d'entrees, taille decompressee).
 *  - Parsing XML par `DOMParser('application/xml')` (sans execution ni XXE).
 *  - Conversion des tableaux Word / Excel / PowerPoint / ODT en tableaux Markdown GFM
 *    directement reeditables dans la Zone 1 et parfaitement lisibles par les IA.
 */

import type { Locale } from '../core/types.ts';

export type OfficeDocumentKind = 'docx' | 'xlsx' | 'pptx' | 'odt';

export interface OfficeExtractionResult {
  readonly kind: OfficeDocumentKind;
  readonly text: string;
  readonly sectionCount: number;
  readonly tableCount: number;
  readonly truncated: boolean;
}

const MAX_ARCHIVE_BYTES = 25 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 2000;
const MAX_ENTRY_UNCOMPRESSED_BYTES = 15 * 1024 * 1024;
const MAX_TOTAL_UNCOMPRESSED_BYTES = 40 * 1024 * 1024;
const MAX_XLSX_SHEETS = 50;
const MAX_XLSX_ROWS = 2000;
const MAX_XLSX_COLS = 50;
const MAX_ODT_REPEAT = 32;

const SIG_EOCD = 0x06054b50;
const SIG_CENTRAL_DIR = 0x02014b50;
const SIG_LOCAL_HEADER = 0x04034b50;

const UTF8_DECODER = new TextDecoder('utf-8');

interface ZipCentralEntry {
  readonly name: string;
  readonly method: number;
  readonly flags: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localHeaderOffset: number;
}

/** Detecte le format bureautique pris en charge a partir du nom ou du type MIME. */
export function detectOfficeKind(file: {
  readonly name: string;
  readonly type?: string;
}): OfficeDocumentKind | null {
  const lower = file.name.toLowerCase();
  if (lower.endsWith('.docx')) return 'docx';
  if (lower.endsWith('.xlsx')) return 'xlsx';
  if (lower.endsWith('.pptx')) return 'pptx';
  if (lower.endsWith('.odt')) return 'odt';

  const mime = (file.type ?? '').toLowerCase();
  if (mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document') {
    return 'docx';
  }
  if (mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet') {
    return 'xlsx';
  }
  if (mime === 'application/vnd.openxmlformats-officedocument.presentationml.presentation') {
    return 'pptx';
  }
  if (mime === 'application/vnd.oasis.opendocument.text') {
    return 'odt';
  }
  return null;
}

// ---------------------------------------------------------------------------
// Decompression ZIP securisee (pur TypeScript + DecompressionStream)
// ---------------------------------------------------------------------------

function findEocdOffset(bytes: Uint8Array, view: DataView): number {
  const minOffset = Math.max(0, bytes.length - 65557);
  for (let offset = bytes.length - 22; offset >= minOffset; offset -= 1) {
    if (view.getUint32(offset, true) === SIG_EOCD) {
      const commentLen = view.getUint16(offset + 20, true);
      if (offset + 22 + commentLen === bytes.length) {
        return offset;
      }
    }
  }
  return -1;
}

function parseZipDirectory(bytes: Uint8Array): Map<string, ZipCentralEntry> {
  if (bytes.length > MAX_ARCHIVE_BYTES) {
    throw new Error('Archive bureautique trop volumineuse (limite 25 Mo).');
  }
  if (bytes.length < 22) {
    throw new Error('Fichier bureautique invalide ou tronqué (archive ZIP attendue).');
  }

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocdOffset = findEocdOffset(bytes, view);
  if (eocdOffset < 0) {
    throw new Error(
      'Archive ZIP introuvable. Vérifiez que le fichier n’est pas chiffré ni au format binaire ancien (.doc/.xls/.ppt).',
    );
  }

  const entryCount = view.getUint16(eocdOffset + 10, true);
  const cdSize = view.getUint32(eocdOffset + 12, true);
  const cdOffset = view.getUint32(eocdOffset + 16, true);

  if (entryCount > MAX_ZIP_ENTRIES) {
    throw new Error(`Archive refusée : trop d’entrées (${String(entryCount)} > ${String(MAX_ZIP_ENTRIES)}).`);
  }
  if (cdOffset + cdSize > bytes.length) {
    throw new Error('Répertoire central ZIP incohérent ou tronqué.');
  }

  const entries = new Map<string, ZipCentralEntry>();
  let cursor = cdOffset;
  let declaredTotal = 0;

  for (let i = 0; i < entryCount; i += 1) {
    if (cursor + 46 > bytes.length || view.getUint32(cursor, true) !== SIG_CENTRAL_DIR) {
      throw new Error('Entrée centrale ZIP invalide.');
    }
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLen = view.getUint16(cursor + 28, true);
    const extraLen = view.getUint16(cursor + 30, true);
    const commentLen = view.getUint16(cursor + 32, true);
    const localHeaderOffset = view.getUint32(cursor + 42, true);

    const nameStart = cursor + 46;
    const nameEnd = nameStart + nameLen;
    if (nameEnd > bytes.length) {
      throw new Error('Nom d’entrée ZIP hors limites.');
    }
    const name = UTF8_DECODER.decode(bytes.subarray(nameStart, nameEnd));
    cursor = nameEnd + extraLen + commentLen;

    if ((flags & 0x1) !== 0) {
      throw new Error('Archive bureautique protégée par mot de passe : déchiffrez-la d’abord.');
    }
    if (uncompressedSize > MAX_ENTRY_UNCOMPRESSED_BYTES) {
      throw new Error(`Entrée « ${name} » trop volumineuse après décompression.`);
    }
    declaredTotal += uncompressedSize;
    if (declaredTotal > MAX_TOTAL_UNCOMPRESSED_BYTES) {
      throw new Error('Archive refusée : volume décompressé supérieur à la limite de sécurité (40 Mo).');
    }

    entries.set(name, {
      name,
      method,
      flags,
      compressedSize,
      uncompressedSize,
      localHeaderOffset,
    });
  }

  return entries;
}

async function inflateRawWithLimit(compressed: Uint8Array, limitBytes: number): Promise<Uint8Array> {
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Décompression DEFLATE indisponible dans ce navigateur.');
  }
  const stream = new DecompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  const payload = new Uint8Array(compressed.byteLength);
  payload.set(compressed);
  const writePromise = writer.write(payload).then(() => writer.close());

  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;

  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > limitBytes) {
        await reader.cancel();
        throw new Error('Flux décompressé supérieur à la limite de sécurité.');
      }
      chunks.push(value);
    }
  } finally {
    await writePromise.catch(() => undefined);
  }

  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return out;
}

async function readZipEntryBytes(
  archive: Uint8Array,
  entry: ZipCentralEntry,
  budget: { remaining: number },
): Promise<Uint8Array> {
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  const off = entry.localHeaderOffset;
  if (off + 30 > archive.length || view.getUint32(off, true) !== SIG_LOCAL_HEADER) {
    throw new Error(`En-tête local ZIP invalide pour « ${entry.name} ».`);
  }
  const nameLen = view.getUint16(off + 26, true);
  const extraLen = view.getUint16(off + 28, true);
  const dataStart = off + 30 + nameLen + extraLen;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > archive.length) {
    throw new Error(`Données compressées tronquées pour « ${entry.name} ».`);
  }
  const rawSlice = archive.subarray(dataStart, dataEnd);
  const maxAllowed = Math.min(MAX_ENTRY_UNCOMPRESSED_BYTES, budget.remaining);

  let inflated: Uint8Array;
  if (entry.method === 0) {
    if (rawSlice.byteLength > maxAllowed) {
      throw new Error(`Entrée « ${entry.name} » dépasse le quota mémoire.`);
    }
    inflated = rawSlice;
  } else if (entry.method === 8) {
    inflated = await inflateRawWithLimit(rawSlice, maxAllowed);
  } else {
    throw new Error(
      `Méthode de compression ZIP non prise en charge (${String(entry.method)}) pour « ${entry.name} ».`,
    );
  }

  budget.remaining -= inflated.byteLength;
  return inflated;
}

async function readXmlEntry(
  archive: Uint8Array,
  entries: Map<string, ZipCentralEntry>,
  path: string,
  budget: { remaining: number },
): Promise<Document | null> {
  const entry = entries.get(path);
  if (entry === undefined) return null;
  const bytes = await readZipEntryBytes(archive, entry, budget);
  const xml = UTF8_DECODER.decode(bytes);
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  if (doc.getElementsByTagName('parsererror').length > 0) {
    throw new Error(`XML invalide dans « ${path} ».`);
  }
  return doc;
}

// ---------------------------------------------------------------------------
// Utilitaires XML et formatage Markdown GFM
// ---------------------------------------------------------------------------

function localNameOf(node: Node): string {
  if (node.nodeType !== 1) return '';
  const el = node as Element;
  if (el.localName !== '') return el.localName;
  const idx = el.nodeName.indexOf(':');
  return idx >= 0 ? el.nodeName.slice(idx + 1) : el.nodeName;
}

function childElements(parent: Node): Element[] {
  const out: Element[] = [];
  for (let child = parent.firstChild; child !== null; child = child.nextSibling) {
    if (child.nodeType === 1) out.push(child as Element);
  }
  return out;
}

function escapeMdCell(value: string): string {
  return value
    .replace(/\r?\n/gu, ' ')
    .replace(/\s+/gu, ' ')
    .trim()
    .replace(/\|/gu, '\\|');
}

/** Formate une grille en tableau Markdown GFM propre. */
export function formatMarkdownTable(rows: readonly (readonly string[])[]): string {
  const cleaned = rows
    .map((row) => row.map(escapeMdCell))
    .filter((row) => row.some((cell) => cell !== ''));
  if (cleaned.length === 0) return '';

  let colCount = 0;
  for (const row of cleaned) {
    for (let i = row.length - 1; i >= 0; i -= 1) {
      if ((row[i] ?? '') !== '') {
        colCount = Math.max(colCount, i + 1);
        break;
      }
    }
  }
  if (colCount === 0) return '';

  const padRow = (row: readonly string[]): string => {
    const cells: string[] = [];
    for (let c = 0; c < colCount; c += 1) {
      cells.push(row[c] ?? '');
    }
    return `| ${cells.join(' | ')} |`;
  };

  const header = cleaned[0] ?? [];
  const sep = `| ${Array.from({ length: colCount }, () => '---').join(' | ')} |`;
  const body = cleaned.slice(1).map(padRow);
  return [padRow(header), sep, ...body].join('\n');
}

function extractNumericSuffix(path: string): number {
  const match = /(\d+)\.xml$/u.exec(path);
  return match?.[1] !== undefined ? Number.parseInt(match[1], 10) : 0;
}

// ---------------------------------------------------------------------------
// 1. DOCX (Word)
// ---------------------------------------------------------------------------

function extractDocxParagraphText(p: Element): { readonly text: string; readonly headingLevel: number } {
  let headingLevel = 0;
  const parts: string[] = [];

  const walk = (node: Element): void => {
    const ln = localNameOf(node);
    if (ln === 'pStyle') {
      const val = node.getAttribute('w:val') ?? node.getAttribute('val') ?? '';
      const m = /^(?:Heading|Titre|Title)\s*([1-6])$/iu.exec(val.trim());
      if (m?.[1] !== undefined) {
        headingLevel = Number.parseInt(m[1], 10);
      } else if (/^Title$/iu.test(val.trim())) {
        headingLevel = 1;
      }
      return;
    }
    if (ln === 't') {
      parts.push(node.textContent);
      return;
    }
    if (ln === 'tab') {
      parts.push(' ');
      return;
    }
    if (ln === 'br' || ln === 'cr') {
      parts.push('\n');
      return;
    }
    if (ln === 'delText') {
      return;
    }
    for (const child of childElements(node)) {
      walk(child);
    }
  };

  walk(p);
  const text = parts
    .join('')
    .replace(/[ \t]+/gu, ' ')
    .replace(/ *\n */gu, '\n')
    .trim();
  return { text, headingLevel };
}

function extractDocxTable(tbl: Element): string {
  const rows: string[][] = [];
  for (const rowEl of childElements(tbl)) {
    if (localNameOf(rowEl) !== 'tr') continue;
    const cells: string[] = [];
    for (const cellEl of childElements(rowEl)) {
      if (localNameOf(cellEl) !== 'tc') continue;
      const cellParts: string[] = [];
      for (const child of childElements(cellEl)) {
        if (localNameOf(child) === 'p') {
          const { text } = extractDocxParagraphText(child);
          if (text !== '') cellParts.push(text);
        }
      }
      cells.push(cellParts.join(' '));
    }
    if (cells.length > 0) rows.push(cells);
  }
  return formatMarkdownTable(rows);
}

function extractDocxContainerBlocks(container: Element): {
  readonly blocks: string[];
  readonly tableCount: number;
} {
  const blocks: string[] = [];
  let tableCount = 0;

  for (const child of childElements(container)) {
    const ln = localNameOf(child);
    if (ln === 'p') {
      const { text, headingLevel } = extractDocxParagraphText(child);
      if (text !== '') {
        blocks.push(headingLevel > 0 ? `${'#'.repeat(headingLevel)} ${text}` : text);
      }
    } else if (ln === 'tbl') {
      const md = extractDocxTable(child);
      if (md !== '') {
        blocks.push(md);
        tableCount += 1;
      }
    } else if (ln === 'sdt') {
      const content = childElements(child).find((el) => localNameOf(el) === 'sdtContent');
      if (content !== undefined) {
        const inner = extractDocxContainerBlocks(content);
        blocks.push(...inner.blocks);
        tableCount += inner.tableCount;
      }
    }
  }

  return { blocks, tableCount };
}

async function extractDocx(
  archive: Uint8Array,
  entries: Map<string, ZipCentralEntry>,
  budget: { remaining: number },
): Promise<OfficeExtractionResult> {
  const docXml = await readXmlEntry(archive, entries, 'word/document.xml', budget);
  if (docXml === null) {
    throw new Error('Fichier DOCX incomplet : word/document.xml introuvable.');
  }

  const body = [...docXml.getElementsByTagName('*')].find((el) => localNameOf(el) === 'body');
  if (body === undefined) {
    throw new Error('Corps du document DOCX introuvable.');
  }

  const allBlocks: string[] = [];
  let tableCount = 0;

  // En-tetes eventuels (souvent porteurs de coordonnees / raison sociale)
  const headerPaths = [...entries.keys()]
    .filter((k) => /^word\/header\d+\.xml$/u.test(k))
    .sort((a, b) => extractNumericSuffix(a) - extractNumericSuffix(b));
  for (const hp of headerPaths) {
    const hXml = await readXmlEntry(archive, entries, hp, budget);
    if (hXml?.documentElement !== undefined) {
      const res = extractDocxContainerBlocks(hXml.documentElement);
      allBlocks.push(...res.blocks);
      tableCount += res.tableCount;
    }
  }

  const mainRes = extractDocxContainerBlocks(body);
  allBlocks.push(...mainRes.blocks);
  tableCount += mainRes.tableCount;

  // Pieds de page eventuels (SIRET, IBAN, adresse)
  const footerPaths = [...entries.keys()]
    .filter((k) => /^word\/footer\d+\.xml$/u.test(k))
    .sort((a, b) => extractNumericSuffix(a) - extractNumericSuffix(b));
  for (const fp of footerPaths) {
    const fXml = await readXmlEntry(archive, entries, fp, budget);
    if (fXml?.documentElement !== undefined) {
      const res = extractDocxContainerBlocks(fXml.documentElement);
      allBlocks.push(...res.blocks);
      tableCount += res.tableCount;
    }
  }

  return {
    kind: 'docx',
    text: allBlocks.join('\n\n'),
    sectionCount: 1,
    tableCount,
    truncated: false,
  };
}

// ---------------------------------------------------------------------------
// 2. ODT (LibreOffice / OpenDocument Text)
// ---------------------------------------------------------------------------

function extractOdtInlineText(node: Node): string {
  if (node.nodeType === 3) {
    return node.nodeValue ?? '';
  }
  if (node.nodeType !== 1) return '';
  const el = node as Element;
  const ln = localNameOf(el);
  if (ln === 's') {
    const count = Number.parseInt(el.getAttribute('text:c') ?? el.getAttribute('c') ?? '1', 10);
    return ' '.repeat(Math.max(1, Math.min(8, Number.isNaN(count) ? 1 : count)));
  }
  if (ln === 'tab') return ' ';
  if (ln === 'line-break') return '\n';

  let acc = '';
  for (let child = el.firstChild; child !== null; child = child.nextSibling) {
    acc += extractOdtInlineText(child);
  }
  return acc;
}

function extractOdtTable(tbl: Element): string {
  const rows: string[][] = [];

  const collectRows = (parent: Element): void => {
    for (const child of childElements(parent)) {
      const ln = localNameOf(child);
      if (ln === 'table-header-rows') {
        collectRows(child);
      } else if (ln === 'table-row') {
        const cells: string[] = [];
        for (const cellEl of childElements(child)) {
          if (localNameOf(cellEl) !== 'table-cell') continue;
          const repeatAttr =
            cellEl.getAttribute('table:number-columns-repeated') ??
            cellEl.getAttribute('number-columns-repeated') ??
            '1';
          const repeat = Math.max(
            1,
            Math.min(MAX_ODT_REPEAT, Number.parseInt(repeatAttr, 10) || 1),
          );
          const cellParts: string[] = [];
          for (const p of childElements(cellEl)) {
            const pName = localNameOf(p);
            if (pName === 'p' || pName === 'h') {
              const t = extractOdtInlineText(p).replace(/\s+/gu, ' ').trim();
              if (t !== '') cellParts.push(t);
            }
          }
          const cellText = cellParts.join(' ');
          for (let r = 0; r < repeat; r += 1) {
            cells.push(cellText);
          }
        }
        // Retire les cellules vides repetees en fin de ligne
        while (cells.length > 0 && cells[cells.length - 1] === '') {
          cells.pop();
        }
        if (cells.length > 0) rows.push(cells);
      }
    }
  };

  collectRows(tbl);
  return formatMarkdownTable(rows);
}

async function extractOdt(
  archive: Uint8Array,
  entries: Map<string, ZipCentralEntry>,
  budget: { remaining: number },
): Promise<OfficeExtractionResult> {
  const contentXml = await readXmlEntry(archive, entries, 'content.xml', budget);
  if (contentXml === null) {
    throw new Error('Fichier ODT incomplet : content.xml introuvable.');
  }

  const officeText = [...contentXml.getElementsByTagName('*')].find(
    (el) => localNameOf(el) === 'text',
  );
  if (officeText === undefined) {
    throw new Error('Corps du document ODT introuvable.');
  }

  const blocks: string[] = [];
  let tableCount = 0;

  const visit = (parent: Element): void => {
    for (const child of childElements(parent)) {
      const ln = localNameOf(child);
      if (ln === 'h') {
        const levelRaw =
          child.getAttribute('text:outline-level') ?? child.getAttribute('outline-level') ?? '1';
        const level = Math.max(1, Math.min(6, Number.parseInt(levelRaw, 10) || 1));
        const text = extractOdtInlineText(child).replace(/[ \t]+/gu, ' ').trim();
        if (text !== '') blocks.push(`${'#'.repeat(level)} ${text}`);
      } else if (ln === 'p') {
        const text = extractOdtInlineText(child)
          .replace(/[ \t]+/gu, ' ')
          .replace(/ *\n */gu, '\n')
          .trim();
        if (text !== '') blocks.push(text);
      } else if (ln === 'list') {
        for (const item of childElements(child)) {
          if (localNameOf(item) !== 'list-item') continue;
          const itemParts: string[] = [];
          for (const sub of childElements(item)) {
            if (localNameOf(sub) === 'p') {
              const t = extractOdtInlineText(sub).replace(/\s+/gu, ' ').trim();
              if (t !== '') itemParts.push(t);
            }
          }
          if (itemParts.length > 0) blocks.push(`- ${itemParts.join(' ')}`);
        }
      } else if (ln === 'table') {
        const md = extractOdtTable(child);
        if (md !== '') {
          blocks.push(md);
          tableCount += 1;
        }
      } else if (ln === 'section') {
        visit(child);
      }
    }
  };

  visit(officeText);

  return {
    kind: 'odt',
    text: blocks.join('\n\n'),
    sectionCount: 1,
    tableCount,
    truncated: false,
  };
}

// ---------------------------------------------------------------------------
// 3. XLSX (Excel)
// ---------------------------------------------------------------------------

function colLettersToIndex(ref: string): number {
  const m = /^([A-Z]+)/iu.exec(ref);
  if (m?.[1] === undefined) return -1;
  const letters = m[1].toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

function parseSharedStrings(doc: Document | null): string[] {
  if (doc === null) return [];
  const out: string[] = [];
  for (const el of doc.getElementsByTagName('*')) {
    if (localNameOf(el) !== 'si') continue;
    const parts: string[] = [];
    for (const sub of el.getElementsByTagName('*')) {
      if (localNameOf(sub) === 't') parts.push(sub.textContent);
    }
    out.push(parts.join(''));
  }
  return out;
}

function resolveXlsxSheets(
  workbookXml: Document | null,
  relsXml: Document | null,
  entries: Map<string, ZipCentralEntry>,
): readonly { readonly name: string; readonly path: string }[] {
  const relMap = new Map<string, string>();
  if (relsXml !== null) {
    for (const rel of relsXml.getElementsByTagName('*')) {
      if (localNameOf(rel) !== 'Relationship') continue;
      const id = rel.getAttribute('Id');
      const target = rel.getAttribute('Target');
      if (id !== null && target !== null) {
        const clean = target.replace(/^\/+/u, '');
        relMap.set(id, clean.startsWith('xl/') ? clean : `xl/${clean}`);
      }
    }
  }

  const ordered: { readonly name: string; readonly path: string }[] = [];
  if (workbookXml !== null) {
    for (const sheet of workbookXml.getElementsByTagName('*')) {
      if (localNameOf(sheet) !== 'sheet') continue;
      const name = sheet.getAttribute('name') ?? `Feuille ${String(ordered.length + 1)}`;
      const rid = sheet.getAttribute('r:id') ?? sheet.getAttribute('id') ?? '';
      const mapped = relMap.get(rid);
      if (mapped !== undefined && entries.has(mapped)) {
        ordered.push({ name, path: mapped });
      }
    }
  }

  if (ordered.length > 0) return ordered;

  return [...entries.keys()]
    .filter((k) => /^xl\/worksheets\/sheet\d+\.xml$/u.test(k))
    .sort((a, b) => extractNumericSuffix(a) - extractNumericSuffix(b))
    .map((path, idx) => ({ name: `Feuille ${String(idx + 1)}`, path }));
}

async function extractXlsx(
  archive: Uint8Array,
  entries: Map<string, ZipCentralEntry>,
  budget: { remaining: number },
): Promise<OfficeExtractionResult> {
  const [sharedStringsXml, workbookXml, relsXml] = await Promise.all([
    readXmlEntry(archive, entries, 'xl/sharedStrings.xml', budget),
    readXmlEntry(archive, entries, 'xl/workbook.xml', budget),
    readXmlEntry(archive, entries, 'xl/_rels/workbook.xml.rels', budget),
  ]);

  const sharedStrings = parseSharedStrings(sharedStringsXml);
  const sheets = resolveXlsxSheets(workbookXml, relsXml, entries);
  if (sheets.length === 0) {
    throw new Error('Aucune feuille trouvée dans le classeur XLSX.');
  }

  const sections: string[] = [];
  let tableCount = 0;
  let truncated = sheets.length > MAX_XLSX_SHEETS;
  const maxSheets = Math.min(sheets.length, MAX_XLSX_SHEETS);

  for (let s = 0; s < maxSheets; s += 1) {
    const sheet = sheets[s];
    if (sheet === undefined) continue;
    const sheetXml = await readXmlEntry(archive, entries, sheet.path, budget);
    if (sheetXml === null) continue;

    const sheetData = [...sheetXml.getElementsByTagName('*')].find(
      (el) => localNameOf(el) === 'sheetData',
    );
    if (sheetData === undefined) continue;

    const rows: string[][] = [];
    let rowCount = 0;

    for (const rowEl of childElements(sheetData)) {
      if (localNameOf(rowEl) !== 'row') continue;
      if (rowCount >= MAX_XLSX_ROWS) {
        truncated = true;
        break;
      }
      rowCount += 1;

      const cells: string[] = [];
      let fallbackCol = 0;
      for (const cellEl of childElements(rowEl)) {
        if (localNameOf(cellEl) !== 'c') continue;
        const ref = cellEl.getAttribute('r') ?? '';
        const colIdx = ref !== '' ? colLettersToIndex(ref) : fallbackCol;
        const targetCol = colIdx >= 0 ? colIdx : fallbackCol;
        fallbackCol = targetCol + 1;
        if (targetCol >= MAX_XLSX_COLS) {
          truncated = true;
          continue;
        }

        const type = cellEl.getAttribute('t') ?? '';
        let value: string;
        if (type === 'inlineStr') {
          const tParts: string[] = [];
          for (const sub of cellEl.getElementsByTagName('*')) {
            if (localNameOf(sub) === 't') tParts.push(sub.textContent);
          }
          value = tParts.join('');
        } else {
          const vEl = childElements(cellEl).find((c) => localNameOf(c) === 'v');
          const rawVal = vEl?.textContent ?? '';
          if (type === 's') {
            const idx = Number.parseInt(rawVal, 10);
            value = Number.isNaN(idx) ? '' : (sharedStrings[idx] ?? '');
          } else if (type === 'b') {
            value = rawVal === '1' ? 'TRUE' : 'FALSE';
          } else {
            value = rawVal;
          }
        }

        while (cells.length <= targetCol) cells.push('');
        cells[targetCol] = value;
      }

      if (cells.some((c) => c.trim() !== '')) {
        rows.push(cells);
      }
    }

    const md = formatMarkdownTable(rows);
    if (md !== '') {
      sections.push(`## ${sheet.name}\n\n${md}`);
      tableCount += 1;
    }
  }

  return {
    kind: 'xlsx',
    text: sections.join('\n\n'),
    sectionCount: sections.length,
    tableCount,
    truncated,
  };
}

// ---------------------------------------------------------------------------
// 4. PPTX (PowerPoint)
// ---------------------------------------------------------------------------

function extractPptxParagraphText(p: Element): string {
  const parts: string[] = [];
  for (const sub of p.getElementsByTagName('*')) {
    const ln = localNameOf(sub);
    if (ln === 't') parts.push(sub.textContent);
    else if (ln === 'br') parts.push('\n');
  }
  return parts
    .join('')
    .replace(/[ \t]+/gu, ' ')
    .replace(/ *\n */gu, '\n')
    .trim();
}

function extractPptxTable(tbl: Element): string {
  const rows: string[][] = [];
  for (const rowEl of childElements(tbl)) {
    if (localNameOf(rowEl) !== 'tr') continue;
    const cells: string[] = [];
    for (const cellEl of childElements(rowEl)) {
      if (localNameOf(cellEl) !== 'tc') continue;
      const cellParts: string[] = [];
      for (const sub of cellEl.getElementsByTagName('*')) {
        if (localNameOf(sub) === 'p') {
          const t = extractPptxParagraphText(sub);
          if (t !== '') cellParts.push(t);
        }
      }
      cells.push(cellParts.join(' '));
    }
    if (cells.length > 0) rows.push(cells);
  }
  return formatMarkdownTable(rows);
}

async function extractPptx(
  archive: Uint8Array,
  entries: Map<string, ZipCentralEntry>,
  budget: { remaining: number },
  locale: Locale,
): Promise<OfficeExtractionResult> {
  const slidePaths = [...entries.keys()]
    .filter((k) => /^ppt\/slides\/slide\d+\.xml$/u.test(k))
    .sort((a, b) => extractNumericSuffix(a) - extractNumericSuffix(b));

  if (slidePaths.length === 0) {
    throw new Error('Aucune diapositive trouvée dans le fichier PPTX.');
  }

  const sections: string[] = [];
  let tableCount = 0;

  for (let i = 0; i < slidePaths.length; i += 1) {
    const path = slidePaths[i];
    if (path === undefined) continue;
    const slideXml = await readXmlEntry(archive, entries, path, budget);
    if (slideXml === null) continue;

    const slideBlocks: string[] = [];
    const seenTables = new Set<Element>();

    const walk = (node: Element): void => {
      const ln = localNameOf(node);
      if (ln === 'tbl') {
        seenTables.add(node);
        const md = extractPptxTable(node);
        if (md !== '') {
          slideBlocks.push(md);
          tableCount += 1;
        }
        return;
      }
      if (ln === 'p') {
        // Evite de doubler les paragraphes deja extraits dans un tableau
        let ancestor: Node | null = node.parentNode;
        while (ancestor !== null) {
          if (ancestor.nodeType === 1 && seenTables.has(ancestor as Element)) return;
          ancestor = ancestor.parentNode;
        }
        const t = extractPptxParagraphText(node);
        if (t !== '') slideBlocks.push(t);
        return;
      }
      for (const child of childElements(node)) {
        walk(child);
      }
    };

    walk(slideXml.documentElement);

    if (slideBlocks.length > 0) {
      const label = locale === 'en' ? 'Slide' : 'Diapositive';
      sections.push(`## ${label} ${String(i + 1)}\n\n${slideBlocks.join('\n\n')}`);
    }
  }

  return {
    kind: 'pptx',
    text: sections.join('\n\n'),
    sectionCount: sections.length,
    tableCount,
    truncated: false,
  };
}

// ---------------------------------------------------------------------------
// Point d'entree public
// ---------------------------------------------------------------------------

/** Extrait un document `.docx`, `.xlsx`, `.pptx` ou `.odt` 100 % localement. */
export async function extractOfficeDocument(
  file: Blob & { readonly name: string; readonly type?: string },
  options?: { readonly locale?: Locale },
): Promise<OfficeExtractionResult> {
  const kind = detectOfficeKind(file);
  if (kind === null) {
    throw new Error('Format bureautique non pris en charge.');
  }

  const archive = new Uint8Array(await file.arrayBuffer());
  const entries = parseZipDirectory(archive);
  const budget = { remaining: MAX_TOTAL_UNCOMPRESSED_BYTES };

  switch (kind) {
    case 'docx':
      return extractDocx(archive, entries, budget);
    case 'odt':
      return extractOdt(archive, entries, budget);
    case 'xlsx':
      return extractXlsx(archive, entries, budget);
    case 'pptx':
      return extractPptx(archive, entries, budget, options?.locale ?? 'fr');
  }
}
