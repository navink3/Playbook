/**
 * Writing a merge: the merged entries and tree, a commit with both parents and the provenance of
 * every entry the merge adds or changes, and a compare-and-swap move of the target ref. Nothing is
 * written unless every conflict is resolved and every entry is valid (MERGE_RULES
 * complete-or-nothing, validated, every-change-has-provenance).
 */
import {
  DEFAULT_BASIS,
  PlaybookError,
  type Actor,
  type Commit,
  type CommitBody,
  type Entry,
  type EntryObject,
  type EntryProvenance,
  type Resolution,
  type TreeObject,
} from '@playbook/contracts';
import type { Transaction } from '@playbook/db';
import { sharingClassOf, type TypeRegistry } from '@playbook/ontology';
import { changedEntryIds, createCommit } from '../commits/commits.js';
import { entryTitle } from '../describe/describe.js';
import { entryObjectsOf, hashIn } from '../diff/values.js';
import { listHistory, readVersion, type Version } from '../history/history.js';
import { invalid } from '../objects/issues.js';
import { createObjectStore, readObjectRows } from '../objects/object-store.js';
import type { RepositoryScope } from '../objects/repository-scope.js';
import { moveRef, readRef } from '../refs/refs.js';
import { findMergeBase } from './merge-base.js';
import { mergeTrees, type TreeMergeResult } from './merge-trees.js';
import { applyResolutions, unresolvedConflicts, type ResolvedMerge } from './resolutions.js';

/** Commit kinds a two-parent commit may have (COMMIT_KINDS, UPDATE_RULES two-parents). */
export const MERGE_COMMIT_KINDS = ['merge', 'update-from-source'] as const;
export type MergeCommitKind = (typeof MERGE_COMMIT_KINDS)[number];

export interface CommitMergeInput {
  /** The ref the merge lands on, usually main. */
  ref: string;
  /** The version the ref must still point at: ours, the first parent. */
  ours: string;
  /** The version taken in: theirs, the second parent. Held by this repository. */
  theirs: string;
  /**
   * The merge base. Left out, findMergeBase finds the lowest common ancestor (drafts and change
   * requests). An update from source passes the release the fork last took (UPDATE_RULES).
   */
  base?: string;
  /** One resolution per conflict. */
  resolutions?: readonly Resolution[];
  /**
   * Entry ids whose change on the theirs side is not taken (UPDATE_RULES decline-keeps-ours):
   * theirs is put back to the base for those entries before merging, so the merge keeps ours and a
   * declined change raises no conflict.
   */
  declined?: readonly string[];
  /**
   * The provenance record for a change taken from theirs, consulted before the history search
   * (an update from source passes the release snapshot's records). Undefined falls back to it.
   */
  provenanceOf?: (entryId: string) => EntryProvenance | undefined;
  registry: TypeRegistry;
  /** Whether an entry is company-private. Defaults to its type's sharing class in `registry`. */
  isCompanyPrivate?: (entry: Entry) => boolean | Promise<boolean>;
  /** The person (or agent for a person) accepting the changes; credited for resolved conflicts. */
  author: Actor;
  message: string;
  /** Defaults to merge. */
  kind?: MergeCommitKind;
  related?: CommitBody['related'];
  /** ISO 8601 time. Defaults to now. */
  createdAt?: string;
}

export interface CommitMergeOutput extends ResolvedMerge {
  commit: Commit;
  /** The three-way merge the commit was made from. */
  merge: TreeMergeResult;
}

/** Finds, for each entry content, the provenance of the commit on one side that introduced it. */
function provenanceFinder(tx: Transaction, repositoryId: string, head: string) {
  let loaded: Promise<{ commits: Commit[]; trees: Map<string, TreeObject> }> | undefined;
  const load = async () => {
    const { commits } = await listHistory(tx, repositoryId, { commitId: head }, { mode: 'full' });
    const rows = await readObjectRows(
      tx,
      repositoryId,
      commits.map((c) => c.tree),
    );
    const trees = new Map<string, TreeObject>();
    for (const [hash, row] of rows) trees.set(hash, row.body as TreeObject);
    return { commits, trees };
  };
  /** The record of the newest commit, in full history, that gave the entry this content. */
  return async (entryId: string, hash: string): Promise<EntryProvenance | undefined> => {
    loaded ??= load();
    const { commits, trees } = await loaded;
    for (const commit of commits) {
      if (hashIn(trees.get(commit.tree), entryId) !== hash) continue;
      const record = commit.provenance.find((p) => p.entryId === entryId);
      if (record) return record;
    }
    return undefined;
  };
}

/** The theirs tree with every declined entry put back as it was in the base. */
function withoutDeclined(
  base: TreeObject,
  theirs: TreeObject,
  declined: readonly string[],
): TreeObject {
  if (declined.length === 0) return theirs;
  const hashes: Record<string, string> = { ...theirs.entries };
  for (const entryId of declined) {
    const before = hashIn(base, entryId);
    if (before === undefined) delete hashes[entryId];
    else hashes[entryId] = before;
  }
  const entries: Record<string, string> = {};
  for (const id of Object.keys(hashes).sort()) entries[id] = hashes[id]!;
  return { entries };
}

/**
 * Merges `theirs` into `ours` and moves the ref from ours to the merge commit. Throws
 * CONFLICT_STALE when the ref no longer points at ours, MERGE_CONFLICTS (with the conflicts in
 * details) when any conflict has no resolution, and VALIDATION_FAILED for a resolution that is
 * not valid or an entry that does not pass its type. In each case nothing is written.
 */
