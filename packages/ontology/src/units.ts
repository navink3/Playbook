/** Units: lookup, dimension checks and conversion within a dimension where a fixed factor exists. */
import {
  PlaybookError,
  validationError,
  ISSUE_CODES,
  type IssueCode,
  type QuantityValue,
  type UnitsRegistry,
} from '@playbook/contracts';

export type Unit = UnitsRegistry['units'][number];
export type UnitDimension = UnitsRegistry['dimensions'][number];

/** Anything that holds a units registry, such as a TypeRegistry. */
export interface HasUnits {
  readonly units: UnitsRegistry;
}

/**
 * Fixed conversion factors. Units with the same scale convert by `value * factor(from) / factor(to)`.
 * Currencies have no fixed rate, and calendar periods (months, quarters, years) do not convert to
 * days, so they sit on their own scale. A unit added later as data with no entry here does not convert.
 */
export const UNIT_CONVERSIONS: Readonly<Record<string, { scale: string; factor: number }>> = {
  ratio: { scale: 'ratio', factor: 1 },
  times: { scale: 'ratio', factor: 1 },
  percent: { scale: 'ratio', factor: 0.01 },
  'basis-point': { scale: 'ratio', factor: 0.0001 },
  count: { scale: 'count', factor: 1 },
  minute: { scale: 'duration', factor: 60 },
  hour: { scale: 'duration', factor: 3_600 },
  day: { scale: 'duration', factor: 86_400 },
  week: { scale: 'duration', factor: 604_800 },
  month: { scale: 'calendar', factor: 1 },
  quarter: { scale: 'calendar', factor: 3 },
  year: { scale: 'calendar', factor: 12 },
  g: { scale: 'mass', factor: 1 },
  kg: { scale: 'mass', factor: 1_000 },
  tonne: { scale: 'mass', factor: 1_000_000 },
  lb: { scale: 'mass', factor: 453.59237 },
  oz: { scale: 'mass', factor: 28.349523125 },
  mm: { scale: 'length', factor: 0.001 },
  cm: { scale: 'length', factor: 0.01 },
  m: { scale: 'length', factor: 1 },
  km: { scale: 'length', factor: 1_000 },
  in: { scale: 'length', factor: 0.0254 },
  ft: { scale: 'length', factor: 0.3048 },
  mile: { scale: 'length', factor: 1_609.344 },
  m2: { scale: 'area', factor: 1 },
  ft2: { scale: 'area', factor: 0.09290304 },
  hectare: { scale: 'area', factor: 10_000 },
  acre: { scale: 'area', factor: 4_046.8564224 },
  ml: { scale: 'volume', factor: 0.001 },
  l: { scale: 'volume', factor: 1 },
  m3: { scale: 'volume', factor: 1_000 },
  'gallon-us': { scale: 'volume', factor: 3.785411784 },
  kwh: { scale: 'energy', factor: 1 },
  mwh: { scale: 'energy', factor: 1_000 },
};

/** The unit with this code, if the registry has it. */
export function findUnit(source: HasUnits, code: string): Unit | undefined {
  return source.units.units.find((u) => u.code === code);
}

/** The dimension with this id, if the registry has it. */
export function findDimension(source: HasUnits, id: string): UnitDimension | undefined {
  return source.units.dimensions.find((d) => d.id === id);
}

/** Every unit in a dimension, in registry order. */
export function unitsInDimension(source: HasUnits, dimension: string): Unit[] {
  return source.units.units.filter((u) => u.dimension === dimension);
}

/**
 * Checks a unit code, optionally against a required dimension. Returns null when the unit can be
 * used, "unknown-unit" when the code is not in the registry, and "unit-mismatch" when it belongs to
 * another dimension.
 */
export function checkUnit(
  source: HasUnits,
  code: string,
  dimension?: string,
): Extract<IssueCode, 'unknown-unit' | 'unit-mismatch'> | null {
  const unit = findUnit(source, code);
  if (!unit) return 'unknown-unit';
  if (dimension && unit.dimension !== dimension) return 'unit-mismatch';
  return null;
}

/** True when both units are known, share a dimension and have a fixed factor between them. */
export function canConvert(source: HasUnits, from: string, to: string): boolean {
  const a = findUnit(source, from);
  const b = findUnit(source, to);
  if (!a || !b || a.dimension !== b.dimension) return false;
  if (from === to) return true;
  const fa = UNIT_CONVERSIONS[from];
  const fb = UNIT_CONVERSIONS[to];
  return Boolean(fa && fb && fa.scale === fb.scale);
}

function unitName(source: HasUnits, code: string): string {
  return findUnit(source, code)?.label ?? code;
}

/**
 * Converts a quantity to another unit of the same dimension. Throws VALIDATION_FAILED, with an
 * "unknown-unit" or "unit-mismatch" issue at `field`, when the units are unknown or do not convert.
 */
export function convertQuantity(
  source: HasUnits,
  quantity: QuantityValue,
  toUnit: string,
  field = '/unit',
): QuantityValue {
  for (const code of [quantity.unit, toUnit]) {
    if (!findUnit(source, code))
      throw validationError([
        {
          field,
          code: 'unknown-unit',
          message: `${ISSUE_CODES['unknown-unit']} "${code}" is not in the list of units.`,
        },
      ]);
  }
  if (!canConvert(source, quantity.unit, toUnit))
    throw validationError([
      {
        field,
        code: 'unit-mismatch',
        message: `${ISSUE_CODES['unit-mismatch']} ${unitName(source, quantity.unit)} cannot be converted to ${unitName(source, toUnit)}.`,
      },
    ]);
  if (quantity.unit === toUnit) return { value: quantity.value, unit: toUnit };
  const from = UNIT_CONVERSIONS[quantity.unit];
  const to = UNIT_CONVERSIONS[toUnit];
  if (!from || !to) throw new PlaybookError('INTERNAL');
  const value = Number(((quantity.value * from.factor) / to.factor).toPrecision(15));
  return { value, unit: toUnit };
}
