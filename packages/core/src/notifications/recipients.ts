/**
 * Who receives an event (C9 Audience), worked out per receiving organisation.
 *
 * People in an organisation, their roles, what they watch and their settings can only be read
 * inside that organisation, so each organisation is read in its own transaction as the delivery's
 * system actor there (row-level security still confines it to that one organisation). Nothing read
 * here is shown to the person whose action caused the event.
 *
 * "release.published" (C9 audience "watchers") becomes one "fork.update-available" per fork, for
 * the people who maintain the fork, plus "release.published" itself for the people who watch the
 * released repository. The repository's owner learns which organisations watch it from
 * rls_watching_orgs (change request 017), and each is read in turn, as forking organisations are.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, inArray, sql } from 'drizzle-orm';
import {
  DEFAULT_REVIEW_POLICY,
  ORG_ROLES,
  decisionFor,
  type Actor,
  type HubEvent,
  type OrgRole,
  type Recipients,
} from '@hub/contracts';
import { EVENTS } from '@hub/contracts';
import { schema, withActor, type Database, type Transaction } from '@hub/db';
import { canSeeRepository } from '../access/index.js';

/** One event for some people in one organisation. */
export interface Delivery {
  /** The organisation the people belong to, and the notification rows are stored in. */
  orgId: string;
  event: HubEvent;
  userIds: string[];
}

/** The actor deliveries read an organisation as: platform code, confined to that organisation. */
export function systemIn(orgId: string): Actor {
  return { kind: 'system', id: 'notifications', orgId };
}

/** Runs fn inside the organisation as the delivery's system actor. */
export function inOrganisation<T>(
  db: Database,
  orgId: string,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  return withActor(db, systemIn(orgId), fn);
}

function text(payload: HubEvent['payload'], field: string): string | null {
  const value = payload[field];
  return typeof value === 'string' && value ? value : null;
}

function unique(ids: Iterable<string | null | undefined>): string[] {
  return [...new Set([...ids].filter((id): id is string => typeof id === 'string' && !!id))];
}

/** People in the organisation holding one of the roles (every role when none are given). */
async function membersWithRoles(
  tx: Transaction,
  orgId: string,
  roles?: readonly OrgRole[],
): Promise<string[]> {
  const m = schema.member;
  const rows = await tx
    .select({ userId: m.userId, role: m.role })
    .from(m)
    .where(eq(m.organizationId, orgId));
  return unique(rows.filter((r) => !roles || roles.includes(r.role)).map((r) => r.userId));
}

/** People in the organisation who watch the repository. */
async function watchersOf(tx: Transaction, orgId: string, repositoryId: string): Promise<string[]> {
  const w = schema.watches;
  const rows = await tx
    .select({ userId: w.userId })
    .from(w)
    .where(and(eq(w.orgId, orgId), eq(w.repositoryId, repositoryId)));
  return unique(rows.map((r) => r.userId));
}

/** C7 roles that may take updates from source into a fork (fork.update). */
const FORK_MAINTAINER_ROLES = ORG_ROLES.filter((role) => decisionFor('fork.update', role) !== 'D');

/** The person behind a stored author: the user, or the person an agent acted for. */
function personBehind(kind: string, id: string, onBehalfOf: string | null): string[] {
  return unique([kind === 'user' ? id : null, onBehalfOf]);
}

// ---------------------------------------------------------------- watchers (and forks)

/** The repository a "watchers" event is about: its payload's, or a repository subject. */
function watchedRepository(event: HubEvent): string | null {
  return (
    text(event.payload, 'repositoryId') ??
    (event.subject.kind === 'repository' ? event.subject.id : null)
  );
}

/**
 * The people who watch the event's repository, in every organisation that watches it and can
 * still see it. For "release.published", also one "fork.update-available" per fork that can still
 * see its source, for the fork's maintainers and watchers, who are then not told twice.
 */
