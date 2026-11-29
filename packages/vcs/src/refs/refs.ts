/**
 * Refs: main, drafts and contribution refs only (REF_NAME_PATTERN). Releases are not refs. Every
 * move is compare-and-swap (MoveRef): if another writer moved the ref first, the move fails with
 * CONFLICT_STALE and nothing is changed.
 */
import { and, asc, eq, sql } from 'drizzle-orm';
import {
  PlaybookError,
  REF_NAME_PATTERN,
  type MoveRef,
  type Ref,
  type RefKind,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import { isHash } from '../hashing/index.js';
import { invalid, notFound } from '../objects/issues.js';
import { openRepository, type RepositoryScope } from '../objects/repository-scope.js';
import { readCommitRows } from '../commits/commits.js';

const REF_NAME_REGEX = new RegExp(REF_NAME_PATTERN);

/** The kind of a ref, from its name. VALIDATION_FAILED for a name outside REF_NAME_PATTERN. */
export function refKindOf(name: string): RefKind {
  if (typeof name !== 'string' || !REF_NAME_REGEX.test(name))
    throw invalid(
      '/name',
      'invalid-format',
      'This is not a valid name for a draft or version line.',
    );
  if (name === 'main') return 'main';
  return name.startsWith('draft/') ? 'draft' : 'contribution';
}

/** True when the name matches REF_NAME_PATTERN. */
export function isRefName(name: unknown): name is string {
  return typeof name === 'string' && REF_NAME_REGEX.test(name);
}

type RefRow = typeof schema.refs.$inferSelect;

function toIso(value: string): string {
  return new Date(value).toISOString();
}

function toRef(row: RefRow): Ref {
  return {
    repositoryId: row.repositoryId,
    name: row.name,
    kind: row.kind,
    commitId: row.commitId,
    ...(row.ownerUserId ? { ownerUserId: row.ownerUserId } : {}),
    ...(row.title !== null ? { title: row.title } : {}),
    updatedAt: toIso(row.updatedAt),
  };
}

async function requireCommit(
  tx: Transaction,
  repositoryId: string,
  commitId: string,
  field: string,
): Promise<void> {
  if (!isHash(commitId)) throw invalid(field, 'invalid-format');
  if (!(await readCommitRows(tx, repositoryId, [commitId])).has(commitId))
    throw invalid(field, 'invalid-reference', 'This version does not exist in this repository.');
}

export interface CreateRefInput {
  name: string;
  commitId: string;
  /** For drafts: the person who started it. */
  ownerUserId?: string;
  title?: string;
}

/**
 * Creates a ref pointing at a commit of this repository. CONFLICT_STALE when a ref of that name
 * already exists (someone else created it first).
 */
export async function createRef(
  tx: Transaction,
  scope: RepositoryScope,
  input: CreateRefInput,
): Promise<Ref> {
  const kind = refKindOf(input.name);
  await requireCommit(tx, scope.repositoryId, input.commitId, '/commitId');
  const rows = await tx
    .insert(schema.refs)
    .values({
      repositoryId: scope.repositoryId,
      orgId: scope.orgId,
      name: input.name,
      kind,
      commitId: input.commitId,
      ownerUserId: input.ownerUserId ?? null,
      title: input.title ?? null,
    })
    .onConflictDoNothing()
    .returning();
  const row = rows[0];
  if (!row) throw new PlaybookError('CONFLICT_STALE');
  return toRef(row);
}

/** Reads one ref. NOT_FOUND when it does not exist. */
export async function readRef(tx: Transaction, repositoryId: string, name: string): Promise<Ref> {
  const r = schema.refs;
  const rows = await tx
    .select()
    .from(r)
    .where(and(eq(r.repositoryId, repositoryId), eq(r.name, name)))
    .limit(1);
  const row = rows[0];
  if (!row) throw notFound();
  return toRef(row);
}

/** Lists a repository's refs, optionally of one kind, ordered by name. */
export async function listRefs(
  tx: Transaction,
  repositoryId: string,
  options: { kind?: RefKind } = {},
): Promise<Ref[]> {
  const r = schema.refs;
  const rows = await tx
    .select()
    .from(r)
    .where(
      options.kind
        ? and(eq(r.repositoryId, repositoryId), eq(r.kind, options.kind))
        : eq(r.repositoryId, repositoryId),
    )
    .orderBy(asc(r.name));
  return rows.map(toRef);
}

/**
 * Moves a ref with compare-and-swap. `expected` is the commit the caller last saw; null means the
 * caller expects the ref not to exist yet, and creates it. CONFLICT_STALE when another writer
 * moved, created or deleted it first; nothing is changed.
 */
export async function moveRef(tx: Transaction, move: MoveRef): Promise<Ref> {
  refKindOf(move.name);
  if (move.expected === null) {
    const scope = await openRepository(tx, move.repositoryId);
    return createRef(tx, scope, { name: move.name, commitId: move.next });
  }
  if (!isHash(move.expected)) throw invalid('/expected', 'invalid-format');
  await requireCommit(tx, move.repositoryId, move.next, '/next');
  const r = schema.refs;
  const rows = await tx
    .update(r)
    .set({ commitId: move.next, updatedAt: sql`now()` })
    .where(
      and(
        eq(r.repositoryId, move.repositoryId),
        eq(r.name, move.name),
        eq(r.commitId, move.expected),
      ),
    )
    .returning();
  const row = rows[0];
  if (!row) throw new PlaybookError('CONFLICT_STALE');
  return toRef(row);
}

export interface DeleteRef {
  repositoryId: string;
  name: string;
  /** When given, the ref is deleted only if it still points here (compare-and-swap). */
  expected?: string;
}

/**
 * Deletes a draft or contribution ref, and a draft's unsaved changes with it. The main ref cannot
 * be deleted. NOT_FOUND when the ref does not exist; CONFLICT_STALE when it has moved from
 * `expected`.
 */
export async function deleteRef(tx: Transaction, input: DeleteRef): Promise<void> {
  const kind = refKindOf(input.name);
  if (kind === 'main') throw invalid('/name', 'invalid', 'The main version cannot be deleted.');
  const r = schema.refs;
  const conditions = [eq(r.repositoryId, input.repositoryId), eq(r.name, input.name)];
  if (input.expected !== undefined) conditions.push(eq(r.commitId, input.expected));
  const rows = await tx
    .delete(r)
    .where(and(...conditions))
    .returning({ name: r.name });
  if (rows.length === 0) {
    // Tell apart a ref that never existed from one that moved.
    if (input.expected !== undefined) {
      const still = await tx
        .select({ name: r.name })
        .from(r)
        .where(and(eq(r.repositoryId, input.repositoryId), eq(r.name, input.name)))
        .limit(1);
      if (still.length > 0) throw new PlaybookError('CONFLICT_STALE');
    }
    throw notFound();
  }
  const d = schema.draftChanges;
  await tx.delete(d).where(and(eq(d.repositoryId, input.repositoryId), eq(d.refName, input.name)));
}
