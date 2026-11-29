/**
 * Reading a repository: entries at any version, one entry with its author and provenance, history,
 * the history of one entry, compare, and contributors. Outside the owning organisation every read
 * is of releases only (VISIBILITY_RULES): history is the list of releases and authorship comes from
 * the release snapshot.
 */
import {
  PlaybookError,
  compareReleaseVersions,
  type Authorship,
  type Comparison,
  type Entry,
  type EntryProvenance,
  type TreeObject,
} from '@playbook/contracts';
import { compareVersions, entryHistory, listHistory, readCommit, readVersion } from '@playbook/vcs';
import { resolveSources } from '../provenance/index.js';
import { defineService } from '../service/index.js';
import {
  authorshipOf,
  contributorsFromReleases,
  contributorsOf,
  entryProvenanceOf,
  loadHistoryIndex,
} from './authorship.js';
import { entryView } from './entries.js';
import { isOutsider, loadRepository, readReleaseRows, type RepositoryResource } from './load.js';
import {
  toReleaseSummary,
  toVersionSummary,
  type Contributor,
  type EntryDetails,
  type EntryView,
  type ListedEntry,
  type ReleaseRow,
  type ReleaseSummary,
  type VersionSummary,
} from './model.js';
import { registryFor } from './registry.js';
import { resolveVersion } from './versions.js';

const UUID = { type: 'string', format: 'uuid' } as const;
const AT = { type: 'string', minLength: 1, maxLength: 80 } as const;

function releaseVersionsByCommit(releases: readonly ReleaseRow[]): Map<string, string> {
  const out = new Map<string, string>();
  // Oldest first, so a version released twice shows its latest number.
  for (const r of [...releases].reverse()) out.set(r.commitId, r.version);
  return out;
}

function sortEntries<E extends EntryView>(entries: E[]): E[] {
  return entries.sort(
    (a, b) =>
      a.typeId.localeCompare(b.typeId) ||
      a.title.localeCompare(b.title) ||
      a.id.localeCompare(b.id),
  );
}

// ------------------------------------------------------------ entries

export interface ListEntriesInput {
  repositoryId: string;
  /** "main" (default), a version id, a release number such as 1.2, or draft:<draftId>. */
  at?: string;
  typeId?: string;
  /**
   * Give each entry its provenance authorship, worked out from one history read (outside the
   * organisation: from the release snapshot).
   */
  withAuthorship?: boolean;
  /**
   * Give each entry its provenance provenance and its sources resolved for the reader, as getEntry
   * does, from the same one history read.
   */
  withProvenance?: boolean;
}

export interface EntriesAtVersion {
  versionId: string;
  release: ReleaseSummary | null;
  /**
   * With withAuthorship, every entry carries authorship (null when nothing records it); with
   * withProvenance, its provenance (null when nothing records it) and resolved sources.
   */
  entries: ListedEntry[];
}

/**
 * Every entry of a repository at a version, by type and title, optionally with authorship and
 * Provenance.
 */
export const listEntries = defineService<ListEntriesInput, RepositoryResource, EntriesAtVersion>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      at: AT,
      typeId: { type: 'string', minLength: 1 },
      withAuthorship: { type: 'boolean' },
      withProvenance: { type: 'boolean' },
    },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    const resolved = await resolveVersion(tx, actor, resource.row, input.at);
    const version = await readVersion(tx, resource.id, resolved.commitId);
    const registry = await registryFor(tx);
    let entries: ListedEntry[] = Object.values(version.entries)
      .filter((e) => !input.typeId || e.typeId === input.typeId)
      .map((e) => entryView(registry, e as Entry));
    if (input.withAuthorship || input.withProvenance) {
      const outsider = isOutsider(actor, resource.row);
      // One history read serves both, inside the organisation; outside, the release snapshot.
      const index = outsider ? null : await loadHistoryIndex(tx, resource.id, resolved.commitId);
      if (input.withAuthorship) {
        const authorship: Record<string, Authorship> = index
          ? authorshipOf(index)
          : (resolved.release?.authorship ?? {});
        entries = entries.map((e) => ({ ...e, authorship: authorship[e.id] ?? null }));
      }
      if (input.withProvenance) {
        const provenance: Record<string, EntryProvenance> = index
          ? entryProvenanceOf(index, resource.row.kind)
          : (resolved.release?.entryProvenance ?? {});
        const out: ListedEntry[] = [];
        for (const e of entries) {
          const record = provenance[e.id] ?? null;
          const sources = await resolveSources(tx, actor, record?.sources ?? [], {
            ownerOrgId: resource.row.orgId,
            entry: { repositoryId: resource.id, entryId: e.id },
          });
          out.push({ ...e, provenance: record, sources });
        }
        entries = out;
      }
    }
    return {
      versionId: resolved.commitId,
      release: resolved.release ? toReleaseSummary(resolved.release) : null,
      entries: sortEntries(entries),
    };
  },
});