export async function commitMerge(
  tx: Transaction,
  scope: RepositoryScope,
  input: CommitMergeInput,
): Promise<CommitMergeOutput> {
  const repositoryId = scope.repositoryId;
  const { registry } = input;
  const ref = await readRef(tx, repositoryId, input.ref);
  if (ref.commitId !== input.ours) throw new PlaybookError('CONFLICT_STALE');
  if (input.kind !== undefined && !MERGE_COMMIT_KINDS.includes(input.kind))
    throw invalid('/kind', 'not-an-option');
  if (input.ours === input.theirs)
    throw invalid('/theirs', 'invalid', 'These changes are already in this version.');

  const ours = await readVersion(tx, repositoryId, input.ours);
  const theirs = await readVersion(tx, repositoryId, input.theirs);
  let base: { tree: TreeObject; entries: Map<string, EntryObject> };
  if (input.base !== undefined) {
    const v: Version = await readVersion(tx, repositoryId, input.base);
    base = { tree: v.tree, entries: entryObjectsOf(v) };
  } else base = await findMergeBase(tx, repositoryId, input.ours, input.theirs);

  const entries = new Map([...base.entries, ...entryObjectsOf(ours, theirs)]);
  const theirsTree = withoutDeclined(base.tree, theirs.tree, input.declined ?? []);
  const merge = mergeTrees({
    base: base.tree,
    ours: ours.tree,
    theirs: theirsTree,
    entries,
    titleOf: (entry) => entryTitle(registry, entry),
  });
  const resolutions = input.resolutions ?? [];
  const unresolved = unresolvedConflicts(merge.conflicts, resolutions);
  if (unresolved.length > 0)
    throw new PlaybookError('MERGE_CONFLICTS', { details: { conflicts: unresolved } });
  const resolved = await applyResolutions(merge, resolutions, registry);

  // Provenance for every entry added or changed relative to the first parent (ours).
  const fromOurs = provenanceFinder(tx, repositoryId, input.ours);
  const theirsHistory = provenanceFinder(tx, repositoryId, input.theirs);
  const fromTheirs = async (entryId: string, hash: string) =>
    input.provenanceOf?.(entryId) ?? (await theirsHistory(entryId, hash));
  const choices = new Map<string, Resolution['choice'][]>();
  for (const conflict of merge.conflicts) {
    const list = choices.get(conflict.entryId) ?? [];
    list.push(resolved.resolved[conflict.id]!.choice);
    choices.set(conflict.entryId, list);
  }
  const defaultBasis = DEFAULT_BASIS[scope.kind];
  const provenance: EntryProvenance[] = [];
  for (const entryId of changedEntryIds(resolved.tree, ours.tree)) {
    const oursHash = hashIn(ours.tree, entryId);
    const theirsHash = hashIn(theirsTree, entryId);
    const entryChoices = choices.get(entryId);
    if (!entryChoices) {
      // Taken without a conflict, so the change relative to ours came from theirs.
      const record = theirsHash ? await fromTheirs(entryId, theirsHash) : undefined;
      provenance.push(
        record ? { ...record, entryId } : { entryId, basis: defaultBasis, sources: [], ai: 'none' },
      );
      continue;
    }
    // A resolved conflict: credited to the person who resolved it, on the chosen side's basis.
    const side = entryChoices.every((c) => c === 'theirs')
      ? 'theirs'
      : entryChoices.every((c) => c === 'ours') || oursHash
        ? 'ours'
        : 'theirs';
    const order = side === 'ours' ? ['ours', 'theirs'] : ['theirs', 'ours'];
    let record: EntryProvenance | undefined;
    for (const s of order) {
      if (record) break;
      if (s === 'ours' && oursHash) record = await fromOurs(entryId, oursHash);
      if (s === 'theirs' && theirsHash) record = await fromTheirs(entryId, theirsHash);
    }
    provenance.push({
      entryId,
      basis: record?.basis ?? defaultBasis,
      sources: record ? structuredClone(record.sources) : [],
      ai: 'none',
    });
  }

  // Every check has passed: store, commit, move.
  const isCompanyPrivate =
    input.isCompanyPrivate ??
    ((entry: Entry) =>
      sharingClassOf(registry, { id: entry.typeId, version: entry.typeVersion }) ===
      'company-private');
  const store = createObjectStore(tx, scope, { isCompanyPrivate });
  const held = new Set([
    ...Object.values(ours.tree.entries),
    ...Object.values(theirs.tree.entries),
  ]);
  for (const [entryId, hash] of Object.entries(resolved.hashes))
    if (!held.has(hash)) await store.putEntry(resolved.entries[entryId]!);
  const treeHash = await store.putTree(resolved.tree);
  const commit = await createCommit(tx, scope, {
    tree: treeHash,
    parents: [input.ours, input.theirs],
    author: input.author,
    message: input.message,
    kind: input.kind ?? 'merge',
    provenance,
    ...(input.related !== undefined ? { related: input.related } : {}),
    ...(input.createdAt !== undefined ? { createdAt: input.createdAt } : {}),
  });
  await moveRef(tx, { repositoryId, name: input.ref, expected: input.ours, next: commit.id });
  return { ...resolved, commit, merge };
}
