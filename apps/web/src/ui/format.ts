/**
 * Formatting for screen text: British English dates, numbers and quantities.
 * Pure functions, safe on the server and in the browser.
 */
import type { IndustryList, QuantityValue, UnitsRegistry } from '@playbook/contracts';

const LOCALE = 'en-GB';

/** "20 November 2026". Accepts YYYY-MM-DD or a full date and time. */
export function formatDate(value: string): string {
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const date = new Date(dateOnly ? `${value}T00:00:00Z` : value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(LOCALE, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    ...(dateOnly ? { timeZone: 'UTC' } : {}),
  }).format(date);
}

/** "20 November 2026, 14:05". */
export function formatDateTime(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(LOCALE, {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

/** "1,250.5". */
export function formatNumber(value: number): string {
  return new Intl.NumberFormat(LOCALE, { maximumFractionDigits: 6 }).format(value);
}

/** The label of a unit code, such as "Pound sterling", or the code if unknown. */
export function unitLabel(units: UnitsRegistry, code: string): string {
  return units.units.find((u) => u.code === code)?.label ?? code;
}

/** "£1,200", "12%", "30 days" or "50 kg": a quantity with its unit, as people read it. */
export function formatQuantity(units: UnitsRegistry, quantity: QuantityValue): string {
  const unit = units.units.find((u) => u.code === quantity.unit);
  const number = formatNumber(quantity.value);
  if (!unit) return `${number} ${quantity.unit}`;
  if (unit.dimension === 'currency')
    return unit.symbol ? `${unit.symbol}${number}` : `${number} ${unit.code}`;
  if (unit.symbol === '%' || unit.symbol === '×') return `${number}${unit.symbol}`;
  if (['ratio', 'count', 'duration'].includes(unit.dimension) || !unit.symbol)
    return `${number} ${unit.label.toLowerCase()}`;
  return `${number} ${unit.symbol}`;
}

/** The label of an industry code, such as "Crops", or the code if unknown. */
export function industryLabel(industries: IndustryList, code: string): string {
  return industries.industries.find((i) => i.code === code)?.label ?? code;
}
