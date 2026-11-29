/**
 * Pure three-way merge of trees (no database), following versioning MERGE_RULES: a change made on
 * one side only is taken, the same change on both sides is taken once, and overlaps are detected
 * per top-level field. Every overlap is returned as a conflict; nothing is resolved automatically.
 */
import type {
  Conflict,
  EntryChange,
  EntryObject,
  MergeResult,
  TreeObject,
} from '@playbook/contracts';
import { hashEntry } from '../hashing/index.js';
import { compareEntries, defaultTitleOf, type TitleOf } from '../diff/compare-trees.js';
import {
  entryIdsOf,
  entryObject,
  fieldKeysOf,
  fieldOf,
  fieldPathOf,
  hashIn,
  lookUpEntry,
  sameTypeRef,
  sameValue,
  type EntryObjects,
} from '../diff/values.js';

export interface MergeTreesInput {
  /**
   * The state both sides started from: the lowest common ancestor for drafts and change requests
   * (findMergeBase), or the release a fork last took for an update from source. Null when the
   * sides share no history.
   */
  base: TreeObject | null;
  /** The side being merged into (the target, first parent). */
  ours: TreeObject;
  /** The side being taken in (second parent). */
  theirs: TreeObject;
  /** Entry objects of all three trees, by identity. */
  entries: EntryObjects;
  /** For the titles in `applied`. */
  titleOf?: TitleOf;
}

/**
 * A MergeResult with the merged entries, so that applyResolutions can finish the merge. `tree` is
 * present only when there are no conflicts.
 */
export interface TreeMergeResult extends MergeResult {
  /**
   * Every entry the merge keeps, by entry id. A field in conflict is left out of its entry, and
   * an entry in an entry-level conflict (delete-modify, type-version, add-add) is left out
   * entirely, so neither side's value is in the result until the conflict is resolved.
   */
  merged: Record<string, EntryObject>;
  /** The identity of each entry in `merged`. */
  hashes: Record<string, string>;
}

/** Whether a conflict is about a whole entry rather than one field of it. */
export function isEntryConflict(conflict: Conflict): boolean {
  return conflict.fieldPath === undefined;
}

function entryConflict(
  kind: Conflict['kind'],
  entryId: string,
  base: EntryObject | undefined,
  ours: EntryObject | undefined,
  theirs: EntryObject | undefined,
): Conflict {
  return {
    id: entryId,
    kind,
    entryId,
    ...(base ? { base } : {}),
    ...(ours ? { ours } : {}),
    ...(theirs ? { theirs } : {}),
  };
}

/**
 * Three-way merge of two trees against their base. Returns every conflict (versioning
 * CONFLICT_KINDS, ids `${entryId}` or `${entryId}${fieldPath}`), the changes taken automatically
 * relative to ours, and the merged tree when nothing conflicts.
 */
export function mergeTrees(input: MergeTreesInput): TreeMergeResult {
  const { base, ours, theirs, entries } = input;
  const titleOf = input.titleOf ?? defaultTitleOf;
  const get = (hash: string | undefined) =>
    hash === undefined ? undefined : lookUpEntry(entries, hash);

  const merged: Record<string, EntryObject> = {};
  const hashes: Record<string, string> = {};
  const conflicts: Conflict[] = [];
  const keep = (entryId: string, hash: string | undefined) => {
    if (hash === undefined) return;
    merged[entryId] = get(hash)!;
    hashes[entryId] = hash;
  };

  for (const entryId of entryIdsOf(base, ours, theirs)) {
    const bh = hashIn(base, entryId);
    const oh = hashIn(ours, entryId);
    const th = hashIn(theirs, entryId);
    // same-change, one-side-only: whole entries.
    if (oh === th) {
      keep(entryId, oh);
      continue;
    }
    if (oh === bh) {
      keep(entryId, th);
      continue;
    }
    if (th === bh) {
      keep(entryId, oh);
      continue;
    }

    // Both sides changed the entry, differently.
    const b = get(bh);
    const o = get(oh);
    const t = get(th);
    if (!b) {
      conflicts.push(entryConflict('add-add', entryId, b, o, t));
      continue;
    }
    if (!o || !t) {
      conflicts.push(entryConflict('delete-modify', entryId, b, o, t));
      continue;
    }
    if (!sameTypeRef(o, t)) {
      conflicts.push(entryConflict('type-version', entryId, b, o, t));
      continue;
    }

    // field-granularity: each top-level field is one value.
    const data: Record<string, unknown> = {};
    for (const key of fieldKeysOf(b, o, t)) {
      const bv = fieldOf(b, key);
      const ov = fieldOf(o, key);
      const tv = fieldOf(t, key);
      let value: unknown;
      if (sameValue(ov, tv)) value = ov;
      else if (sameValue(ov, bv)) value = tv;
      else if (sameValue(tv, bv)) value = ov;
      else {
        const fieldPath = fieldPathOf(key);
        conflicts.push({
          id: `${entryId}${fieldPath}`,
          kind: 'field',
          entryId,
          fieldPath,
          ...(bv !== undefined ? { base: bv } : {}),
          ...(ov !== undefined ? { ours: ov } : {}),
          ...(tv !== undefined ? { theirs: tv } : {}),
        });
        continue;
      }
      if (value !== undefined) data[key] = value;
    }
    const entry = entryObject(o, data);
    merged[entryId] = entry;
    hashes[entryId] = hashEntry(entry);
  }

  conflicts.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const applied = appliedChanges(ours, merged, hashes, conflicts, entries, titleOf);
  const result: TreeMergeResult = { conflicts, applied, merged, hashes };
  if (conflicts.length === 0) result.tree = treeOf(hashes);
  return result;
}

