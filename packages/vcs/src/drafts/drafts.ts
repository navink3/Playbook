/**
 * Draft working changes (C3 DraftChange): unsaved entries held against a draft ref. saveDraft
 * turns them into a commit on the draft. If someone else saved the draft first, the save fails
 * with CONFLICT_STALE and the unsaved changes are kept.
 */
import { and, asc, eq, or, sql } from 'drizzle-orm';
import type {
  Actor,
  Commit,
  DraftChange,
  Entry,
  EntryProvenance,
  TreeObject,
} from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import { hashEntry } from '../hashing/index.js';
import { createCommit, readCommit } from '../commits/commits.js';
import { currentProvenance, sameAttestation } from '../history/attestation.js';
import { Issues, invalid, isPlainRecord, pointerSegment } from '../objects/issues.js';
import {
  checkEntryObject,
  checkStorableJson,
  createObjectStore,
  readTreeObject,
  type ObjectStoreOptions,
} from '../objects/object-store.js';
import type { RepositoryScope } from '../objects/repository-scope.js';
import { moveRef, readRef, refKindOf } from '../refs/refs.js';

export interface PutDraftChangeInput {
  /** A draft ref: draft/<uuid>. */
  refName: string;
  entryId: string;
  /** The entry as it should be saved, or null to remove it. */
  entry: Entry | null;
  /** Required by saveDraft for every entry the draft adds or changes. Removals need none. */
  provenance?: EntryProvenance;
  /** The person making the change (for an agent, the person it acts for). */
  updatedBy: string;
}

type DraftRow = typeof schema.draftChanges.$inferSelect;

