/**
 * Change requests, reviews and comments (C3). Visible to the target organisation and, for
 * contributions, the contributor. Also ratings and reviews of playbooks by the companies that use
 * them (change request 046), which are not change-request reviews.
 */
import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  index,
  integer,
  pgTable,
  smallint,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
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
import { organization, user } from './identity.js';
import { releases, repositories } from './repositories.js';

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

// ------------------------------------------------------------ ratings and reviews (CR 046)

/**
 * A company's review of a playbook it has forked: 1 to 5 stars and optional text, one per company
 * and playbook. Readable by anyone who can see the playbook unless an operator has hidden it, and
 * always by the company itself. Written by the company only, and only with its own fork of the
 * playbook (rls_is_own_fork_of). The names are stored only when the writer chose to show them, so
 * an unnamed review holds nothing that names the company beyond this row's org_id, which no
 * service returns outside it.
 */
export const playbookReviews = pgTable(
  'playbook_reviews',
  {
    id: id(),
    /** The reviewing company. */
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    /** The playbook reviewed. */
    repositoryId: ref('repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    /** The company's fork of it, which entitles it to review. */
    forkRepositoryId: ref('fork_repository_id')
      .notNull()
      .references(() => repositories.id, { onDelete: 'cascade' }),
    /** The release the fork was on when the review was written. */
    releaseId: ref('release_id')
      .notNull()
      .references(() => releases.id),
    rating: smallint('rating').notNull(),
    body: text('body'),
    /** Shown with the company's and the writer's names; otherwise as "A company in {industry}". */
    showNames: boolean('show_names').notNull().default(true),
    companyName: text('company_name'),
    writerName: text('writer_name'),
    /** The company's industry when it was written, for "A company in {industry}". */
    industryCode: text('industry_code'),
    writtenBy: ref('written_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('playbook_reviews_company_idx').on(t.orgId, t.repositoryId),
    index('playbook_reviews_repository_idx').on(t.repositoryId),
    check('playbook_reviews_rating_check', sql`rating between 1 and 5`),
    check(
      'playbook_reviews_names_check',
      sql`show_names or (company_name is null and writer_name is null)`,
    ),
  ],
);

/** The publisher's one public reply under a review of its playbook. */
export const playbookReviewReplies = pgTable(
  'playbook_review_replies',
  {
    id: id(),
    /** The publisher: the organisation that owns the reviewed playbook. */
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    reviewId: ref('review_id')
      .notNull()
      .references(() => playbookReviews.id, { onDelete: 'cascade' }),
    body: text('body').notNull(),
    writtenBy: ref('written_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('playbook_review_replies_review_idx').on(t.reviewId)],
);

/**
 * An operator hiding a review that breaks the rules, with the reason. Readable by operators and
 * by the company whose review it is; written by operators only. Deleting the row shows the
 * review again.
 */
export const playbookReviewModeration = pgTable('playbook_review_moderation', {
  reviewId: ref('review_id')
    .primaryKey()
    .references(() => playbookReviews.id, { onDelete: 'cascade' }),
  /** The operator's organisation. */
  orgId: ref('org_id')
    .notNull()
    .references(() => organization.id),
  reason: text('reason').notNull(),
  hiddenBy: ref('hidden_by')
    .notNull()
    .references(() => user.id),
  hiddenAt: ts('hidden_at').notNull().defaultNow(),
});
