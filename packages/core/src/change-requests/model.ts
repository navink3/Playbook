/**
 * What the change request service returns: versioning shapes built from database rows, plus the
 * review state the screens and the API show (ChangeRequest: approvals, requiredApprovals,
 * upToDate).
 */
import type {
  Actor,
  ChangeRequest,
  Comparison,
  Conflict,
  EntryProvenance,
  Review,
  ReviewComment,
  ReviewPolicy,
} from '@playbook/contracts';
import type { schema } from '@playbook/db';

export type ChangeRequestRow = typeof schema.changeRequests.$inferSelect;
export type ReviewRow = typeof schema.reviews.$inferSelect;
export type CommentRow = typeof schema.reviewComments.$inferSelect;

/** Database timestamps as ISO 8601. */
export function iso(value: string): string {
  return new Date(value).toISOString();
}

/** Where a request stands with its reviewers, for the version it would accept now. */
export interface ApprovalState {
  /** The version the request would accept now: approvals count only for this one. */
  headCommitId: string;
  required: number;
  /** Approvals that count: given on this version, by a reviewer who did not author it. */
  approvals: number;
  approvedBy: string[];
  /** Reviewers whose latest review of this version asks for changes. */
  changesRequestedBy: string[];
}

/** A change request as the service returns it. */
export interface ChangeRequestDetails extends ChangeRequest {
  contributor?: {
    orgId: string;
    forkRepositoryId: string;
    /** "Contributed by" name: the contributing organisation, as it labelled its contribution. */
    name: string;
  };
  reviewPolicy: ReviewPolicy;
  approvals: number;
  requiredApprovals: number;
  approvedBy: string[];
  changesRequestedBy: string[];
  /**
   * True when the request already holds every change on the main version. Null for the
   * contributing organisation, which cannot see the source's main version.
   */
  upToDate: boolean | null;
  mergedAt?: string;
  closedAt?: string;
}

/** A review, and whether it was given on the version the request would accept now. */
export interface ReviewView extends Review {
  current: boolean;
}

/** What a change request changes, and where it overlaps changes made on the main version since. */
export interface ChangeRequestChanges {
  comparison: Comparison;
  /** Overlaps with the main version. Each needs a resolution when the request is accepted. */
  conflicts: Conflict[];
  mainVersionId: string;
}

/** One version, as accepting a change request reports it (Version). */
export interface AcceptedVersion {
  id: string;
  parents: string[];
  author: Actor;
  message: string;
  createdAt: string;
  kind: string;
}

export interface AcceptedChangeRequest {
  version: AcceptedVersion;
  changeRequest: ChangeRequestDetails;
  /** Entries the main version now holds differently: one provenance record each. */
  changedEntryIds: string[];
  provenance: EntryProvenance[];
}

export function toReview(row: ReviewRow, currentHead: string | null): ReviewView {
  return {
    id: row.id,
    changeRequestId: row.changeRequestId,
    reviewer: row.reviewerId,
    decision: row.decision,
    ...(row.body !== null ? { body: row.body } : {}),
    headCommitId: row.headCommitId,
    createdAt: iso(row.createdAt),
    current: currentHead !== null && row.headCommitId === currentHead,
  };
}

export function toComment(row: CommentRow, authorOrgId: string): ReviewComment {
  return {
    id: row.id,
    changeRequestId: row.changeRequestId,
    author: {
      kind: row.authorKind,
      id: row.authorId,
      orgId: authorOrgId,
      ...(row.onBehalfOf ? { onBehalfOf: row.onBehalfOf } : {}),
    },
    ...(row.entryId !== null ? { entryId: row.entryId } : {}),
    ...(row.fieldPath !== null ? { fieldPath: row.fieldPath } : {}),
    body: row.body,
    ...(row.resolvedAt ? { resolvedAt: iso(row.resolvedAt) } : {}),
    createdAt: iso(row.createdAt),
  };
}

/** The actor who opened a request: in the target organisation, or the contributing one. */
export function creatorOf(row: ChangeRequestRow): Actor {
  return {
    kind: row.createdByKind,
    id: row.createdById,
    orgId: row.kind === 'contribution' && row.contributorOrgId ? row.contributorOrgId : row.orgId,
    ...(row.onBehalfOf ? { onBehalfOf: row.onBehalfOf } : {}),
  };
}

export function toChangeRequest(
  row: ChangeRequestRow,
  state: {
    headCommitId: string;
    policy: ReviewPolicy;
    approval: ApprovalState;
    upToDate: boolean | null;
    contributorName: string | null;
  },
): ChangeRequestDetails {
  return {
    id: row.id,
    number: row.number,
    kind: row.kind,
    targetRepositoryId: row.targetRepositoryId,
    targetBranch: 'main',
    sourceRef: row.sourceRef,
    baseCommitId: row.baseCommitId,
    headCommitId: state.headCommitId,
    title: row.title,
    description: row.description,
    status: row.status,
    createdBy: creatorOf(row),
    ...(row.kind === 'contribution' && row.contributorOrgId && row.contributorForkId
      ? {
          contributor: {
            orgId: row.contributorOrgId,
            forkRepositoryId: row.contributorForkId,
            name: state.contributorName ?? '',
          },
        }
      : {}),
    aiProposed: row.aiProposed,
    ...(row.mergedCommitId ? { mergedCommitId: row.mergedCommitId } : {}),
    ...(row.mergedBy ? { mergedBy: row.mergedBy } : {}),
    ...(row.mergedAt ? { mergedAt: iso(row.mergedAt) } : {}),
    ...(row.closedAt ? { closedAt: iso(row.closedAt) } : {}),
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
    reviewPolicy: state.policy,
    approvals: state.approval.approvals,
    requiredApprovals: state.approval.required,
    approvedBy: state.approval.approvedBy,
    changesRequestedBy: state.approval.changesRequestedBy,
    upToDate: state.upToDate,
  };
}
