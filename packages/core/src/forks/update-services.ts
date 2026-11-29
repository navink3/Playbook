/**
 * Update from source (UPDATE_RULES). The company sees every change the source made since the
 * release it last took, and which ones overlap its own changes; then it accepts or declines each
 * one, resolves every overlap on what it accepts, and applies the update as one version with two
 * parents: the fork's version and the source release. Nothing changes before that, and the
 * decisions are recorded with the update (fork_updates) and shown in its history.
 */
import { and, desc, eq, ne, sql } from 'drizzle-orm';
import {
  HASH_PATTERN,
  PlaybookError,
  compareReleaseVersions,
  validationError,
  type Entry,
  type Resolution,
  type UpdateDecision,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import type { TypeRegistry } from '@playbook/ontology';
import {
  commitMerge,
  copyRelease,
  describeChanges,
  openRepository,
  readRef,
  readVersion,
  type Version,
} from '@playbook/vcs';
import {
  NEEDS_APPROVAL_AGAIN_FROM,
  automationsAffectedBy,
  returnAutomationsToDraft,
} from '../automations/index.js';
import { recordCommitProvenance } from '../provenance/index.js';
import {
  checkEntries,
  isCompanyPrivateEntry,
  registryFor,
  type VersionSummary,
} from '../repositories/index.js';
import { defineService } from '../service/index.js';
import { newerThan, offerUpdate } from './fork-services.js';
import {
  loadFork,
  lockForkRow,
  readSource,
  sourceAccessRevoked,
  type ForkResource,
  type SourceView,
} from './load.js';
import {
  toForkUpdate,
  type AppliedUpdate,
  type ForkReleaseRow,
  type ForkUpdate,
  type ForkUpdatePreview,
} from './model.js';
import { analyseIncoming, buildUpdate, changesInFork, type UpdateSides } from './update-merge.js';

const UUID = { type: 'string', format: 'uuid' } as const;

const FORK_INPUT = {
  type: 'object',
  required: ['repositoryId'],
  additionalProperties: false,
  properties: { repositoryId: UUID },
} as const;

function releaseRef(row: ForkReleaseRow): { id: string; version: string } {
  return { id: row.id, version: row.version };
}

/** The release the fork last took and the one to take, both read from the visible source. */
function releasesFor(
  view: SourceView,
  toReleaseId: string | undefined,
): { current: ForkReleaseRow; target: ForkReleaseRow } {
  if (!view.source) throw sourceAccessRevoked();
  const current = view.releases.find((r) => r.id === view.currentReleaseId);
  if (!current) throw new PlaybookError('NOT_FOUND');
  const target =
    toReleaseId === undefined
      ? (newerThan(view.releases, current).at(-1) ?? current)
      : view.releases.find((r) => r.id === toReleaseId);
  if (!target)
    throw new PlaybookError('NOT_FOUND', {
      field: '/toReleaseId',
      message: 'We could not find that release of the original.',
    });
  if (compareReleaseVersions(target.version, current.version) <= 0)
    throw validationError([
      {
        field: '/toReleaseId',
        code: 'invalid',
        message: `This copy already has release ${current.version}. Choose a newer release.`,
      },
    ]);
  return { current, target };
}

/**
 * Reads the three sides: the base (the release the fork last took, held by the fork), the fork's
 * main version, and the source release (from the source, or from the fork once copied).
 */
async function readSides(
  tx: Transaction,
  fork: ForkResource,
  theirsFrom: string,
  current: ForkReleaseRow,
  target: ForkReleaseRow,
  oursCommitId: string,
): Promise<UpdateSides> {
  const base = await readVersion(tx, fork.id, current.commitId);
  const ours = await readVersion(tx, fork.id, oursCommitId);
  const theirs = await readVersion(tx, theirsFrom, target.commitId);
  return { base, ours, theirs };
}

/** FORK_RULES knowledge-only: a release holding company information is never taken. */
function refuseCompanyPrivate(registry: TypeRegistry, theirs: Version): void {
  for (const entry of Object.values(theirs.entries))
    if (isCompanyPrivateEntry(registry, entry as Entry))
      throw new PlaybookError('VISIBILITY_NOT_ALLOWED', {
        message: 'This release holds company information, so it cannot be copied.',
      });
}

// ------------------------------------------------------------ preview

export interface PreviewUpdateInput {
  /** The fork. */
  repositoryId: string;
  /** The source release to take. Defaults to the newest. */
  toReleaseId?: string;
}

/**
 * What taking a source release would change (UpdatePreview): every change since the release the
 * fork last took, and every overlap with the company's own changes. Records the preview as an
 * offered update and changes nothing in the fork. SOURCE_ACCESS_REVOKED once the organisation can
 * no longer see the source; VALIDATION_FAILED for a release that is not newer. A read: any member
 * of the forking organisation may preview, and only applying needs fork.update.
 */
export const previewUpdate = defineService<PreviewUpdateInput, ForkResource, ForkUpdatePreview>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID, toReleaseId: UUID },
  },
  load: (tx, input, actor) => loadFork(tx, actor, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    const view = await readSource(tx, resource);
    const { current, target } = releasesFor(view, input.toReleaseId);
    const main = await readRef(tx, resource.id, 'main');
    const sides = await readSides(tx, resource, view.source!.id, current, target, main.commitId);
    const registry = await registryFor(tx);
    refuseCompanyPrivate(registry, sides.theirs);
    const { incoming, conflicts } = analyseIncoming(sides, registry);
    // Which automations accepting each change would send back to draft, as applyUpdate does.
    const affected = await automationsAffectedBy(tx, actor, {
      repositoryId: resource.id,
      sourceRepositoryId: view.source!.id,
      entryIds: incoming.map((c) => c.entryId),
      states: NEEDS_APPROVAL_AGAIN_FROM,
    });
    const offered = await offerUpdate(tx, actor, resource, current.id, target.id);
    return {
      updateId: offered.id,
      forkRepositoryId: resource.id,
      forkVersionId: main.commitId,
      fromRelease: releaseRef(current),
      toRelease: releaseRef(target),
      baseCommitId: current.commitId,
      incoming: incoming.map((change) => ({
        ...change,
        affectsAutomations: [
          ...new Set((affected.get(change.entryId) ?? []).map((a) => a.row.id)),
        ].sort(),
      })),
      conflicts,
      summary: describeChanges(incoming, registry),
    };
  },
  auditDetails: (out) => ({
    updateId: out.updateId,
    toReleaseId: out.toRelease.id,
    incoming: out.incoming.length,
    conflicts: out.conflicts.length,
  }),
});

