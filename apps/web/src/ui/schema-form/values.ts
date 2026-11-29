/**
 * Pure helpers behind SchemaForm: field paths, tidying values before they are saved, matching
 * validation issues to fields, and converting dates for browser inputs.
 */
import type { FieldDefinition, ValidationIssue } from '@playbook/contracts';

export type Data = Record<string, unknown>;
export type PathSegment = string | number;

/** The JSON Pointer for a path, such as /steps/2/name. The whole entry is "". */
export function toPointer(path: readonly PathSegment[]): string {
  return path.map((s) => `/${String(s).replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');
}

/** Splits a JSON Pointer into its segments. */
export function fromPointer(pointer: string): string[] {
  if (pointer === '' || pointer === '/') return [];
  return pointer
    .replace(/^\//, '')
    .split('/')
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}

/** True when the issue is about this pointer or something inside it. */
export function isUnder(issueField: string, pointer: string): boolean {
  if (pointer === '') return true;
  return issueField === pointer || issueField.startsWith(`${pointer}/`);
}

/** Issues about this pointer or anything inside it. */
export function issuesUnder(
  issues: readonly ValidationIssue[],
  pointer: string,
): ValidationIssue[] {
  return issues.filter((i) => isUnder(i.field, pointer));
}

/** Issues under the pointer that none of the child pointers claims. */
export function ownIssues(
  issues: readonly ValidationIssue[],
  childPointers: readonly string[],
): ValidationIssue[] {
  return issues.filter((i) => !childPointers.some((c) => isUnder(i.field, c)));
}

function isPlainObject(value: unknown): value is Data {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Returns a copy of data with the value at path replaced. Undefined removes an object key. */
export function setIn(data: unknown, path: readonly PathSegment[], value: unknown): unknown {
  if (path.length === 0) return value;
  const [head, ...rest] = path as [PathSegment, ...PathSegment[]];
  if (typeof head === 'number') {
    const list = Array.isArray(data) ? [...data] : [];
    list[head] = setIn(list[head], rest, value);
    return list;
  }
  const object: Data = isPlainObject(data) ? { ...data } : {};
  const next = setIn(object[head], rest, value);
  if (next === undefined) delete object[head];
  else object[head] = next;
  return object;
}

/** Reads the value at path, or undefined. */
export function getIn(data: unknown, path: readonly PathSegment[]): unknown {
  let current = data;
  for (const segment of path) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[segment as string];
  }
  return current;
}

const STRING_KINDS = new Set([
  'text',
  'richText',
  'date',
  'datetime',
  'choice',
  'unit',
  'industry',
  'formula',
]);

function tidySingle(field: FieldDefinition, value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (STRING_KINDS.has(field.kind)) return value === '' ? undefined : value;
  if (field.kind === 'number')
    return typeof value === 'number' && Number.isNaN(value) ? undefined : value;
  if (field.kind === 'quantity' && isPlainObject(value)) {
    const out: Data = {};
    for (const [k, v] of Object.entries(value)) {
      if (v === undefined || v === '' || (typeof v === 'number' && Number.isNaN(v))) continue;
      out[k] = v;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  if (field.kind === 'group' && isPlainObject(value)) {
    const out = tidyData(field.fields, value);
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return value;
}

/** Tidies one field's value: empty means absent, and empty list items are dropped. */
export function tidyFieldValue(field: FieldDefinition, value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (field.many) {
    if (!Array.isArray(value)) return value;
    const items = value.map((item) => tidySingle(field, item)).filter((i) => i !== undefined);
    return items.length > 0 ? items : undefined;
  }
  return tidySingle(field, value);
}

/**
 * The value to save: empty values removed (an empty value is the same as no value), everything else
 * kept exactly, including fields the type does not know, so validation can report them.
 */
export function tidyData(fields: readonly FieldDefinition[], data: Data): Data {
  const out: Data = {};
  for (const [key, value] of Object.entries(data)) {
    const field = fields.find((f) => f.key === key);
    const tidy = field ? tidyFieldValue(field, value) : value;
    if (tidy !== undefined) out[key] = tidy;
  }
  return out;
}

/** True when a value counts as empty. */
export function isEmpty(value: unknown): boolean {
  return (
    value === undefined ||
    value === null ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  );
}

/**
 * The deepest path SchemaForm draws an element for, given an issue's pointer, and a readable name
 * for it such as "Conditions, row 2: Threshold". Unknown pointers resolve to the whole entry.
 */
export function locateField(
  fields: readonly FieldDefinition[],
  data: Data,
  pointer: string,
): { path: PathSegment[]; label: string | undefined } {
  const segments = fromPointer(pointer);
  const path: PathSegment[] = [];
  const labels: string[] = [];
  let currentFields: readonly FieldDefinition[] | undefined = fields;
  let currentValue: unknown = data;
  let i = 0;
  while (i < segments.length && currentFields) {
    const field: FieldDefinition | undefined = currentFields.find((f) => f.key === segments[i]);
    if (!field) break;
    path.push(field.key);
    labels.push(field.label);
    currentValue = isPlainObject(currentValue) ? currentValue[field.key] : undefined;
    i += 1;
    if (field.many) {
      const index = Number(segments[i]);
      if (
        i >= segments.length ||
        !Number.isInteger(index) ||
        !Array.isArray(currentValue) ||
        index < 0 ||
        index >= currentValue.length
      )
        break;
      path.push(index);
      labels[labels.length - 1] = `${field.label}, item ${index + 1}`;
      currentValue = currentValue[index];
      i += 1;
    }
    currentFields = field.kind === 'group' ? field.fields : undefined;
  }
  return { path, label: labels.length > 0 ? labels.join(': ') : undefined };
}

function pad(n: number, width = 2): string {
  return String(n).padStart(width, '0');
}

/** An ISO date and time as the browser's datetime-local input expects, in local time. */
export function toLocalDateTimeInput(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const seconds = date.getSeconds() ? `:${pad(date.getSeconds())}` : '';
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}${seconds}`;
}

/** A datetime-local input value as an ISO date and time with the local offset. */
export function fromLocalDateTimeInput(local: string): string | undefined {
  if (!local) return undefined;
  const date = new Date(local);
  if (Number.isNaN(date.getTime())) return undefined;
  const offset = -date.getTimezoneOffset();
  const sign = offset >= 0 ? '+' : '-';
  const abs = Math.abs(offset);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(
    date.getHours(),
  )}:${pad(date.getMinutes())}:${pad(date.getSeconds())}${sign}${pad(Math.floor(abs / 60))}:${pad(
    abs % 60,
  )}`;
}
