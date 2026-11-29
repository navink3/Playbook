/**
 * Ratings and reviews of playbooks (Reviews). A review is a company's verdict on a playbook it has
 * forked: one per company and playbook, 1 to 5 stars and optional text, about the release its fork
 * is on. The writer chooses whether the company and the writer are named; only what is shown is
 * stored. The publisher may reply once under each review; operators may hide one that breaks the
 * rules. Reading is repo.view on the playbook; row-level security decides which reviews a reader
 * sees (hidden ones only by their company and operators), and refuses a review without the
 * company's own fork of the playbook.
 */
import { and, desc, eq, inArray, sql, type AnyColumn } from 'drizzle-orm';
import {
  PlaybookError,
  validationError,
  type Actor,
  type ValidationIssue,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import { can } from '../access/index.js';
import { readIndustries } from '../industry/industries.js';
import { operatorConsole, recordPlatformAudit } from '../operators/access.js';
import { loadRepository, type RepositoryResource } from '../repositories/load.js';
import { iso } from '../runs/rows.js';
import { defineService } from '../service/index.js';
import {
  MAX_LISTED_REVIEWS,
  MAX_RATING,
  MAX_REPLY_TEXT,
  MAX_REVIEW_TEXT,
  MIN_RATING,
  type PlaybookReview,
  type ReviewSummary,
  type WhyNoReview,
} from './model.js';

const UUID = { type: 'string', format: 'uuid' } as const;
const RATING = { type: 'integer', minimum: MIN_RATING, maximum: MAX_RATING } as const;

const pr = schema.playbookReviews;
const rp = schema.playbookReviewReplies;
const pm = schema.playbookReviewModeration;
const rel = schema.releases;

type RepositoryRow = RepositoryResource['row'];

function issue(field: string, message: string): ValidationIssue {
  return { field, code: 'invalid', message };
}

/** Whether a repository is a playbook that can be reviewed: released knowledge, not a fork. */
async function reviewable(tx: Transaction, row: RepositoryRow): Promise<boolean> {
  if (row.kind !== 'knowledge' || row.forkOfRepositoryId) return false;
  const [release] = await tx
    .select({ id: rel.id })
    .from(rel)
    .where(eq(rel.repositoryId, row.id))
    .limit(1);
  return !!release;
}

/** The actor's company's fork of a playbook, and the release it is on. */
async function ownFork(
  tx: Transaction,
  actor: Actor,
  repositoryId: string,
): Promise<{ id: string; releaseId: string } | null> {
  const r = schema.repositories;
  const [fork] = await tx
    .select({ id: r.id, forkedReleaseId: r.forkOfReleaseId })
    .from(r)
    .where(and(eq(r.orgId, actor.orgId), eq(r.forkOfRepositoryId, repositoryId)))
    .orderBy(r.createdAt, r.id)
    .limit(1);
  if (!fork) return null;
  const a = schema.forkAdoptions;
  const [adoption] = await tx
    .select({ current: a.currentReleaseId })
    .from(a)
    .where(eq(a.forkRepositoryId, fork.id))
    .limit(1);
  const releaseId = adoption?.current ?? fork.forkedReleaseId;
  return releaseId ? { id: fork.id, releaseId } : null;
}

/** "A company in retail", from an industry's label. */
function companyIn(label: string | undefined): string {
  if (!label) return 'A company on Playbook';
  const lower = /^[A-Z][a-z]/.test(label) ? label[0]!.toLowerCase() + label.slice(1) : label;
  return `A company in ${lower}`;
}

function writerLabel(
  named: boolean,
  companyName: string | null,
  writerName: string | null,
  industryLabel: string | undefined,
): string {
  if (named && companyName) return writerName ? `${writerName}, ${companyName}` : companyName;
  return companyIn(industryLabel);
}

/** Reviews of one playbook as the actor may read them, newest first. */
async function readReviews(
  tx: Transaction,
  actor: Actor,
  repositoryId: string,
  filter: { reviewId?: string; rating?: number } = {},
): Promise<PlaybookReview[]> {
  const rows = await tx
    .select({
      review: pr,
      version: rel.version,
      reply: { text: rp.body, createdAt: rp.createdAt, updatedAt: rp.updatedAt },
      hidden: { reason: pm.reason, at: pm.hiddenAt },
    })
    .from(pr)
    .innerJoin(rel, eq(rel.id, pr.releaseId))
    .leftJoin(rp, eq(rp.reviewId, pr.id))
    .leftJoin(pm, eq(pm.reviewId, pr.id))
    .where(
      and(
        eq(pr.repositoryId, repositoryId),
        filter.reviewId ? eq(pr.id, filter.reviewId) : undefined,
        filter.rating ? eq(pr.rating, filter.rating) : undefined,
      ),
    )
    .orderBy(desc(pr.updatedAt), desc(pr.id))
    .limit(MAX_LISTED_REVIEWS);
  if (rows.length === 0) return [];
  const industries = new Map(
    (await readIndustries(tx, { includeDeprecated: true })).map((i) => [i.code, i.label]),
  );
  return rows.map(({ review, version, reply, hidden }) => {
    const industry = review.industryCode ?? undefined;
    return {
      id: review.id,
      repositoryId: review.repositoryId,
      rating: review.rating,
      ...(review.body ? { text: review.body } : {}),
      release: { id: review.releaseId, version },
      writer: {
        label: writerLabel(
          review.showNames,
          review.companyName,
          review.writerName,
          industry ? industries.get(industry) : undefined,
        ),
        named: review.showNames,
        ...(review.showNames && review.companyName ? { companyName: review.companyName } : {}),
        ...(review.showNames && review.writerName ? { writerName: review.writerName } : {}),
        ...(industry ? { industry } : {}),
      },
      ...(reply?.text
        ? {
            reply: {
              text: reply.text,
              createdAt: iso(reply.createdAt)!,
              updatedAt: iso(reply.updatedAt)!,
            },
          }
        : {}),
      ...(hidden?.reason ? { hidden: { reason: hidden.reason, at: iso(hidden.at)! } } : {}),
      mine: review.orgId === actor.orgId,
      createdAt: iso(review.createdAt)!,
      updatedAt: iso(review.updatedAt)!,
    };
  });
}

async function oneReview(
  tx: Transaction,
  actor: Actor,
  repositoryId: string,
  reviewId: string,
): Promise<PlaybookReview> {
  const [found] = await readReviews(tx, actor, repositoryId, { reviewId });
  if (!found) throw new PlaybookError('NOT_FOUND');
  return found;
}

/** The review row a reader can see, by id, within one playbook. */
async function reviewRow(tx: Transaction, repositoryId: string, reviewId: string) {
  const [row] = await tx
    .select()
    .from(pr)
    .where(and(eq(pr.id, reviewId), eq(pr.repositoryId, repositoryId)))
    .limit(1);
  if (!row) throw new PlaybookError('NOT_FOUND');
  return row;
}

/** Why the actor may not review a playbook, or undefined when it may. */
async function whyNoReview(
  tx: Transaction,
  actor: Actor,
  resource: RepositoryResource,
): Promise<WhyNoReview | undefined> {
  if (!(await reviewable(tx, resource.row))) return 'not-a-playbook';
  if (resource.orgId === actor.orgId) return 'own-playbook';
  if (!(await can(tx, actor, 'review.write', resource)).allowed) return 'role';
  if (!(await ownFork(tx, actor, resource.id))) return 'no-fork';
  return undefined;
}

// ------------------------------------------------------------ reading

/** How the companies that use a playbook rate it (getReviewSummary). */
export const getReviewSummary = defineService<
  { repositoryId: string },
  RepositoryResource,
  ReviewSummary
>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, resource }) => {
    const counted = await tx
      .select({ rating: pr.rating, n: sql<number>`count(*)::int` })
      .from(pr)
      .where(and(eq(pr.repositoryId, resource.id), sql`not public.rls_review_hidden(${pr.id})`))
      .groupBy(pr.rating);
    const byRating = { '1': 0, '2': 0, '3': 0, '4': 0, '5': 0 };
    let count = 0;
    let sum = 0;
    for (const c of counted) {
      byRating[String(c.rating) as keyof typeof byRating] = c.n;
      count += c.n;
      sum += c.n * c.rating;
    }
    const mine = (await readReviews(tx, actor, resource.id)).find((r) => r.mine);
    const whyNot = await whyNoReview(tx, actor, resource);
    return {
      repositoryId: resource.id,
      count,
      ...(count > 0 ? { average: Math.round((sum / count) * 10) / 10 } : {}),
      byRating,
      ...(mine ? { mine } : {}),
      reviewable: whyNot !== 'not-a-playbook',
      mayReview: whyNot === undefined,
      ...(whyNot ? { whyNot } : {}),
    };
  },
  auditDetails: (out) => ({ repositoryId: out.repositoryId, count: out.count }),
});

