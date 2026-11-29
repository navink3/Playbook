/**
 * Checks an upload before anything is stored: its size, its extension, and that its contents
 * really are that format. A renamed executable, a ZIP that is not a Word or Excel file, a
 * macro-enabled file or an archive built to unpack to gigabytes is refused.
 */
import { unzipSync } from 'fflate';
import { PlaybookError, validationError } from '@playbook/contracts';
import {
  DOCUMENT_FORMATS,
  EXTENSION_ALIASES,
  MAX_DOCUMENT_BYTES,
  MAX_FILE_NAME_LENGTH,
  MAX_SPREADSHEET_BYTES,
  MAX_UNPACKED_BYTES,
  SPREADSHEET_FORMATS,
  describeBytes,
  type DocumentFormat,
  type FileFormat,
  type SpreadsheetFormat,
} from './limits.js';

/** What an upload is for: a document (text is extracted) or a spreadsheet (read as a dataset). */
export type UploadPurpose = 'document' | 'spreadsheet';

export interface DetectedFile<F extends FileFormat = FileFormat> {
  format: F;
  mediaType: string;
  /** The display name, without any folder part or control characters. */
  name: string;
}

const PURPOSES = {
  document: { formats: DOCUMENT_FORMATS, maxBytes: MAX_DOCUMENT_BYTES, label: 'Documents' },
  spreadsheet: {
    formats: SPREADSHEET_FORMATS,
    maxBytes: MAX_SPREADSHEET_BYTES,
    label: 'Spreadsheets',
  },
} as const;

/** Signatures of executables and other binary formats that must never pass as text. */
const BINARY_SIGNATURES: readonly (readonly number[])[] = [
  [0x4d, 0x5a], // MZ: Windows executables
  [0x7f, 0x45, 0x4c, 0x46], // ELF
  [0xfe, 0xed, 0xfa, 0xce], // Mach-O
  [0xfe, 0xed, 0xfa, 0xcf],
  [0xce, 0xfa, 0xed, 0xfe],
  [0xcf, 0xfa, 0xed, 0xfe],
  [0xca, 0xfe, 0xba, 0xbe], // Mach-O universal, Java class
  [0x23, 0x21], // #! scripts
  [0x50, 0x4b, 0x03, 0x04], // ZIP
  [0x25, 0x50, 0x44, 0x46], // %PDF
  [0xd0, 0xcf, 0x11, 0xe0], // old Office files
  [0x00, 0x61, 0x73, 0x6d], // WebAssembly
];

function startsWith(bytes: Uint8Array, signature: readonly number[], at = 0): boolean {
  return signature.every((b, i) => bytes[at + i] === b);
}

/** The name kept for display: the last path segment, no control characters, at most 255 characters. */
export function displayName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const base = (name.split(/[\\/]/).pop() ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return base.slice(0, MAX_FILE_NAME_LENGTH);
}

function extensionOf(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot > 0 ? name.slice(dot + 1).toLowerCase() : '';
}

function notAllowed(message: string, details: Record<string, unknown> = {}): PlaybookError {
  return new PlaybookError('FILE_TYPE_NOT_ALLOWED', { message, details });
}

function allowedList(purpose: UploadPurpose): string {
  return purpose === 'document'
    ? 'PDF, Word (.docx), plain text (.txt) or Markdown (.md)'
    : 'CSV (.csv) or Excel (.xlsx)';
}

/** Throws FILE_TOO_LARGE when the upload is over its purpose's limit. */
export function checkFileSize(purpose: UploadPurpose, sizeBytes: number): void {
  const { maxBytes, label } = PURPOSES[purpose];
  if (sizeBytes > maxBytes)
    throw new PlaybookError('FILE_TOO_LARGE', {
      message: `This file is too large. ${label} can be up to ${describeBytes(maxBytes)}; this one is ${describeBytes(sizeBytes)}.`,
      details: { maxBytes, sizeBytes },
    });
}