export interface GetEntryInput {
  repositoryId: string;
  entryId: string;
  at?: string;
}

/**
 * One entry at a version, with who created and changed it, the provenance behind it, and its
 * sources resolved for the reader (resolveSources: company sources the reader may not open are
 * INACCESSIBLE_SOURCE_LABEL).
 */
export const getEntry = defineService<GetEntryInput, RepositoryResource, EntryDetails>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId', 'entryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID, entryId: { type: 'string', minLength: 1 }, at: AT },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    const resolved = await resolveVersion(tx, actor, resource.row, input.at);
    const version = await readVersion(tx, resource.id, resolved.commitId);
    const entry = version.entries[input.entryId];
    if (!entry) throw new PlaybookError('NOT_FOUND');
    const registry = await registryFor(tx);
    let authorship: Authorship | null;
    let provenance: EntryProvenance | null;
    if (isOutsider(actor, resource.row)) {
      authorship = resolved.release?.authorship[input.entryId] ?? null;
      provenance = resolved.release?.entryProvenance[input.entryId] ?? null;
    } else {
      const index = await loadHistoryIndex(tx, resource.id, resolved.commitId);
      authorship = authorshipOf(index)[input.entryId] ?? null;
      provenance = entryProvenanceOf(index, resource.row.kind)[input.entryId] ?? null;
    }
    const sources = await resolveSources(tx, actor, provenance?.sources ?? [], {
      ownerOrgId: resource.row.orgId,
      entry: { repositoryId: resource.id, entryId: input.entryId },
    });
    return {
      ...entryView(registry, entry as Entry),
      versionId: resolved.commitId,
      authorship,
      provenance,
      sources,
    };
  },
});

// ------------------------------------------------------------ history

export interface ListVersionsInput {
  repositoryId: string;
  /** main (default) or draft:<draftId>. */
  ref?: string;
  /** first-parent (default) follows the main line; full includes the versions of merged drafts. */
  mode?: 'first-parent' | 'full';
  limit?: number;
}

/** The versions of a repository, newest first. Outside the organisation: its releases. */
export const listVersions = defineService<ListVersionsInput, RepositoryResource, VersionSummary[]>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      ref: AT,
      mode: { enum: ['first-parent', 'full'] },
      limit: { type: 'integer', minimum: 1, maximum: 1000 },
    },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    const releases = await readReleaseRows(tx, resource.id);
    if (isOutsider(actor, resource.row)) {
      const shown = releases.slice(0, input.limit ?? releases.length);
      const out: VersionSummary[] = [];
      for (const release of shown)
        out.push(
          toVersionSummary(await readCommit(tx, resource.id, release.commitId), release.version),
        );
      return out;
    }
    const resolved = await resolveVersion(tx, actor, resource.row, input.ref ?? 'main', '/ref');
    const { commits } = await listHistory(
      tx,
      resource.id,
      { commitId: resolved.commitId },
      { mode: input.mode ?? 'first-parent', ...(input.limit ? { limit: input.limit } : {}) },
    );
    const released = releaseVersionsByCommit(releases);
    return commits.map((c) => toVersionSummary(c, released.get(c.id)));
  },
});

export interface VersionDetails {
  version: VersionSummary;
  entries: EntryView[];
  /** The version the summary compares against: the previous version, or for outsiders the previous release. */
  comparedWith: string | null;
  summary: string[];
}

/** One version exactly as it was saved, with what changed since the one before. */
export const getVersion = defineService<
  { repositoryId: string; versionId: string },
  RepositoryResource,
  VersionDetails
