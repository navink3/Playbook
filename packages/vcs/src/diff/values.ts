/**
 * Helpers shared by compare and merge: looking entry objects up by identity, comparing field values
 * as whole values (MERGE_RULES field-granularity) and top-level field paths.
 */
import { PlaybookError, type EntryObject, type TreeObject } from '@playbook/contracts';
import { canonicalize } from '../hashing/index.js';
import { pointerSegment } from '../objects/issues.js';

/**
 * Entry objects by identity (the hashes a tree names). A Map or a plain record; it may hold
 * more objects than the trees being compared need.
 */
export type EntryObjects = ReadonlyMap<string, EntryObject> | Readonly<Record<string, EntryObject>>;

/** Builds an EntryObjects lookup from entries, keyed by their identity in the given trees. */
export function entryObjectsOf(
  ...versions: { tree: TreeObject; entries: Readonly<Record<string, EntryObject>> }[]
): Map<string, EntryObject> {
  const out = new Map<string, EntryObject>();
  for (const { tree, entries } of versions)
    for (const [entryId, hash] of Object.entries(tree.entries)) {
      const entry = Object.hasOwn(entries, entryId) ? entries[entryId] : undefined;
      if (entry) out.set(hash, entry);
    }
  return out;
}

/** The entry object with this identity; INTERNAL when the caller did not supply it. */
export function lookUpEntry(entries: EntryObjects, hash: string): EntryObject {
  const entry =
    entries instanceof Map
      ? entries.get(hash)
      : Object.hasOwn(entries, hash)
        ? (entries as Readonly<Record<string, EntryObject>>)[hash]
        : undefined;
  if (!entry)
    throw new PlaybookError('INTERNAL', {
      details: { reason: 'An entry named by a tree was not supplied.', hash },
    });
  return entry;
}

/** The entry hash a tree holds for an entry id, if any. */
export function hashIn(tree: TreeObject | null | undefined, entryId: string): string | undefined {
  if (!tree) return undefined;
  return Object.hasOwn(tree.entries, entryId) ? tree.entries[entryId] : undefined;
}

/** Every entry id named by any of the trees, sorted. */
export function entryIdsOf(...trees: (TreeObject | null | undefined)[]): string[] {
  const ids = new Set<string>();
  for (const tree of trees) if (tree) for (const id of Object.keys(tree.entries)) ids.add(id);
  return [...ids].sort();
}

/** A field value, or undefined when the entry does not have the field. */
export function fieldOf(entry: EntryObject | undefined, key: string): unknown {
  if (!entry) return undefined;
  return Object.hasOwn(entry.data, key) ? entry.data[key] : undefined;
}

/** Every top-level field key present in any of the entries, sorted. */
export function fieldKeysOf(...entries: (EntryObject | undefined)[]): string[] {
  const keys = new Set<string>();
  for (const entry of entries)
    if (entry)
      for (const [key, value] of Object.entries(entry.data)) if (value !== undefined) keys.add(key);
  return [...keys].sort();
}

/**
 * Whether two field values are the same whole value. Lists, groups and rich text are compared
 * as one value; object key order does not matter. Undefined means the field is absent.
 */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === undefined || b === undefined) return a === b;
  if (a === b) return true;
  return canonicalize(a) === canonicalize(b);
}

/** Whether two entries are at the same type and type version. */
export function sameTypeRef(a: EntryObject, b: EntryObject): boolean {
  return a.typeId === b.typeId && a.typeVersion === b.typeVersion;
}

/** The versioning field path of a top-level field: a JSON Pointer such as /steps. */
export function fieldPathOf(key: string): string {
  return `/${pointerSegment(key)}`;
}

/** The top-level field key of a versioning field path. */
export function fieldKeyOf(path: string): string {
  return path.slice(1).replace(/~1/g, '/').replace(/~0/g, '~');
}

/** A copy of an entry object with exactly the metamodel Entry members. */
export function entryObject(entry: EntryObject, data: Record<string, unknown> = entry.data) {
  return { id: entry.id, typeId: entry.typeId, typeVersion: entry.typeVersion, data };
}