export interface ListPlaybookReviewsInput {
  repositoryId: string;
  /** Only reviews with this many stars. */
  rating?: number;
}

/** Reviews of a playbook, newest first, each with its reply (listPlaybookReviews). */
export const listPlaybookReviews = defineService<
  ListPlaybookReviewsInput,
  RepositoryResource,
  PlaybookReview[]
>({
  action: 'repo.view',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID, rating: RATING },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: ({ tx, actor, resource, input }) =>
    readReviews(tx, actor, resource.id, input.rating ? { rating: input.rating } : {}),
  auditDetails: (out, { input }) => ({ repositoryId: input.repositoryId, count: out.length }),
});

// ------------------------------------------------------------ the company's own review

export interface SaveMyReviewInput {
  repositoryId: string;
  rating: number;
  text?: string;
  showNames: boolean;
}

/**
 * Writes or replaces the actor's company's review of a playbook it has forked (saveMyReview), about
 * the release its fork is on. The publisher's owners and admins are told.
 */
export const saveMyReview = defineService<SaveMyReviewInput, RepositoryResource, PlaybookReview>({
  action: 'review.write',
  input: {
    type: 'object',
    required: ['repositoryId', 'rating', 'showNames'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      rating: RATING,
      text: { type: 'string', maxLength: MAX_REVIEW_TEXT },
      showNames: { type: 'boolean' },
    },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, input, resource, emit }) => {
    if (!(await reviewable(tx, resource.row)))
      throw validationError([
        issue(
          '/repositoryId',
          'Only a released playbook can be reviewed, not a fork or a repository with no release.',
        ),
      ]);
    if (resource.orgId === actor.orgId)
      throw validationError([issue('/repositoryId', 'You cannot review your own playbook.')]);
    const fork = await ownFork(tx, actor, resource.id);
    if (!fork)
      throw new PlaybookError('FORBIDDEN', {
        message:
          'Only a company that uses this playbook can review it. Fork it first, then review it.',
      });

    const o = schema.organization;
    const [company] = await tx
      .select({ name: o.name })
      .from(o)
      .where(eq(o.id, actor.orgId))
      .limit(1);
    const s = schema.organizationSettings;
    const [settings] = await tx
      .select({ industry: s.industryCode })
      .from(s)
      .where(eq(s.orgId, actor.orgId))
      .limit(1);
    const u = schema.user;
    const [writer] = await tx.select({ name: u.name }).from(u).where(eq(u.id, actor.id)).limit(1);
    const text = input.text?.trim() || null;
    const values = {
      forkRepositoryId: fork.id,
      releaseId: fork.releaseId,
      rating: input.rating,
      body: text,
      showNames: input.showNames,
      companyName: input.showNames ? (company?.name ?? null) : null,
      writerName: input.showNames ? (writer?.name ?? null) : null,
      industryCode: settings?.industry ?? null,
      writtenBy: actor.id,
      updatedAt: new Date().toISOString(),
    };
    const [saved] = await tx
      .insert(pr)
      .values({ orgId: actor.orgId, repositoryId: resource.id, ...values })
      .onConflictDoUpdate({ target: [pr.orgId, pr.repositoryId], set: values })
      .returning({ id: pr.id });
    const review = await oneReview(tx, actor, resource.id, saved!.id);
    emit({
      name: 'review.posted',
      subject: { kind: 'repository', id: resource.id },
      payload: {
        repositoryId: resource.id,
        repositoryName: resource.row.name,
        rating: input.rating,
        companyLabel: review.writer.label,
      },
    });
    return review;
  },
  auditDetails: (out) => ({
    repositoryId: out.repositoryId,
    reviewId: out.id,
    rating: out.rating,
    named: out.writer.named,
  }),
});