function toDraftChange(row: DraftRow): DraftChange {
  return {
    entryId: row.entryId,
    entry: row.entry ?? null,
    ...(row.provenance ? { provenance: row.provenance } : {}),
    updatedBy: row.updatedBy,
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

async function requireDraftRef(tx: Transaction, repositoryId: string, refName: string) {
  if (refKindOf(refName) !== 'draft')
    throw invalid('/refName', 'invalid', 'Unsaved changes can only be kept in a draft.');
  return readRef(tx, repositoryId, refName);
}

/**
 * Puts one unsaved change into a draft, replacing any earlier unsaved change to the same entry.
 * NOT_FOUND when the draft does not exist.
 */
export async function putDraftChange(
  tx: Transaction,
  scope: RepositoryScope,
  input: PutDraftChangeInput,
): Promise<DraftChange> {
  await requireDraftRef(tx, scope.repositoryId, input.refName);
  const issues = new Issues();
  if (typeof input.entryId !== 'string' || input.entryId.length === 0)
    issues.add('/entryId', 'required');
  if (typeof input.updatedBy !== 'string' || input.updatedBy.length === 0)
    issues.add('/updatedBy', 'required');
  if (input.entry !== null) {
    checkEntryObject(input.entry, '/entry', issues);
    if (isPlainRecord(input.entry) && input.entry.id !== input.entryId)
      issues.add('/entry/id', 'invalid', 'The entry does not match the change.');
  }
  if (input.provenance !== undefined) {
    if (input.entry === null)
      issues.add('/provenance', 'invalid', 'A removed entry needs no provenance.');
    else if (!isPlainRecord(input.provenance) || input.provenance.entryId !== input.entryId)
      issues.add('/provenance/entryId', 'invalid', 'The provenance is for a different entry.');
    checkStorableJson(input.provenance, '/provenance', issues);
  }
  issues.throwIfAny();

  const entry: Entry | null = input.entry
    ? {
        id: input.entry.id,
        typeId: input.entry.typeId,
        typeVersion: input.entry.typeVersion,
        data: input.entry.data,
      }
    : null;
  const d = schema.draftChanges;
  const rows = await tx
    .insert(d)
    .values({
      repositoryId: scope.repositoryId,
      orgId: scope.orgId,
      refName: input.refName,
      entryId: input.entryId,
      entry,
      provenance: input.provenance ?? null,
      updatedBy: input.updatedBy,
    })
    .onConflictDoUpdate({
      target: [d.repositoryId, d.refName, d.entryId],
      set: {
        entry,
        provenance: input.provenance ?? null,
        updatedBy: input.updatedBy,
        updatedAt: sql`now()`,
      },
    })
    .returning();
  return toDraftChange(rows[0]!);
}

/** Discards the unsaved change to one entry. Returns false when there was none. */
export async function removeDraftChange(
  tx: Transaction,
  repositoryId: string,
  refName: string,
  entryId: string,
): Promise<boolean> {
  await requireDraftRef(tx, repositoryId, refName);
  const d = schema.draftChanges;
  const rows = await tx
    .delete(d)
    .where(and(eq(d.repositoryId, repositoryId), eq(d.refName, refName), eq(d.entryId, entryId)))
    .returning({ entryId: d.entryId });
  return rows.length > 0;
}

async function readDraftRows(
  tx: Transaction,
  repositoryId: string,
  refName: string,
): Promise<DraftRow[]> {
  const d = schema.draftChanges;
  return tx
    .select()
    .from(d)
    .where(and(eq(d.repositoryId, repositoryId), eq(d.refName, refName)))
    .orderBy(asc(d.entryId));
}

/** Lists a draft's unsaved changes, ordered by entry id. NOT_FOUND when the draft does not exist. */
export async function listDraftChanges(
  tx: Transaction,
  repositoryId: string,
  refName: string,
): Promise<DraftChange[]> {
  await requireDraftRef(tx, repositoryId, refName);
  return (await readDraftRows(tx, repositoryId, refName)).map(toDraftChange);
}

export interface SaveDraftInput extends ObjectStoreOptions {
  refName: string;
  author: Actor;
  message: string;
  /** ISO 8601 time. Defaults to now. */
  createdAt?: string;
}

/**
 * Saves a version of a draft: applies its unsaved changes to the draft head, writes the entries,
 * tree and commit, moves the draft ref (compare-and-swap) and clears the changes it saved. A
 * change that leaves an entry as it is but whose provenance differs from the record behind it is
 * saved as a re-attested record (change request 012); one with the same provenance is skipped.
 * VALIDATION_FAILED when there is nothing to save or an added or changed entry has no provenance;
 * CONFLICT_STALE when the draft moved meanwhile, in which case nothing is saved or cleared.
 */
export async function saveDraft(
  tx: Transaction,
  scope: RepositoryScope,
  input: SaveDraftInput,
): Promise<Commit> {
  const ref = await requireDraftRef(tx, scope.repositoryId, input.refName);
  const rows = await readDraftRows(tx, scope.repositoryId, input.refName);
  if (rows.length === 0) throw invalid('/changes', 'required', 'There are no changes to save.');

  const head = await readCommit(tx, scope.repositoryId, ref.commitId);
  const headTree = await readTreeObject(tx, scope.repositoryId, head.tree);
  const entries: Record<string, string> = { ...headTree.entries };
  const provenance: EntryProvenance[] = [];
  const toStore: Entry[] = [];
  const issues = new Issues();

  const kept = new Map<string, string>();
  const keptRecords: EntryProvenance[] = [];
  for (const row of rows) {
    if (row.entry === null || row.entry === undefined) {
      delete entries[row.entryId];
      continue;
    }
    const hash = hashEntry(row.entry);
    if (entries[row.entryId] === hash) {
      // The content is unchanged; a record that says something new is kept (re-attested).
      if (row.provenance) {
        kept.set(row.entryId, hash);
        keptRecords.push(row.provenance);
      }
      continue;
    }
    entries[row.entryId] = hash;
    toStore.push(row.entry);
    if (row.provenance) provenance.push(row.provenance);
    else
      issues.add(
        `/changes/${pointerSegment(row.entryId)}/provenance`,
        'required',
        'Say where this change comes from before saving.',
      );
  }
  issues.throwIfAny();
  if (kept.size > 0) {
    const behind = await currentProvenance(tx, scope.repositoryId, head.id, kept);
    for (const record of keptRecords) {
      const before = behind.get(record.entryId);
      if (before === undefined || !sameAttestation(before, record)) provenance.push(record);
    }
  }

  const tree: TreeObject = { entries };
  const unchanged =
    Object.keys(entries).length === Object.keys(headTree.entries).length &&
    Object.entries(entries).every(([id, hash]) => headTree.entries[id] === hash);
  if (unchanged && provenance.length === 0)
    throw invalid('/changes', 'required', 'There are no changes to save.');

  const store = createObjectStore(tx, scope, input);
  for (const entry of toStore) await store.putEntry(entry);
  const treeHash = await store.putTree(tree);
  const commit = await createCommit(tx, scope, {
    tree: treeHash,
    parents: [head.id],
    author: input.author,
    message: input.message,
    kind: 'edit',
    provenance: provenance.sort((a, b) => (a.entryId < b.entryId ? -1 : 1)),
    ...(input.createdAt !== undefined ? { createdAt: input.createdAt } : {}),
  });
  await moveRef(tx, {
    repositoryId: scope.repositoryId,
    name: input.refName,
    expected: head.id,
    next: commit.id,
  });

  // Clear only the changes that were saved: one put again meanwhile has a newer time and stays.
  const d = schema.draftChanges;
  await tx
    .delete(d)
    .where(
      and(
        eq(d.repositoryId, scope.repositoryId),
        eq(d.refName, input.refName),
        or(...rows.map((row) => and(eq(d.entryId, row.entryId), eq(d.updatedAt, row.updatedAt)))),
      ),
    );
  return commit;
}