>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId', 'versionId'],
    additionalProperties: false,
    properties: { repositoryId: UUID, versionId: AT },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    const resolved = await resolveVersion(tx, actor, resource.row, input.versionId, '/versionId');
    const version = await readVersion(tx, resource.id, resolved.commitId);
    const registry = await registryFor(tx);
    const releases = await readReleaseRows(tx, resource.id);

    let comparedWith: string | null = null;
    if (isOutsider(actor, resource.row)) {
      const current = resolved.release;
      comparedWith =
        (current &&
          releases.find((r) => compareReleaseVersions(r.version, current.version) < 0)?.commitId) ??
        null;
    } else {
      const parent = version.commit.parents[0];
      if (parent) {
        try {
          comparedWith = (await readCommit(tx, resource.id, parent)).id;
        } catch (error) {
          // A fork's first version: its parents were never copied.
          if (!(error instanceof PlaybookError && error.code === 'NOT_FOUND')) throw error;
        }
      }
    }
    const summary = comparedWith
      ? (await compareVersions(tx, resource.id, comparedWith, version.commit.id, { registry }))
          .summary
      : [];
    return {
      version: toVersionSummary(
        version.commit,
        releaseVersionsByCommit(releases).get(version.commit.id),
      ),
      entries: sortEntries(
        Object.values(version.entries).map((e) => entryView(registry, e as Entry)),
      ),
      comparedWith,
      summary,
    };
  },
});

export interface EntryHistoryItem {
  version: VersionSummary;
  change: 'added' | 'changed' | 'removed';
  /** The entry's identity in that version; null when it was removed. */
  entryHash: string | null;
}

/** The versions that added, changed or removed one entry, newest first. */
export const getEntryHistory = defineService<
  { repositoryId: string; entryId: string; at?: string; limit?: number },
  RepositoryResource,
  EntryHistoryItem[]
>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId', 'entryId'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      entryId: { type: 'string', minLength: 1 },
      at: AT,
      limit: { type: 'integer', minimum: 1, maximum: 1000 },
    },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    const releases = await readReleaseRows(tx, resource.id);
    const released = releaseVersionsByCommit(releases);
    if (!isOutsider(actor, resource.row)) {
      const resolved = await resolveVersion(tx, actor, resource.row, input.at);
      const items = await entryHistory(
        tx,
        resource.id,
        { commitId: resolved.commitId },
        input.entryId,
        input.limit ? { limit: input.limit } : {},
      );
      return items.map((i) => ({
        version: toVersionSummary(i.commit, released.get(i.commit.id)),
        change: i.change,
        entryHash: i.entryHash,
      }));
    }
    // Outside the organisation: compare release with release, oldest first.
    const out: EntryHistoryItem[] = [];
    let before: string | null = null;
    for (const release of [...releases].reverse()) {
      const commit = await readCommit(tx, resource.id, release.commitId);
      const tree = (await readVersion(tx, resource.id, commit.id)).tree as TreeObject;
      const current = Object.hasOwn(tree.entries, input.entryId)
        ? (tree.entries[input.entryId] ?? null)
        : null;
      if (current !== before) {
        const change = current === null ? 'removed' : before === null ? 'added' : 'changed';
        out.push({
          version: toVersionSummary(commit, release.version),
          change,
          entryHash: current,
        });
      }
      before = current;
    }
    out.reverse();
    return input.limit ? out.slice(0, input.limit) : out;
  },
});

/** Compares two versions in plain language. Outside the organisation, between releases only. */
export const compareRepositoryVersions = defineService<
  { repositoryId: string; from: string; to: string },
  RepositoryResource,
  Comparison
>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId', 'from', 'to'],
    additionalProperties: false,
    properties: { repositoryId: UUID, from: AT, to: AT },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    const from = await resolveVersion(tx, actor, resource.row, input.from, '/from');
    const to = await resolveVersion(tx, actor, resource.row, input.to, '/to');
    if (isOutsider(actor, resource.row) && (!from.release || !to.release))
      throw new PlaybookError('NOT_FOUND');
    const registry = await registryFor(tx);
    return compareVersions(tx, resource.id, from.commitId, to.commitId, { registry });
  },
});

/**
 * Everyone who contributed (Authorship, from history). Inside the organisation: the authors of
 * every version that added or changed entries. Outside it: the people named in release snapshots.
 */
export const listContributors = defineService<
  { repositoryId: string; at?: string },
  RepositoryResource,
  Contributor[]
>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID, at: AT },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    if (isOutsider(actor, resource.row)) {
      const releases = await readReleaseRows(tx, resource.id);
      return contributorsFromReleases(releases.map((r) => r.authorship));
    }
    const resolved = await resolveVersion(tx, actor, resource.row, input.at);
    return contributorsOf(await loadHistoryIndex(tx, resource.id, resolved.commitId));
  },
});
