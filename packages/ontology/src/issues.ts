/**
 * Turns Ajv errors into standard validation issues: a JSON Pointer, an issue code and a
 * plain-language message that names the field by its label.
 */
import type { ErrorObject } from 'ajv/dist/2020.js';
import { ISSUE_CODES, type IssueCode, type ValidationIssue } from '@playbook/contracts';

/** The parts of a field definition the messages need. Entry type fields satisfy it. */
export interface LabelledField {
  key: string;
  label: string;
  kind?: string;
  required?: boolean;
  many?: boolean;
  dimension?: string;
  options?: readonly { value: string; label: string }[];
  fields?: readonly LabelledField[];
}

export interface FieldLocation {
  /** The deepest field the pointer reaches, if any. */
  field?: LabelledField;
  /** Labels from the top-level field down, each with its list position ("item 3") if any. */
  labels: { label: string; position?: string }[];
  /** Pointer segments below the deepest field, inside its value. */
  rest: string[];
}

export function pointerSegments(pointer: string): string[] {
  if (pointer === '') return [];
  return pointer
    .slice(1)
    .split('/')
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}

export function escapeSegment(segment: string): string {
  return segment.replace(/~/g, '~0').replace(/\//g, '~1');
}

/** Finds the field a JSON Pointer into an entry's data points at. */
export function locateField(fields: readonly LabelledField[], pointer: string): FieldLocation {
  const segments = pointerSegments(pointer);
  const labels: FieldLocation['labels'] = [];
  let current: readonly LabelledField[] | undefined = fields;
  let field: LabelledField | undefined;
  let i = 0;
  while (current && i < segments.length) {
    const next: LabelledField | undefined = current.find((f) => f.key === segments[i]);
    if (!next) break;
    field = next;
    i++;
    const index = segments[i];
    if (next.many && index !== undefined && /^\d+$/.test(index)) {
      labels.push({ label: next.label, position: `item ${Number(index) + 1}` });
      i++;
    } else {
      labels.push({ label: next.label });
      if (next.many && i < segments.length) break;
    }
    current = next.kind === 'group' || !next.kind ? next.fields : undefined;
  }
  return { field, labels, rest: segments.slice(i) };
}

const PART_NAMES: Record<string, string> = {
  value: 'amount',
  unit: 'unit',
  entryId: 'linked entry',
  fileId: 'file',
  mediaType: 'file type',
  datasetId: 'dataset',
  connectionId: 'connected app',
  toolId: 'app action',
  column: 'column',
};

function partName(segment: string): string {
  if (/^\d+$/.test(segment)) return `item ${Number(segment) + 1}`;
  return PART_NAMES[segment] ?? segment;
}

/** "Annual revenue (unit)", "Steps (item 3) › Name", or "" for the entry as a whole. */
export function describeLocation(location: FieldLocation): string {
  const parts = location.rest.map(partName);
  if (location.labels.length === 0) return parts.length ? `"${parts.join(', ')}"` : '';
  return location.labels
    .map((l, i) => {
      const extras = [
        ...(l.position ? [l.position] : []),
        ...(i === location.labels.length - 1 ? parts : []),
      ];
      return extras.length ? `${l.label} (${extras.join(', ')})` : l.label;
    })
    .join(' › ');
}

export function issueMessage(subject: string, code: IssueCode, hint?: string): string {
  const text = hint ? `${ISSUE_CODES[code]} ${hint}` : ISSUE_CODES[code];
  return subject ? `${subject}: ${text}` : text;
}

export function makeIssue(
  fields: readonly LabelledField[],
  pointer: string,
  code: IssueCode,
  hint?: string,
): ValidationIssue {
  return {
    field: pointer,
    code,
    message: issueMessage(describeLocation(locateField(fields, pointer)), code, hint),
  };
}

function isEmpty(value: unknown): boolean {
  return value === null || value === '' || (Array.isArray(value) && value.length === 0);
}

function isWithin(pointer: string, parent: string): boolean {
  return pointer === parent || pointer.startsWith(`${parent}/`);
}

function valueAt(data: unknown, pointer: string): unknown {
  let current: unknown = data;
  for (const segment of pointerSegments(pointer)) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/**
 * Ajv reports every failing alternative of a oneOf or anyOf. When the value names its kind and
 * exactly one alternative has that kind, keep only that alternative's errors; otherwise report
 * the value once as the wrong kind. `if` errors repeat what their `then` errors already say.
 */
function collapseAlternatives(errors: readonly ErrorObject[], data: unknown): ErrorObject[] {
  let out: ErrorObject[] = [];
  for (const error of errors) {
    if (error.keyword === 'if') continue;
    if (error.keyword !== 'oneOf' && error.keyword !== 'anyOf') {
      out.push(error);
      continue;
    }
    const prefix = `${error.schemaPath}/`;
    const inBranch = (e: ErrorObject) =>
      e.schemaPath.startsWith(prefix) && isWithin(e.instancePath, error.instancePath);
    const branchErrors = out.filter(inBranch);
    out = out.filter((e) => !inBranch(e));

    const passing = (error.params as { passingSchemas?: number[] | null }).passingSchemas;
    const branchCount = Array.isArray(error.schema) ? error.schema.length : 0;
    const value = valueAt(data, error.instancePath);
    const named =
      value !== null &&
      typeof value === 'object' &&
      typeof (value as Record<string, unknown>).kind === 'string';
    if (!passing && named && branchCount > 0) {
      const kindPointer = `${error.instancePath}/kind`;
      const byBranch = new Map<number, ErrorObject[]>();
      for (let i = 0; i < branchCount; i++) byBranch.set(i, []);
      for (const e of branchErrors) {
        const index = Number(e.schemaPath.slice(prefix.length).split('/')[0]);
        byBranch.get(index)?.push(e);
      }
      const candidates = [...byBranch.values()].filter(
        (errs) =>
          !errs.some(
            (e) =>
              (e.instancePath === kindPointer && (e.keyword === 'const' || e.keyword === 'enum')) ||
              (e.instancePath === error.instancePath && e.keyword === 'type'),
          ),
      );
      const only = candidates.length === 1 ? candidates[0] : undefined;
      if (only && only.length > 0) {
        out.push(...only);
        continue;
      }
    }
    out.push(error);
  }
  return out;
}

export interface MapOptions {
  /** Labels for unit dimensions, used to say which units a field accepts. */
  dimensionLabels?: ReadonlyMap<string, string>;
}

function describeOptions(options: readonly { label: string }[]): string | undefined {
  if (options.length === 0 || options.length > 8) return undefined;
  return `Choose one of: ${options.map((o) => o.label).join(', ')}.`;
}

function mapOne(
  error: ErrorObject,
  fields: readonly LabelledField[],
  options: MapOptions,
): { pointer: string; code: IssueCode; hint?: string } {
  const params = error.params as Record<string, unknown>;
  const location = locateField(fields, error.instancePath);
  const { field, rest } = location;
  const atField = rest.length === 0;
  const requiredHere = Boolean(field?.required) && atField;
  switch (error.keyword) {
    case 'required':
      return {
        pointer: `${error.instancePath}/${escapeSegment(String(params.missingProperty))}`,
        code: 'required',
      };
    case 'type':
      if (error.data === null && requiredHere)
        return { pointer: error.instancePath, code: 'required' };
      return { pointer: error.instancePath, code: 'wrong-type' };
    case 'enum': {
      const isUnit =
        (field?.kind === 'unit' && atField) ||
        (field?.kind === 'quantity' && rest.length === 1 && rest[0] === 'unit');
      if (isUnit) {
        const label = field?.dimension ? options.dimensionLabels?.get(field.dimension) : undefined;
        return {
          pointer: error.instancePath,
          code: 'unknown-unit',
          ...(label ? { hint: `Choose a unit for ${label.toLowerCase()}.` } : {}),
        };
      }
      const hint =
        field?.kind === 'choice' && atField ? describeOptions(field.options ?? []) : undefined;
      return { pointer: error.instancePath, code: 'not-an-option', ...(hint ? { hint } : {}) };
    }
    case 'const':
    case 'oneOf':
    case 'anyOf':
      return { pointer: error.instancePath, code: 'wrong-type' };
    case 'format': {
      const format = String(params.format);
      const hint =
        format === 'date'
          ? 'Use a date such as 2026-03-31.'
          : format === 'date-time'
            ? 'Use a date and time such as 2026-03-31T09:00:00Z.'
            : undefined;
      return { pointer: error.instancePath, code: 'invalid-format', ...(hint ? { hint } : {}) };
    }
    case 'pattern':
      return { pointer: error.instancePath, code: 'invalid-format' };
    case 'minLength':
    case 'minItems':
      if (isEmpty(error.data) && requiredHere)
        return { pointer: error.instancePath, code: 'required' };
      return {
        pointer: error.instancePath,
        code: 'too-short',
        hint:
          error.keyword === 'minItems'
            ? `Add at least ${String(params.limit)}.`
            : `Use at least ${String(params.limit)} characters.`,
      };
    case 'maxLength':
      return {
        pointer: error.instancePath,
        code: 'too-long',
        hint: `Use at most ${String(params.limit)} characters.`,
      };
    case 'maxItems':
      return {
        pointer: error.instancePath,
        code: 'too-long',
        hint: `Use at most ${String(params.limit)} items.`,
      };
    case 'minimum':
      return {
        pointer: error.instancePath,
        code: 'out-of-range',
        hint: `It must be at least ${String(params.limit)}.`,
      };
    case 'exclusiveMinimum':
      return {
        pointer: error.instancePath,
        code: 'out-of-range',
        hint: `It must be more than ${String(params.limit)}.`,
      };
    case 'maximum':
      return {
        pointer: error.instancePath,
        code: 'out-of-range',
        hint: `It must be at most ${String(params.limit)}.`,
      };
    case 'exclusiveMaximum':
      return {
        pointer: error.instancePath,
        code: 'out-of-range',
        hint: `It must be less than ${String(params.limit)}.`,
      };
    case 'additionalProperties':
      return {
        pointer: `${error.instancePath}/${escapeSegment(String(params.additionalProperty))}`,
        code: 'unknown-field',
      };
    case 'uniqueItems':
      return { pointer: error.instancePath, code: 'not-unique' };
    default:
      return { pointer: error.instancePath, code: 'invalid' };
  }
}

/** Maps Ajv errors for `data` to standard issues, one per field and problem, labelled from `fields`. */
export function mapAjvErrors(
  errors: readonly ErrorObject[] | null | undefined,
  data: unknown,
  fields: readonly LabelledField[],
  options: MapOptions = {},
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();
  for (const error of collapseAlternatives(errors ?? [], data)) {
    const { pointer, code, hint } = mapOne(error, fields, options);
    const key = `${pointer}\u0000${code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    issues.push(makeIssue(fields, pointer, code, hint));
  }
  return issues;
}
