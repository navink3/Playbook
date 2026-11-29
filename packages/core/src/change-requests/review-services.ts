/**
 * Reviews and comments on change requests (Review, ReviewComment, cr.review, cr.comment).
 *
 * Reviewing is for the target organisation's owners, admins and approvers, never the request's
 * authors (the N cell: the creator, the person an agent acted for, the draft's owner and everyone
 * whose versions the request brings in) and never an AI agent (AGENT_FORBIDDEN). A review is
 * given on the request's latest version and counts only for it.
 *
 * Anyone in the target organisation may comment, on the request or on one change (an entry, or
 * one of its fields). A contributor comments on its own contribution through
 * contribution.comment, in the same transaction as the audit rows.
 */
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  PlaybookError,
  validationError,
  type Actor,
  type ReviewComment,
  type ReviewDecision,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import { changedEntryIds, findMergeBase, readVersion } from '@playbook/vcs';
import { defineService } from '../service/index.js';
import {
  REQUEST_PROPERTIES,
  contributorPlan,
  type ChangeRequestInput,
} from './change-request-services.js';
import {
  assertOpen,
  loadChangeRequest,
  refHead,
  reviewRows,
  type ChangeRequestResource,
} from './load.js';
import { toComment, toReview, type CommentRow, type ReviewView } from './model.js';

const HASH = { type: 'string', pattern: '^[0-9a-f]{64}$' } as const;
const BODY = { type: 'string', minLength: 1, maxLength: 20000 } as const;
const REQUEST_INPUT = {
  type: 'object',
  required: ['repositoryId', 'number'],
  additionalProperties: false,
  properties: REQUEST_PROPERTIES,
} as const;

// ---------------------------------------------------------------- reviews

export interface CreateReviewInput extends ChangeRequestInput {
  decision: ReviewDecision;
  body?: string;
  /** The version of the request the reviewer looked at; CONFLICT_STALE if it has changed since. */
  expectedVersionId?: string;
}

/**
 * Approves a change request, asks for changes, or leaves a review comment (cr.review). The review
 * is recorded against the request's latest version: an approval counts only while the request stays
 * at that version (approvals-on-head).
 */
export const createReview = defineService<CreateReviewInput, ChangeRequestResource, ReviewView>({
  action: 'cr.review',
  input: {
    type: 'object',
    required: ['repositoryId', 'number', 'decision'],
    additionalProperties: false,
    properties: {
      ...REQUEST_PROPERTIES,
      decision: { enum: ['approve', 'request-changes', 'comment'] },
      body: { type: 'string', maxLength: 20000 },
      expectedVersionId: HASH,
    },
  },
  load: (tx, input, actor) =>
    loadChangeRequest(tx, actor, input.repositoryId, input.number, { forUpdate: true }),
  act: async ({ tx, actor, input, resource }) => {
    assertOpen(resource.row);
    if (input.expectedVersionId && input.expectedVersionId !== resource.head)
      throw new PlaybookError('CONFLICT_STALE');
    const c = schema.changeRequests;
    if (resource.row.headCommitId !== resource.head)
      await tx
        .update(c)
        .set({ headCommitId: resource.head, updatedAt: new Date().toISOString() })
        .where(eq(c.id, resource.row.id));
    const [row] = await tx
      .insert(schema.reviews)
      .values({
        changeRequestId: resource.row.id,
        orgId: resource.row.orgId,
        contributorOrgId: resource.row.contributorOrgId,
        reviewerId: actor.id,
        decision: input.decision,
        body: input.body ?? null,
        headCommitId: resource.head,
      })
      .returning();
    return toReview(row!, resource.head);
  },
  auditDetails: (out, { resource }) => ({
    changeRequestId: resource.row.id,
    number: resource.row.number,
    reviewId: out.id,
    decision: out.decision,
  }),
});

/** Every review of a change request, oldest first, each marked current when it counts (cr.view). */
export const listReviews = defineService<ChangeRequestInput, ChangeRequestResource, ReviewView[]>({
  action: 'cr.view',
  input: REQUEST_INPUT,
  load: (tx, input, actor) => loadChangeRequest(tx, actor, input.repositoryId, input.number),
  act: async ({ tx, resource }) =>
    (await reviewRows(tx, resource.row.id)).map((row) => toReview(row, resource.head)),
});

// ---------------------------------------------------------------- comments

/** The organisation each comment author acted in: the reader's own, or the other side's. */
async function authorOrganisations(
  tx: Transaction,
  actor: Actor,
  resource: ChangeRequestResource,
  rows: CommentRow[],
): Promise<Map<string, string>> {
  const personOf = (row: CommentRow) => row.onBehalfOf ?? row.authorId;
  const people = [...new Set(rows.map(personOf))];
  const m = schema.member;
  const own = new Set(
    people.length === 0
      ? []
      : (
          await tx
            .select({ userId: m.userId })
            .from(m)
            .where(and(eq(m.organizationId, actor.orgId), inArray(m.userId, people)))
        ).map((r) => r.userId),
  );
  const other =
    actor.orgId === resource.row.orgId
      ? (resource.row.contributorOrgId ?? resource.row.orgId)
      : resource.row.orgId;
  return new Map(rows.map((row) => [row.id, own.has(personOf(row)) ? actor.orgId : other]));
}

