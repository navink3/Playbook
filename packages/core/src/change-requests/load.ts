/**
 * Loading change requests as the actor, through row-level security: the target organisation sees
 * every request of its repositories, a contributing organisation only its own contributions, and
 * anyone else nothing (NOT_FOUND). The resource names everyone who authored the request, so the
 * Permission N cell on cr.review refuses them (CHANGE_REQUEST_RULES no-self-approval).
 */
import { and, asc, eq, inArray } from 'drizzle-orm';
import {
  DEFAULT_REVIEW_POLICY,
  PlaybookError,
  validationError,
  type Actor,
  type ReviewPolicy,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import { listHistory } from '@playbook/vcs';
import type { AccessResource } from '../access/index.js';
import { loadRepository, type RepositoryResource } from '../repositories/index.js';
import {
  toChangeRequest,
  type ApprovalState,
  type ChangeRequestDetails,
  type ChangeRequestRow,
  type ReviewRow,
} from './model.js';

export type RepositoryRow = RepositoryResource['row'];

/** Prefix of a contribution version's message; the rest is the contributing organisation's name. */
export const CONTRIBUTED_BY = 'Contributed by ';

export interface ChangeRequestResource extends AccessResource {
  kind: 'change-request';
  orgId: string;
  row: ChangeRequestRow;
  repository: RepositoryRow;
  /** Whether the actor acts in the organisation that owns the target repository. */
  inTarget: boolean;
  /** The version the request would accept now: its draft's (or contribution's) latest version. */
  head: string;
}

/** The commit a ref points at, or null when the ref is gone (or not readable). */
export async function refHead(
  tx: Transaction,
  repositoryId: string,
  name: string,
): Promise<string | null> {
  const r = schema.refs;
  const rows = await tx
    .select({ commitId: r.commitId })
    .from(r)
    .where(and(eq(r.repositoryId, repositoryId), eq(r.name, name)))
    .limit(1);
  return rows[0]?.commitId ?? null;
}

export async function readChangeRequestRow(
  tx: Transaction,
  repositoryId: string,
  number: number,
  options: { forUpdate?: boolean } = {},
): Promise<ChangeRequestRow | null> {
  const c = schema.changeRequests;
  const query = tx
    .select()
    .from(c)
    .where(and(eq(c.targetRepositoryId, repositoryId), eq(c.number, number)))
    .limit(1);
  const rows = options.forUpdate ? await query.for('update') : await query;
  return rows[0] ?? null;
}

/** The person (or the person an agent acts for) behind each author of the request. */
async function authorsOf(tx: Transaction, row: ChangeRequestRow, head: string): Promise<string[]> {
  const ids = new Set<string>([row.createdById]);
  if (row.onBehalfOf) ids.add(row.onBehalfOf);
  if (row.kind === 'internal') {
    const r = schema.refs;
    const [draft] = await tx
      .select({ owner: r.ownerUserId })
      .from(r)
      .where(and(eq(r.repositoryId, row.targetRepositoryId), eq(r.name, row.sourceRef)))
      .limit(1);
    if (draft?.owner) ids.add(draft.owner);
  }
  // Everyone whose versions the request brings in: reachable from its head, not from main.
  const main = await refHead(tx, row.targetRepositoryId, 'main');
  const { commits } = await listHistory(
    tx,
    row.targetRepositoryId,
    { commitId: head },
    { mode: 'full' },
  );
  const onMain = main
    ? new Set(
        (
          await listHistory(tx, row.targetRepositoryId, { commitId: main }, { mode: 'full' })
        ).commits.map((c) => c.id),
      )
    : new Set<string>();
  for (const commit of commits) {
    if (onMain.has(commit.id)) continue;
    ids.add(commit.author.id);
    if (commit.author.onBehalfOf) ids.add(commit.author.onBehalfOf);
  }
  return [...ids];
}

/**
 * Loads a change request of a repository by its number. Null when the actor cannot see it. The
 * target organisation's resource lists every author; the contributor's lists its creator only.
 */
export async function loadChangeRequest(
  tx: Transaction,
  actor: Actor,
  repositoryId: string,
  number: number,
  options: { forUpdate?: boolean } = {},
): Promise<ChangeRequestResource | null> {
  const repository = await loadRepository(tx, repositoryId);
  if (!repository) return null;
  let row = await readChangeRequestRow(tx, repositoryId, number);
  if (!row) return null;
  // Lock the row for a change inside the target organisation. (A contributor's own changes run
  // under contribution.deliver; outside it, row-level security would hide a locked read.)
  if (options.forUpdate && row.orgId === actor.orgId)
    row = (await readChangeRequestRow(tx, repositoryId, number, { forUpdate: true }))!;
  return resourceFor(tx, actor, repository.row, row);
}

/** The access resource for a change request row the actor has read. */
export async function resourceFor(
  tx: Transaction,
  actor: Actor,
  repository: RepositoryRow,
  row: ChangeRequestRow,
): Promise<ChangeRequestResource> {
  const inTarget = actor.orgId === row.orgId;
  // An open request follows its draft (or contribution): new versions there need fresh approval.
  const head =
    (inTarget && row.status === 'open'
      ? await refHead(tx, row.targetRepositoryId, row.sourceRef)
      : null) ?? row.headCommitId;
  const resource: ChangeRequestResource = {
    kind: 'change-request',
    id: row.id,
    orgId: row.orgId,
    createdBy: row.createdById,
    ...(row.onBehalfOf ? { createdOnBehalfOf: row.onBehalfOf } : {}),
    ownedBy: row.onBehalfOf ?? row.createdById,
    ...(row.contributorOrgId ? { contributorOrgId: row.contributorOrgId } : {}),
    row,
    repository,
    inTarget,
    head,
  };
  if (inTarget) resource.authors = await authorsOf(tx, row, head);
  return resource;
}

/** The repository's review rule: required approvals from its column, roles from the versioning default. */
export function policyOf(repository: RepositoryRow): ReviewPolicy {
  return {
    requiredApprovals: repository.requiredApprovals,
    approverRoles: [...DEFAULT_REVIEW_POLICY.approverRoles],
  };
}

export async function reviewRows(tx: Transaction, changeRequestId: string): Promise<ReviewRow[]> {
  const v = schema.reviews;
  return tx
    .select()
    .from(v)
    .where(eq(v.changeRequestId, changeRequestId))
    .orderBy(asc(v.createdAt), asc(v.id));
}

/**
 * Approvals that count (CHANGE_REQUEST_RULES approvals-on-head, no-self-approval): each reviewer's
 * latest review of the current version, from someone who did not author the request and who still
 * holds an approver role in the target organisation. The contributing organisation cannot read the
 * target's members, so for it the role check is left out.
 */
export async function approvalStateOf(
  tx: Transaction,
  resource: ChangeRequestResource,
  reviews?: ReviewRow[],
): Promise<ApprovalState> {
  const policy = policyOf(resource.repository);
  const rows = reviews ?? (await reviewRows(tx, resource.row.id));
  const latest = new Map<string, ReviewRow>();
  for (const review of rows)
    if (review.headCommitId === resource.head && review.decision !== 'comment')
      latest.set(review.reviewerId, review);
  const authors = new Set(resource.authors ?? []);
  let eligible = (reviewer: string) => !authors.has(reviewer);
  if (resource.inTarget && latest.size > 0) {
    const m = schema.member;
    const members = await tx
      .select({ userId: m.userId, role: m.role })
      .from(m)
      .where(and(eq(m.organizationId, resource.orgId), inArray(m.userId, [...latest.keys()])));
    const roles = new Map(members.map((x) => [x.userId, x.role]));
    const approverRoles = new Set<string>(policy.approverRoles);
    eligible = (reviewer) => !authors.has(reviewer) && approverRoles.has(roles.get(reviewer) ?? '');
  }
  const approvedBy: string[] = [];
  const changesRequestedBy: string[] = [];
  for (const [reviewer, review] of latest) {
    if (!eligible(reviewer)) continue;
    if (review.decision === 'approve') approvedBy.push(reviewer);
    else changesRequestedBy.push(reviewer);
  }
  return {
    headCommitId: resource.head,
    required: policy.requiredApprovals,
    approvals: approvedBy.length,
    approvedBy,
    changesRequestedBy,
  };
}

/** Whether `ancestor` is in the full history of `of` (or is it). */
export async function isAncestor(
  tx: Transaction,
  repositoryId: string,
  ancestor: string,
  of: string,
): Promise<boolean> {
  if (ancestor === of) return true;
  const { commits } = await listHistory(tx, repositoryId, { commitId: of }, { mode: 'full' });
  return commits.some((c) => c.id === ancestor);
}

async function contributorNameOf(tx: Transaction, row: ChangeRequestRow): Promise<string | null> {
  if (row.kind !== 'contribution' || !row.contributorOrgId) return null;
  const o = schema.organization;
  const [org] = await tx
    .select({ name: o.name })
    .from(o)
    .where(eq(o.id, row.contributorOrgId))
    .limit(1);
  if (org) return org.name;
  // Organisations are not a public directory: the target may not see the contributor's
  // organisation, but its contribution version is labelled with the name.
  const c = schema.commits;
  const [commit] = await tx
    .select({ message: c.message })
    .from(c)
    .where(and(eq(c.repositoryId, row.targetRepositoryId), eq(c.id, row.headCommitId)))
    .limit(1);
  return commit?.message.startsWith(CONTRIBUTED_BY)
    ? commit.message.slice(CONTRIBUTED_BY.length)
    : null;
}

/** The request as the service returns it, with its review state. */
export async function detailsOf(
  tx: Transaction,
  resource: ChangeRequestResource,
  reviews?: ReviewRow[],
): Promise<ChangeRequestDetails> {
  const approval = await approvalStateOf(tx, resource, reviews);
  let upToDate: boolean | null = null;
  if (resource.inTarget) {
    const main = await refHead(tx, resource.row.targetRepositoryId, 'main');
    upToDate =
      main !== null && (await isAncestor(tx, resource.row.targetRepositoryId, main, resource.head));
  }
  return toChangeRequest(resource.row, {
    headCommitId: resource.head,
    policy: policyOf(resource.repository),
    approval,
    upToDate,
    contributorName: await contributorNameOf(tx, resource.row),
  });
}

/** Refuses anything but an open request. */
export function assertOpen(row: ChangeRequestRow): void {
  if (row.status === 'open') return;
  throw validationError([
    {
      field: '/number',
      code: 'invalid',
      message:
        row.status === 'merged'
          ? 'This change request has already been accepted.'
          : 'This change request is closed.',
    },
  ]);
}

/** Refuses changes to an archived repository. */
export function assertActive(repository: RepositoryRow): void {
  if (repository.status === 'archived')
    throw new PlaybookError('FORBIDDEN', {
      message: 'This repository is archived. Restore it before making changes.',
    });
}
