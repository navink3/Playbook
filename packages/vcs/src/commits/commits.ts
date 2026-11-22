/**
 * Commits (versions, on screen): a tree, its parents, an author, a message, a kind and the
 * provenance of every entry added or changed (C3 CommitBody, C4 every-change-has-provenance).
 * The identity of a commit is the hash of its body.
 */
import { and, eq, inArray } from 'drizzle-orm';
import {
  ACTOR_KINDS,
  AI_INVOLVEMENT,
  BASES,
  COMMIT_KINDS,
  type Actor,
  type Commit,
  type CommitBody,
  type CommitKind,
  type EntryProvenance,
  type TreeObject,
} from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import { hashCommit, isHash } from '../hashing/index.js';
import { currentProvenance, sameAttestation } from '../history/attestation.js';
import { Issues, isPlainRecord, notFound } from '../objects/issues.js';
import { checkStorableJson, readObjectRows } from '../objects/object-store.js';
import type { RepositoryScope } from '../objects/repository-scope.js';

export interface CreateCommitInput {
  /** Identity of a tree object already stored in this repository. */
  tree: string;
  /** First parent is the version it was made on. Merges have two. The first commit has none. */
  parents: string[];
  author: Actor;
  message: string;
  kind: CommitKind;
  /**
   * One record per entry added or changed relative to the first parent. Removals need none. An
   * entry kept unchanged may also have one when its basis, sources or AI involvement differ from
   * the record behind its content: a re-attested record (change request 012).
   */
  provenance: EntryProvenance[];
  related?: CommitBody['related'];
  /** ISO 8601 time. Defaults to now. */
  createdAt?: string;
}

/** Entry ids added or changed in `tree` relative to `parentTree` (all of them for a first commit). */
export function changedEntryIds(tree: TreeObject, parentTree: TreeObject | null): string[] {
  const before = parentTree?.entries ?? {};
  return Object.keys(tree.entries).filter((id) => before[id] !== tree.entries[id]);
}

function checkActor(actor: unknown, issues: Issues): void {
  if (!isPlainRecord(actor)) {
    issues.add('/author', 'required');
    return;
  }
  if (!ACTOR_KINDS.includes(actor.kind as Actor['kind']))
    issues.add('/author/kind', 'not-an-option');
  if (typeof actor.id !== 'string' || actor.id.length === 0) issues.add('/author/id', 'required');
  if (typeof actor.orgId !== 'string' || actor.orgId.length === 0)
    issues.add('/author/orgId', 'required');
  if (actor.kind === 'agent' && (typeof actor.onBehalfOf !== 'string' || !actor.onBehalfOf))
    issues.add('/author/onBehalfOf', 'required', 'An agent must act on behalf of a person.');
  else if (actor.onBehalfOf !== undefined && typeof actor.onBehalfOf !== 'string')
    issues.add('/author/onBehalfOf', 'wrong-type');
}

function checkProvenanceRecord(record: unknown, path: string, issues: Issues): void {
  if (!isPlainRecord(record)) {
    issues.add(path, 'wrong-type');
    return;
  }
  if (typeof record.entryId !== 'string' || record.entryId.length === 0)
    issues.add(`${path}/entryId`, 'required');
  if (!BASES.includes(record.basis as EntryProvenance['basis']))
    issues.add(`${path}/basis`, 'not-an-option');
  if (!Array.isArray(record.sources)) issues.add(`${path}/sources`, 'wrong-type');
  if (!AI_INVOLVEMENT.includes(record.ai as EntryProvenance['ai']))
    issues.add(`${path}/ai`, 'not-an-option');
}

function buildBody(input: CreateCommitInput): CommitBody {
  const a = input.author;
  const author: Actor = {
    kind: a.kind,
    id: a.id,
    orgId: a.orgId,
    ...(a.onBehalfOf !== undefined ? { onBehalfOf: a.onBehalfOf } : {}),
  };
  return {
    tree: input.tree,
    parents: [...input.parents],
    author,
    message: input.message,
    createdAt: input.createdAt ?? new Date().toISOString(),
    kind: input.kind,
    provenance: input.provenance.map((p) => ({ ...p })),
    ...(input.related !== undefined ? { related: { ...input.related } } : {}),
  };
}

interface CommitRow {
  id: string;
  body: CommitBody;
  published: boolean;
}

/** Reads commit rows of one repository by id. Missing commits are simply absent. */
export async function readCommitRows(
  tx: Transaction,
  repositoryId: string,
  ids: readonly string[],
): Promise<Map<string, CommitRow>> {
  const unique = [...new Set(ids)];
  const out = new Map<string, CommitRow>();
  if (unique.length === 0) return out;
  const c = schema.commits;
  const rows = await tx
    .select({ id: c.id, body: c.body, published: c.published })
    .from(c)
    .where(and(eq(c.repositoryId, repositoryId), inArray(c.id, unique)));
  for (const row of rows) out.set(row.id, row);
  return out;
}

export function toCommit(id: string, body: CommitBody): Commit {
  return { id, ...body };
}

