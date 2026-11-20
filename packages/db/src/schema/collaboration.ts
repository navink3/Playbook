/** Change requests, reviews and comments (C3). Visible to the target organisation and, for contributions, the contributor. */
import { boolean, index, integer, pgTable, text, uniqueIndex } from 'drizzle-orm/pg-core';
import {
  actorKind,
  changeRequestKind,
  changeRequestStatus,
  createdAt,
  id,
  ref,
  reviewDecision,
  ts,
  updatedAt,
} from './_common.js';
import { user } from './identity.js';
import { repositories } from './repositories.js';

export const changeRequests = pgTable(
  'change_requests',
  {
    id: id(),
    /** The target repository's organisation. */
    orgId: ref('org_id').notNull(),
    number: integer('number').notNull(),
    kind: changeRequestKind('kind').notNull(),
    targetRepositoryId: ref('target_repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    targetBranch: text('target_branch').notNull().default('main'),
    sourceRef: text('source_ref').notNull(),
    baseCommitId: text('base_commit_id').notNull(),
    headCommitId: text('head_commit_id').notNull(),
    title: text('title').notNull(),
    description: text('description').notNull().default(''),
    status: changeRequestStatus('status').notNull().default('open'),
    createdByKind: actorKind('created_by_kind').notNull(),
    createdById: text('created_by_id').notNull(),
    onBehalfOf: text('on_behalf_of'),
    /** For contributions: the proposing organisation and its fork. */
    contributorOrgId: ref('contributor_org_id'),
    contributorForkId: ref('contributor_fork_id'),
    aiProposed: boolean('ai_proposed').notNull().default(false),
    mergedCommitId: text('merged_commit_id'),
    mergedBy: ref('merged_by').references(() => user.id),
    mergedAt: ts('merged_at'),
    closedAt: ts('closed_at'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('change_requests_repo_number_uq').on(t.targetRepositoryId, t.number),
    index('change_requests_contributor_idx').on(t.contributorOrgId),
  ],
);

export const reviews = pgTable(
  'reviews',
  {
    id: id(),
    changeRequestId: ref('change_request_id')
      .notNull()
      .references(() => changeRequests.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    contributorOrgId: ref('contributor_org_id'),
    reviewerId: ref('reviewer_id')
      .notNull()
      .references(() => user.id),
    decision: reviewDecision('decision').notNull(),
    body: text('body'),
    headCommitId: text('head_commit_id').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('reviews_cr_idx').on(t.changeRequestId)],
);

export const reviewComments = pgTable(
  'review_comments',
  {
    id: id(),
    changeRequestId: ref('change_request_id')
      .notNull()
      .references(() => changeRequests.id, { onDelete: 'cascade' }),
    orgId: ref('org_id').notNull(),
    contributorOrgId: ref('contributor_org_id'),
    authorKind: actorKind('author_kind').notNull(),
    authorId: text('author_id').notNull(),
    onBehalfOf: text('on_behalf_of'),
    entryId: text('entry_id'),
    fieldPath: text('field_path'),
    body: text('body').notNull(),
    resolvedAt: ts('resolved_at'),
    createdAt: createdAt(),
  },
  (t) => [index('review_comments_cr_idx').on(t.changeRequestId)],
);
