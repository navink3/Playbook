/**
 * Change requests (cr.*): propose a saved draft for review, list and read requests, see what one
 * changes and where it overlaps the main version, edit its title, close it, and accept it.
 * Accepting moves the main version with @playbook/vcs commitMerge, checks the repository's rules on the
 * merged result and records its provenance, all in one transaction; it is refused without the
 * approvals the repository requires (ReviewPolicy) and while any overlap is unresolved.
 *
 * Requests are addressed as in the API contract: by their target repository and number.
 */
import { randomUUID } from 'node:crypto';
import { and, desc, eq, lt } from 'drizzle-orm';
import {
  PlaybookError,
  validationError,
  type Actor,
  type ChangeRequestStatus,
  type Resolution,
} from '@playbook/contracts';
import { schema, withActor, type CrossOrgOperationName, type Database } from '@playbook/db';
import {
  changedEntryIds,
  commitMerge,
  compareTrees,
  describeChanges,
  entryObjectsOf,
  entryTitle,
  findMergeBase,
  listDraftChanges,
  mergeTrees,
  openRepository,
  readVersion,
} from '@playbook/vcs';
import { authorize } from '../access/index.js';
import { returnAutomationsToDraft } from '../automations/invalidate.js';
import { recordCommitProvenance } from '../provenance/index.js';
import {
  checkEntries,
  entryProvenanceOf,
  isCompanyPrivateEntry,
  loadDraft,
  loadHistoryIndex,
  loadRepository,
  registryFor,
  type DraftResource,
  type RepositoryResource,
} from '../repositories/index.js';
import { defineService, type CrossOrgPlan, type EmittedEvent } from '../service/index.js';
import { assertTextSendable } from './contribution.js';
import {
  approvalStateOf,
  assertActive,
  assertOpen,
  detailsOf,
  isAncestor,
  loadChangeRequest,
  readChangeRequestRow,
  refHead,
  resourceFor,
  type ChangeRequestResource,
} from './load.js';
import type { AcceptedChangeRequest, ChangeRequestChanges, ChangeRequestDetails } from './model.js';
import { insertChangeRequest } from './numbers.js';

const UUID = { type: 'string', format: 'uuid' } as const;
const HASH = { type: 'string', pattern: '^[0-9a-f]{64}$' } as const;
const NUMBER = { type: 'integer', minimum: 1 } as const;
const TITLE = { type: 'string', minLength: 1, maxLength: 200 } as const;
const DESCRIPTION = { type: 'string', maxLength: 20000 } as const;

/** A change request, addressed as in the API contract: its target repository and its number. */
export interface ChangeRequestInput {
  repositoryId: string;
  number: number;
}

export const REQUEST_PROPERTIES = { repositoryId: UUID, number: NUMBER } as const;
const REQUEST_INPUT = {
  type: 'object',
  required: ['repositoryId', 'number'],
  additionalProperties: false,
  properties: REQUEST_PROPERTIES,
} as const;

/**
 * The cross-organisation plan for a contributor acting on its own contribution in the source
 * organisation; null for the target organisation's own members.
 */
export function contributorPlan(operation: Exclude<CrossOrgOperationName, 'token.resolve'>) {
  return async (
    input: ChangeRequestInput,
    actor: Actor,
    db: Database,
  ): Promise<CrossOrgPlan | null> => {
    const row = await withActor(db, actor, (tx) =>
      readChangeRequestRow(tx, input.repositoryId, input.number),
    );
    if (!row || row.orgId === actor.orgId || row.contributorOrgId !== actor.orgId) return null;
    return {
      operation,
      target: { orgId: row.orgId, resourceKind: 'change-request', resourceId: row.id },
    };
  };
}

/** An API change request event: ids and labels the request's author and reviewers can see. */
function changeRequestEvent<
  N extends 'change-request.opened' | 'change-request.merged' | 'change-request.closed',
>(name: N, repositoryName: string, request: ChangeRequestDetails): EmittedEvent<N> {
  return {
    name,
    subject: { kind: 'change-request', id: request.id },
    payload: {
      repositoryId: request.targetRepositoryId,
      repositoryName,
      number: request.number,
      title: request.title,
    },
  };
}

// ---------------------------------------------------------------- create