/** A tree from entry identities by entry id, keys sorted. */
export function treeOf(hashes: Readonly<Record<string, string>>): TreeObject {
  const entries: Record<string, string> = {};
  for (const id of Object.keys(hashes).sort()) entries[id] = hashes[id]!;
  return { entries };
}

/** What the merge changes in ours without asking: everything except the conflicts. */
function appliedChanges(
  ours: TreeObject,
  merged: Record<string, EntryObject>,
  hashes: Record<string, string>,
  conflicts: Conflict[],
  entries: EntryObjects,
  titleOf: TitleOf,
): EntryChange[] {
  const entryLevel = new Set(conflicts.filter(isEntryConflict).map((c) => c.entryId));
  const fieldLevel = new Set(conflicts.filter((c) => !isEntryConflict(c)).map((c) => c.id));
  const out: EntryChange[] = [];
  for (const entryId of entryIdsOf(ours, treeOf(hashes))) {
    if (entryLevel.has(entryId)) continue;
    const oh = hashIn(ours, entryId);
    if (oh !== undefined && oh === hashes[entryId]) continue;
    const before = oh === undefined ? undefined : lookUpEntry(entries, oh);
    const change = compareEntries(before, merged[entryId], titleOf);
    if (!change) continue;
    if (change.change === 'changed') {
      change.fields = change.fields.filter((f) => !fieldLevel.has(`${entryId}${f.path}`));
      if (
        change.fields.length === 0 &&
        !change.typeVersionChanged &&
        before?.typeId === change.typeId
      )
        continue;
    }
    out.push(change);
  }
  return out;
}

/**
 * The state a merge agrees on, for use as a virtual base (MERGE_RULES base): everything the merge
 * took, with each conflict left absent. A field in conflict is absent from its entry; an entry in
 * an entry-level conflict keeps only the fields both sides hold with the same value.
 */
export function agreedState(result: TreeMergeResult): {
  tree: TreeObject;
  entries: Map<string, EntryObject>;
} {
  const hashes: Record<string, string> = { ...result.hashes };
  const entries = new Map<string, EntryObject>();
  for (const [entryId, entry] of Object.entries(result.merged))
    entries.set(hashes[entryId]!, entry);
  for (const conflict of result.conflicts) {
    if (!isEntryConflict(conflict)) continue;
    const o = conflict.ours as EntryObject | undefined;
    const t = conflict.theirs as EntryObject | undefined;
    const side = o ?? t;
    if (!side) continue;
    const data: Record<string, unknown> = {};
    if (o && t)
      for (const key of fieldKeysOf(o, t)) {
        const ov = fieldOf(o, key);
        if (ov !== undefined && sameValue(ov, fieldOf(t, key))) data[key] = ov;
      }
    const entry = entryObject(side, data);
    const hash = hashEntry(entry);
    hashes[conflict.entryId] = hash;
    entries.set(hash, entry);
  }
  return { tree: treeOf(hashes), entries };
}
