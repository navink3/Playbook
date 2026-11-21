/**
 * Upload limits and allowed formats (WP-09). Every limit is a named constant so screens, the REST
 * API and tests read the same numbers.
 */

const MEGABYTE = 1024 * 1024;

/** Largest document (PDF, Word, plain text, Markdown) that can be uploaded: 25 MB. */
export const MAX_DOCUMENT_BYTES = 25 * MEGABYTE;
/** Largest spreadsheet (CSV, XLSX) that can be uploaded: 10 MB. */
export const MAX_SPREADSHEET_BYTES = 10 * MEGABYTE;
/** Most data rows a dataset version can hold, not counting the header row. */
export const MAX_DATASET_ROWS = 100_000;
/** Most columns a dataset can have. */
export const MAX_DATASET_COLUMNS = 500;
/**
 * Most problems stored for one dataset version. Past this, one last issue says how many more
 * there were, so a spreadsheet full of errors cannot fill the database.
 */
export const MAX_DATASET_ISSUES = 1_000;
/** Longest value a text column holds, in characters. */
export const MAX_TEXT_CELL_LENGTH = 10_000;
/**
 * Most bytes a Word or Excel file may unpack to. Both are ZIP archives; this refuses archives
 * built to expand far beyond their size.
 */
export const MAX_UNPACKED_BYTES = 200 * MEGABYTE;
/** Longest file name kept for display. The name is never used to store the file. */
export const MAX_FILE_NAME_LENGTH = 255;

/** Document formats, by file extension, with the media type recorded for each. */
export const DOCUMENT_FORMATS = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  txt: 'text/plain',
  md: 'text/markdown',
} as const;

/** Spreadsheet formats, by file extension, with the media type recorded for each. */
export const SPREADSHEET_FORMATS = {
  csv: 'text/csv',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
} as const;

export type DocumentFormat = keyof typeof DOCUMENT_FORMATS;
export type SpreadsheetFormat = keyof typeof SPREADSHEET_FORMATS;
export type FileFormat = DocumentFormat | SpreadsheetFormat;

/** Other extensions accepted as one of the formats above. */
export const EXTENSION_ALIASES: Readonly<Record<string, FileFormat>> = {
  text: 'txt',
  markdown: 'md',
};

/** Where a file is in text extraction. `none` is for spreadsheets, which are read as datasets. */
export const FILE_TEXT_STATUSES = ['pending', 'ready', 'failed', 'none'] as const;
export type FileTextStatus = (typeof FILE_TEXT_STATUSES)[number];

/** The plain size of a byte count, for messages: "25 MB". */
export function describeBytes(bytes: number): string {
  if (bytes >= MEGABYTE) return `${Math.round((bytes / MEGABYTE) * 10) / 10} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} bytes`;
}