export interface CreateChangeRequestInput {
  repositoryId: string;
  draftId: string;
  title: string;
  description?: string;
  /** Set by AI-assisted flows: the changes were proposed by AI. Agents are always marked. */
  aiProposed?: boolean;
}

/**
 * Proposes a saved draft for review (cr.create): a change request from the draft to the main
 * version. The draft must have no unsaved changes and hold something the main version does not.
 * Only the draft's owner (or an owner or admin) may propose it. A request opened by an AI agent,
 * flagged by an AI-assisted flow, or carrying an AI-suggested entry is marked aiProposed.
 */
export const createChangeRequest = defineService<
  CreateChangeRequestInput,
  DraftResource,
  ChangeRequestDetails
>({
  action: 'cr.create',
  input: {
    type: 'object',
    required: ['repositoryId', 'draftId', 'title'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      draftId: UUID,
      title: TITLE,
      description: DESCRIPTION,
      aiProposed: { type: 'boolean' },
    },
  },
  load: (tx, input) => loadDraft(tx, input.repositoryId, input.draftId),
  act: async ({ tx, actor, input, resource, emit }) => {
    const row = resource.row;
    assertActive(row);
    await authorize(tx, actor, 'draft.edit', resource);
    const refName = resource.ref.name;
    const head = resource.ref.commitId;
    if ((await listDraftChanges(tx, row.id, refName)).length > 0)
      throw validationError([
        {
          field: '/draftId',
          code: 'invalid',
          message: 'This draft has unsaved changes. Save them as a version first.',
        },
      ]);
    const main = (await refHead(tx, row.id, 'main'))!;
    if (await isAncestor(tx, row.id, head, main))
      throw validationError([
        {
          field: '/draftId',
          code: 'invalid',
          message: 'The main version already has every change in this draft.',
        },
      ]);
    const c = schema.changeRequests;
    const [open] = await tx
      .select({ number: c.number })
      .from(c)
      .where(and(eq(c.targetRepositoryId, row.id), eq(c.sourceRef, refName), eq(c.status, 'open')))
      .limit(1);
    if (open)
      throw validationError([
        {
          field: '/draftId',
          code: 'not-unique',
          message: `This draft is already proposed in change request #${open.number}.`,
        },
      ]);

    const base = await findMergeBase(tx, row.id, main, head);
    const baseCommitId = base.commitId ?? base.candidates[0] ?? main;
    const headVersion = await readVersion(tx, row.id, head);
    const changed = changedEntryIds(headVersion.tree, base.tree);
    const records = entryProvenanceOf(await loadHistoryIndex(tx, row.id, head), row.kind);
    const aiInvolved = changed.some((id) => (records[id]?.ai ?? 'none') !== 'none');

    const number = await insertChangeRequest(tx, {
      id: randomUUID(),
      orgId: row.orgId,
      kind: 'internal',
      targetRepositoryId: row.id,
      targetBranch: 'main',
      sourceRef: refName,
      baseCommitId,
      headCommitId: head,
      title: input.title.trim(),
      description: input.description ?? '',
      status: 'open',
      createdByKind: actor.kind,
      createdById: actor.id,
      onBehalfOf: actor.onBehalfOf ?? null,
      aiProposed: actor.kind === 'agent' || input.aiProposed === true || aiInvolved,
    });
    const created = await loadChangeRequest(tx, actor, row.id, number);
    const details = await detailsOf(tx, created!);
    emit(changeRequestEvent('change-request.opened', row.name, details));
    return details;
  },
  auditDetails: (out) => ({
    changeRequestId: out.id,
    number: out.number,
    aiProposed: out.aiProposed,
  }),
});

// ---------------------------------------------------------------- read

export interface ListChangeRequestsInput {
  repositoryId: string;
  status?: ChangeRequestStatus;
  /** The number to continue below, from nextCursor. */
  cursor?: string;
  limit?: number;
}

export interface ChangeRequestPage {
  items: ChangeRequestDetails[];
  nextCursor?: string;
}

/**
 * The change requests of a repository, newest first (cr.view). Another organisation sees only the
 * contributions it made itself.
 */
export const listChangeRequests = defineService<
  ListChangeRequestsInput,
  RepositoryResource,
  ChangeRequestPage