/** Removes the actor's company's review of a playbook, and its reply (deleteMyReview). */
export const deleteMyReview = defineService<
  { repositoryId: string },
  RepositoryResource,
  { removed: true }
>({
  action: 'review.write',
  input: {
    type: 'object',
    required: ['repositoryId'],
    additionalProperties: false,
    properties: { repositoryId: UUID },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, resource }) => {
    const removed = await tx
      .delete(pr)
      .where(and(eq(pr.orgId, actor.orgId), eq(pr.repositoryId, resource.id)))
      .returning({ id: pr.id });
    if (removed.length === 0) throw new PlaybookError('NOT_FOUND');
    return { removed: true as const };
  },
  auditDetails: (_out, { input }) => ({ repositoryId: input.repositoryId }),
});

// ------------------------------------------------------------ the publisher's reply

export interface ReplyToReviewInput {
  repositoryId: string;
  reviewId: string;
  text: string;
}

/**
 * The publisher's one public reply under a review of its playbook (replyToReview): writes it or
 * replaces it. The company that wrote the review is told.
 */
export const replyToReview = defineService<ReplyToReviewInput, RepositoryResource, PlaybookReview>({
  action: 'review.reply',
  input: {
    type: 'object',
    required: ['repositoryId', 'reviewId', 'text'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      reviewId: UUID,
      text: { type: 'string', minLength: 1, maxLength: MAX_REPLY_TEXT },
    },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, input, resource, emit }) => {
    const review = await reviewRow(tx, resource.id, input.reviewId);
    const text = input.text.trim();
    if (!text) throw validationError([issue('/text', 'Write a reply first.')]);
    const values = { body: text, writtenBy: actor.id, updatedAt: new Date().toISOString() };
    await tx
      .insert(rp)
      .values({ orgId: actor.orgId, reviewId: review.id, ...values })
      .onConflictDoUpdate({ target: rp.reviewId, set: values });
    emit({
      name: 'review.replied',
      orgId: review.orgId,
      subject: { kind: 'repository', id: resource.id },
      payload: {
        repositoryId: resource.id,
        repositoryName: resource.row.name,
        authorId: review.writtenBy,
      },
    });
    return oneReview(tx, actor, resource.id, review.id);
  },
  auditDetails: (out) => ({ repositoryId: out.repositoryId, reviewId: out.id }),
});

