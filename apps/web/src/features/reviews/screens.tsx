/**
 * The Reviews screen of a playbook (change request 046), as a server component: how the companies
 * that use it rate it, the reader's company's own review with the form to write or change it,
 * every visible review with the publisher's reply, the publisher's reply forms, and the
 * operators' hide forms.
 */
import Link from 'next/link';
import { Star } from 'lucide-react';
import {
  appDatabase,
  getReviewSummary,
  isHubOperator,
  listPlaybookReviews,
  type PlaybookReview,
  type ReviewSummary,
} from '@hub/core';
import { Badge, ButtonLink, EmptyState, PageHeader, Panel, Section, formatDate } from '../../ui';
import { roleAllows } from '../repository/labels';
import { repositoryContext } from '../repository/server';
import {
  DeleteReplyForm,
  DeleteReviewForm,
  HideReviewForm,
  ReplyForm,
  ReviewForm,
  ShowReviewForm,
} from './forms';
import { WHY_NOT_TEXT, ratingSentence, reviewsPath, starsText } from './labels';

type Params = Promise<{ id: string }>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

/** Stars as a picture, with the number in words for screen readers. */
export function Stars({ rating, className }: { rating: number; className?: string }) {
  const whole = Math.round(rating);
  return (
    <span className={`inline-flex items-center gap-1 ${className ?? ''}`}>
      <span aria-hidden className="tracking-tight text-caution">
        {'★'.repeat(whole)}
        <span className="text-line-strong">{'★'.repeat(5 - whole)}</span>
      </span>
      <span className="sr-only">{`${rating} out of 5 stars`}</span>
    </span>
  );
}

function ratingParam(params: Record<string, string | string[] | undefined>): number | undefined {
  const raw = Array.isArray(params.rating) ? params.rating[0] : params.rating;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : undefined;
}

function Distribution({ summary }: { summary: ReviewSummary }) {
  return (
    <ul className="space-y-1 text-sm" aria-label="Reviews by stars">
      {[5, 4, 3, 2, 1].map((n) => {
        const count = summary.byRating[String(n) as keyof ReviewSummary['byRating']];
        const share = summary.count > 0 ? Math.round((count / summary.count) * 100) : 0;
        return (
          <li key={n} className="flex items-center gap-2">
            <span className="w-14 shrink-0">{starsText(n)}</span>
            <span aria-hidden className="h-2 flex-1 rounded-full bg-surface-muted">
              <span className="block h-2 rounded-full bg-caution" style={{ width: `${share}%` }} />
            </span>
            <span className="w-8 shrink-0 text-right text-ink-muted">{count}</span>
          </li>
        );
      })}
    </ul>
  );
}

function ReviewCard({
  review,
  repositoryId,
  publisher,
  operator,
}: {
  review: PlaybookReview;
  repositoryId: string;
  publisher: boolean;
  operator: boolean;
}) {
  return (
    <Panel className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <Stars rating={review.rating} />
        <span className="font-medium" data-user-content>
          {review.writer.label}
        </span>
        {review.mine ? <Badge tone="neutral">Your company</Badge> : null}
        {review.hidden ? <Badge tone="caution">Hidden</Badge> : null}
      </div>
      <p className="text-sm text-ink-muted">
        About version {review.release.version}, {formatDate(review.updatedAt)}
      </p>
      {review.text ? (
        <p className="whitespace-pre-line text-base" data-user-content>
          {review.text}
        </p>
      ) : null}
      {review.hidden ? (
        <p className="text-sm text-caution">
          Hidden by the Hub on {formatDate(review.hidden.at)}:{' '}
          <span data-user-content>{review.hidden.reason}</span>
        </p>
      ) : null}
      {review.reply ? (
        <div className="space-y-1 rounded-md border border-line bg-surface-muted/40 p-3">
          <p className="text-sm font-medium">Reply from the publisher</p>
          <p className="whitespace-pre-line text-sm" data-user-content>
            {review.reply.text}
          </p>
        </div>
      ) : null}
      {publisher ? (
        <details className="rounded-md border border-line p-3">
          <summary className="cursor-pointer text-sm font-medium">
            {review.reply ? 'Change your reply' : 'Reply to this review'}
          </summary>
          <div className="space-y-3 pt-3">
            <ReplyForm
              repositoryId={repositoryId}
              reviewId={review.id}
              {...(review.reply ? { current: review.reply.text } : {})}
            />
            {review.reply ? (
              <DeleteReplyForm repositoryId={repositoryId} reviewId={review.id} />
            ) : null}
          </div>
        </details>
      ) : null}
      {operator ? (
        review.hidden ? (
          <ShowReviewForm repositoryId={repositoryId} reviewId={review.id} />
        ) : (
          <details className="rounded-md border border-line p-3">
            <summary className="cursor-pointer text-sm font-medium">Hide this review</summary>
            <div className="pt-3">
              <HideReviewForm repositoryId={repositoryId} reviewId={review.id} />
            </div>
          </details>
        )
      ) : null}
    </Panel>
  );
}