>({
  action: 'cr.view',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      status: { enum: ['open', 'merged', 'closed'] },
      cursor: { type: 'string', pattern: '^[1-9][0-9]{0,9}$' },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
    },
  },
  load: async (tx, input, actor) => {
    const repository = await loadRepository(tx, input.repositoryId);
    if (!repository) return null;
    // Outside the owning organisation, the list holds only the actor's own contributions.
    return repository.orgId === actor.orgId
      ? repository
      : { ...repository, contributorOrgId: actor.orgId };
  },
  act: async ({ tx, actor, input, resource }) => {
    const c = schema.changeRequests;
    const limit = input.limit ?? 50;
    const conditions = [eq(c.targetRepositoryId, resource.row.id)];
    if (input.status) conditions.push(eq(c.status, input.status));
    if (input.cursor) conditions.push(lt(c.number, Number(input.cursor)));
    if (resource.orgId !== actor.orgId) conditions.push(eq(c.contributorOrgId, actor.orgId));
    const rows = await tx
      .select()
      .from(c)
      .where(and(...conditions))
      .orderBy(desc(c.number))
      .limit(limit + 1);
    const items: ChangeRequestDetails[] = [];
    for (const row of rows.slice(0, limit))
      items.push(await detailsOf(tx, await resourceFor(tx, actor, resource.row, row)));
    const last = items[items.length - 1];
    return rows.length > limit && last ? { items, nextCursor: String(last.number) } : { items };
  },
});

/** One change request with its review state (cr.view). */
export const getChangeRequest = defineService<
  ChangeRequestInput,
  ChangeRequestResource,
  ChangeRequestDetails
>({
  action: 'cr.view',
  input: REQUEST_INPUT,
  load: (tx, input, actor) => loadChangeRequest(tx, actor, input.repositoryId, input.number),
  act: ({ tx, resource }) => detailsOf(tx, resource),
});

/**
 * What a change request changes, from where it started to its latest version, and every overlap
 * with changes made on the main version since (cr.view). Only the target organisation can read
 * the versions; for the contributing organisation they are NOT_FOUND.
 */
export const getChangeRequestChanges = defineService<
  ChangeRequestInput,
  ChangeRequestResource,
  ChangeRequestChanges
>({
  action: 'cr.view',
  input: REQUEST_INPUT,
  load: (tx, input, actor) => loadChangeRequest(tx, actor, input.repositoryId, input.number),
  act: async ({ tx, resource }) => {
    if (!resource.inTarget) throw new PlaybookError('NOT_FOUND');
    const repositoryId = resource.row.targetRepositoryId;
    const registry = await registryFor(tx);
    const titleOf = (e: Parameters<typeof entryTitle>[1]) => entryTitle(registry, e);
    const main = (await refHead(tx, repositoryId, 'main'))!;
    // A merged request is shown against where it started; an open one against the main version.
    const ours = resource.row.status === 'merged' ? resource.row.baseCommitId : main;
    const base = await findMergeBase(tx, repositoryId, ours, resource.head);
    const head = await readVersion(tx, repositoryId, resource.head);
    const oursVersion = await readVersion(tx, repositoryId, ours);
    const entries = new Map([...base.entries, ...entryObjectsOf(head, oursVersion)]);
    const changes = compareTrees(base.tree, head.tree, entries, { titleOf });
    const conflicts =
      resource.row.status === 'open'
        ? mergeTrees({
            base: base.tree,
            ours: oursVersion.tree,
            theirs: head.tree,
            entries,
            titleOf,
          }).conflicts
        : [];
    return {
      comparison: {
        from: base.commitId ?? resource.row.baseCommitId,
        to: resource.head,
        changes,
        summary: describeChanges(changes, registry),
      },
      conflicts,
      mainVersionId: main,
    };
  },
});

// ---------------------------------------------------------------- edit and close

export interface UpdateChangeRequestInput extends ChangeRequestInput {
  title?: string;
  description?: string;
}

async function contributorText(
  tx: Parameters<typeof assertTextSendable>[0],
  actor: Actor,
  resource: ChangeRequestResource,
  input: { title?: string; description?: string },
): Promise<void> {
  if (resource.inTarget) return;
  await assertTextSendable(tx, actor, [
    ...(input.title !== undefined ? [{ pointer: '/title', text: input.title }] : []),
    ...(input.description !== undefined
      ? [{ pointer: '/description', text: input.description }]
      : []),
  ]);
}

