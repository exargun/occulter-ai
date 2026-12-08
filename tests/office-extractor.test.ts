// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import {
  detectOfficeKind,
  extractOfficeDocument,
  formatMarkdownTable,
} from '../src/ocr/office-extractor.ts';

const ENC = new TextEncoder();

async function deflateRaw(input: Uint8Array): Promise<Uint8Array> {
  const stream = new CompressionStream('deflate-raw');
  const writer = stream.writable.getWriter();
  const copy = new Uint8Array(input.byteLength);
  copy.set(input);
  const writeDone = writer.write(copy).then(() => writer.close());
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  await writeDone;
  const out = new Uint8Array(total);
  let off = 0;
  for (const c of chunks) {
    out.set(c, off);
    off += c.byteLength;
  }
  return out;
}

/** Construit une archive ZIP minimale (STORED ou DEFLATE) pour tester l'extracteur en reel. */
async function buildZip(
  files: Readonly<Record<string, string>>,
  options?: { readonly method?: 0 | 8; readonly encrypted?: boolean },
): Promise<Uint8Array> {
  const method = options?.method ?? 8;
  const flags = options?.encrypted === true ? 0x1 : 0x0;
  const localParts: Uint8Array[] = [];
  const cdParts: Uint8Array[] = [];
  let offset = 0;

  for (const [name, content] of Object.entries(files)) {
    const nameBytes = ENC.encode(name);
    const rawBytes = ENC.encode(content);
    const compBytes = method === 8 ? await deflateRaw(rawBytes) : rawBytes;

    const local = new Uint8Array(30 + nameBytes.length + compBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, flags, true);
    lv.setUint16(8, method, true);
    lv.setUint32(18, compBytes.length, true);
    lv.setUint32(22, rawBytes.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(compBytes, 30 + nameBytes.length);
    localParts.push(local);

    const cd = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, flags, true);
    cv.setUint16(10, method, true);
    cv.setUint32(20, compBytes.length, true);
    cv.setUint32(24, rawBytes.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    cd.set(nameBytes, 46);
    cdParts.push(cd);

    offset += local.length;
  }

  const cdOffset = offset;
  const cdSize = cdParts.reduce((sum, p) => sum + p.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, cdParts.length, true);
  ev.setUint16(10, cdParts.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, cdOffset, true);

  const total = offset + cdSize + eocd.length;
  const out = new Uint8Array(total);
  let cursor = 0;
  for (const p of [...localParts, ...cdParts, eocd]) {
    out.set(p, cursor);
    cursor += p.length;
  }
  return out;
}

function makeFile(bytes: Uint8Array, name: string): File {
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new File([copy], name);
}

describe('ocr/office-extractor — DOCX, XLSX, PPTX, ODT 100 % locaux', () => {
  it('detecte les 4 formats par extension ou MIME et formate les tableaux Markdown', () => {
    expect(detectOfficeKind({ name: 'contrat.docx' })).toBe('docx');
    expect(detectOfficeKind({ name: 'budget.XLSX' })).toBe('xlsx');
    expect(detectOfficeKind({ name: 'support.pptx' })).toBe('pptx');
    expect(detectOfficeKind({ name: 'courrier.odt' })).toBe('odt');
    expect(detectOfficeKind({ name: 'scan.pdf' })).toBeNull();

    expect(
      formatMarkdownTable([
        ['Nom', 'Montant | HT'],
        ['Dupont', '1 200 €'],
      ]),
    ).toBe('| Nom | Montant \\| HT |\n| --- | --- |\n| Dupont | 1 200 € |');
  });

  it('extrait un DOCX (DEFLATE) avec titres, paragraphes, en-tete et tableau Markdown', async () => {
    const zip = await buildZip(
      {
        'word/header1.xml':
          '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>Cabinet Boréal</w:t></w:r></w:p></w:hdr>',
        'word/document.xml':
          '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>' +
          '<w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Contrat de prestation</w:t></w:r></w:p>' +
          '<w:p><w:r><w:t>Signataire : Mme Clotilde Vanneste</w:t></w:r></w:p>' +
          '<w:tbl>' +
          '<w:tr><w:tc><w:p><w:r><w:t>Poste</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Montant</w:t></w:r></w:p></w:tc></w:tr>' +
          '<w:tr><w:tc><w:p><w:r><w:t>Audit RSSI</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>4 500 €</w:t></w:r></w:p></w:tc></w:tr>' +
          '</w:tbl>' +
          '</w:body></w:document>',
      },
      { method: 8 },
    );

    const res = await extractOfficeDocument(makeFile(zip, 'contrat.docx'));
    expect(res.kind).toBe('docx');
    expect(res.tableCount).toBe(1);
    expect(res.text).toContain('Cabinet Boréal');
    expect(res.text).toContain('# Contrat de prestation');
    expect(res.text).toContain('Signataire : Mme Clotilde Vanneste');
    expect(res.text).toContain('| Poste | Montant |\n| --- | --- |\n| Audit RSSI | 4 500 € |');
  });

  it('extrait un XLSX avec sharedStrings, cellules creuses (A1, C1) et noms de feuilles', async () => {
    const zip = await buildZip({
      'xl/workbook.xml':
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Salaires" sheetId="1" r:id="rId1"/></sheets></workbook>',
      'xl/_rels/workbook.xml.rels':
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
      'xl/sharedStrings.xml':
        '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Agent</t></si><si><t>IBAN</t></si><si><t>Jean Dupont</t></si></sst>',
      'xl/worksheets/sheet1.xml':
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>' +
        '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" t="s"><v>1</v></c></row>' +
        '<row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>4200</v></c><c r="C2" t="inlineStr"><is><t>FR763000</t></is></c></row>' +
        '</sheetData></worksheet>',
    });

    const res = await extractOfficeDocument(makeFile(zip, 'paie.xlsx'));
    expect(res.kind).toBe('xlsx');
    expect(res.sectionCount).toBe(1);
    expect(res.tableCount).toBe(1);
    expect(res.text).toContain('## Salaires');
    expect(res.text).toContain('| Agent |  | IBAN |');
    expect(res.text).toContain('| Jean Dupont | 4200 | FR763000 |');
  });

  it('extrait un PPTX avec diapositives ordonnees et tableau Markdown sans doublon', async () => {
    const zip = await buildZip({
      'ppt/slides/slide2.xml':
        '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Conclusion confidentielle</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
      'ppt/slides/slide1.xml':
        '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree>' +
        '<p:sp><p:txBody><a:p><a:r><a:t>Comité Direction</a:t></a:r></a:p></p:txBody></p:sp>' +
        '<a:tbl><a:tr><a:tc><a:txBody><a:p><a:r><a:t>Client</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>Statut</a:t></a:r></a:p></a:txBody></a:tc></a:tr>' +
        '<a:tr><a:tc><a:txBody><a:p><a:r><a:t>Boréal</a:t></a:r></a:p></a:txBody></a:tc><a:tc><a:txBody><a:p><a:r><a:t>Signé</a:t></a:r></a:p></a:txBody></a:tc></a:tr></a:tbl>' +
        '</p:spTree></p:cSld></p:sld>',
    });

    const res = await extractOfficeDocument(makeFile(zip, 'comex.pptx'));
    expect(res.kind).toBe('pptx');
    expect(res.sectionCount).toBe(2);
    expect(res.tableCount).toBe(1);
    const idx1 = res.text.indexOf('## Diapositive 1');
    const idx2 = res.text.indexOf('## Diapositive 2');
    expect(idx1).toBeGreaterThanOrEqual(0);
    expect(idx2).toBeGreaterThan(idx1);
    expect(res.text).toContain('| Client | Statut |\n| --- | --- |\n| Boréal | Signé |');
  });

  it('extrait un ODT (STORED) avec titres, liste et tableau Markdown', async () => {
    const zip = await buildZip(
      {
        'content.xml':
          '<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0">' +
          '<office:body><office:text>' +
          '<text:h text:outline-level="2">Note interne</text:h>' +
          '<text:p>Destinataire :<text:s text:c="1"/>M. Martin</text:p>' +
          '<table:table><table:table-row><table:table-cell><text:p>Réf</text:p></table:table-cell><table:table-cell><text:p>Objet</text:p></table:table-cell></table:table-row>' +
          '<table:table-row><table:table-cell><text:p>D-42</text:p></table:table-cell><table:table-cell><text:p>Renouvellement</text:p></table:table-cell></table:table-row></table:table>' +
          '</office:text></office:body></office:document-content>',
      },
      { method: 0 },
    );

    const res = await extractOfficeDocument(makeFile(zip, 'note.odt'));
    expect(res.kind).toBe('odt');
    expect(res.tableCount).toBe(1);
    expect(res.text).toContain('## Note interne');
    expect(res.text).toContain('Destinataire : M. Martin');
    expect(res.text).toContain('| Réf | Objet |\n| --- | --- |\n| D-42 | Renouvellement |');
  });

  it('refuse proprement une archive chiffree ou un faux fichier binaire', async () => {
    const encrypted = await buildZip({ 'word/document.xml': '<w:document/>' }, { encrypted: true });
    await expect(extractOfficeDocument(makeFile(encrypted, 'secret.docx'))).rejects.toThrow(
      /mot de passe/i,
    );

    await expect(
      extractOfficeDocument(makeFile(ENC.encode('pas un zip'), 'ancien.docx')),
    ).rejects.toThrow(/ZIP/i);
  });
});