// ------------------------------------------------------------ apply

export interface ApplyUpdateInput {
  /** The fork. */
  repositoryId: string;
  /** From previewUpdate or getForkSource. */
  updateId: string;
  /** Exactly one for every incoming change. */
  decisions: UpdateDecision[];
  /** One for every overlap on an accepted change. */
  resolutions?: Resolution[];
  /** The fork's main version the company previewed against; CONFLICT_STALE if it has moved. */
  expectedVersionId?: string;
  /** Describes the new version. Defaults to naming the source and release. */
  message?: string;
}

/**
 * Applies an update with a decision for every incoming change (UPDATE_RULES). Accepted changes are
 * taken, declined ones keep the fork's version, and every overlap on an accepted change needs a
 * resolution: MERGE_CONFLICTS (listing them) until all have one, and nothing is applied. The result
 * is checked against every entry's type and the repository's rules, then committed as one
 * update-from-source version whose parents are the fork's version and the source release, after
 * copying that release into the fork. Records the decisions and moves the adoption to the new
 * release. Needs fork.update; never an agent.
 */
export const applyUpdate = defineService<ApplyUpdateInput, ForkResource, AppliedUpdate>({
  action: 'fork.update',
  input: {
    type: 'object',
    required: ['repositoryId', 'updateId', 'decisions'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      updateId: UUID,
      decisions: {
        type: 'array',
        maxItems: 10000,
        items: {
          type: 'object',
          required: ['entryId', 'decision'],
          additionalProperties: false,
          properties: {
            entryId: { type: 'string', minLength: 1, maxLength: 200 },
            decision: { enum: ['accept', 'decline'] },
          },
        },
      },
      resolutions: {
        type: 'array',
        maxItems: 10000,
        items: {
          type: 'object',
          required: ['conflictId', 'choice'],
          additionalProperties: false,
          properties: {
            conflictId: { type: 'string', minLength: 1, maxLength: 500 },
            choice: { enum: ['ours', 'theirs', 'edited'] },
            value: {},
          },
        },
      },
      expectedVersionId: { type: 'string', pattern: HASH_PATTERN },
      message: { type: 'string', minLength: 1, maxLength: 2000 },
    },
  },
  load: (tx, input, actor) => loadFork(tx, actor, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    // One update at a time per fork.
    const row = await lockForkRow(tx, resource.id);
    if (row.status === 'archived')
      throw new PlaybookError('FORBIDDEN', {
        message: 'This repository is archived. Restore it before making changes.',
      });
    const u = schema.forkUpdates;
    const [update] = await tx
      .select()
      .from(u)
      .where(and(eq(u.id, input.updateId), eq(u.forkRepositoryId, resource.id)))
      .limit(1)
      .for('update');
    if (!update)
      throw new PlaybookError('NOT_FOUND', {
        field: '/updateId',
        message: 'We could not find that update.',
      });
    if (update.status !== 'previewed')
      throw new PlaybookError('CONFLICT_STALE', {
        message: 'This update has already been applied or replaced. Preview the update again.',
      });

    const view = await readSource(tx, resource);
    if (!view.source) throw sourceAccessRevoked();
    if (update.fromReleaseId !== view.currentReleaseId)
      throw new PlaybookError('CONFLICT_STALE', {
        message: 'Another update was applied since this one was prepared. Preview it again.',
      });
    const { current, target } = releasesFor(view, update.toReleaseId);
    const main = await readRef(tx, resource.id, 'main');
    if (input.expectedVersionId !== undefined && input.expectedVersionId !== main.commitId)
      throw new PlaybookError('CONFLICT_STALE');

    const registry = await registryFor(tx);
    const sides = await readSides(tx, resource, view.source.id, current, target, main.commitId);
    refuseCompanyPrivate(registry, sides.theirs);
    const result = await buildUpdate(sides, registry, input.decisions, input.resolutions ?? []);
    const { resolved } = result;

    // The repository's own rules apply to the result as a whole (as publishDraft does): types
    // allowed here, one entry of a singleton type, attached files.
    const changed = Object.keys(resolved.tree.entries).filter(
      (id) => sides.ours.tree.entries[id] !== resolved.tree.entries[id],
    );
    const removed = Object.keys(sides.ours.tree.entries).filter(
      (id) => resolved.tree.entries[id] === undefined,
    );
    const state = new Map(Object.entries(resolved.entries).map(([id, e]) => [id, e as Entry]));
    await checkEntries(
      tx,
      actor,
      registry,
      row,
      state,
      removed.length > 0 ? state.keys() : changed,
      {
        pathOf: (id, path, part) => `/entries/${id}${part === 'data' ? '/data' : ''}${path}`,
      },
    );

    // Every check has passed: copy the release, then write the update-from-source version with
    // commitMerge. Declined changes are left out of the merge, and a change taken from the source
    // carries the release snapshot's provenance record (provenance travels with forks).
    const sourceScope = await openRepository(tx, view.source.id);
    const forkScope = await openRepository(tx, resource.id);
    const release = await copyRelease(tx, sourceScope, forkScope, target.commitId);
    const isCompanyPrivate = (entry: Entry) => isCompanyPrivateEntry(registry, entry);
    const sourceName = view.source.row.name;
    const { commit } = await commitMerge(tx, forkScope, {
      ref: 'main',
      ours: main.commitId,
      theirs: release.id,
      base: current.commitId,
      declined: [...result.declined],
      resolutions: result.resolutions,
      provenanceOf: (entryId) => target.entryProvenance[entryId],
      registry,
      isCompanyPrivate,
      author: actor,
      message:
        input.message ??
        `Update from source: ${sourceName} ${target.version}. Took ${result.accepted.size} of ${
          result.accepted.size + result.declined.size
        } changes.`,
      kind: 'update-from-source',
      related: { releaseId: target.id, sourceRepositoryId: view.source.id },
    });
    await recordCommitProvenance(tx, forkScope, commit);

    // PRIVATE_CLASS_RULES sticky: an edited overlap could bring in a company-private entry.
    if (!row.containsPrivateClass && changed.some((id) => isCompanyPrivate(state.get(id)!)))
      await tx
        .update(schema.repositories)
        .set({ containsPrivateClass: true, updatedAt: sql`now()` })
        .where(eq(schema.repositories.id, resource.id));

    // Record the decisions, replace other offers, and move the adoption to the new release.
    await tx
      .update(u)
      .set({
        status: 'applied',
        decisions: input.decisions,
        resolutions: input.resolutions ?? [],
        resultCommitId: commit.id,
        appliedAt: sql`now()`,
      })
      .where(eq(u.id, update.id));
    await tx
      .update(u)
      .set({ status: 'abandoned' })
      .where(
        and(eq(u.forkRepositoryId, resource.id), eq(u.status, 'previewed'), ne(u.id, update.id)),
      );
    const a = schema.forkAdoptions;
    await tx
      .insert(a)
      .values({
        forkRepositoryId: resource.id,
        orgId: view.source.orgId,
        sourceRepositoryId: view.source.id,
        forkOrgId: resource.orgId,
        forkedReleaseId: resource.fork.forkedReleaseId,
        currentReleaseId: target.id,
      })
      .onConflictDoUpdate({
        target: a.forkRepositoryId,
        set: { currentReleaseId: target.id, updatedAt: sql`now()` },
      });
    // Automations based on an entry this update changed or removed need approval again.
    await returnAutomationsToDraft(tx, actor, {
      repositoryId: resource.id,
      sourceRepositoryId: view.source.id,
      entryIds: [...changed, ...removed],
      reason: 'source-updated',
    });

    const version: VersionSummary = {
      id: commit.id,
      parents: [...commit.parents],
      author: commit.author,
      message: commit.message,
      createdAt: commit.createdAt,
      kind: commit.kind,
    };
    return {
      updateId: update.id,
      version,
      fromRelease: releaseRef(current),
      toRelease: releaseRef(target),
      accepted: [...result.accepted].sort(),
      declined: [...result.declined].sort(),
      changedEntryIds: changed,
      removedEntryIds: removed,
      summary: describeChanges(changesInFork(sides, resolved, registry), registry),
      provenance: commit.provenance,
    };
  },
  provenance: (out) => ({
    repositoryKind: 'knowledge',
    changedEntryIds: out.changedEntryIds,
    records: out.provenance,
  }),
  auditDetails: (out) => ({
    updateId: out.updateId,
    toReleaseId: out.toRelease.id,
    versionId: out.version.id,
    accepted: out.accepted.length,
    declined: out.declined.length,
  }),
});

// ------------------------------------------------------------ history of updates

/** Every update offered to or applied to a fork, newest first, with the company's decisions. */
export const listForkUpdates = defineService<{ repositoryId: string }, ForkResource, ForkUpdate[]>({
  action: 'repo.view',
  input: FORK_INPUT,
  load: (tx, input, actor) => loadFork(tx, actor, input.repositoryId),
  act: async ({ tx, resource }) => {
    const u = schema.forkUpdates;
    const rows = await tx
      .select()
      .from(u)
      .where(eq(u.forkRepositoryId, resource.id))
      .orderBy(desc(u.createdAt), desc(u.id));
    return rows.map(toForkUpdate);
  },
});
