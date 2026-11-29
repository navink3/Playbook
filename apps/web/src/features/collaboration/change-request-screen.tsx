/**
 * One change request: what it proposes, in plain language and entry by entry; where it stands
 * with its reviewers; reviews and comments; and, for those who may, review, accept and close.
 * Nobody approves their own request and an AI agent never does: the services refuse, and the
 * screen does not offer it.
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PlaybookError, TERMS, type Actor } from '@playbook/contracts';
import {
  appDatabase,
  getChangeRequest,
  getChangeRequestChanges,
  listComments,
  listEntries,
  listReviews,
  type ChangeRequestChanges,
  type ChangeRequestDetails,
} from '@playbook/core';
import { AiBadge, Badge, Panel, Section, StatusBadge, formatDate, formatDateTime } from '../../ui';
import { ComparisonView, type EntrySnapshot } from '../history/comparison-view';
import type { ValueContext } from '../history/field-value';
import { entryTypes, valueContext } from '../history/server';
import { roleAllows } from '../repository/labels';
import { Confirmation, param } from '../repository/screens';
import {
  nameOf,
  orNotFound,
  peopleNames,
  repositoryContext,
  type RepositoryContext,
} from '../repository/server';
import { proposerOf } from './change-requests-screen';
import {
  AcceptForm,
  CloseForm,
  CommentForm,
  ResolveCommentForm,
  ReviewForm,
} from './change-request-forms';
import {
  REVIEW_LABELS,
  approvalSentence,
  collaborationPaths,
  mayClose,
  mayReview,
  openedBy,
  readyToAccept,
} from './labels';
import { overlapView } from './updates-screen';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function snapshots(entries: readonly EntrySnapshot[]): Map<string, EntrySnapshot> {
  return new Map(entries.map((e) => [e.id, e]));
}

/** The comparison and the entries on each side, for people in the owning organisation. */
async function readChanges(context: RepositoryContext, request: ChangeRequestDetails) {
  if (context.outsider) return null;
  const db = appDatabase();
  const input = { repositoryId: context.repository.id, number: request.number };
  let changes: ChangeRequestChanges;
  try {
    changes = await getChangeRequestChanges(db, context.actor, input);
  } catch (error) {
    if (error instanceof PlaybookError && error.code === 'NOT_FOUND') return null;
    throw error;
  }
  const repositoryId = context.repository.id;
  const [before, after, main] = await Promise.all([
    listEntries(db, context.actor, { repositoryId, at: changes.comparison.from }),
    listEntries(db, context.actor, { repositoryId, at: changes.comparison.to }),
    listEntries(db, context.actor, { repositoryId, at: changes.mainVersionId }),
  ]);
  return {
    changes,
    before: snapshots(before.entries),
    after: snapshots(after.entries),
    main: snapshots(main.entries),
  };
}

/** Names as the reader may know them: colleagues by name, others described. */
function namer(context: RepositoryContext, names: Record<string, string>, contributor?: string) {
  const { actor, repository } = context;
  return (who: Actor): string => {
    if (who.orgId === actor.orgId) return nameOf(names, who, false);
    if (who.orgId === repository.orgId) return 'A reviewer at the publishing organisation';
    return contributor ? `Someone at ${contributor}` : 'A contributor';
  };
}