async function watcherDeliveries(db: Database, event: HubEvent): Promise<Delivery[]> {
  const repositoryId = watchedRepository(event);
  if (!repositoryId) return [];
  const a = schema.forkAdoptions;
  const { forks, watching } = await inOrganisation(db, event.orgId, async (tx) => ({
    forks:
      event.name === 'release.published'
        ? await tx
            .select({ forkRepositoryId: a.forkRepositoryId, forkOrgId: a.forkOrgId })
            .from(a)
            .where(and(eq(a.sourceRepositoryId, repositoryId), eq(a.orgId, event.orgId)))
        : [],
    // Which organisations watch the repository, told to its owner only (change request 017).
    watching: (
      await tx.execute<{ org: string }>(
        sql`select public.rls_watching_orgs(${repositoryId}) as org`,
      )
    ).rows.map((r) => r.org),
  }));
  const organisations = unique([event.orgId, ...forks.map((f) => f.forkOrgId), ...watching]);
  const deliveries: Delivery[] = [];
  for (const orgId of organisations) {
    deliveries.push(
      ...(await inOrganisation(db, orgId, async (tx) => {
        // The organisation must still be able to see the release's repository.
        if (!(await canSeeRepository(tx, repositoryId))) return [];
        const out: Delivery[] = [];
        const told = new Set<string>();
        for (const fork of forks.filter((f) => f.forkOrgId === orgId)) {
          const r = schema.repositories;
          const [row] = await tx
            .select({ id: r.id, name: r.name, status: r.status })
            .from(r)
            .where(and(eq(r.id, fork.forkRepositoryId), eq(r.orgId, orgId)))
            .limit(1);
          if (!row || row.status === 'archived') continue;
          const userIds = unique([
            ...(await membersWithRoles(tx, orgId, FORK_MAINTAINER_ROLES)),
            ...(await watchersOf(tx, orgId, row.id)),
          ]);
          userIds.forEach((id) => told.add(id));
          out.push({
            orgId,
            userIds,
            event: {
              id: randomUUID(),
              name: 'fork.update-available',
              orgId,
              occurredAt: event.occurredAt,
              subject: { kind: 'repository', id: row.id },
              payload: {
                repositoryId: row.id,
                repositoryName: row.name,
                sourceRepositoryId: repositoryId,
                sourceName: text(event.payload, 'repositoryName'),
                version: text(event.payload, 'version'),
                releaseId: text(event.payload, 'releaseId'),
              },
            },
          });
        }
        // Watchers of the released repository who are not already told about their fork.
        const watchers = (await watchersOf(tx, orgId, repositoryId)).filter((id) => !told.has(id));
        out.push({ orgId, userIds: watchers, event });
        return out;
      })),
    );
  }
  return deliveries;
}

// ---------------------------------------------------------------- change requests

interface ChangeRequestFacts {
  orgId: string;
  repositoryId: string;
  authorOrgId: string;
  authors: string[];
}

async function changeRequestFacts(
  db: Database,
  event: HubEvent,
): Promise<ChangeRequestFacts | null> {
  if (event.subject.kind !== 'change-request') return null;
  const c = schema.changeRequests;
  const [row] = await inOrganisation(db, event.orgId, (tx) =>
    tx.select().from(c).where(eq(c.id, event.subject.id)).limit(1),
  );
  if (!row) return null;
  return {
    orgId: row.orgId,
    repositoryId: row.targetRepositoryId,
    authorOrgId:
      row.kind === 'contribution' && row.contributorOrgId ? row.contributorOrgId : row.orgId,
    authors: personBehind(row.createdByKind, row.createdById, row.onBehalfOf),
  };
}

async function targetReviewers(db: Database, event: HubEvent): Promise<Delivery[]> {
  const facts = await changeRequestFacts(db, event);
  const repositoryId = facts?.repositoryId ?? text(event.payload, 'repositoryId');
  const userIds = await inOrganisation(db, event.orgId, async (tx) => {
    const reviewers = await membersWithRoles(tx, event.orgId, DEFAULT_REVIEW_POLICY.approverRoles);
    const watchers = repositoryId ? await watchersOf(tx, event.orgId, repositoryId) : [];
    // Nobody reviews their own change request.
    const authors = new Set(facts?.authorOrgId === event.orgId ? facts.authors : []);
    return unique([...reviewers, ...watchers]).filter((id) => !authors.has(id));
  });
  return [{ orgId: event.orgId, event, userIds }];
}

// ---------------------------------------------------------------- authors

