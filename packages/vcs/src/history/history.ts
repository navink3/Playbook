/**
 * Reading history: the tree and entries at any commit, the history of a ref (first-parent or
 * full) and the history of one entry. History stops quietly at a parent the repository does not
 * hold, because a fork starts at a release whose earlier versions it never receives.
 */
import { sql } from 'drizzle-orm';
import type { Commit, CommitBody, EntryObject, TreeObject } from '@playbook/contracts';
import type { Transaction } from '@playbook/db';
import { readCommit, readCommitRows, toCommit } from '../commits/commits.js';
import { notFound } from '../objects/issues.js';
import { readEntryObjects, readObjectRows, readTreeObject } from '../objects/object-store.js';
import { readRef } from '../refs/refs.js';

/** Where a history starts: a ref by name, or a commit. */
export type HistoryStart = { ref: string } | { commitId: string };

export type HistoryMode = 'first-parent' | 'full';

export interface HistoryOptions {
  /** first-parent follows only the version each was made on; full includes merged drafts. */
  mode?: HistoryMode;
  /** At most this many commits, newest first. */
  limit?: number;
}

export interface History {
  /** Newest first. In full mode, every commit comes before its parents. */
  commits: Commit[];
  /**
   * Parents named by these commits that the repository does not hold: where the history stops.
   * For a fork, the parents of the release it was taken from.
   */
  missingParents: string[];
}

export interface Version {
  commit: Commit;
  tree: TreeObject;
  /** Every entry in the version, by entry id. */
  entries: Record<string, EntryObject>;
}

async function resolveStart(
  tx: Transaction,
  repositoryId: string,
  start: HistoryStart,
): Promise<string> {
  if ('ref' in start) return (await readRef(tx, repositoryId, start.ref)).commitId;
  return start.commitId;
}

/** Reads the tree of a commit. NOT_FOUND when the repository does not hold the commit. */
export async function readTreeAt(
  tx: Transaction,
  repositoryId: string,
  commitId: string,
): Promise<TreeObject> {
  const commit = await readCommit(tx, repositoryId, commitId);
  return readTreeObject(tx, repositoryId, commit.tree);
}

/** Reads a whole version exactly as it was saved: commit, tree and every entry. */
export async function readVersion(
  tx: Transaction,
  repositoryId: string,
  commitId: string,
): Promise<Version> {
  const commit = await readCommit(tx, repositoryId, commitId);
  const tree = await readTreeObject(tx, repositoryId, commit.tree);
  const objects = await readEntryObjects(tx, repositoryId, Object.values(tree.entries));
  const entries: Record<string, EntryObject> = {};
  for (const entryId of Object.keys(tree.entries).sort())
    entries[entryId] = objects.get(tree.entries[entryId]!)!;
  return { commit, tree, entries };
}

/** Reads one entry at a commit. NOT_FOUND when the entry is not in that version. */
export async function readEntryAt(
  tx: Transaction,
  repositoryId: string,
  commitId: string,
  entryId: string,
): Promise<EntryObject> {
  const tree = await readTreeAt(tx, repositoryId, commitId);
  const hash = Object.hasOwn(tree.entries, entryId) ? tree.entries[entryId] : undefined;
  if (!hash) throw notFound();
  return (await readEntryObjects(tx, repositoryId, [hash])).get(hash)!;
}

interface Node {
  id: string;
  body: CommitBody;
}

