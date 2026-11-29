/**
 * Finishing a merge: every conflict needs exactly one explicit resolution (keep ours, take theirs,
 * or an edited value), and every resulting entry must pass its type before anything is saved
 * (MERGE_RULES never-auto-resolve, complete-or-nothing, validated).
 */
import {
  type Conflict,
  type EntryObject,
  type Resolution,
  type ResolutionChoice,
  type TreeObject,
  type ValidationIssue,
} from '@playbook/contracts';
import { validateEntry, type TypeRegistry } from '@playbook/ontology';
import { hashEntry } from '../hashing/index.js';
import { entryTitle } from '../describe/describe.js';
import { entryObject, fieldKeyOf } from '../diff/values.js';
import { Issues, isPlainRecord, pointerSegment } from '../objects/issues.js';
import { checkEntryObject, checkStorableJson } from '../objects/object-store.js';
import { isEntryConflict, treeOf, type TreeMergeResult } from './merge-trees.js';

const CHOICES: readonly ResolutionChoice[] = ['ours', 'theirs', 'edited'];

export interface ResolvedMerge {
  /** The final tree. */
  tree: TreeObject;
  /** Every entry in the final tree, by entry id. */
  entries: Record<string, EntryObject>;
  /** The identity of each entry, by entry id (the values of `tree.entries`). */
  hashes: Record<string, string>;
  /** The resolution applied to each conflict, by conflict id. */
  resolved: Record<string, Resolution>;
}

/**
 * Checks the resolutions against the conflicts: each names a conflict of this merge, once, with
 * a known choice and, for `edited`, a value. Adds an issue for every conflict left unresolved.
 */
function checkResolutions(
  conflicts: readonly Conflict[],
  resolutions: readonly Resolution[],
  issues: Issues,
): Map<string, Resolution> {
  const byId = new Map(conflicts.map((c) => [c.id, c]));
  const chosen = new Map<string, Resolution>();
  if (!Array.isArray(resolutions)) {
    issues.add('/resolutions', 'wrong-type');
    return chosen;
  }
  resolutions.forEach((r: unknown, i) => {
    const path = `/resolutions/${i}`;
    if (!isPlainRecord(r)) {
      issues.add(path, 'wrong-type');
      return;
    }
    const conflict = typeof r.conflictId === 'string' ? byId.get(r.conflictId) : undefined;
    if (!conflict) {
      issues.add(
        `${path}/conflictId`,
        'invalid-reference',
        'This does not match any overlapping change in these changes.',
      );
      return;
    }
    if (chosen.has(conflict.id)) {
      issues.add(`${path}/conflictId`, 'not-unique', 'This overlapping change has two choices.');
      return;
    }
    if (!CHOICES.includes(r.choice as ResolutionChoice)) {
      issues.add(`${path}/choice`, 'not-an-option', 'Choose ours, theirs or an edited version.');
      return;
    }
    if (r.choice === 'edited') {
      if (r.value === undefined) {
        issues.add(`${path}/value`, 'required', 'An edited version needs its new content.');
        return;
      }
      const before = issues.list.length;
      if (isEntryConflict(conflict)) {
        checkEntryObject(r.value, `${path}/value`, issues);
        if (isPlainRecord(r.value) && r.value.id !== conflict.entryId)
          issues.add(`${path}/value/id`, 'invalid', 'The edited entry must keep its identity.');
      } else checkStorableJson(r.value, `${path}/value`, issues);
      if (issues.list.length > before) return;
    }
    chosen.set(conflict.id, r as unknown as Resolution);
  });
  conflicts.forEach((conflict, i) => {
    if (!chosen.has(conflict.id))
      issues.add(
        `/conflicts/${i}`,
        'required',
        'Choose which version to keep for this overlapping change.',
      );
  });
  return chosen;
}

function chosenValue(conflict: Conflict, resolution: Resolution): unknown {
  if (resolution.choice === 'ours') return conflict.ours;
  if (resolution.choice === 'theirs') return conflict.theirs;
  return resolution.value;
}

/** The conflicts for which no resolution is given. */
export function unresolvedConflicts(
  conflicts: readonly Conflict[],
  resolutions: readonly Resolution[],
): Conflict[] {
  const given = new Set(
    (Array.isArray(resolutions) ? resolutions : []).map((r: unknown) =>
      isPlainRecord(r) ? r.conflictId : undefined,
    ),
  );
  return conflicts.filter((c) => !given.has(c.id));
}

/**
 * Applies one resolution to every conflict of a merge and validates every resulting entry
 * against its type. Throws VALIDATION_FAILED, listing every issue and producing nothing, when a
 * conflict is unresolved, a resolution is unknown, repeated or incomplete, or an entry is invalid.
 */
export async function applyResolutions(
  result: TreeMergeResult,
  resolutions: readonly Resolution[],
  registry: TypeRegistry,
): Promise<ResolvedMerge> {
  const issues = new Issues();
  const chosen = checkResolutions(result.conflicts, resolutions, issues);
  issues.throwIfAny();

  const entries: Record<string, EntryObject> = { ...result.merged };
  const hashes: Record<string, string> = { ...result.hashes };
  const changed = new Set<string>();
  const resolved: Record<string, Resolution> = {};
  for (const conflict of result.conflicts) {
    const resolution = chosen.get(conflict.id)!;
    resolved[conflict.id] = resolution;
    const value = chosenValue(conflict, resolution);
    changed.add(conflict.entryId);
    if (isEntryConflict(conflict)) {
      if (value === undefined) delete entries[conflict.entryId];
      else entries[conflict.entryId] = entryObject(structuredClone(value as EntryObject));
      continue;
    }
    const entry = entries[conflict.entryId]!;
    const data = { ...entry.data };
    const key = fieldKeyOf(conflict.fieldPath!);
    if (value === undefined) delete data[key];
    else data[key] = structuredClone(value);
    entries[conflict.entryId] = entryObject(entry, data);
  }
  for (const entryId of changed) {
    if (entries[entryId]) hashes[entryId] = hashEntry(entries[entryId]);
    else delete hashes[entryId];
  }

  // validated: every entry of the result passes its type; references must resolve within it.
  const resolveEntry = (id: string) => {
    const target = Object.hasOwn(entries, id) ? entries[id] : undefined;
    return target ? { typeId: target.typeId, typeVersion: target.typeVersion } : null;
  };
  const found: ValidationIssue[] = [];
  for (const entryId of Object.keys(entries).sort()) {
    const entry = entries[entryId]!;
    const entryIssues = await validateEntry(
      registry,
      { id: entry.typeId, version: entry.typeVersion },
      entry.data,
      { resolveEntry },
    );
    if (entryIssues.length === 0) continue;
    const title = entryTitle(registry, entry);
    const label =
      registry.getType({ id: entry.typeId, version: entry.typeVersion })?.label ?? 'Entry';
    const subject = title ? `"${title}" (${label})` : `An untitled entry (${label})`;
    for (const issue of entryIssues)
      found.push({
        field: `/entries/${pointerSegment(entryId)}/data${issue.field}`,
        code: issue.code,
        message: `${subject}: ${issue.message}`,
      });
  }
  for (const issue of found) issues.add(issue.field, issue.code, issue.message);
  issues.throwIfAny();

  return { tree: treeOf(hashes), entries, hashes, resolved };
}