async function authors(db: Database, event: HubEvent): Promise<Delivery[]> {
  const facts = await changeRequestFacts(db, event);
  if (facts) return [{ orgId: facts.authorOrgId, event, userIds: facts.authors }];

  const userIds = await inOrganisation(db, event.orgId, async (tx) => {
    if (event.subject.kind === 'automation') {
      const a = schema.automations;
      const [row] = await tx
        .select({ kind: a.createdByKind, id: a.createdById })
        .from(a)
        .where(eq(a.id, event.subject.id))
        .limit(1);
      return row ? personBehind(row.kind, row.id, null) : [];
    }
    if (event.subject.kind === 'automation-run') {
      const r = schema.automationRuns;
      const a = schema.automations;
      const [row] = await tx
        .select({
          startedByKind: r.startedByKind,
          startedById: r.startedById,
          onBehalfOf: r.onBehalfOf,
          createdByKind: a.createdByKind,
          createdById: a.createdById,
        })
        .from(r)
        .innerJoin(a, eq(a.id, r.automationId))
        .where(eq(r.id, event.subject.id))
        .limit(1);
      return row
        ? unique([
            ...personBehind(row.createdByKind, row.createdById, null),
            ...personBehind(row.startedByKind, row.startedById, row.onBehalfOf),
          ])
        : [];
    }
    // Other subjects name their author in the payload.
    return unique([text(event.payload, 'authorId'), text(event.payload, 'onBehalfOf')]);
  });
  return [{ orgId: event.orgId, event, userIds }];
}

// ---------------------------------------------------------------- automation runs

/** The roles and people a run's spec names to be told of a failure (C5 onFailure.notify). */
async function failureRecipients(tx: Transaction, event: HubEvent): Promise<string[]> {
  if (event.subject.kind !== 'automation-run') return [];
  const r = schema.automationRuns;
  const [row] = await tx
    .select({ spec: r.spec })
    .from(r)
    .where(and(eq(r.id, event.subject.id), eq(r.orgId, event.orgId)))
    .limit(1);
  const named = (row?.spec?.onFailure?.notify ?? {}) as Recipients;
  return namedMembers(tx, event.orgId, named);
}

/** The members a set of recipients names: everyone holding the roles, and the people named. */
async function namedMembers(
  tx: Transaction,
  orgId: string,
  recipients: Recipients,
): Promise<string[]> {
  const byRole = recipients.roles?.length
    ? await membersWithRoles(tx, orgId, recipients.roles)
    : [];
  return unique([...byRole, ...(recipients.userIds ?? [])]);
}

/**
 * "run-recipients" (change request 027): the author of the run's automation and the person behind
 * the run, as for "author", plus the roles and people the run's spec names in onFailure.notify.
 */
async function runRecipients(db: Database, event: HubEvent): Promise<Delivery[]> {
  const [author] = await authors(db, event);
  const notify = await inOrganisation(db, event.orgId, (tx) => failureRecipients(tx, event));
  return [{ orgId: event.orgId, event, userIds: unique([...(author?.userIds ?? []), ...notify]) }];
}

/**
 * "named-recipients" (change request 028): the members a step names, given by the caller. Roles
 * are read in the event's organisation; people who are not members are left out when delivered.
 */
async function namedRecipients(
  db: Database,
  event: HubEvent,
  recipients: Recipients | undefined,
): Promise<Delivery[]> {
  if (!recipients) return [];
  const userIds = await inOrganisation(db, event.orgId, (tx) =>
    namedMembers(tx, event.orgId, recipients),
  );
  return [{ orgId: event.orgId, event, userIds }];
}

// ---------------------------------------------------------------- other audiences

async function stepApprovers(db: Database, event: HubEvent): Promise<Delivery[]> {
  const userIds = await inOrganisation(db, event.orgId, async (tx) => {
    const approvalId =
      event.subject.kind === 'automation-approval'
        ? event.subject.id
        : text(event.payload, 'approvalId');
    if (!approvalId) return [];
    const p = schema.automationApprovals;
    const [row] = await tx
      .select({ approvers: p.approvers })
      .from(p)
      .where(eq(p.id, approvalId))
      .limit(1);
    return namedMembers(tx, event.orgId, (row?.approvers ?? {}) as Recipients);
  });
  return [{ orgId: event.orgId, event, userIds }];
}

