/**
 * "Ask for a review" on a draft whose repository needs reviewed changes: proposes the draft as a
 * change request, or links to the one already open for it.
 */
import Link from 'next/link';
import { TERMS, type OrgRole } from '@playbook/contracts';
import { appDatabase, listChangeRequests } from '@playbook/core';
import type { Actor } from '@playbook/contracts';
import { roleAllows } from '../repository/labels';
import { AskForReviewForm } from './change-request-forms';
import { collaborationPaths } from './labels';

export async function AskForReview({
  actor,
  role,
  repositoryId,
  draftId,
  draftTitle,
  canEdit,
}: {
  actor: Actor;
  role: OrgRole | null;
  repositoryId: string;
  draftId: string;
  draftTitle: string;
  /** Whether the person may change this draft (its owner, or an owner or admin). */
  canEdit: boolean;
}) {
  const open = await listChangeRequests(appDatabase(), actor, {
    repositoryId,
    status: 'open',
    limit: 200,
  });
  const existing = open.items.find(
    (r) => r.kind === 'internal' && r.sourceRef.endsWith(`/${draftId}`),
  );
  if (existing)
    return (
      <p className="text-sm text-ink">
        This draft is waiting for review in{' '}
        <Link
          href={collaborationPaths.changeRequest(repositoryId, existing.number)}
          className="font-medium text-accent underline underline-offset-2"
        >
          {TERMS.changeRequest.label.toLowerCase()} #{existing.number}
        </Link>
        . New versions you save in it are added to the request.
      </p>
    );
  if (!canEdit || !roleAllows(role, 'crCreate'))
    return (
      <p className="text-sm text-ink-muted">
        The person who started this draft, or an admin, can ask for a review.
      </p>
    );
  return (
    <AskForReviewForm repositoryId={repositoryId} draftId={draftId} defaultTitle={draftTitle} />
  );
}
