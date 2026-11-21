/**
 * Contributions back to the source (C3 CONTRIBUTION_RULES; C7 contribution.create, which also
 * needs cr.create in the contributing organisation). The company previews exactly what would be
 * sent, then sends it: the contribution's version is written into the source repository with a
 * change request and its contribution/<id> ref, under contribution.deliver, in the same
 * transaction as the audit rows (defineService's crossOrg plan). The source's reviewers then
 * review and accept it like any other change request.
 */
import { randomUUID } from 'node:crypto';
import { and, desc, eq } from 'drizzle-orm';
import { HubError, validationError, type Actor } from '@hub/contracts';
import { schema, withActor, type Database, type Transaction } from '@hub/db';
import type { AccessResource } from '../access/index.js';
import { loadRepository, type RepositoryResource } from '../repositories/index.js';
import { defineService, type CrossOrgPlan } from '../service/index.js';
import {
  assertSendable,
  buildContribution,
  storeContribution,
  type ContributionPreview,
} from './contribution.js';
import {
  CONTRIBUTED_BY,
  detailsOf,
  loadChangeRequest,
  resourceFor,
  type RepositoryRow,
} from './load.js';
import type { ChangeRequestDetails } from './model.js';
import { insertContribution, insertInternal } from './numbers.js';
import { registryIn } from './registry.js';

const UUID = { type: 'string', format: 'uuid' } as const;
const HASH = { type: 'string', pattern: '^[0-9a-f]{64}$' } as const;

export interface ContributionInput {
  /** The fork the contribution comes from. */
  repositoryId: string;
  /** The entries to send; each must have changed since the release the fork last took. */
  entryIds: string[];
  title?: string;
  description?: string;
}

export interface CreateContributionInput extends ContributionInput {
  /** The contentId of the preview the person saw; CONFLICT_STALE if the content has changed. */
  expectedContentId?: string;
  /** Set by AI-assisted flows. Agents are always marked. */
  aiProposed?: boolean;
}

const CONTRIBUTION_PROPERTIES = {
  repositoryId: UUID,
  entryIds: {
    type: 'array',
    minItems: 1,
    maxItems: 1000,
    items: { type: 'string', minLength: 1, maxLength: 200 },
  },
  title: { type: 'string', minLength: 1, maxLength: 200 },
  description: { type: 'string', maxLength: 20000 },
} as const;

/**
 * The fork, as the resource contribution.create is decided on (C7: a contribution is made by the
 * fork's organisation, from its fork), with the source it goes to.
 */
interface ContributionResource extends AccessResource {
  kind: 'repository';
  orgId: string;
  source: RepositoryRow;
  fork: RepositoryRow;
}

/**
 * Loads a fork of the actor's organisation and the repository it was taken from. NOT_FOUND for a
 * repository the actor's organisation does not own; SOURCE_ACCESS_REVOKED when the source can no
 * longer be read.
 */
async function loadContribution(
  tx: Transaction,
  actor: Actor,
  forkRepositoryId: string,
): Promise<ContributionResource | null> {
  const fork = await loadRepository(tx, forkRepositoryId);
  if (!fork || fork.orgId !== actor.orgId) return null;
  if (!fork.row.forkOfRepositoryId)
    throw validationError([
      {
        field: '/repositoryId',
        code: 'invalid',
        message: 'This repository is not a copy of another one, so there is nowhere to send it.',
      },
    ]);
  if (fork.row.sourceAccessRevokedAt) throw new HubError('SOURCE_ACCESS_REVOKED');
  const source = await loadRepository(tx, fork.row.forkOfRepositoryId);
  if (!source) throw new HubError('SOURCE_ACCESS_REVOKED');
  return {
    kind: 'repository',
    id: fork.id,
    orgId: fork.orgId,
    createdBy: fork.row.createdBy,
    source: source.row,
    fork: fork.row,
  };
}

/** C3 accepts-contributions: only knowledge repositories that accept them, and not archived. */
function assertAccepts(source: RepositoryRow): void {
  if (source.kind !== 'knowledge' || !source.acceptsContributions)
    throw new HubError('CONTRIBUTIONS_NOT_ACCEPTED');
  if (source.status === 'archived')
    throw new HubError('FORBIDDEN', { message: 'The original repository is archived.' });
}

/**
 * Shows exactly what a contribution would send (C9 previewContribution): the entries and fields,
 * their provenance as it would be sent, everything removed and why, and everything that blocks
 * sending. Nothing is written.
 */
export const previewContribution = defineService<
  ContributionInput,
  ContributionResource,
  ContributionPreview
>({
  action: 'contribution.create',
  input: {
    type: 'object',
    required: ['repositoryId', 'entryIds'],
    additionalProperties: false,
    properties: CONTRIBUTION_PROPERTIES,
  },
  load: (tx, input, actor) => loadContribution(tx, actor, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    assertAccepts(resource.source);
    const registry = await registryIn(tx);
    const built = await buildContribution(
      tx,
      actor,
      registry,
      resource.fork,
      resource.source,
      input,
    );
    return built.preview;
  },
  auditDetails: (out) => ({
    forkRepositoryId: out.forkRepositoryId,
    entries: out.entries.length,
    blocked: out.blocked.length,
  }),
});

