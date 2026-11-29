/**
 * Reading one cell as a value of a column kind (DatasetColumn): text, number, quantity with a unit,
 * date or yes/no. Units come from the units registry, which is data.
 */
import type { HasUnits, Unit } from '@playbook/ontology';
import type { Cell } from './parse.js';

const NUMBER_PATTERN = /^[+-]?(?:\d{1,3}(?:,\d{3})+|\d+)?(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

/** A number written as text: "1,234.5", "-3", "1 200", "2e3". */
export function parseNumber(text: string): number | undefined {
  const compact = text.trim().replace(/[\s\u00a0]/g, '');
  if (!/\d/.test(compact) || !NUMBER_PATTERN.test(compact)) return undefined;
  const value = Number(compact.replace(/,/g, ''));
  return Number.isFinite(value) ? value : undefined;
}

/** A number cell, or a number written as text. */
export function cellNumber(cell: Cell): number | undefined {
  if (typeof cell === 'number') return Number.isFinite(cell) ? cell : undefined;
  if (typeof cell === 'string') return parseNumber(cell);
  return undefined;
}

function validDate(year: number, month: number, day: number): string | undefined {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (
    date.getUTCFullYear() !== year ||
    date.getUTCMonth() !== month - 1 ||
    date.getUTCDate() !== day
  )
    return undefined;
  return date.toISOString().slice(0, 10);
}

/** A date as YYYY-MM-DD, from an Excel date, "2026-03-31" or the British "31/03/2026". */
export function cellDate(cell: Cell): string | undefined {
  if (cell instanceof Date)
    return Number.isNaN(cell.getTime()) ? undefined : cell.toISOString().slice(0, 10);
  if (typeof cell !== 'string') return undefined;
  const text = cell.trim();
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (iso) return validDate(Number(iso[1]), Number(iso[2]), Number(iso[3]));
  const british = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
  if (british) return validDate(Number(british[3]), Number(british[2]), Number(british[1]));
  return undefined;
}

const TRUE_WORDS = new Set(['true', 'yes', 'y']);
const FALSE_WORDS = new Set(['false', 'no', 'n']);

/** Yes or no, from an Excel boolean, true/false, yes/no, y/n, or 1/0. */
export function cellBoolean(cell: Cell): boolean | undefined {
  if (typeof cell === 'boolean') return cell;
  if (cell === 1 || cell === 0) return cell === 1;
  if (typeof cell !== 'string') return undefined;
  const word = cell.trim().toLowerCase();
  if (TRUE_WORDS.has(word) || word === '1') return true;
  if (FALSE_WORDS.has(word) || word === '0') return false;
  return undefined;
}

/** True when a cell is yes or no written as a word or an Excel boolean (not 1 or 0). */
export function looksBoolean(cell: Cell): boolean {
  if (typeof cell === 'boolean') return true;
  return (
    typeof cell === 'string' &&
    (TRUE_WORDS.has(cell.trim().toLowerCase()) || FALSE_WORDS.has(cell.trim().toLowerCase()))
  );
}

/** A cell as text. Dates become YYYY-MM-DD. */
export function cellText(cell: Cell): string {
  if (cell instanceof Date) return cellDate(cell) ?? '';
  return String(cell ?? '');
}

/** A unit named by its code ("GBP", "kg"), symbol ("£", "%") or label ("Pound sterling"). */
export function resolveUnit(units: HasUnits, token: string): Unit | undefined {
  const name = token.trim();
  if (!name) return undefined;
  const all = units.units.units;
  const lower = name.toLowerCase();
  return (
    all.find((u) => u.code === name) ??
    all.find((u) => u.code.toLowerCase() === lower) ??
    all.find((u) => u.symbol === name) ??
    all.find((u) => u.label.toLowerCase() === lower)
  );
}

/** A quantity cell split into its number and the unit written with it, if any. */
export interface WrittenQuantity {
  value: number;
  /** The unit as written in the cell ("£", "kg", "GBP"); absent for a bare number. */
  unitText?: string;
}

/** Reads "1,200", "£1,200", "GBP 1200", "12 kg", "12%" or a number cell. */
export function cellQuantity(cell: Cell): WrittenQuantity | undefined {
  const bare = cellNumber(cell);
  if (bare !== undefined) return { value: bare };
  if (typeof cell !== 'string') return undefined;
  const text = cell.trim();
  const suffix = /^([+-]?[\d.,\s]*\d)\s*([^\d\s.,+-][^\d]*)$/.exec(text);
  if (suffix) {
    const value = parseNumber(suffix[1]!);
    if (value !== undefined) return { value, unitText: suffix[2]!.trim() };
  }
  const prefix = /^([+-]?)([^\d\s.,+-][^\d]*?)\s*([\d.,\s]*\d)$/.exec(text);
  if (prefix) {
    const value = parseNumber(`${prefix[1]}${prefix[3]}`);
    if (value !== undefined) return { value, unitText: prefix[2]!.trim() };
  }
  return undefined;
}
