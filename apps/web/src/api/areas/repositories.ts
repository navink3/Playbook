/**
 * Repositories, history, drafts and releases (C9) to core/repositories (WP-08). Content changes
 * go through drafts: putDraftEntry, removeDraftEntry and saveVersion name the draft in the path,
 * and an AI agent may only write to a draft it owns (C7 agents-write-drafts, decided in core).
 */
import {
  addShare,
  compareRepositoryVersions,
  createDraft,
  createRelease,
  createRepository,
  deleteDraft,
  getDraft,
  getEntry,
  getEntryHistory,
  getRelease,
  getRepository,
  getVersion,
  listContributors,
  listDrafts,
  listEntries,
  listReleases,
  listRepositories,
  listShares,
  listVersions,
  publishDraft,
  putDraftEntry,
  removeDraftEntry,
  removeShare,
  saveVersion,
  setVisibility,
  updateRepository,
} from '@hub/core';
import { operations } from '../types';
import { paged } from '../wire';
import {
  wireDraft,
  wireEntry,
  wireListedEntry,
  wireRelease,
  wireRepository,
  wireVersion,
} from './convert';

/** Only the parameters given, so services see no undefined values. */
function given(values: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined));
}

/** The most repositories listRepositories returns in one call (C9 pages them from there). */
const REPOSITORY_LIST_LIMIT = 200;