export interface CreateCommentInput extends ChangeRequestInput {
  body: string;
  /** Comment on one change: the entry. */
  entryId?: string;
  /** And, optionally, one of its fields (/steps). */
  fieldPath?: string;
}

/** The entries a change request changes, from where it started to its latest version. */
async function changedEntries(
  tx: Transaction,
  resource: ChangeRequestResource,
): Promise<Set<string>> {
  const repositoryId = resource.row.targetRepositoryId;
  const ours =
    resource.row.status === 'merged'
      ? resource.row.baseCommitId
      : ((await refHead(tx, repositoryId, 'main')) ?? resource.row.baseCommitId);
  const base = await findMergeBase(tx, repositoryId, ours, resource.head);
  const head = await readVersion(tx, repositoryId, resource.head);
  const ids = new Set(changedEntryIds(head.tree, base.tree));
  for (const id of Object.keys(base.tree.entries)) if (!(id in head.tree.entries)) ids.add(id);
  return ids;
}

/**
 * Comments on a change request, or on one change in it (cr.comment). In the target organisation a
 * comment on a change must name an entry the request changes. A contributor comments on its own
 * contribution through contribution.comment.
 */
export const createComment = defineService<
  CreateCommentInput,
  ChangeRequestResource,
  ReviewComment
>({
  action: 'cr.comment',
  input: {
    type: 'object',
    required: ['repositoryId', 'number', 'body'],
    additionalProperties: false,
    properties: {
      ...REQUEST_PROPERTIES,
      body: BODY,
      entryId: { type: 'string', minLength: 1, maxLength: 200 },
      fieldPath: { type: 'string', pattern: '^/[^/]+$' },
    },
  },
  crossOrg: contributorPlan('contribution.comment'),
  load: (tx, input, actor) => loadChangeRequest(tx, actor, input.repositoryId, input.number),
  act: async ({ tx, actor, input, resource }) => {
    if (input.fieldPath && !input.entryId)
      throw validationError([
        { field: '/entryId', code: 'required', message: 'Say which entry the field belongs to.' },
      ]);
    if (
      input.entryId &&
      resource.inTarget &&
      !(await changedEntries(tx, resource)).has(input.entryId)
    )
      throw validationError([
        {
          field: '/entryId',
          code: 'invalid-reference',
          message: 'This change request does not change that entry.',
        },
      ]);
    const [row] = await tx
      .insert(schema.reviewComments)
      .values({
        changeRequestId: resource.row.id,
        orgId: resource.row.orgId,
        contributorOrgId: resource.row.contributorOrgId,
        authorKind: actor.kind,
        authorId: actor.id,
        onBehalfOf: actor.onBehalfOf ?? null,
        entryId: input.entryId ?? null,
        fieldPath: input.fieldPath ?? null,
        body: input.body,
      })
      .returning();
    return toComment(row!, actor.orgId);
  },
  auditDetails: (out, { resource }) => ({
    changeRequestId: resource.row.id,
    number: resource.row.number,
    commentId: out.id,
  }),
});

/** Every comment on a change request, oldest first (cr.view). */
export const listComments = defineService<
  ChangeRequestInput,
  ChangeRequestResource,
  ReviewComment[]
>({
  action: 'cr.view',
  input: REQUEST_INPUT,
  load: (tx, input, actor) => loadChangeRequest(tx, actor, input.repositoryId, input.number),
  act: async ({ tx, actor, resource }) => {
    const k = schema.reviewComments;
    const rows = await tx
      .select()
      .from(k)
      .where(eq(k.changeRequestId, resource.row.id))
      .orderBy(asc(k.createdAt), asc(k.id));
    const orgs = await authorOrganisations(tx, actor, resource, rows);
    return rows.map((row) => toComment(row, orgs.get(row.id)!));
  },
});

export interface ResolveCommentInput extends ChangeRequestInput {
  commentId: string;
}

/**
 * Marks a comment as dealt with (cr.comment), in the target organisation. Resolving it again
 * changes nothing.
 */
export const resolveComment = defineService<
  ResolveCommentInput,
  ChangeRequestResource,
  ReviewComment
>({
  action: 'cr.comment',
  input: {
    type: 'object',
    required: ['repositoryId', 'number', 'commentId'],
    additionalProperties: false,
    properties: { ...REQUEST_PROPERTIES, commentId: { type: 'string', format: 'uuid' } },
  },
  load: (tx, input, actor) => loadChangeRequest(tx, actor, input.repositoryId, input.number),
  act: async ({ tx, actor, input, resource }) => {
    if (!resource.inTarget)
      throw new PlaybookError('FORBIDDEN', {
        message: 'Only the organisation that received the change request can resolve comments.',
      });
    const k = schema.reviewComments;
    const where = and(eq(k.id, input.commentId), eq(k.changeRequestId, resource.row.id));
    const [existing] = await tx.select().from(k).where(where).limit(1);
    if (!existing) throw new PlaybookError('NOT_FOUND');
    const row = existing.resolvedAt
      ? existing
      : (
          await tx.update(k).set({ resolvedAt: new Date().toISOString() }).where(where).returning()
        )[0]!;
    const orgs = await authorOrganisations(tx, actor, resource, [row]);
    return toComment(row, orgs.get(row.id)!);
  },
  auditDetails: (out, { resource }) => ({ changeRequestId: resource.row.id, commentId: out.id }),
});
