/**
 * Dataset columns (DatasetColumn). Columns match the spreadsheet's columns by position. The
 * uploader sets them; `suggestColumns` proposes a mapping from the header and sample rows.
 */
import type { ValidationIssue } from '@playbook/contracts';
import type { schema } from '@playbook/db';
import { checkUnit, findUnit, type HasUnits } from '@playbook/ontology';
import { cellDate, cellNumber, cellQuantity, looksBoolean, resolveUnit } from './cells.js';
import type { Cell, SpreadsheetRow } from './parse.js';

export type DatasetColumn = schema.DatasetColumn;
export type DatasetColumnKind = DatasetColumn['kind'];

/** The column kinds DatasetColumn allows. */
export const DATASET_COLUMN_KINDS: readonly DatasetColumnKind[] = [
  'text',
  'number',
  'quantity',
  'date',
  'boolean',
];

/** A column key: lower-case letters, digits and underscores, starting with a letter. */
export const COLUMN_KEY_PATTERN = '^[a-z][a-z0-9_]{0,62}$';

/** How many rows `suggestColumns` looks at for each column. */
export const SUGGESTION_SAMPLE_ROWS = 200;

/** JSON Schema for the columns an uploader sets. */
export const DATASET_COLUMNS_SCHEMA = {
  type: 'array',
  minItems: 1,
  maxItems: 500,
  items: {
    type: 'object',
    required: ['key', 'label', 'kind'],
    additionalProperties: false,
    properties: {
      key: { type: 'string', pattern: COLUMN_KEY_PATTERN },
      label: { type: 'string', minLength: 1, maxLength: 200 },
      kind: { enum: DATASET_COLUMN_KINDS },
      unit: { type: 'string', minLength: 1, maxLength: 50 },
    },
  },
} as const;

/** A column key from a header label: "Annual revenue (GBP)" becomes "annual_revenue_gbp". */
export function columnKeyFor(label: string, index: number): string {
  const key = label
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 56);
  if (!key) return `column_${index + 1}`;
  return /^[a-z]/.test(key) ? key : `column_${key}`.slice(0, 63);
}

/** The unit a header names in brackets at its end: "Revenue (GBP)", "Weight [kg]", "Margin (%)". */
function headerUnit(units: HasUnits, label: string): string | undefined {
  const match = /[([]\s*([^)\]]+?)\s*[)\]]\s*$/.exec(label);
  return match ? resolveUnit(units, match[1]!)?.code : undefined;
}

function suggestKind(
  units: HasUnits,
  label: string,
  samples: Cell[],
): Pick<DatasetColumn, 'kind' | 'unit'> {
  const hinted = headerUnit(units, label);
  if (samples.length === 0) return hinted ? { kind: 'quantity', unit: hinted } : { kind: 'text' };
  if (samples.every(looksBoolean)) return { kind: 'boolean' };
  if (samples.every((cell) => cellDate(cell) !== undefined)) return { kind: 'date' };
  if (samples.every((cell) => cellNumber(cell) !== undefined))
    return hinted ? { kind: 'quantity', unit: hinted } : { kind: 'number' };
  // Numbers written with a unit: suggest a quantity in the first unit seen, if every unit is known
  // and in the same dimension.
  let unit: string | undefined = hinted;
  for (const cell of samples) {
    const quantity = cellQuantity(cell);
    if (!quantity) return { kind: 'text' };
    if (quantity.unitText === undefined) continue;
    const found = resolveUnit(units, quantity.unitText);
    if (!found) return { kind: 'text' };
    unit ??= found.code;
    if (findUnit(units, unit)?.dimension !== found.dimension) return { kind: 'text' };
  }
  return unit ? { kind: 'quantity', unit } : { kind: 'number' };
}

/** A suggested column for each header cell, from the header and the first rows. */
export function suggestColumns(
  units: HasUnits,
  header: readonly string[],
  rows: readonly SpreadsheetRow[],
): DatasetColumn[] {
  const sample = rows.slice(0, SUGGESTION_SAMPLE_ROWS);
  const used = new Set<string>();
  return header.map((label, index) => {
    let key = columnKeyFor(label, index);
    for (let n = 2; used.has(key); n += 1) key = `${columnKeyFor(label, index).slice(0, 58)}_${n}`;
    used.add(key);
    const samples = sample
      .map((row) => row.cells[index] ?? null)
      .filter((cell): cell is Exclude<Cell, null> => cell !== null);
    return { key, label, ...suggestKind(units, label, samples) };
  });
}

/**
 * Problems with the columns an uploader set, against the spreadsheet's header: one column per
 * spreadsheet column, unique keys, and a known unit on every quantity column (and only there).
 */
export function columnIssues(
  units: HasUnits,
  columns: readonly DatasetColumn[],
  header: readonly string[],
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  if (columns.length !== header.length)
    issues.push({
      field: '/columns',
      code: 'invalid',
      message: `This is not valid. The spreadsheet has ${header.length} columns, so describe ${header.length}, in order; ${columns.length} were given.`,
    });
  const seen = new Set<string>();
  columns.forEach((column, i) => {
    const at = `/columns/${i}`;
    const name = column.label || `Column ${i + 1}`;
    if (seen.has(column.key))
      issues.push({
        field: `${at}/key`,
        code: 'not-unique',
        message: `${name}: This must be unique. Another column already uses the key "${column.key}".`,
      });
    seen.add(column.key);
    if (column.kind === 'quantity') {
      if (!column.unit)
        issues.push({
          field: `${at}/unit`,
          code: 'required',
          message: `${name}: This is required. A quantity column needs a unit.`,
        });
      else if (checkUnit(units, column.unit))
        issues.push({
          field: `${at}/unit`,
          code: 'unknown-unit',
          message: `${name}: This unit is not recognised. "${column.unit}" is not in the list of units.`,
        });
    } else if (column.unit !== undefined)
      issues.push({
        field: `${at}/unit`,
        code: 'invalid',
        message: `${name}: This is not valid. Only quantity columns have a unit.`,
      });
  });
  return issues;
}

/** True when two header rows name the same columns, in order (ignoring case and spacing). */
export function sameHeader(columns: readonly DatasetColumn[], header: readonly string[]): boolean {
  const norm = (s: string) => s.trim().replace(/\s+/g, ' ').toLowerCase();
  return (
    columns.length === header.length && columns.every((c, i) => norm(c.label) === norm(header[i]!))
  );
}
