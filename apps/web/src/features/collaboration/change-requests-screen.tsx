/**
 * The change requests of a repository: open, accepted or closed, newest first. Inside the
 * organisation that owns it, every request; outside it, only the contributions the reader's own
 * organisation sent.
 */
import Link from 'next/link';
import { GitPullRequestArrow } from 'lucide-react';
import { STATUS_LABELS, TERMS, type ChangeRequestStatus } from '@playbook/contracts';
import { appDatabase, listChangeRequests, type ChangeRequestDetails } from '@playbook/core';
import { AiBadge, Badge, EmptyState, Section, StatusBadge, cn, formatDate } from '../../ui';
import { param } from '../repository/screens';
import { nameOf, orNotFound, peopleNames, repositoryContext } from '../repository/server';
import { approvalSentence, collaborationPaths } from './labels';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

const STATUSES: readonly ChangeRequestStatus[] = ['open', 'merged', 'closed'];

/** Who proposed a change request, as the reader may know it. */
export function proposerOf(
  request: ChangeRequestDetails,
  names: Record<string, string>,
  outsider: boolean,
): string {
  if (request.kind === 'contribution')
    return request.contributor?.name
      ? `Contributed by ${request.contributor.name}`
      : 'Contributed by another organisation';
  return `Proposed by ${nameOf(names, request.createdBy, outsider)}`;
}

export async function ChangeRequestsScreen({
  id,
  searchParams,
}: {
  id: string;
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const context = await repositoryContext(id);
  const { repository, actor, outsider } = context;
  const wanted = param(params, 'status');
  const status = (STATUSES as readonly string[]).includes(wanted)
    ? (wanted as ChangeRequestStatus)
    : 'open';
  const [page, names] = await Promise.all([
    orNotFound(
      listChangeRequests(appDatabase(), actor, {
        repositoryId: repository.id,
        status,
        limit: 200,
      }),
    ),
    outsider ? Promise.resolve({}) : peopleNames(actor),
  ]);

  return (
    <Section
      title={TERMS.changeRequest.plural}
      description={
        outsider
          ? `The ${TERMS.contribution.plural.toLowerCase()} your organisation sent to this repository.`
          : TERMS.changeRequest.explanation
      }
    >
      <nav aria-label="Change requests by status" className="flex gap-2">
        {STATUSES.map((s) => (
          <Link
            key={s}
            href={collaborationPaths.changes(repository.id, `?status=${s}`)}
            aria-current={s === status ? 'page' : undefined}
            className={cn(
              'rounded-md border px-3 py-1 text-sm no-underline',
              s === status
                ? 'border-accent bg-accent-soft font-medium text-accent-ink'
                : 'border-line text-ink-muted hover:text-ink',
            )}
          >
            {STATUS_LABELS.changeRequest[s]}
          </Link>
        ))}
      </nav>
      {page.items.length === 0 ? (
        <EmptyState
          icon={<GitPullRequestArrow />}
          title={`No ${STATUS_LABELS.changeRequest[status].toLowerCase()} change requests`}
          explanation={
            outsider
              ? 'Contributions you send from your fork appear here.'
              : 'To propose changes, save them in a draft and ask for a review.'
          }
        />
      ) : (
        <ul
          aria-label={`${STATUS_LABELS.changeRequest[status]} change requests`}
          className="divide-y divide-line rounded-lg border border-line bg-surface"
        >
          {page.items.map((request) => (
            <li key={request.id} className="space-y-1 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <Link
                  href={collaborationPaths.changeRequest(repository.id, request.number)}
                  className="font-medium text-accent"
                >
                  #{request.number} <span data-user-content>{request.title}</span>
                </Link>
                <StatusBadge kind="changeRequest" status={request.status} />
                {request.kind === 'contribution' ? (
                  <Badge tone="insight">{TERMS.contribution.label}</Badge>
                ) : null}
                {request.aiProposed ? <AiBadge ai="ai-proposed" /> : null}
              </div>
              <p className="text-sm text-ink-muted">
                {proposerOf(request, names, outsider)} on {formatDate(request.createdAt)}
                {request.status === 'open' && !outsider ? ` · ${approvalSentence(request)}` : ''}
              </p>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
