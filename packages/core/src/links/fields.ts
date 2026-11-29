/**
 * Reading entry data by field kind, shared by the repository checks (core/repositories) and the
 * link checks (core/links). It depends on no other core module, so both can import it.
 */
import type { Entry, EntryTypeDefinition, FieldDefinition } from '@playbook/contracts';
import type { TypeRegistry } from '@playbook/ontology';

/** Every entry of a version, by entry id. */
export type EntryState = ReadonlyMap<string, Entry>;

/** The type definition an entry names, or undefined when it is not registered. */
export function typeOf(registry: TypeRegistry, entry: Entry): EntryTypeDefinition | undefined {
  return registry.getType({ id: entry.typeId, version: entry.typeVersion });
}

function escapeSegment(key: string): string {
  return key.replace(/~/g, '~0').replace(/\//g, '~1');
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** Every present value of one field kind in entry data, with its JSON Pointer, through lists and groups. */
export function collectValues(
  fields: readonly FieldDefinition[],
  data: unknown,
  kind: FieldDefinition['kind'],
  pointer = '',
  out: { pointer: string; value: unknown }[] = [],
): { pointer: string; value: unknown }[] {
  if (!isRecord(data)) return out;
  for (const field of fields) {
    const raw = data[field.key];
    if (raw === undefined) continue;
    const base = `${pointer}/${escapeSegment(field.key)}`;
    const items: [string, unknown][] = field.many
      ? Array.isArray(raw)
        ? raw.map((v, i) => [`${base}/${i}`, v])
        : []
      : [[base, raw]];
    for (const [p, v] of items) {
      if (field.kind === 'group') collectValues(field.fields, v, kind, p, out);
      else if (field.kind === kind) out.push({ pointer: p, value: v });
    }
  }
  return out;
}