export const repositoryOperations = operations({
  // ------------------------------------------------------------ repositories
  listRepositories: {
    handle: async ({ db, actor, query, options }) => {
      const repositories = await listRepositories(
        db,
        actor,
        given({
          orgId: query.orgId,
          kind: query.kind,
          forks: query.forks,
          limit: REPOSITORY_LIST_LIMIT,
        }),
        options,
      );
      return paged(repositories.map(wireRepository), query);
    },
  },

  createRepository: {
    handle: async ({ db, actor, body, options }) =>
      wireRepository(await createRepository(db, actor, body, options)),
  },

  getRepository: {
    handle: async ({ db, actor, path, options }) =>
      wireRepository(await getRepository(db, actor, { repositoryId: path.repositoryId }, options)),
  },

  updateRepository: {
    handle: async ({ db, actor, path, body, options }) =>
      wireRepository(
        await updateRepository(db, actor, { ...body, repositoryId: path.repositoryId }, options),
      ),
  },

  setVisibility: {
    handle: async ({ db, actor, path, body, options }) =>
      wireRepository(
        await setVisibility(
          db,
          actor,
          { repositoryId: path.repositoryId, visibility: body.visibility },
          options,
        ),
      ),
  },

  listShares: {
    handle: async ({ db, actor, path, query, options }) =>
      paged(await listShares(db, actor, { repositoryId: path.repositoryId }, options), query),
  },

  addShare: {
    handle: ({ db, actor, path, body, options }) =>
      addShare(
        db,
        actor,
        {
          repositoryId: path.repositoryId,
          granteeKind: body.granteeKind,
          granteeId: body.granteeId,
        },
        options,
      ),
  },

  removeShare: {
    handle: ({ db, actor, path, options }) =>
      removeShare(
        db,
        actor,
        {
          repositoryId: path.repositoryId,
          granteeKind: path.granteeKind,
          granteeId: path.granteeId,
        },
        options,
      ),
  },

  // ------------------------------------------------------------ entries
  listEntries: {
    handle: async ({ db, actor, path, query, options }) => {
      const result = await listEntries(
        db,
        actor,
        given({
          repositoryId: path.repositoryId,
          at: query.at,
          typeId: query.typeId,
          withAuthorship: query.withAuthorship,
          withProvenance: query.withProvenance,
        }),
        options,
      );
      return {
        ...paged(result.entries.map(wireListedEntry), query),
        versionId: result.versionId,
      };
    },
  },

  getEntry: {
    handle: async ({ db, actor, path, query, options }) =>
      wireEntry(
        await getEntry(
          db,
          actor,
          given({ repositoryId: path.repositoryId, entryId: path.entryId, at: query.at }),
          options,
        ),
      ),
  },

  // ------------------------------------------------------------ history
  getEntryHistory: {
    handle: async ({ db, actor, path, query, options }) => {
      const items = await getEntryHistory(
        db,
        actor,
        { repositoryId: path.repositoryId, entryId: path.entryId },
        options,
      );
      return paged(
        items.map((i) => ({ ...wireVersion(i.version), change: i.change })),
        query,
      );
    },
  },

  listContributors: {
    handle: async ({ db, actor, path, query, options }) =>
      paged(await listContributors(db, actor, { repositoryId: path.repositoryId }, options), query),
  },

  listVersions: {
    handle: async ({ db, actor, path, query, options }) => {
      const versions = await listVersions(
        db,
        actor,
        given({ repositoryId: path.repositoryId, ref: query.ref }),
        options,
      );
      return paged(
        versions.map((v) => wireVersion(v)),
        query,
      );
    },
  },

  getVersion: {
    handle: async ({ db, actor, path, options }) => {
      const details = await getVersion(
        db,
        actor,
        { repositoryId: path.repositoryId, versionId: path.versionId },
        options,
      );
      return {
        ...wireVersion(details.version, details.summary),
        comparedWith: details.comparedWith,
        entries: details.entries,
      };
    },
  },

  compareVersions: {
    handle: ({ db, actor, path, query, options }) =>
      compareRepositoryVersions(
        db,
        actor,
        { repositoryId: path.repositoryId, from: query.from, to: query.to },
        options,
      ),
  },

  // ------------------------------------------------------------ drafts
  listDrafts: {
    handle: async ({ db, actor, path, query, options }) =>
      paged(
        (await listDrafts(db, actor, { repositoryId: path.repositoryId }, options)).map(wireDraft),
        query,
      ),
  },

  createDraft: {
    handle: async ({ db, actor, path, body, options }) =>
      wireDraft(
        await createDraft(db, actor, { ...body, repositoryId: path.repositoryId }, options),
      ),
  },

  getDraft: {
    handle: async ({ db, actor, path, options }) =>
      wireDraft(
        await getDraft(
          db,
          actor,
          { repositoryId: path.repositoryId, draftId: path.draftId },
          options,
        ),
      ),
  },

  deleteDraft: {
    handle: ({ db, actor, path, options }) =>
      deleteDraft(db, actor, { repositoryId: path.repositoryId, draftId: path.draftId }, options),
  },

  putDraftEntry: {
    // The service takes the entry and its provenance apart; the request has them side by side.
    // The entry type's own problems are relative to the entry's data.
    fields: [
      ['/entry/', '/'],
      ['/provenance/', '/'],
      ['/', '/data/'],
    ],
    handle: async ({ db, actor, path, body, options }) => {
      const { typeId, typeVersion, data, basis, sources } = body;
      const out = await putDraftEntry(
        db,
        actor,
        {
          repositoryId: path.repositoryId,
          draftId: path.draftId,
          entryId: path.entryId,
          entry: { typeId, typeVersion, data },
          ...(basis !== undefined || sources !== undefined
            ? { provenance: given({ basis, sources }) }
            : {}),
        },
        options,
      );
      return { ...out.entry, basis: out.provenance.basis, change: out.change };
    },
  },

  removeDraftEntry: {
    handle: ({ db, actor, path, options }) =>
      removeDraftEntry(
        db,
        actor,
        { repositoryId: path.repositoryId, draftId: path.draftId, entryId: path.entryId },
        options,
      ),
  },

  saveVersion: {
    handle: async ({ db, actor, path, body, options }) => {
      const saved = await saveVersion(
        db,
        actor,
        { ...body, repositoryId: path.repositoryId, draftId: path.draftId },
        options,
      );
      return { ...wireVersion(saved.version), changedEntryIds: saved.changedEntryIds };
    },
  },

  publishDraft: {
    // The body is optional: the main version the caller saw, and a resolution for each conflict
    // once main has moved and changes overlap (change request 018).
    handle: async ({ db, actor, path, body, options }) => {
      const published = await publishDraft(
        db,
        actor,
        given({
          repositoryId: path.repositoryId,
          draftId: path.draftId,
          expectedMainVersionId: body.expectedMainVersionId,
          resolutions: body.resolutions,
          message: body.message,
        }),
        options,
      );
      return { ...wireVersion(published.version), changedEntryIds: published.changedEntryIds };
    },
  },

  // ------------------------------------------------------------ releases
  listReleases: {
    handle: async ({ db, actor, path, query, options }) =>
      paged(
        (await listReleases(db, actor, { repositoryId: path.repositoryId }, options)).map(
          wireRelease,
        ),
        query,
      ),
  },

  createRelease: {
    handle: async ({ db, actor, path, body, options }) =>
      wireRelease(
        await createRelease(db, actor, { ...body, repositoryId: path.repositoryId }, options),
      ),
  },

  getRelease: {
    handle: async ({ db, actor, path, options }) =>
      wireRelease(
        await getRelease(
          db,
          actor,
          { repositoryId: path.repositoryId, release: path.releaseId },
          options,
        ),
      ),
  },
});