/** Writes a commit row exactly as given. Writing the same commit again is a no-op. */
export async function insertCommitRow(
  tx: Transaction,
  scope: RepositoryScope,
  id: string,
  body: CommitBody,
): Promise<void> {
  await tx
    .insert(schema.commits)
    .values({
      repositoryId: scope.repositoryId,
      orgId: scope.orgId,
      id,
      treeHash: body.tree,
      parents: body.parents,
      authorKind: body.author.kind,
      authorId: body.author.id,
      onBehalfOf: body.author.onBehalfOf ?? null,
      message: body.message,
      kind: body.kind,
      body,
      committedAt: body.createdAt,
    })
    .onConflictDoNothing();
}

/**
 * Creates a commit from a stored tree. Refuses, listing every issue, a missing tree or parent,
 * an author without an id or organisation (or an agent without the person it acts for), and
 * provenance that is not exactly one record per entry added or changed, plus any re-attested
 * records for entries kept unchanged (a record the same as the one behind the content is refused).
 */
export async function createCommit(
  tx: Transaction,
  scope: RepositoryScope,
  input: CreateCommitInput,
): Promise<Commit> {
  const issues = new Issues();
  if (!isHash(input.tree)) issues.add('/tree', 'invalid-format');
  if (!Array.isArray(input.parents)) issues.add('/parents', 'wrong-type');
  else {
    input.parents.forEach((p, i) => {
      if (!isHash(p)) issues.add(`/parents/${i}`, 'invalid-format');
    });
    if (new Set(input.parents).size !== input.parents.length)
      issues.add('/parents', 'not-unique', 'A version cannot have the same parent twice.');
  }
  checkActor(input.author, issues);
  if (typeof input.message !== 'string') issues.add('/message', 'wrong-type');
  if (!COMMIT_KINDS.includes(input.kind)) issues.add('/kind', 'not-an-option');
  if (input.createdAt !== undefined && Number.isNaN(Date.parse(input.createdAt)))
    issues.add('/createdAt', 'invalid-format');
  if (!Array.isArray(input.provenance)) issues.add('/provenance', 'wrong-type');
  else input.provenance.forEach((p, i) => checkProvenanceRecord(p, `/provenance/${i}`, issues));
  issues.throwIfAny();

  const body = buildBody(input);
  checkStorableJson(body, '', issues);
  issues.throwIfAny();

  // The tree and every parent must be held by this repository.
  const trees = await readObjectRows(tx, scope.repositoryId, [body.tree]);
  const treeRow = trees.get(body.tree);
  if (!treeRow || treeRow.kind !== 'tree')
    issues.add('/tree', 'invalid-reference', 'This version content has not been stored.');
  const parents = await readCommitRows(tx, scope.repositoryId, body.parents);
  body.parents.forEach((p, i) => {
    if (!parents.has(p)) issues.add(`/parents/${i}`, 'invalid-reference');
  });
  issues.throwIfAny();

  // Every entry added or changed relative to the first parent has exactly one provenance record.
  const tree = treeRow!.body as TreeObject;
  const firstParent = body.parents[0] ? parents.get(body.parents[0]) : undefined;
  let parentTree: TreeObject | null = null;
  if (firstParent) {
    const parentTreeRow = (await readObjectRows(tx, scope.repositoryId, [firstParent.body.tree]))
      .values()
      .next().value;
    parentTree = parentTreeRow ? (parentTreeRow.body as TreeObject) : null;
  }
  const changed = new Set(changedEntryIds(tree, parentTree));
  // A record for an entry this version keeps unchanged is re-attested (change request 012) when
  // it differs from the record behind that content: the version then changes only provenance.
  const kept = new Map<string, string>();
  for (const p of body.provenance)
    if (!changed.has(p.entryId) && Object.hasOwn(tree.entries, p.entryId))
      kept.set(p.entryId, tree.entries[p.entryId]!);
  const behind =
    kept.size > 0 && firstParent
      ? await currentProvenance(tx, scope.repositoryId, firstParent.id, kept)
      : new Map<string, EntryProvenance>();
  const seen = new Set<string>();
  body.provenance.forEach((p, i) => {
    if (seen.has(p.entryId))
      issues.add(`/provenance/${i}/entryId`, 'not-unique', 'This entry has provenance twice.');
    else if (!changed.has(p.entryId)) {
      const before = behind.get(p.entryId);
      if (!kept.has(p.entryId) || (before !== undefined && sameAttestation(before, p)))
        issues.add(
          `/provenance/${i}/entryId`,
          'invalid-reference',
          'This entry is not added or changed in this version, and its provenance is the same.',
        );
    }
    seen.add(p.entryId);
  });
  for (const entryId of changed)
    if (!seen.has(entryId))
      issues.add(
        `/provenance`,
        'required',
        `Entry ${entryId} is added or changed without provenance.`,
      );
  issues.throwIfAny();

  const id = hashCommit(body);
  await insertCommitRow(tx, scope, id, body);
  return toCommit(id, body);
}

/** Reads one commit of a repository. NOT_FOUND when the repository does not hold it. */
export async function readCommit(
  tx: Transaction,
  repositoryId: string,
  commitId: string,
): Promise<Commit> {
  const row = (await readCommitRows(tx, repositoryId, [commitId])).get(commitId);
  if (!row) throw notFound();
  return toCommit(row.id, row.body);
}