/**
 * Edits a change request's title or description (updateChangeRequest). Allowed to those who may
 * close it (cr.close: owners, admins and approvers, or the person who opened it, including a
 * contributor for its own contribution). A contributor's text is scanned for company information.
 */
export const updateChangeRequest = defineService<
  UpdateChangeRequestInput,
  ChangeRequestResource,
  ChangeRequestDetails
>({
  action: 'cr.close',
  input: {
    type: 'object',
    required: ['repositoryId', 'number'],
    additionalProperties: false,
    properties: { ...REQUEST_PROPERTIES, title: TITLE, description: DESCRIPTION },
  },
  crossOrg: contributorPlan('contribution.deliver'),
  load: (tx, input, actor) =>
    loadChangeRequest(tx, actor, input.repositoryId, input.number, { forUpdate: true }),
  act: async ({ tx, actor, input, resource }) => {
    assertOpen(resource.row);
    await contributorText(tx, actor, resource, input);
    const c = schema.changeRequests;
    const [row] = await tx
      .update(c)
      .set({
        ...(input.title !== undefined ? { title: input.title.trim() } : {}),
        ...(input.description !== undefined ? { description: input.description } : {}),
        updatedAt: new Date().toISOString(),
      })
      .where(eq(c.id, resource.row.id))
      .returning();
    return detailsOf(tx, { ...resource, row: row! });
  },
  auditDetails: (out) => ({ changeRequestId: out.id, number: out.number }),
});

/**
 * Closes a change request without accepting it (cr.close). The draft, or the contribution's
 * version, is kept. A contributor closes its own contribution through contribution.deliver.
 */
export const closeChangeRequest = defineService<
  ChangeRequestInput,
  ChangeRequestResource,
  ChangeRequestDetails
>({
  action: 'cr.close',
  input: REQUEST_INPUT,
  crossOrg: contributorPlan('contribution.deliver'),
  load: (tx, input, actor) =>
    loadChangeRequest(tx, actor, input.repositoryId, input.number, { forUpdate: true }),
  act: async ({ tx, resource, emit }) => {
    assertOpen(resource.row);
    const now = new Date().toISOString();
    const c = schema.changeRequests;
    const [row] = await tx
      .update(c)
      .set({ status: 'closed', closedAt: now, updatedAt: now, headCommitId: resource.head })
      .where(eq(c.id, resource.row.id))
      .returning();
    const details = await detailsOf(tx, { ...resource, row: row! });
    emit(changeRequestEvent('change-request.closed', resource.repository.name, details));
    return details;
  },
  auditDetails: (out) => ({ changeRequestId: out.id, number: out.number }),
});

// ---------------------------------------------------------------- accept

export interface AcceptChangeRequestInput extends ChangeRequestInput {
  /** One resolution per overlap with the main version. */
  resolutions?: Resolution[];
  /** The version of the request the person reviewed; CONFLICT_STALE if it has changed since. */
  expectedVersionId?: string;
  /** The main version the person saw; CONFLICT_STALE if it has moved since. */
  expectedMainVersionId?: string;
  message?: string;
}

/**
 * Accepts a change request into the main version (acceptChangeRequest, cr.merge). Refused with
 * APPROVALS_MISSING until it holds the approvals the repository requires for its latest version and
 * nobody who may approve has asked for changes, and with MERGE_CONFLICTS while an overlap with the
 * main version has no resolution. Then, in one transaction: commitMerge moves the main version,
 * checkEntries applies the repository's rules to the merged result (a breach rolls everything
 * back), recordCommitProvenance records the new version, and the request is marked accepted.
 */
export const acceptChangeRequest = defineService<
  AcceptChangeRequestInput,
  ChangeRequestResource,
  AcceptedChangeRequest