export async function ChangeRequestScreen({
  id,
  number: numberText,
  searchParams,
}: {
  id: string;
  number: string;
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const context = await repositoryContext(id);
  const { repository, actor, person, role, outsider } = context;
  if (!/^[1-9][0-9]{0,9}$/.test(numberText)) notFound();
  const number = Number(numberText);
  const db = appDatabase();
  const input = { repositoryId: repository.id, number };
  const request = await orNotFound(getChangeRequest(db, actor, input));
  const [reviews, comments, read, names] = await Promise.all([
    listReviews(db, actor, input),
    listComments(db, actor, input),
    readChanges(context, request),
    peopleNames(actor),
  ]);
  const nameFor = namer(context, names, request.contributor?.name);
  const reviewerName = (userId: string) =>
    nameFor({ kind: 'user', id: userId, orgId: repository.orgId });

  const open = request.status === 'open';
  const active = repository.status === 'active';
  const mine =
    request.kind === 'internal'
      ? openedBy(request.createdBy, person.userId)
      : outsider && request.contributor?.orgId === actor.orgId;
  const canReview = open && active && !outsider && mayReview(role) && !mine;
  const canAccept = open && active && !outsider && roleAllows(role, 'crMerge');
  const canClose = open && mayClose(role, mine);
  const ready = readyToAccept(request);

  const [types, values] = await Promise.all([
    entryTypes(actor, read?.changes.comparison.changes.map((c) => c.typeId) ?? []),
    valueContext(actor),
  ]);
  const titleIn = (entries: ReadonlyMap<string, EntrySnapshot>) => (entryId: string) =>
    entries.get(entryId)?.title || undefined;
  const changedTitles = new Map(
    read?.changes.comparison.changes.map((c) => [c.entryId, c.title || 'Untitled entry']) ?? [],
  );

  const overlaps =
    read?.changes.conflicts.map((c) => {
      const entry = read.after.get(c.entryId) ?? read.main.get(c.entryId);
      const type = entry ? types.get(entry.typeId) : undefined;
      const mainCtx: ValueContext = { ...values, entryTitle: titleIn(read.main) };
      const requestCtx: ValueContext = { ...values, entryTitle: titleIn(read.after) };
      return overlapView(c, entry?.title || 'An entry', type, mainCtx, requestCtx);
    }) ?? [];

  let acceptArea;
  if (!open) acceptArea = null;
  else if (outsider)
    acceptArea = (
      <p className="text-sm text-ink-muted">
        The repository&rsquo;s author reviews contributions and decides whether to accept them.
      </p>
    );
  else if (!ready)
    acceptArea = <p className="text-sm text-ink-muted">{approvalSentence(request)}</p>;
  else if (!canAccept)
    acceptArea = (
      <p className="text-sm text-ink-muted">
        It is approved. An owner, admin or approver can accept it.
      </p>
    );
  else
    acceptArea = (
      <div className="space-y-3">
        <p className="text-sm text-ink-muted">{approvalSentence(request)}</p>
        {overlaps.length > 0 ? (
          <p className="text-sm text-ink">
            The repository changed some of the same things since this was proposed. Choose which
            version to keep for each.
          </p>
        ) : null}
        <AcceptForm
          repositoryId={repository.id}
          number={number}
          expectedVersionId={request.headCommitId}
          expectedMainVersionId={read?.changes.mainVersionId ?? ''}
          overlaps={overlaps}
        />
      </div>
    );

  let reviewArea;
  if (!open || outsider) reviewArea = null;
  else if (canReview)
    reviewArea = (
      <ReviewForm
        repositoryId={repository.id}
        number={number}
        expectedVersionId={request.headCommitId}
      />
    );
  else
    reviewArea = (
      <p className="text-sm text-ink-muted">
        {mine
          ? 'You proposed these changes, so someone else must review them.'
          : 'Owners, admins and approvers review change requests.'}
      </p>
    );

  return (
    <div className="space-y-8">
      {param(params, 'opened') ? (
        <Confirmation>
          {TERMS.changeRequest.label} #{number} is open. An owner, admin or approver can now review
          it.
        </Confirmation>
      ) : null}
      {param(params, 'accepted') ? (
        <Confirmation>These changes are now part of the repository.</Confirmation>
      ) : null}
      {param(params, 'closed') ? (
        <Confirmation>Closed without accepting the changes.</Confirmation>
      ) : null}

      <Section
        title={
          <>
            #{request.number} <span data-user-content>{request.title}</span>
          </>
        }
        description={`${proposerOf(request, names, outsider)} on ${formatDate(request.createdAt)}.`}
        actions={
          <Link
            href={collaborationPaths.changes(repository.id)}
            className="text-sm text-accent underline underline-offset-2"
          >
            All change requests
          </Link>
        }
      >
        <div className="flex flex-wrap items-center gap-2">
          <StatusBadge kind="changeRequest" status={request.status} />
          {request.kind === 'contribution' ? (
            <Badge tone="insight">{TERMS.contribution.label}</Badge>
          ) : null}
          {request.aiProposed ? <AiBadge ai="ai-proposed" /> : null}
          {open && request.upToDate === false ? (
            <Badge tone="caution">The repository has changed since</Badge>
          ) : null}
        </div>
        {request.description ? (
          <p className="max-w-3xl text-base whitespace-pre-wrap text-ink" data-user-content>
            {request.description}
          </p>
        ) : null}
        {request.status === 'merged' ? (
          <p className="text-sm text-ink-muted">
            Accepted
            {request.mergedBy ? ` by ${reviewerName(request.mergedBy)}` : ''}
            {request.mergedAt ? ` on ${formatDateTime(request.mergedAt)}` : ''}.
          </p>
        ) : null}
        {request.status === 'closed' && request.closedAt ? (
          <p className="text-sm text-ink-muted">
            Closed on {formatDateTime(request.closedAt)} without being accepted.
          </p>
        ) : null}
        {outsider && request.contributor ? (
          <p className="text-sm text-ink-muted">
            Sent from your fork.{' '}
            <Link
              href={`/repositories/${request.contributor.forkRepositoryId}`}
              className="text-accent underline underline-offset-2"
            >
              Open your fork
            </Link>
          </p>
        ) : null}
      </Section>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="min-w-0 space-y-8">
          {read ? (
            <ComparisonView
              comparison={read.changes.comparison}
              types={types}
              fromEntries={read.before}
              toEntries={read.after}
              ctx={values}
              entryHistoryHref={(entryId) =>
                `/repositories/${repository.id}/entries/${encodeURIComponent(entryId)}/history`
              }
            />
          ) : outsider ? (
            <Panel>
              <p className="text-sm text-ink-muted">
                The changes you sent are on your fork&rsquo;s Contribute screen. The
                repository&rsquo;s own versions stay with its author.
              </p>
            </Panel>
          ) : null}

          <Section title="Comments">
            {comments.length === 0 ? (
              <p className="text-sm text-ink-muted">No comments yet.</p>
            ) : (
              <ul aria-label="Comments" className="space-y-3">
                {comments.map((c) => (
                  <li key={c.id}>
                    <Panel className="space-y-1">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <p className="text-sm text-ink-muted">
                          <span className="font-medium text-ink">{nameFor(c.author)}</span> on{' '}
                          {formatDateTime(c.createdAt)}
                          {c.entryId ? (
                            <>
                              {' '}
                              about{' '}
                              <span data-user-content>
                                {changedTitles.get(c.entryId) ?? 'one entry'}
                              </span>
                            </>
                          ) : null}
                          {c.resolvedAt ? ' · dealt with' : ''}
                        </p>
                        {!c.resolvedAt && !outsider ? (
                          <ResolveCommentForm
                            repositoryId={repository.id}
                            number={number}
                            commentId={c.id}
                          />
                        ) : null}
                      </div>
                      <p className="text-base whitespace-pre-wrap text-ink" data-user-content>
                        {c.body}
                      </p>
                    </Panel>
                  </li>
                ))}
              </ul>
            )}
            {open ? (
              <Panel>
                <CommentForm
                  repositoryId={repository.id}
                  number={number}
                  targets={[...changedTitles].map(([entryId, title]) => ({ entryId, title }))}
                />
              </Panel>
            ) : null}
          </Section>
        </div>

        <aside className="space-y-8" aria-label="Review and accept">
          <Section
            title="Reviews"
            description={
              open
                ? approvalSentence(request)
                : `${request.approvals} of ${request.requiredApprovals} approvals.`
            }
          >
            {reviews.length === 0 ? (
              <p className="text-sm text-ink-muted">No reviews yet.</p>
            ) : (
              <ul
                aria-label="Reviews"
                className="divide-y divide-line rounded-lg border border-line bg-surface"
              >
                {reviews.map((r) => (
                  <li key={r.id} className="space-y-0.5 px-4 py-2.5 text-sm">
                    <p>
                      <span className="font-medium text-ink">{reviewerName(r.reviewer)}</span>{' '}
                      <span className="text-ink-muted">
                        {REVIEW_LABELS[r.decision].toLowerCase()} on {formatDateTime(r.createdAt)}
                        {r.current ? '' : ', on an earlier version'}
                      </span>
                    </p>
                    {r.body ? (
                      <p className="whitespace-pre-wrap text-ink" data-user-content>
                        {r.body}
                      </p>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            {reviewArea ? <Panel>{reviewArea}</Panel> : null}
          </Section>
          {open ? (
            <Section title={TERMS.accept.label} description={TERMS.accept.explanation}>
              <Panel>{acceptArea}</Panel>
            </Section>
          ) : null}
          {canClose ? (
            <Section title="Close">
              <CloseForm repositoryId={repository.id} number={number} />
            </Section>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
