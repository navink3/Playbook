/**
 * Plain text for an entry value, for showing two versions of something side by side. Safe for
 * client components.
 */
import type { Conflict, EntryTypeDefinition } from '@playbook/contracts';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A value as readable text: lists one item per line, quantities as "30 day", groups by field. */
export function describeValue(value: unknown): string {
  if (value === undefined || value === null || value === '') return 'Nothing';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'bigint') return String(value);
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value))
    return value.length === 0 ? 'Nothing' : value.map((v) => `• ${describeValue(v)}`).join('\n');
  if (isObject(value)) {
    if (typeof value.value === 'number' && typeof value.unit === 'string')
      return `${value.value} ${value.unit}`;
    if (typeof value.entryId === 'string' && Object.keys(value).length === 1)
      return 'A link to another entry';
    if (isObject(value.data) && typeof value.typeId === 'string') return describeValue(value.data);
    return Object.entries(value)
      .map(([k, v]) => `${k}: ${describeValue(v)}`)
      .join('\n');
  }
  return String(value);
}

/** Where an overlapping change is, in screen words: the entry and the field. */
export function overlapPlace(
  conflict: Pick<Conflict, 'kind' | 'fieldPath'>,
  entryTitle: string,
  type: EntryTypeDefinition | undefined,
): string {
  if (conflict.kind === 'delete-modify')
    return `${entryTitle}: removed on one side and changed on the other`;
  if (conflict.kind === 'add-add') return `${entryTitle}: added on both sides`;
  if (conflict.kind === 'type-version') return `${entryTitle}: written with different forms`;
  const key = conflict.fieldPath?.split('/')[1];
  const field = type?.fields.find((f) => f.key === key);
  return `${entryTitle}: ${field?.label ?? 'a field'}`;
}