>({
  action: 'cr.merge',
  input: {
    type: 'object',
    required: ['repositoryId', 'number'],
    additionalProperties: false,
    properties: {
      ...REQUEST_PROPERTIES,
      resolutions: {
        type: 'array',
        items: {
          type: 'object',
          required: ['conflictId', 'choice'],
          additionalProperties: false,
          properties: {
            conflictId: { type: 'string' },
            choice: { enum: ['ours', 'theirs', 'edited'] },
            value: {},
          },
        },
      },
      expectedVersionId: HASH,
      expectedMainVersionId: HASH,
      message: { type: 'string', minLength: 1, maxLength: 2000 },
    },
  },
  load: (tx, input, actor) =>
    loadChangeRequest(tx, actor, input.repositoryId, input.number, { forUpdate: true }),
  act: async ({ tx, actor, input, resource, emit }) => {
    const { row, repository } = resource;
    assertOpen(row);
    assertActive(repository);
    if (repository.kind === 'brain')
      await authorize(tx, actor, 'brain.edit', {
        kind: 'repository',
        id: repository.id,
        orgId: repository.orgId,
      });
    if (input.expectedVersionId && input.expectedVersionId !== resource.head)
      throw new PlaybookError('CONFLICT_STALE');

    const approval = await approvalStateOf(tx, resource);
    if (approval.changesRequestedBy.length > 0 || approval.approvals < approval.required)
      throw new PlaybookError('APPROVALS_MISSING', {
        message:
          approval.changesRequestedBy.length > 0
            ? 'A reviewer has asked for changes to this change request.'
            : undefined,
        details: {
          required: approval.required,
          approvals: approval.approvals,
          changesRequested: approval.changesRequestedBy.length,
        },
      });

    const main = (await refHead(tx, repository.id, 'main'))!;
    if (input.expectedMainVersionId && input.expectedMainVersionId !== main)
      throw new PlaybookError('CONFLICT_STALE');
    if (await isAncestor(tx, repository.id, resource.head, main))
      throw validationError([
        {
          field: '/number',
          code: 'invalid',
          message: 'The main version already has every change in this change request.',
        },
      ]);

    const registry = await registryFor(tx);
    const scope = await openRepository(tx, repository.id);
    const mainVersion = await readVersion(tx, repository.id, main);
    const { commit } = await commitMerge(tx, scope, {
      ref: 'main',
      ours: main,
      theirs: resource.head,
      resolutions: input.resolutions ?? [],
      registry,
      isCompanyPrivate: (e) => isCompanyPrivateEntry(registry, e),
      author: actor,
      message: input.message ?? `Accepted change request #${row.number}: ${row.title}`,
      related: { changeRequestId: row.id },
    });
    const merged = await readVersion(tx, repository.id, commit.id);
    const changed = changedEntryIds(merged.tree, mainVersion.tree);
    // The repository's own rules (one entry of a singleton type, types allowed in this kind,
    // attached files) apply to the merged whole. A breach rolls back the merge.
    await checkEntries(
      tx,
      actor,
      registry,
      repository,
      new Map(Object.entries(merged.entries)),
      changed,
    );
    await recordCommitProvenance(tx, scope, commit);
    // Lifecycle rule 3: an automation whose entry, or an entry it is based on, changed here needs
    // approval again.
    await returnAutomationsToDraft(tx, actor, {
      repositoryId: repository.id,
      entryIds: [
        ...changed,
        ...Object.keys(mainVersion.tree.entries).filter((id) => !(id in merged.tree.entries)),
      ],
      reason: 'edited',
    });

    const now = new Date().toISOString();
    const c = schema.changeRequests;
    const [updated] = await tx
      .update(c)
      .set({
        status: 'merged',
        headCommitId: resource.head,
        mergedCommitId: commit.id,
        mergedBy: actor.id,
        mergedAt: now,
        updatedAt: now,
      })
      .where(eq(c.id, row.id))
      .returning();
    const changeRequest = await detailsOf(tx, { ...resource, row: updated! });
    emit(changeRequestEvent('change-request.merged', repository.name, changeRequest));
    return {
      version: {
        id: commit.id,
        parents: commit.parents,
        author: commit.author,
        message: commit.message,
        createdAt: commit.createdAt,
        kind: commit.kind,
      },
      changeRequest,
      changedEntryIds: changed,
      provenance: commit.provenance,
    };
  },
  provenance: (out, { resource }) => ({
    repositoryKind: resource.repository.kind,
    changedEntryIds: out.changedEntryIds,
    records: out.provenance,
  }),
  auditDetails: (out) => ({
    changeRequestId: out.changeRequest.id,
    number: out.changeRequest.number,
    versionId: out.version.id,
    changed: out.changedEntryIds.length,
  }),
});