/** The archive's entry names, after checking how far it unpacks. */
function zipEntries(bytes: Uint8Array, kind: string): Set<string> {
  const names = new Set<string>();
  let unpacked = 0;
  try {
    unzipSync(bytes, {
      filter(file) {
        names.add(file.name);
        unpacked += file.originalSize;
        return false; // list only; nothing is unpacked here
      },
    });
  } catch {
    throw notAllowed(`This file is not a valid ${kind} file.`);
  }
  if (unpacked > MAX_UNPACKED_BYTES)
    throw new PlaybookError('FILE_TOO_LARGE', {
      message: `This file is too large. It unpacks to more than ${describeBytes(MAX_UNPACKED_BYTES)}.`,
      details: { maxUnpackedBytes: MAX_UNPACKED_BYTES },
    });
  return names;
}

function checkOfficeFile(bytes: Uint8Array, format: 'docx' | 'xlsx'): void {
  const kind = format === 'docx' ? 'Word' : 'Excel';
  if (!startsWith(bytes, [0x50, 0x4b, 0x03, 0x04]))
    throw notAllowed(`This file is not a valid ${kind} file.`);
  const names = zipEntries(bytes, kind);
  const main = format === 'docx' ? 'word/document.xml' : 'xl/workbook.xml';
  if (!names.has('[Content_Types].xml') || !names.has(main))
    throw notAllowed(`This file is not a valid ${kind} file.`);
  if ([...names].some((n) => /vbaProject\.bin$/i.test(n)))
    throw notAllowed(`${kind} files with macros are not supported. Save it without macros first.`);
}

function checkPdf(bytes: Uint8Array): void {
  // The header may follow a little leading junk, but must be in the first kilobyte.
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 1024));
  const executable = BINARY_SIGNATURES.slice(0, 8).some((s) => startsWith(bytes, s));
  if (executable || !head.includes('%PDF-')) throw notAllowed('This file is not a valid PDF.');
}

/**
 * Decodes a text file: UTF-8 (with or without a byte order mark), or Windows-1252 when it is not
 * valid UTF-8. Refuses executables and binary content.
 */
export function decodeText(bytes: Uint8Array): string {
  for (const signature of BINARY_SIGNATURES)
    if (startsWith(bytes, signature)) throw notAllowed('This file is not a text file.');
  if (bytes.includes(0)) throw notAllowed('This file is not a text file.');
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes);
  } catch {
    text = new TextDecoder('windows-1252').decode(bytes);
  }
  // Control characters other than tab, line breaks and form feed mean this is not text.
  // eslint-disable-next-line no-control-regex
  if (/[\u0001-\u0008\u000b\u000e-\u001f\u007f]/.test(text))
    throw notAllowed('This file is not a text file.');
  return text.replace(/\r\n?/g, '\n');
}

/**
 * Checks an upload's size, extension and contents. Returns its format and media type, or throws
 * FILE_TOO_LARGE, FILE_TYPE_NOT_ALLOWED or VALIDATION_FAILED (no name, or an empty file).
 */
export function detectFile(
  purpose: 'document',
  name: string,
  bytes: Uint8Array,
): DetectedFile<DocumentFormat>;
export function detectFile(
  purpose: 'spreadsheet',
  name: string,
  bytes: Uint8Array,
): DetectedFile<SpreadsheetFormat>;
export function detectFile(purpose: UploadPurpose, name: string, bytes: Uint8Array): DetectedFile;
export function detectFile(purpose: UploadPurpose, name: string, bytes: Uint8Array): DetectedFile {
  const shown = displayName(name);
  if (!shown)
    throw validationError([
      { field: '/fileName', code: 'required', message: 'This is required. Give the file a name.' },
    ]);
  checkFileSize(purpose, bytes.byteLength);
  if (bytes.byteLength === 0)
    throw validationError([
      { field: '/bytes', code: 'required', message: 'This is required. The file is empty.' },
    ]);

  const formats: Readonly<Record<string, string>> = PURPOSES[purpose].formats;
  const extension = extensionOf(shown);
  const format = (EXTENSION_ALIASES[extension] ?? extension) as FileFormat;
  const mediaType = formats[format];
  if (!mediaType)
    throw notAllowed(`This type of file is not supported. Upload a ${allowedList(purpose)} file.`, {
      allowed: Object.keys(formats),
    });

  switch (format) {
    case 'pdf':
      checkPdf(bytes);
      break;
    case 'docx':
    case 'xlsx':
      checkOfficeFile(bytes, format);
      break;
    case 'txt':
    case 'md':
    case 'csv':
      decodeText(bytes);
      break;
  }
  return { format, mediaType, name: shown };
}