async function sourcePlan(
  input: CreateContributionInput,
  actor: Actor,
  db: Database,
): Promise<CrossOrgPlan | null> {
  const source = await withActor(db, actor, async (tx) => {
    const fork = await loadRepository(tx, input.repositoryId);
    if (!fork || fork.orgId !== actor.orgId || !fork.row.forkOfRepositoryId) return null;
    return (await loadRepository(tx, fork.row.forkOfRepositoryId))?.row ?? null;
  });
  if (!source || source.orgId === actor.orgId) return null;
  return {
    operation: 'contribution.deliver',
    target: { orgId: source.orgId, resourceKind: 'repository', resourceId: source.id },
  };
}

/**
 * Sends a knowledge-only contribution to the source (C9 createContribution). The contribution is
 * built again exactly as previewed; it is refused with CONTRIBUTION_CONTAINS_PRIVATE while any
 * text mentions company information, and with VALIDATION_FAILED while it would not be valid in
 * the source. Under contribution.deliver it then writes, into the source repository, the new
 * entry objects and the contribution version (on the release the fork last took), the change
 * request, and its contribution/<id> ref, in that order (the ref's policy checks the request).
 */
export const createContribution = defineService<
  CreateContributionInput,
  ContributionResource,
  ChangeRequestDetails
>({
  action: 'contribution.create',
  input: {
    type: 'object',
    required: ['repositoryId', 'entryIds'],
    additionalProperties: false,
    properties: {
      ...CONTRIBUTION_PROPERTIES,
      expectedContentId: HASH,
      aiProposed: { type: 'boolean' },
    },
  },
  crossOrg: sourcePlan,
  load: (tx, input, actor) => loadContribution(tx, actor, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    const { source, fork } = resource;
    assertAccepts(source);
    const registry = await registryIn(tx);
    const built = await buildContribution(tx, actor, registry, fork, source, input);
    if (input.expectedContentId && input.expectedContentId !== built.treeHash)
      throw new HubError('CONFLICT_STALE');
    assertSendable(built);

    const changeRequestId = randomUUID();
    const headCommitId = await storeContribution(tx, actor, source, built, {
      changeRequestId,
      message: `${CONTRIBUTED_BY}${built.organisationName}`,
    });
    const sourceRef = `contribution/${changeRequestId}`;
    const values = {
      id: changeRequestId,
      orgId: source.orgId,
      kind: 'contribution' as const,
      targetRepositoryId: source.id,
      targetBranch: 'main',
      sourceRef,
      baseCommitId: built.preview.baseRelease.commitId,
      headCommitId,
      title: input.title?.trim() || `Suggested changes from ${built.organisationName}`,
      description: input.description ?? '',
      status: 'open' as const,
      createdByKind: actor.kind,
      createdById: actor.id,
      onBehalfOf: actor.onBehalfOf ?? null,
      contributorOrgId: actor.orgId,
      contributorForkId: fork.id,
      aiProposed: actor.kind === 'agent' || input.aiProposed === true || built.aiInvolved,
    };
    const number =
      source.orgId === actor.orgId
        ? await insertInternal(tx, values)
        : await insertContribution(tx, values);
    await tx.insert(schema.refs).values({
      repositoryId: source.id,
      orgId: source.orgId,
      name: sourceRef,
      kind: 'contribution',
      commitId: headCommitId,
    });
    const created = await loadChangeRequest(tx, actor, source.id, number);
    return detailsOf(tx, created!);
  },
  auditDetails: (out) => ({
    changeRequestId: out.id,
    number: out.number,
    targetRepositoryId: out.targetRepositoryId,
    aiProposed: out.aiProposed,
  }),
});

export interface ListContributionsInput {
  /** The fork. */
  repositoryId: string;
}

/** The contributions a fork has sent to its source, newest first (cr.view). */
export const listContributions = defineService<
  ListContributionsInput,
  RepositoryResource,
  ChangeRequestDetails[]
>({
  action: 'cr.view',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID },
  },
  load: async (tx, input, actor) => {
    const fork = await loadRepository(tx, input.repositoryId);
    return fork && fork.orgId === actor.orgId ? fork : null;
  },
  act: async ({ tx, actor, resource }) => {
    const c = schema.changeRequests;
    const rows = await tx
      .select()
      .from(c)
      .where(and(eq(c.contributorForkId, resource.row.id), eq(c.contributorOrgId, actor.orgId)))
      .orderBy(desc(c.createdAt));
    const out: ChangeRequestDetails[] = [];
    for (const row of rows) {
      const target = await loadRepository(tx, row.targetRepositoryId);
      // A source the organisation can no longer read keeps its requests out of sight.
      if (target) out.push(await detailsOf(tx, await resourceFor(tx, actor, target.row, row)));
    }
    return out;
  },
});
