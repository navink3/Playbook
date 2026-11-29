/**
 * Pure compare (no database): what changed between two trees, entry by entry and, for changed
 * entries, top-level field by top-level field (FieldChange, EntryChange). Lists, groups and rich
 * text are compared as whole values, as the merge does.
 */
import type { EntryChange, EntryObject, FieldChange, TreeObject } from '@playbook/contracts';
import {
  entryIdsOf,
  fieldKeysOf,
  fieldOf,
  fieldPathOf,
  hashIn,
  lookUpEntry,
  sameValue,
  type EntryObjects,
} from './values.js';

/** Gives an entry's title. describe's entryTitle(registry, entry) uses the type's titleField. */
export type TitleOf = (entry: EntryObject) => string;

export interface CompareOptions {
  /** Defaults to the entry's `name` or `title` text, or an empty title. */
  titleOf?: TitleOf;
}

/** Used when no registry is at hand: every base type's title field is `name`. */
export const defaultTitleOf: TitleOf = (entry) => {
  for (const key of ['name', 'title']) {
    const value = fieldOf(entry, key);
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return '';
};

/** Field changes between two versions of one entry, sorted by field path. */
export function compareFields(before: EntryObject, after: EntryObject): FieldChange[] {
  const out: FieldChange[] = [];
  for (const key of fieldKeysOf(before, after)) {
    const b = fieldOf(before, key);
    const a = fieldOf(after, key);
    if (sameValue(b, a)) continue;
    out.push({
      path: fieldPathOf(key),
      ...(b !== undefined ? { before: b } : {}),
      ...(a !== undefined ? { after: a } : {}),
    });
  }
  return out;
}

/** The change from one version of an entry to another; null when they are the same. */
export function compareEntries(
  before: EntryObject | undefined,
  after: EntryObject | undefined,
  titleOf: TitleOf = defaultTitleOf,
): EntryChange | null {
  if (!before && !after) return null;
  if (!before) {
    const e = after!;
    return { entryId: e.id, typeId: e.typeId, title: titleOf(e), change: 'added', fields: [] };
  }
  if (!after)
    return {
      entryId: before.id,
      typeId: before.typeId,
      title: titleOf(before),
      change: 'removed',
      fields: [],
    };
  const fields = compareFields(before, after);
  const typeChanged = before.typeId !== after.typeId || before.typeVersion !== after.typeVersion;
  if (fields.length === 0 && !typeChanged) return null;
  return {
    entryId: after.id,
    typeId: after.typeId,
    title: titleOf(after),
    change: 'changed',
    fields,
    ...(before.typeId === after.typeId && before.typeVersion !== after.typeVersion
      ? { typeVersionChanged: { from: before.typeVersion, to: after.typeVersion } }
      : {}),
  };
}

/**
 * Every entry added, removed or changed from `from` to `to`, sorted by entry id. `entries`
 * supplies the entry objects both trees name (by identity). A null tree is an empty version.
 */
export function compareTrees(
  from: TreeObject | null,
  to: TreeObject | null,
  entries: EntryObjects,
  options: CompareOptions = {},
): EntryChange[] {
  const titleOf = options.titleOf ?? defaultTitleOf;
  const out: EntryChange[] = [];
  for (const entryId of entryIdsOf(from, to)) {
    const b = hashIn(from, entryId);
    const a = hashIn(to, entryId);
    if (b === a) continue;
    const change = compareEntries(
      b === undefined ? undefined : lookUpEntry(entries, b),
      a === undefined ? undefined : lookUpEntry(entries, a),
      titleOf,
    );
    if (change) out.push(change);
  }
  return out;
}
