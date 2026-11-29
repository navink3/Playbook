/**
 * Row validation. Every cell is read as its column's kind; every problem names its row and
 * column, as ValidationIssue path /rows/<n>/<column key> with n the 1-based data row.
 */
import {
  ISSUE_CODES,
  type IssueCode,
  type QuantityValue,
  type ValidationIssue,
} from '@playbook/contracts';
import { canConvert, convertQuantity, findUnit, type HasUnits } from '@playbook/ontology';
import { MAX_DATASET_ISSUES, MAX_TEXT_CELL_LENGTH } from '../files/limits.js';
import { cellBoolean, cellDate, cellNumber, cellQuantity, cellText, resolveUnit } from './cells.js';
import type { DatasetColumn } from './columns.js';
import type { Cell, SpreadsheetRow } from './parse.js';

/** A stored cell: text, number, quantity, YYYY-MM-DD date, yes/no, or null when empty. */
export type DatasetValue = string | number | boolean | QuantityValue | null;

export interface RowValidation {
  /** The rows as stored, keyed by column key. Only meaningful when there are no issues. */
  rows: { rowNumber: number; data: Record<string, DatasetValue> }[];
  /** Every problem, up to MAX_DATASET_ISSUES, then one issue saying how many more there were. */
  issues: ValidationIssue[];
  /** How many problems there were in total. */
  issueCount: number;
}

const KIND_NAMES: Record<DatasetColumn['kind'], string> = {
  text: 'text',
  number: 'a number',
  quantity: 'a number with a unit',
  date: 'a date, such as 2026-03-31 or 31/03/2026',
  boolean: 'yes or no',
};

function shown(cell: Cell): string {
  const text = cellText(cell);
  return text.length > 40 ? `${text.slice(0, 40)}…` : text;
}

type CellResult = { value: DatasetValue } | { code: IssueCode; hint: string };

function unitName(units: HasUnits, code: string): string {
  return findUnit(units, code)?.label ?? code;
}

function readQuantity(units: HasUnits, column: DatasetColumn, cell: Cell): CellResult {
  const unit = column.unit!;
  const written = cellQuantity(cell);
  if (!written)
    return {
      code: 'wrong-type',
      hint: `Expected ${KIND_NAMES.quantity}, but found "${shown(cell)}".`,
    };
  if (written.unitText === undefined) return { value: { value: written.value, unit } };
  const found = resolveUnit(units, written.unitText);
  if (!found)
    return {
      code: 'unknown-unit',
      hint: `"${written.unitText}" is not in the list of units. This column is in ${unitName(units, unit)}.`,
    };
  if (!canConvert(units, found.code, unit))
    return {
      code: 'unit-mismatch',
      hint: `${found.label} cannot be used in a column in ${unitName(units, unit)}.`,
    };
  return { value: convertQuantity(units, { value: written.value, unit: found.code }, unit) };
}

/** Reads one non-empty cell as its column's kind. */
export function readCell(
  units: HasUnits,
  column: DatasetColumn,
  cell: Exclude<Cell, null>,
): CellResult {
  const wrong = (): CellResult => ({
    code: 'wrong-type',
    hint: `Expected ${KIND_NAMES[column.kind]}, but found "${shown(cell)}".`,
  });
  switch (column.kind) {
    case 'text': {
      const text = cellText(cell);
      if (text.length > MAX_TEXT_CELL_LENGTH)
        return {
          code: 'too-long',
          hint: `Keep it to ${MAX_TEXT_CELL_LENGTH.toLocaleString('en-GB')} characters.`,
        };
      return { value: text };
    }
    case 'number': {
      const value = cellNumber(cell);
      return value === undefined ? wrong() : { value };
    }
    case 'quantity':
      return readQuantity(units, column, cell);
    case 'date': {
      const value = cellDate(cell);
      return value === undefined ? wrong() : { value };
    }
    case 'boolean': {
      const value = cellBoolean(cell);
      return value === undefined ? wrong() : { value };
    }
  }
}

/** Validates every row against the columns (which must already have passed columnIssues). */
export function validateRows(
  units: HasUnits,
  columns: readonly DatasetColumn[],
  rows: readonly SpreadsheetRow[],
): RowValidation {
  const issues: ValidationIssue[] = [];
  let issueCount = 0;
  const add = (issue: ValidationIssue) => {
    issueCount += 1;
    if (issues.length < MAX_DATASET_ISSUES) issues.push(issue);
  };
  const stored: RowValidation['rows'] = [];

  for (const row of rows) {
    const where = `Row ${row.rowNumber} (spreadsheet row ${row.sheetRow})`;
    const data: Record<string, DatasetValue> = {};
    if (row.cells.length > columns.length)
      add({
        field: `/rows/${row.rowNumber}`,
        code: 'invalid',
        message: `${where}: ${ISSUE_CODES.invalid} It has ${row.cells.length} values, but the dataset has ${columns.length} columns.`,
      });
    columns.forEach((column, i) => {
      const cell = row.cells[i] ?? null;
      if (cell === null) {
        data[column.key] = null;
        return;
      }
      const result = readCell(units, column, cell);
      if ('value' in result) data[column.key] = result.value;
      else
        add({
          field: `/rows/${row.rowNumber}/${column.key}`,
          code: result.code,
          message: `${where}, ${column.label}: ${ISSUE_CODES[result.code]} ${result.hint}`,
        });
    });
    stored.push({ rowNumber: row.rowNumber, data });
  }

  if (issueCount > issues.length)
    issues.push({
      field: '/rows',
      code: 'invalid',
      message: `${ISSUE_CODES.invalid} There are ${(issueCount - issues.length).toLocaleString('en-GB')} more problems not listed here.`,
    });
  return { rows: stored, issues, issueCount };
}