/** Removes the publisher's reply to a review (deleteReviewReply). */
export const deleteReviewReply = defineService<
  { repositoryId: string; reviewId: string },
  RepositoryResource,
  { removed: true }
>({
  action: 'review.reply',
  input: {
    type: 'object',
    required: ['repositoryId', 'reviewId'],
    additionalProperties: false,
    properties: { repositoryId: UUID, reviewId: UUID },
  },
  load: (tx, input) => loadRepository(tx, input.repositoryId),
  act: async ({ tx, actor, input, resource }) => {
    const review = await reviewRow(tx, resource.id, input.reviewId);
    const removed = await tx
      .delete(rp)
      .where(and(eq(rp.reviewId, review.id), eq(rp.orgId, actor.orgId)))
      .returning({ id: rp.id });
    if (removed.length === 0) throw new PlaybookError('NOT_FOUND');
    return { removed: true as const };
  },
  auditDetails: (_out, { input }) => ({
    repositoryId: input.repositoryId,
    reviewId: input.reviewId,
  }),
});

// ------------------------------------------------------------ operators

export interface HideReviewInput {
  repositoryId: string;
  reviewId: string;
  reason: string;
}

/**
 * Hides a review that breaks the rules (hideReview), operators only. Left out of every list and
 * count except for the company that wrote it, which sees the reason.
 */
export const hideReview = defineService<
  HideReviewInput,
  NonNullable<Awaited<ReturnType<typeof operatorConsole>>>,
  PlaybookReview
