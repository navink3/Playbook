/**
 * Reads a spreadsheet (CSV or the first sheet of an XLSX workbook) into a header and rows of
 * cells. The first non-empty row is the header. Fully empty rows are skipped.
 */
import { parse as parseCsv } from 'csv-parse/sync';
import { readSheet } from 'read-excel-file/universal';
import { PlaybookError, validationError } from '@playbook/contracts';
import { decodeText } from '../files/detect.js';
import { MAX_DATASET_COLUMNS, MAX_DATASET_ROWS, type SpreadsheetFormat } from '../files/limits.js';

/** One cell as read: text from CSV; text, numbers, yes/no or dates from Excel; null when empty. */
export type Cell = string | number | boolean | Date | null;

export interface SpreadsheetRow {
  /** 1-based data row number, as stored and as in ValidationIssue paths (/rows/<n>/<column>). */
  rowNumber: number;
  /** The row's position in the file, counting the header as row 1. Shown in messages. */
  sheetRow: number;
  cells: Cell[];
}

export interface Spreadsheet {
  header: string[];
  rows: SpreadsheetRow[];
}

function isEmpty(cell: Cell | undefined): boolean {
  return cell === null || cell === undefined || (typeof cell === 'string' && cell.trim() === '');
}

function unreadable(kind: string, detail?: string): PlaybookError {
  return validationError([
    {
      field: '/bytes',
      code: 'invalid',
      message: `This is not valid. The ${kind} file could not be read${detail ? ` ${detail}` : ''}.`,
    },
  ]);
}

/** The most likely separator: comma, semicolon or tab, from the first line. */
function guessDelimiter(text: string): string {
  const firstLine = text.slice(0, text.indexOf('\n') === -1 ? undefined : text.indexOf('\n'));
  const outsideQuotes = firstLine.replace(/"[^"]*"/g, '');
  const counts = [',', ';', '\t'].map((d) => [d, outsideQuotes.split(d).length - 1] as const);
  const best = counts.reduce((a, b) => (b[1] > a[1] ? b : a));
  return best[1] > 0 ? best[0] : ',';
}

function readCsv(bytes: Uint8Array): Cell[][] {
  const text = decodeText(bytes).replace(/^\uFEFF/, '');
  try {
    return parseCsv(text, {
      delimiter: guessDelimiter(text),
      relax_column_count: true,
      skip_empty_lines: false,
    }) as string[][];
  } catch (error) {
    const line = (error as { lines?: unknown }).lines;
    throw unreadable('CSV', typeof line === 'number' ? `near line ${line}` : undefined);
  }
}

async function readXlsx(bytes: Uint8Array): Promise<Cell[][]> {
  const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  try {
    const sheet = await readSheet(buffer as ArrayBuffer, 1);
    return sheet as unknown as Cell[][];
  } catch {
    throw unreadable('Excel');
  }
}

function tooMany(what: string, limit: number): PlaybookError {
  return new PlaybookError('FILE_TOO_LARGE', {
    message: `This file is too large. A dataset can have up to ${limit.toLocaleString('en-GB')} ${what}.`,
    details: what === 'rows' ? { maxRows: limit } : { maxColumns: limit },
  });
}

/** Reads a spreadsheet. Throws FILE_TOO_LARGE past the row or column limits. */
export async function readSpreadsheet(
  format: SpreadsheetFormat,
  bytes: Uint8Array,
): Promise<Spreadsheet> {
  const grid = format === 'csv' ? readCsv(bytes) : await readXlsx(bytes);
  const headerIndex = grid.findIndex((row) => row.some((cell) => !isEmpty(cell)));
  if (headerIndex === -1)
    throw validationError([
      {
        field: '/bytes',
        code: 'required',
        message: 'This is required. The spreadsheet has no header row.',
      },
    ]);
  const headerCells = grid[headerIndex]!;
  let width = headerCells.length;
  while (width > 0 && isEmpty(headerCells[width - 1])) width -= 1;
  if (width > MAX_DATASET_COLUMNS) throw tooMany('columns', MAX_DATASET_COLUMNS);
  const header = headerCells.slice(0, width).map((cell, i) => {
    const label = cell instanceof Date ? cell.toISOString().slice(0, 10) : String(cell ?? '');
    return label.trim() || `Column ${i + 1}`;
  });

  const rows: SpreadsheetRow[] = [];
  for (let i = headerIndex + 1; i < grid.length; i += 1) {
    const cells = grid[i]!.map((cell) => (isEmpty(cell) ? null : cell));
    while (cells.length > 0 && cells[cells.length - 1] === null) cells.pop();
    if (cells.length === 0) continue;
    if (rows.length === MAX_DATASET_ROWS) throw tooMany('rows', MAX_DATASET_ROWS);
    rows.push({ rowNumber: rows.length + 1, sheetRow: i + 1, cells });
  }
  return { header, rows };
}
