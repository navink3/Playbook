/**
 * Fixtures for the change request tests: the repository harness (an expert organisation, an
 * outside company and an operator), plus a public source repository with a release and a fork of
 * it in the outside company. WP-14's fork service is built at the same time, so the fork is set
 * up as FORK_RULES describe it: a private repository row naming its source and release (written
 * with the owner connection), and the release copied in with @hub/vcs copyRelease as a member.
 */
import { randomUUID } from 'node:crypto';
import type { Actor } from '@hub/contracts';
import { withActor } from '@hub/db';
import { copyRelease, createRef, openRepository } from '@hub/vcs';
import {
  createDraft,
  createRelease,
  publishDraft,
  putDraftEntry,
  removeDraftEntry,
  saveVersion,
  updateRepository,
  type ProvenanceInput,
  type RepositoryDetails,
} from '../src/index.js';
import {
  createRepositoryHarness,
  principle,
  type EntrySpec,
  type RepositoryHarness,
} from './repositories-fixtures.js';

export { principle };

export const CONTRIBUTOR_NAME = 'Brightwater Foods';

export interface ChangeHarness extends RepositoryHarness {
  /** Puts entries into a new draft and saves it, without applying it to the main version. */
  draft(
    actor: Actor,
    repositoryId: string,
    entries: EntrySpec[],
    options?: { remove?: string[]; message?: string },
  ): Promise<{ draftId: string; entryIds: string[] }>;
  /** A public knowledge repository of the expert organisation with entries and a 1.0 release. */
  source(
    entries: EntrySpec[],
    settings?: {
      reviewRequired?: boolean;
      requiredApprovals?: number;
      acceptsContributions?: boolean;
    },
  ): Promise<{
    repository: RepositoryDetails;
    entryIds: string[];
    releaseId: string;
    commitId: string;
  }>;
  /** A fork of a source's release in the outside company, as FORK_RULES describe it. */
  fork(source: {
    repository: RepositoryDetails;
    releaseId: string;
    commitId: string;
  }): Promise<string>;
  /** Inserts a dataset row for the organisation, as the owner connection. */
  createDataset(orgId: string, createdBy: string): Promise<string>;
}

export async function createChangeHarness(): Promise<ChangeHarness> {
  const h = await createRepositoryHarness();
  await h.owner.query(`update organization set name = $2 where id = $1`, [
    h.outside.id,
    CONTRIBUTOR_NAME,
  ]);

  const harness: ChangeHarness = {
    ...h,

    async draft(actor, repositoryId, entries, options = {}) {
      const draft = await createDraft(h.db, actor, {
        repositoryId,
        title: options.message ?? 'Proposed changes',
      });
      const entryIds: string[] = [];
      for (const spec of entries) {
        const out = await putDraftEntry(h.db, actor, {
          repositoryId,
          draftId: draft.id,
          ...(spec.entryId ? { entryId: spec.entryId } : {}),
          entry: { typeId: spec.typeId, data: spec.data },
          ...(spec.provenance ? { provenance: spec.provenance as ProvenanceInput } : {}),
        });
        entryIds.push(out.entryId);
      }
      for (const entryId of options.remove ?? [])
        await removeDraftEntry(h.db, actor, { repositoryId, draftId: draft.id, entryId });
      await saveVersion(h.db, actor, {
        repositoryId,
        draftId: draft.id,
        message: options.message ?? 'Proposed changes',
      });
      return { draftId: draft.id, entryIds };
    },

    async source(entries, settings = {}) {
      const repository = await h.newRepository(h.org.owner, {
        name: `Pricing playbook ${randomUUID().slice(0, 8)}`,
        visibility: 'public',
      });
      const written = await h.write(h.org.owner, repository.id, entries, 'First version');
      const release = await createRelease(h.db, h.org.owner, {
        repositoryId: repository.id,
        version: '1.0',
        notes: 'First release',
      });
      const updated = await updateRepository(h.db, h.org.owner, {
        repositoryId: repository.id,
        reviewRequired: settings.reviewRequired ?? true,
        requiredApprovals: settings.requiredApprovals ?? 1,
        acceptsContributions: settings.acceptsContributions ?? true,
      });
      return {
        repository: updated,
        entryIds: written.entryIds,
        releaseId: release.id,
        commitId: release.commitId,
      };
    },

    async fork(source) {
      const forkId = randomUUID();
      await h.owner.query(
        `insert into repositories (id, org_id, kind, slug, name, visibility, created_by,
                                   fork_of_repository_id, fork_of_release_id, fork_of_commit_id)
         values ($1, $2, 'knowledge', $3, 'Our pricing playbook', 'private', $4, $5, $6, $7)`,
        [
          forkId,
          h.outside.id,
          `fork-${forkId}`,
          h.outside.owner.id,
          source.repository.id,
          source.releaseId,
          source.commitId,
        ],
      );
      await withActor(h.db, h.outside.owner, async (tx) => {
        const from = await openRepository(tx, source.repository.id);
        const to = await openRepository(tx, forkId);
        await copyRelease(tx, from, to, source.commitId);
        await createRef(tx, to, { name: 'main', commitId: source.commitId });
      });
      return forkId;
    },

    async createDataset(orgId, createdBy) {
      const id = randomUUID();
      await h.owner.query(
        `insert into datasets (id, org_id, name, current_version, created_by)
         values ($1, $2, 'Monthly sales', 1, $3)`,
        [id, orgId, createdBy],
      );
      // A version with the revenue column a data link names: since change request 012, a data
      // link must point at a column that exists in the organisation's own data.
      await h.owner.query(
        `insert into dataset_versions (id, dataset_id, org_id, version, columns, row_count, status, created_by)
         values ($1, $2, $3, 1, $4, 0, 'valid', $5)`,
        [
          randomUUID(),
          id,
          orgId,
          JSON.stringify([{ key: 'revenue', label: 'Revenue', kind: 'number' }]),
          createdBy,
        ],
      );
      return id;
    },
  };
  return harness;
}

/** Applies a draft to the main version directly (repositories without the review rule). */
export async function publish(
  h: ChangeHarness,
  actor: Actor,
  repositoryId: string,
  draftId: string,
) {
  return publishDraft(h.db, actor, { repositoryId, draftId });
}