>({
  action: 'operator.moderate-reviews',
  resourceKind: 'review',
  input: {
    type: 'object',
    required: ['repositoryId', 'reviewId', 'reason'],
    additionalProperties: false,
    properties: {
      repositoryId: UUID,
      reviewId: UUID,
      reason: { type: 'string', minLength: 1, maxLength: 500 },
    },
  },
  load: (tx, input) => operatorConsole(tx, 'review', input.reviewId),
  act: async ({ tx, actor, input }) => {
    const review = await reviewRow(tx, input.repositoryId, input.reviewId);
    const reason = input.reason.trim();
    if (!reason) throw validationError([issue('/reason', 'Say why the review is hidden.')]);
    const values = { reason, hiddenBy: actor.id, hiddenAt: new Date().toISOString() };
    await tx
      .insert(pm)
      .values({ reviewId: review.id, orgId: actor.orgId, ...values })
      .onConflictDoUpdate({ target: pm.reviewId, set: { ...values, orgId: actor.orgId } });
    await recordPlatformAudit(tx, actor, {
      action: 'operator.moderate-reviews',
      resourceKind: 'review',
      resourceId: review.id,
      details: { repositoryId: review.repositoryId, hidden: true },
    });
    return oneReview(tx, actor, input.repositoryId, review.id);
  },
  auditDetails: (out) => ({ repositoryId: out.repositoryId, reviewId: out.id, hidden: true }),
});

/** Shows a hidden review again (showReview), operators only. */
export const showReview = defineService<
  { repositoryId: string; reviewId: string },
  NonNullable<Awaited<ReturnType<typeof operatorConsole>>>,
  PlaybookReview
>({
  action: 'operator.moderate-reviews',
  resourceKind: 'review',
  input: {
    type: 'object',
    required: ['repositoryId', 'reviewId'],
    additionalProperties: false,
    properties: { repositoryId: UUID, reviewId: UUID },
  },
  load: (tx, input) => operatorConsole(tx, 'review', input.reviewId),
  act: async ({ tx, actor, input }) => {
    const review = await reviewRow(tx, input.repositoryId, input.reviewId);
    await tx.delete(pm).where(eq(pm.reviewId, review.id));
    await recordPlatformAudit(tx, actor, {
      action: 'operator.moderate-reviews',
      resourceKind: 'review',
      resourceId: review.id,
      details: { repositoryId: review.repositoryId, hidden: false },
    });
    return oneReview(tx, actor, input.repositoryId, review.id);
  },
  auditDetails: (out) => ({ repositoryId: out.repositoryId, reviewId: out.id, hidden: false }),
});

// ------------------------------------------------------------ for the Library

/**
 * The average and number of visible reviews of each playbook, read as the actor (row-level
 * security decides which it sees). Playbooks with no review are left out.
 */
export async function ratingsOf(
  tx: Transaction,
  repositoryIds: readonly string[],
): Promise<Map<string, { average: number; count: number }>> {
  const out = new Map<string, { average: number; count: number }>();
  if (repositoryIds.length === 0) return out;
  const rows = await tx
    .select({
      repositoryId: pr.repositoryId,
      average: sql<number>`avg(${pr.rating})::float8`.mapWith(Number),
      count: sql<number>`count(*)::int`.mapWith(Number),
    })
    .from(pr)
    .where(
      and(
        inArray(pr.repositoryId, [...repositoryIds]),
        sql`not public.rls_review_hidden(${pr.id})`,
      ),
    )
    .groupBy(pr.repositoryId);
  for (const row of rows)
    out.set(row.repositoryId, { average: Math.round(row.average * 10) / 10, count: row.count });
  return out;
}

/** The SQL for a playbook's average visible rating, null without one, for ordering the Library. */
export function averageRatingOf(repositoryId: AnyColumn) {
  return sql`(select avg(x.rating) from public.playbook_reviews x
    where x.repository_id = ${repositoryId} and not public.rls_review_hidden(x.id))`;
}

/** The SQL for a playbook's number of visible reviews, for ordering the Library. */
export function reviewCountOf(repositoryId: AnyColumn) {
  return sql`(select count(*) from public.playbook_reviews x
    where x.repository_id = ${repositoryId} and not public.rls_review_hidden(x.id))`;
}