export async function ReviewsScreen({
  params,
  searchParams,
}: {
  params: Params;
  searchParams: SearchParams;
}) {
  const { id } = await params;
  const filter = ratingParam(await searchParams);
  const ctx = await repositoryContext(id);
  const repositoryId = ctx.repository.id;
  const db = appDatabase();
  const [summary, reviews, operator] = await Promise.all([
    getReviewSummary(db, ctx.actor, { repositoryId }),
    listPlaybookReviews(db, ctx.actor, { repositoryId, ...(filter ? { rating: filter } : {}) }),
    isHubOperator(db, ctx.actor),
  ]);
  const publisher = !ctx.outsider && roleAllows(ctx.organisation.role, 'reviewReply');
  const mine = summary.mine;

  return (
    <>
      <PageHeader
        title="Reviews"
        description="What companies that use this playbook think of it. Only a company with its own fork can review it, once."
      />
      {!summary.reviewable ? (
        <EmptyState
          icon={<Star />}
          title="This repository is not reviewed"
          explanation={WHY_NOT_TEXT['not-a-playbook']}
        />
      ) : (
        <div className="space-y-8">
          <Panel className="grid gap-4 md:grid-cols-[auto_1fr] md:items-center">
            <div className="space-y-1">
              {summary.average !== undefined ? (
                <Stars rating={summary.average} className="text-2xl" />
              ) : null}
              <p className="text-base font-medium">{ratingSentence(summary)}</p>
            </div>
            <Distribution summary={summary} />
          </Panel>

          {ctx.outsider ? (
            <Section title="Your company’s review">
              {mine && !summary.mayReview ? (
                <ReviewCard
                  review={mine}
                  repositoryId={repositoryId}
                  publisher={false}
                  operator={false}
                />
              ) : null}
              {summary.mayReview ? (
                <Panel className="space-y-4">
                  {mine?.hidden ? (
                    <p className="text-sm text-caution">
                      The Hub has hidden your review:{' '}
                      <span data-user-content>{mine.hidden.reason}</span>. It stays hidden until the
                      Hub shows it again, even if you change it.
                    </p>
                  ) : null}
                  <ReviewForm
                    repositoryId={repositoryId}
                    companyName={ctx.organisation.name}
                    {...(mine
                      ? {
                          current: {
                            rating: mine.rating,
                            ...(mine.text ? { text: mine.text } : {}),
                            named: mine.writer.named,
                          },
                        }
                      : {})}
                  />
                  {mine ? <DeleteReviewForm repositoryId={repositoryId} /> : null}
                </Panel>
              ) : summary.whyNot ? (
                <div className="space-y-2">
                  <p className="text-base text-ink-muted">{WHY_NOT_TEXT[summary.whyNot]}</p>
                  {summary.whyNot === 'no-fork' && roleAllows(ctx.organisation.role, 'repoFork') ? (
                    <ButtonLink href={`/repositories/${encodeURIComponent(repositoryId)}/fork`}>
                      Fork this playbook
                    </ButtonLink>
                  ) : null}
                </div>
              ) : null}
            </Section>
          ) : null}

          <Section
            title="All reviews"
            description={
              publisher
                ? 'You can reply once under each review. Your reply is public.'
                : 'Newest first.'
            }
          >
            <nav aria-label="Stars" className="flex flex-wrap gap-2 text-sm">
              {[undefined, 5, 4, 3, 2, 1].map((n) => (
                <Link
                  key={n ?? 'all'}
                  href={n ? `${reviewsPath(repositoryId)}?rating=${n}` : reviewsPath(repositoryId)}
                  aria-current={n === filter ? 'true' : undefined}
                  className={
                    n === filter
                      ? 'rounded-md border border-accent bg-accent-soft px-2 py-1 font-medium text-accent-ink'
                      : 'rounded-md border border-line px-2 py-1 text-accent'
                  }
                >
                  {n ? starsText(n) : 'All'}
                </Link>
              ))}
            </nav>
            {reviews.length === 0 ? (
              <EmptyState
                icon={<Star />}
                title={filter ? 'No reviews with these stars' : 'No reviews yet'}
                explanation={
                  filter
                    ? 'Choose other stars above.'
                    : 'When a company that uses this playbook reviews it, the review appears here.'
                }
              />
            ) : (
              <ul className="space-y-4" aria-label="Reviews">
                {reviews.map((r) => (
                  <li key={r.id}>
                    <ReviewCard
                      review={r}
                      repositoryId={repositoryId}
                      publisher={publisher}
                      operator={operator}
                    />
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </div>
      )}
    </>
  );
}