function newerFirst(a: Node, b: Node): number {
  const ta = Date.parse(a.body.createdAt);
  const tb = Date.parse(b.body.createdAt);
  if (ta !== tb) return tb - ta;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Orders commits so that each comes before its parents, newest first among those ready. */
function topologicalOrder(nodes: Map<string, Node>, startId: string): Node[] {
  const children = new Map<string, number>();
  for (const node of nodes.values())
    for (const p of new Set(node.body.parents))
      if (nodes.has(p)) children.set(p, (children.get(p) ?? 0) + 1);
  const ready: Node[] = [];
  const start = nodes.get(startId);
  if (start) ready.push(start);
  for (const node of nodes.values())
    if (node.id !== startId && !children.has(node.id)) ready.push(node);
  const out: Node[] = [];
  while (ready.length > 0) {
    ready.sort((a, b) => newerFirst(b, a));
    const node = ready.pop()!;
    out.push(node);
    for (const p of new Set(node.body.parents)) {
      const left = children.get(p);
      if (left === undefined) continue;
      if (left === 1) {
        children.delete(p);
        ready.push(nodes.get(p)!);
      } else children.set(p, left - 1);
    }
  }
  return out;
}

async function firstParentWalk(
  tx: Transaction,
  repositoryId: string,
  startId: string,
  limit: number | undefined,
): Promise<History> {
  const depthLimit = limit ?? 2_147_483_647;
  const result = await tx.execute<{ id: string; body: CommitBody }>(sql`
    with recursive walk(id, parents, body, depth) as (
      select c.id, c.parents, c.body, 0
        from commits c
       where c.repository_id = ${repositoryId} and c.id = ${startId}
      union all
      select c.id, c.parents, c.body, w.depth + 1
        from walk w
        join commits c on c.repository_id = ${repositoryId} and c.id = w.parents[1]
       where w.depth + 1 < ${depthLimit}
    )
    select id, body from walk order by depth`);
  const commits = result.rows.map((r) => toCommit(r.id, r.body));
  const missingParents: string[] = [];
  const last = commits.at(-1);
  const next = last?.parents[0];
  if (next && (limit === undefined || commits.length < limit)) missingParents.push(next);
  else if (next && !(await readCommitRows(tx, repositoryId, [next])).has(next))
    missingParents.push(next);
  return { commits, missingParents };
}

async function fullGraph(
  tx: Transaction,
  repositoryId: string,
  startId: string,
): Promise<Map<string, Node>> {
  const result = await tx.execute<{ id: string; body: CommitBody }>(sql`
    with recursive walk(id, parents) as (
      select c.id, c.parents
        from commits c
       where c.repository_id = ${repositoryId} and c.id = ${startId}
      union
      select c.id, c.parents
        from walk w
        join commits c on c.repository_id = ${repositoryId} and c.id = any(w.parents)
    )
    select c.id, c.body
      from walk w
      join commits c on c.repository_id = ${repositoryId} and c.id = w.id`);
  return new Map(result.rows.map((r) => [r.id, { id: r.id, body: r.body }]));
}

/**
 * The history of a ref or commit, newest first. Stops at any parent the repository does not
 * hold, and reports it in missingParents. NOT_FOUND when the ref or commit does not exist.
 */
export async function listHistory(
  tx: Transaction,
  repositoryId: string,
  start: HistoryStart,
  options: HistoryOptions = {},
): Promise<History> {
  const startId = await resolveStart(tx, repositoryId, start);
  const limit = options.limit;
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1))
    throw new RangeError('limit must be a whole number of at least 1');
  if ((options.mode ?? 'first-parent') === 'first-parent') {
    const history = await firstParentWalk(tx, repositoryId, startId, limit);
    if (history.commits.length === 0) throw notFound();
    return history;
  }
  const nodes = await fullGraph(tx, repositoryId, startId);
  if (nodes.size === 0) throw notFound();
  const ordered = topologicalOrder(nodes, startId);
  const missing = new Set<string>();
  for (const node of ordered) for (const p of node.body.parents) if (!nodes.has(p)) missing.add(p);
  const commits = (limit === undefined ? ordered : ordered.slice(0, limit)).map((n) =>
    toCommit(n.id, n.body),
  );
  return { commits, missingParents: [...missing] };
}

export interface EntryVersion {
  commit: Commit;
  change: 'added' | 'changed' | 'removed';
  /** Identity of the entry object in this commit; null when removed. */
  entryHash: string | null;
}

/**
 * The commits that added, changed or removed one entry, newest first, over the full history.
 * A merge counts only when the entry differs from every parent (it was changed in the merge
 * itself). A commit whose parents are not held (a fork's first version) counts as adding it.
 */
export async function entryHistory(
  tx: Transaction,
  repositoryId: string,
  start: HistoryStart,
  entryId: string,
  options: { limit?: number } = {},
): Promise<EntryVersion[]> {
  const startId = await resolveStart(tx, repositoryId, start);
  const nodes = await fullGraph(tx, repositoryId, startId);
  if (nodes.size === 0) throw notFound();
  const ordered = topologicalOrder(nodes, startId);
  const trees = await readObjectRows(
    tx,
    repositoryId,
    ordered.map((n) => n.body.tree),
  );
  const entryIn = (node: Node): string | null => {
    const tree = trees.get(node.body.tree)?.body as TreeObject | undefined;
    if (!tree) throw notFound();
    return Object.hasOwn(tree.entries, entryId) ? (tree.entries[entryId] ?? null) : null;
  };

  const out: EntryVersion[] = [];
  for (const node of ordered) {
    const current = entryIn(node);
    const parents = node.body.parents.filter((p) => nodes.has(p)).map((p) => nodes.get(p)!);
    const before = parents.map(entryIn);
    let change: EntryVersion['change'] | null;
    if (before.length === 0) change = current ? 'added' : null;
    else if (before.some((b) => b === current)) change = null;
    else if (current === null) change = 'removed';
    else change = before.some((b) => b !== null) ? 'changed' : 'added';
    if (change) out.push({ commit: toCommit(node.id, node.body), change, entryHash: current });
    if (options.limit !== undefined && out.length >= options.limit) break;
  }
  return out;
}
