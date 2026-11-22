/**
 * Authorship and provenance derived from history (C4 Authorship): who created each entry, who
 * changed it since, and the provenance record behind its current content. Used for reads inside
 * the organisation and for the snapshot a release stores for readers outside it.
 */
import { and, eq, inArray } from 'drizzle-orm';
import {
  DEFAULT_BASIS,
  type Actor,
  type Authorship,
  type Commit,
  type EntryProvenance,
  type RepositoryKind,
  type TreeObject,
} from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import { listHistory } from '@hub/vcs';
import type { Contributor } from './model.js';

/** The full history behind a version, with every tree, loaded once. */
export interface HistoryIndex {
  /** Newest first; every commit comes before its parents. */
  commits: Commit[];
  trees: Map<string, TreeObject>;
}

export async function loadHistoryIndex(
  tx: Transaction,
  repositoryId: string,
  commitId: string,
): Promise<HistoryIndex> {
  const { commits } = await listHistory(tx, repositoryId, { commitId }, { mode: 'full' });
  const hashes = [...new Set(commits.map((c) => c.tree))];
  const o = schema.objects;
  const rows =
    hashes.length === 0
      ? []
      : await tx
          .select({ hash: o.hash, body: o.body })
          .from(o)
          .where(and(eq(o.repositoryId, repositoryId), inArray(o.hash, hashes)));
  const trees = new Map<string, TreeObject>();
  for (const row of rows) trees.set(row.hash, row.body as TreeObject);
  return { commits, trees };
}

function hashIn(index: HistoryIndex, commit: Commit, entryId: string): string | null {
  const tree = index.trees.get(commit.tree);
  return tree && Object.hasOwn(tree.entries, entryId) ? (tree.entries[entryId] ?? null) : null;
}

export function actorKey(actor: Actor): string {
  return [actor.kind, actor.id, actor.orgId, actor.onBehalfOf ?? ''].join('|');
}

function plainActor(actor: Actor): Actor {
  return {
    kind: actor.kind,
    id: actor.id,
    orgId: actor.orgId,
    ...(actor.onBehalfOf !== undefined ? { onBehalfOf: actor.onBehalfOf } : {}),
  };
}

/**
 * Authorship of every entry in the newest version of the index. A commit counts for an entry when
 * the entry differs from every parent the repository holds (so a merge that only took a change
 * from the other side does not count). A commit with no held parents adds what it holds.
 */
export function authorshipOf(index: HistoryIndex): Record<string, Authorship> {
  const tip = index.commits[0];
  if (!tip) return {};
  const tipTree = index.trees.get(tip.tree);
  const entryIds = Object.keys(tipTree?.entries ?? {});
  const byId = new Map(index.commits.map((c) => [c.id, c]));
  const oldestFirst = [...index.commits].reverse();
  const out: Record<string, Authorship> = {};

  for (const entryId of entryIds) {
    let state: Authorship | undefined;
    for (const commit of oldestFirst) {
      const current = hashIn(index, commit, entryId);
      const parents = commit.parents.filter((p) => byId.has(p)).map((p) => byId.get(p)!);
      const before = parents.map((p) => hashIn(index, p, entryId));
      if (before.some((b) => b === current)) continue;
      if (current === null) {
        if (parents.length > 0) state = undefined;
        continue;
      }
      const author = plainActor(commit.author);
      if (!state || before.every((b) => b === null)) {
        state = { entryId, createdBy: author, createdAt: commit.createdAt, contributors: [] };
        continue;
      }
      const key = actorKey(author);
      const existing = state.contributors.find((c) => actorKey(c.actor) === key);
      if (existing) {
        if (commit.createdAt > existing.lastChangedAt) existing.lastChangedAt = commit.createdAt;
      } else state.contributors.push({ actor: author, lastChangedAt: commit.createdAt });
    }
    if (state) out[entryId] = state;
  }
  return out;
}

/**
 * The provenance behind the current content of every entry in the newest version: the newest
 * record, among the commits whose tree holds the entry with this content, so a re-attested
 * record (an entry confirmed without being edited, change request 012) replaces the earlier one.
 * When no held commit has one (a fork's first version), the repository kind's default basis with
 * no sources.
 */
export function entryProvenanceOf(
  index: HistoryIndex,
  kind: RepositoryKind,
): Record<string, EntryProvenance> {
  const tip = index.commits[0];
  if (!tip) return {};
  const current = index.trees.get(tip.tree)?.entries ?? {};
  const newest = new Map<string, { record: EntryProvenance; at: number }>();
  // Commits come newest first (each before its parents); a later time wins over that order.
  for (const commit of index.commits) {
    if (commit.provenance.length === 0) continue;
    const tree = index.trees.get(commit.tree);
    if (!tree) continue;
    const at = Date.parse(commit.createdAt);
    for (const record of commit.provenance) {
      const id = record.entryId;
      if (!Object.hasOwn(current, id) || tree.entries[id] !== current[id]) continue;
      const found = newest.get(id);
      if (!found || at > found.at) newest.set(id, { record, at });
    }
  }
  const out: Record<string, EntryProvenance> = {};
  for (const entryId of Object.keys(current))
    out[entryId] = newest.get(entryId)?.record ?? {
      entryId,
      basis: DEFAULT_BASIS[kind],
      sources: [],
      ai: 'none',
    };
  return out;
}

/** Everyone who saved a version that added or changed entries, most versions first. */
export function contributorsOf(index: HistoryIndex): Contributor[] {
  const byActor = new Map<string, Contributor>();
  for (const commit of index.commits) {
    if (commit.provenance.length === 0) continue;
    const key = actorKey(commit.author);
    const existing = byActor.get(key);
    if (existing) {
      existing.versions += 1;
      if (commit.createdAt > existing.lastContributedAt)
        existing.lastContributedAt = commit.createdAt;
    } else
      byActor.set(key, {
        actor: plainActor(commit.author),
        versions: 1,
        lastContributedAt: commit.createdAt,
      });
  }
  return sortContributors([...byActor.values()]);
}

/** Contributors as readers outside the organisation see them: from release snapshots. */
export function contributorsFromReleases(
  snapshots: readonly Record<string, Authorship>[],
): Contributor[] {
  const byActor = new Map<string, Contributor>();
  for (const authorship of snapshots) {
    const seen = new Map<string, { actor: Actor; at: string }>();
    for (const a of Object.values(authorship)) {
      const entries = [
        { actor: a.createdBy, at: a.createdAt },
        ...a.contributors.map((c) => ({ actor: c.actor, at: c.lastChangedAt })),
      ];
      for (const { actor, at } of entries) {
        const key = actorKey(actor);
        const prior = seen.get(key);
        if (!prior || at > prior.at) seen.set(key, { actor, at });
      }
    }
    for (const [key, { actor, at }] of seen) {
      const existing = byActor.get(key);
      if (existing) {
        existing.versions += 1;
        if (at > existing.lastContributedAt) existing.lastContributedAt = at;
      } else byActor.set(key, { actor: plainActor(actor), versions: 1, lastContributedAt: at });
    }
  }
  return sortContributors([...byActor.values()]);
}

function sortContributors(list: Contributor[]): Contributor[] {
  return list.sort(
    (a, b) =>
      b.versions - a.versions ||
      b.lastContributedAt.localeCompare(a.lastContributedAt) ||
      actorKey(a.actor).localeCompare(actorKey(b.actor)),
  );
}
