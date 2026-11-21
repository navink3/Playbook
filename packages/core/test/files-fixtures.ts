/**
 * Upload fixtures for the file and dataset tests: real PDF, Word and Excel files, built here byte
 * by byte so every fixture is readable in review and carries no personal metadata. Each document
 * fixture has the exact text its extraction must give.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { strToU8, zipSync } from 'fflate';

// ------------------------------------------------------------------ PDF

function escapePdf(text: string): string {
  return text.replace(/[\\()]/g, (c) => `\\${c}`);
}

/** A PDF with one page per entry, each line written with Helvetica on its own line. */
export function makePdf(pages: readonly (readonly string[])[]): Uint8Array {
  const objects: string[] = [];
  const add = (body: string) => objects.push(body);
  add(''); // 1: catalogue, filled in below
  add(''); // 2: page tree
  add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'); // 3
  const kids: number[] = [];
  for (const lines of pages) {
    const ops = ['BT', '/F1 12 Tf', '14 TL', '72 720 Td'];
    lines.forEach((line, i) => ops.push(`${i === 0 ? '' : 'T* '}(${escapePdf(line)}) Tj`));
    ops.push('ET');
    const stream = ops.join('\n');
    const content = add(`<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    kids.push(
      add(
        `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 3 0 R >> >> /Contents ${content} 0 R >>`,
      ),
    );
  }
  objects[0] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[1] = `<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`;
  let out = '%PDF-1.4\n';
  const offsets: number[] = [];
  objects.forEach((body, i) => {
    offsets.push(out.length);
    out += `${i + 1} 0 obj\n${body}\nendobj\n`;
  });
  const xref = out.length;
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return new Uint8Array(Buffer.from(out, 'latin1'));
}

export const PDF_PAGES = [
  ['Quarterly margin review', 'Gross margin fell to 12% in March.'],
  ['Actions', 'Raise list prices by 4% in April.', 'Review discounts above 10%.'],
] as const;

/** The text extraction gives for PDF_PAGES: lines joined by newlines, pages by a blank line. */
export const PDF_TEXT =
  'Quarterly margin review\nGross margin fell to 12% in March.\n\n' +
  'Actions\nRaise list prices by 4% in April.\nReview discounts above 10%.';

// ------------------------------------------------------------------ Word

const xmlEscape = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const RELS_NS = 'http://schemas.openxmlformats.org/package/2006/relationships';
const OFFICE_DOC =
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument';

/** Zips files with a fixed time, so a fixture's bytes never change. */
function zip(files: Record<string, string | Uint8Array>): Uint8Array {
  const entries: Record<string, [Uint8Array, { mtime: Date }]> = {};
  for (const [name, body] of Object.entries(files))
    entries[name] = [
      typeof body === 'string' ? strToU8(body) : body,
      { mtime: new Date('2026-01-01T00:00:00Z') },
    ];
  return zipSync(entries);
}

/** A Word file with one paragraph per entry. `extra` adds archive entries (such as macros). */
export function makeDocx(
  paragraphs: readonly string[],
  extra: Record<string, string | Uint8Array> = {},
): Uint8Array {
  const body = paragraphs
    .map((p) => `<w:p><w:r><w:t xml:space="preserve">${xmlEscape(p)}</w:t></w:r></w:p>`)
    .join('');
  return zip({
    '[Content_Types].xml':
      `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
      '</Types>',
    '_rels/.rels':
      `${XML}<Relationships xmlns="${RELS_NS}">` +
      `<Relationship Id="rId1" Type="${OFFICE_DOC}" Target="word/document.xml"/></Relationships>`,
    'word/document.xml':
      `${XML}<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">` +
      `<w:body>${body}</w:body></w:document>`,
    ...extra,
  });
}

export const WORD_PARAGRAPHS = [
  'Pricing policy',
  'We raise list prices by 4% in April.',
  'Discounts above 10% need the sales director’s approval.',
] as const;

/** The text extraction gives for WORD_PARAGRAPHS: paragraphs separated by a blank line. */
export const WORD_TEXT =
  'Pricing policy\n\nWe raise list prices by 4% in April.\n\n' +
  'Discounts above 10% need the sales director’s approval.';

// ------------------------------------------------------------------ text

/** A plain-text fixture with Windows line endings and a byte order mark. */
export const TEXT_FILE = new Uint8Array(
  Buffer.from(
    '\uFEFFSupplier terms\r\nPayment within 30 days.\r\nLate fees: 2% a month.\r\n',
    'utf8',
  ),
);
/** The text extraction gives for TEXT_FILE: no byte order mark, Unix line endings. */
export const TEXT_FILE_TEXT = 'Supplier terms\nPayment within 30 days.\nLate fees: 2% a month.\n';

