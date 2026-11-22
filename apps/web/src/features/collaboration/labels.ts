/**
 * Screen words and small rules for the collaboration screens: forks, updates from source, change
 * requests and contributions. Safe for client components: no services, no contract data files.
 */
import {
  TERMS,
  decisionFor,
  type Actor,
  type Conflict,
  type OrgRole,
  type ReviewDecision,
  type UpdateDecision,
} from '@hub/contracts';
import { actionNamed } from '../repository/labels';

/** Paths of the collaboration screens (C10 screen map). */
export const collaborationPaths = {
  fork: (id: string) => `/repositories/${id}/fork`,
  updates: (id: string, query = '') => `/repositories/${id}/updates${query}`,
  changes: (id: string, query = '') => `/repositories/${id}/changes${query}`,
  changeRequest: (id: string, number: number | string, query = '') =>
    `/repositories/${id}/changes/${number}${query}`,
  contribute: (id: string, query = '') => `/repositories/${id}/contribute${query}`,
};

/** How a review reads in a list. */
export const REVIEW_LABELS: Record<ReviewDecision, string> = {
  approve: 'Approved',
  'request-changes': 'Asked for changes',
  comment: 'Commented',
};

/** The choices a reviewer has, in the order they are offered. */
export const REVIEW_CHOICES: readonly { value: ReviewDecision; label: string }[] = [
  { value: 'approve', label: 'Approve these changes' },
  { value: 'request-changes', label: 'Ask for changes' },
  { value: 'comment', label: 'Comment only' },
];

/** The two answers to an incoming change from the source. */
export const DECISION_LABELS: Record<UpdateDecision['decision'], string> = {
  accept: 'Take this change',
  decline: 'Keep your version',
};

/** "1 approval", "2 approvals". */
export function approvalsText(count: number): string {
  return `${count} ${count === 1 ? 'approval' : 'approvals'}`;
}

/** Where a change request stands with its reviewers, in one sentence. */
export function approvalSentence(request: {
  approvals: number;
  requiredApprovals: number;
  changesRequestedBy: readonly string[];
}): string {
  if (request.changesRequestedBy.length > 0)
    return 'A reviewer asked for changes. It cannot be accepted until they approve.';
  if (request.approvals >= request.requiredApprovals)
    return request.requiredApprovals === 0
      ? 'No approval is needed. It can be accepted.'
      : `Approved: ${request.approvals} of ${approvalsText(request.requiredApprovals)} needed. It can be accepted.`;
  const missing = request.requiredApprovals - request.approvals;
  return `Needs ${approvalsText(missing)} more before it can be accepted (${request.approvals} of ${request.requiredApprovals}).`;
}

/** Whether a change request has what it needs to be accepted, as far as reviews go. */
export function readyToAccept(request: {
  approvals: number;
  requiredApprovals: number;
  changesRequestedBy: readonly string[];
}): boolean {
  return request.changesRequestedBy.length === 0 && request.approvals >= request.requiredApprovals;
}

/** Whether this person opened the request (or an agent opened it for them). */
export function openedBy(createdBy: Actor, userId: string): boolean {
  return createdBy.id === userId || createdBy.onBehalfOf === userId;
}

/** "Release 1.1". */
export function releaseName(version: string): string {
  return `${TERMS.release.label} ${version}`;
}

/** "Took 2 of 3 changes; kept your version for 1." */
export function decisionsSentence(decisions: readonly UpdateDecision[]): string {
  const taken = decisions.filter((d) => d.decision === 'accept').length;
  const kept = decisions.length - taken;
  const total = decisions.length;
  const took = `Took ${taken} of ${total} ${total === 1 ? 'change' : 'changes'}`;
  return kept > 0 ? `${took}; kept your version for ${kept}.` : `${took}.`;
}

/** Whether an overlap can be answered with a hand-written value: a single text field. */
export function editableOverlap(
  conflict: Pick<Conflict, 'kind' | 'ours' | 'theirs'>,
  fieldKind: string | undefined,
  many: boolean,
): boolean {
  if (conflict.kind !== 'field' || many) return false;
  if (fieldKind !== 'text' && fieldKind !== 'richText') return false;
  const okay = (v: unknown) => v === undefined || v === null || typeof v === 'string';
  return okay(conflict.ours) && okay(conflict.theirs);
}

/** A hand-written value as typed: text, or undefined when nothing was written. */
export function editedText(value: string): string | undefined {
  const tidy = value.replace(/\r\n/g, '\n');
  return tidy.trim() ? tidy : undefined;
}

/** Field names in a form that carry the decision for an incoming change, and their values. */
export const FORM_NAMES = {
  decision: (entryId: string) => `decision:${entryId}`,
  resolution: (conflictId: string) => `resolution:${conflictId}`,
  edited: (conflictId: string) => `edited:${conflictId}`,
  conflictEntry: (conflictId: string) => `overlap-entry:${conflictId}`,
};

/**
 * Whether a role may review change requests at all (C7 cr.review). "N" allows everyone but the
 * request's authors, which the service checks; outsiders never review.
 */
export function mayReview(role: OrgRole | null): boolean {
  if (!role) return false;
  const decision = decisionFor(actionNamed('crReview'), role);
  return decision === 'A' || decision === 'N';
}

/**
 * Whether a role may close a change request (C7 cr.close): "A" any request, "O" only one the
 * person opened, or for an outsider one their organisation contributed. Outsiders read as reader.
 */
export function mayClose(role: OrgRole | null, ownRequest: boolean): boolean {
  const decision = decisionFor(actionNamed('crClose'), role ?? 'reader');
  return decision === 'A' || (decision === 'O' && ownRequest);
}

/** The contribution default title, as the service would set it. */
export function contributionTitle(organisation: string): string {
  return `Suggested changes from ${organisation}`;
}