async function admins(db: Database, orgId: string, event: HubEvent): Promise<Delivery> {
  const userIds = await inOrganisation(db, orgId, (tx) =>
    membersWithRoles(tx, orgId, ['owner', 'admin']),
  );
  return { orgId, event, userIds };
}

async function groupMembers(db: Database, event: HubEvent): Promise<Delivery[]> {
  const groupId =
    event.subject.kind === 'group' ? event.subject.id : text(event.payload, 'groupId');
  if (!groupId) return [];
  const g = schema.groupMembers;
  const rows = await inOrganisation(db, event.orgId, (tx) =>
    tx
      .select({ orgId: g.orgId })
      .from(g)
      .where(and(eq(g.groupId, groupId), eq(g.status, 'active'))),
  );
  const deliveries: Delivery[] = [];
  for (const orgId of unique(rows.map((r) => r.orgId)))
    deliveries.push(await admins(db, orgId, event));
  return deliveries;
}

async function invitees(db: Database, event: HubEvent): Promise<Delivery[]> {
  // An organisation invited to a portfolio: its owners and admins. A person invited to join an
  // organisation is not a member of it yet, so they get the invitation email (WP-07) only.
  const invitedOrgId = text(event.payload, 'invitedOrgId');
  if (event.name !== 'group.invited' || !invitedOrgId) return [];
  return [await admins(db, invitedOrgId, event)];
}

/** What a caller gives a delivery beyond the event: the recipients a "named-recipients" event names. */
export interface DeliveryOptions {
  recipients?: Recipients;
}

/**
 * Everyone an event reaches, by organisation, before their settings are applied. The person
 * whose action caused it is left out in their own organisation, except for "named-recipients"
 * events, which go to exactly the people an automation step names.
 */
export async function planDeliveries(
  db: Database,
  actor: Actor,
  event: HubEvent,
  options: DeliveryOptions = {},
): Promise<Delivery[]> {
  let deliveries: Delivery[];
  switch (EVENTS[event.name].audience) {
    case 'fork-maintainers': {
      const repositoryId = event.subject.id;
      const userIds = await inOrganisation(db, event.orgId, async (tx) =>
        unique([
          ...(await membersWithRoles(tx, event.orgId, FORK_MAINTAINER_ROLES)),
          ...(await watchersOf(tx, event.orgId, repositoryId)),
        ]),
      );
      deliveries = [{ orgId: event.orgId, event, userIds }];
      break;
    }
    case 'target-reviewers':
      deliveries = await targetReviewers(db, event);
      break;
    case 'author':
      deliveries = await authors(db, event);
      break;
    case 'run-recipients':
      deliveries = await runRecipients(db, event);
      break;
    case 'named-recipients':
      deliveries = await namedRecipients(db, event, options.recipients);
      break;
    case 'step-approvers':
      deliveries = await stepApprovers(db, event);
      break;
    case 'org-admins':
      deliveries = [await admins(db, event.orgId, event)];
      break;
    case 'group-members':
      deliveries = await groupMembers(db, event);
      break;
    case 'invitee':
      deliveries = await invitees(db, event);
      break;
    case 'watchers':
      deliveries = await watcherDeliveries(db, event);
      break;
    case 'none':
      deliveries = [];
      break;
  }
  const self =
    EVENTS[event.name].audience === 'named-recipients'
      ? null
      : actor.kind === 'agent'
        ? actor.onBehalfOf
        : actor.kind === 'user'
          ? actor.id
          : null;
  return deliveries
    .map((d) => ({
      ...d,
      userIds: unique(d.userIds).filter((id) => !(d.orgId === actor.orgId && id === self)),
    }))
    .filter((d) => d.userIds.length > 0);
}

/** Of these people, the ones who are members of the organisation now. */
export async function currentMembers(
  tx: Transaction,
  orgId: string,
  userIds: readonly string[],
): Promise<string[]> {
  if (userIds.length === 0) return [];
  const m = schema.member;
  const rows = await tx
    .select({ userId: m.userId })
    .from(m)
    .where(and(eq(m.organizationId, orgId), inArray(m.userId, [...userIds])));
  return unique(rows.map((r) => r.userId));
}