// ------------------------------------------------------------------ Excel

/** A cell for makeXlsx: text, number, yes/no, a date, or empty. */
export type XlsxCell = string | number | boolean | { date: string } | null;

function columnLetter(index: number): string {
  let n = index + 1;
  let out = '';
  while (n > 0) {
    const r = (n - 1) % 26;
    out = String.fromCharCode(65 + r) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/** An Excel workbook with one sheet holding the rows. Dates use the built-in date format. */
export function makeXlsx(rows: readonly (readonly XlsxCell[])[]): Uint8Array {
  const strings: string[] = [];
  const stringIndex = (s: string) => {
    const at = strings.indexOf(s);
    if (at !== -1) return at;
    strings.push(s);
    return strings.length - 1;
  };
  const sheetRows = rows
    .map((row, r) => {
      const cells = row
        .map((cell, c) => {
          const ref = `${columnLetter(c)}${r + 1}`;
          if (cell === null) return '';
          if (typeof cell === 'string')
            return `<c r="${ref}" t="s"><v>${stringIndex(cell)}</v></c>`;
          if (typeof cell === 'number') return `<c r="${ref}"><v>${cell}</v></c>`;
          if (typeof cell === 'boolean') return `<c r="${ref}" t="b"><v>${cell ? 1 : 0}</v></c>`;
          const [y, m, d] = cell.date.split('-').map(Number) as [number, number, number];
          const serial = (Date.UTC(y, m - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000;
          return `<c r="${ref}" s="1"><v>${serial}</v></c>`;
        })
        .join('');
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join('');
  const main = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
  const rel = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  return zip({
    '[Content_Types].xml':
      `${XML}<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">` +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
      '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
      '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
      '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
      '</Types>',
    '_rels/.rels':
      `${XML}<Relationships xmlns="${RELS_NS}">` +
      `<Relationship Id="rId1" Type="${OFFICE_DOC}" Target="xl/workbook.xml"/></Relationships>`,
    'xl/workbook.xml':
      `${XML}<workbook xmlns="${main}" xmlns:r="${rel}">` +
      '<sheets><sheet name="Sales" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels':
      `${XML}<Relationships xmlns="${RELS_NS}">` +
      `<Relationship Id="rId1" Type="${rel}/worksheet" Target="worksheets/sheet1.xml"/>` +
      `<Relationship Id="rId2" Type="${rel}/sharedStrings" Target="sharedStrings.xml"/>` +
      `<Relationship Id="rId3" Type="${rel}/styles" Target="styles.xml"/>` +
      '</Relationships>',
    'xl/worksheets/sheet1.xml': `${XML}<worksheet xmlns="${main}"><sheetData>${sheetRows}</sheetData></worksheet>`,
    'xl/sharedStrings.xml':
      `${XML}<sst xmlns="${main}" count="${strings.length}" uniqueCount="${strings.length}">` +
      strings.map((s) => `<si><t xml:space="preserve">${xmlEscape(s)}</t></si>`).join('') +
      '</sst>',
    'xl/styles.xml':
      `${XML}<styleSheet xmlns="${main}">` +
      '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>' +
      '<fills count="1"><fill><patternFill patternType="none"/></fill></fills>' +
      '<borders count="1"><border/></borders>' +
      '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
      '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>' +
      '<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs>' +
      '</styleSheet>',
  });
}

// ------------------------------------------------------------------ files that must be refused

/** The start of a Windows executable: "MZ", a DOS stub and NUL padding. */
export const EXECUTABLE = new Uint8Array([
  0x4d,
  0x5a,
  0x90,
  0x00,
  0x03,
  0x00,
  0x00,
  0x00,
  0x04,
  0x00,
  0x00,
  0x00,
  0xff,
  0xff,
  0x00,
  0x00,
  ...Buffer.from('This program cannot be run in DOS mode.'),
  0x00,
  0x00,
  0x00,
  0x00,
]);

/** The start of a Linux executable. */
export const ELF_EXECUTABLE = new Uint8Array([
  0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
]);

// ------------------------------------------------------------------ storage

/** A new empty folder under the system temporary folder, for one test file's storage. */
export async function temporaryStorageRoot(): Promise<{ root: string; remove(): Promise<void> }> {
  const root = await mkdtemp(join(tmpdir(), 'hub-storage-test-'));
  return { root, remove: () => rm(root, { recursive: true, force: true }) };
}
