/**
 * Portfolios and networks (groups). An organisation creates a group and invites other
 * organisations by their address. The invitation is the invited organisation's group_members
 * row, written into that organisation through withCrossOrg('group.invite'). The invited
 * organisation accepts or declines inside its own organisation (group.respond), and its
 * membership is inactive until it accepts. The owner removes a member, or invites again one that
 * declined, left or was removed, through withCrossOrg('group.update-membership').
 */
import { and, asc, eq, ne } from 'drizzle-orm';
import {
  GROUP_KINDS,
  PlaybookError,
  validationError,
  type Actor,
  type GroupKind,
} from '@playbook/contracts';
import { schema, withActor, type Database, type Transaction } from '@playbook/db';
import type { AccessResource } from '../access/index.js';
import { defineService, type ServiceOptions } from '../service/index.js';
import { identity } from './auth.js';
import { loadOrganisation, type OrganisationResource } from './organizations.js';
import type { GroupForOrganisation, GroupMemberStatus, GroupMemberSummary } from './types.js';

const uuid = { type: 'string', format: 'uuid' } as const;

export interface GroupResource extends AccessResource {
  kind: 'group';
  ownerOrgId: string;
}

interface GroupRow {
  id: string;
  ownerOrgId: string;
  kind: GroupKind;
  name: string;
  description: string | null;
}

async function groupRow(tx: Transaction, groupId: string): Promise<GroupRow | null> {
  const [row] = await tx
    .select({
      id: schema.groups.id,
      ownerOrgId: schema.groups.ownerOrgId,
      kind: schema.groups.kind,
      name: schema.groups.name,
      description: schema.groups.description,
    })
    .from(schema.groups)
    .where(eq(schema.groups.id, groupId))
    .limit(1);
  return row ?? null;
}

/** A group as the resource of a management action: it belongs to its owner organisation. */
async function loadGroupToManage(tx: Transaction, groupId: string): Promise<GroupResource | null> {
  const row = await groupRow(tx, groupId);
  return row
    ? { kind: 'group', id: row.id, orgId: row.ownerOrgId, ownerOrgId: row.ownerOrgId }
    : null;
}

/**
 * A group as the resource of viewing or answering: the owner's own group, or the acting
 * organisation's own membership of it (row-level security shows nothing else).
 */
async function loadGroupForMember(
  tx: Transaction,
  groupId: string,
  actorOrgId: string,
): Promise<GroupResource | null> {
  const row = await groupRow(tx, groupId);
  if (!row) return null;
  if (row.ownerOrgId === actorOrgId)
    return { kind: 'group', id: row.id, orgId: actorOrgId, ownerOrgId: row.ownerOrgId };
  const status = await ownStatus(tx, groupId, actorOrgId);
  return status
    ? { kind: 'group', id: row.id, orgId: actorOrgId, ownerOrgId: row.ownerOrgId }
    : null;
}

async function ownStatus(
  tx: Transaction,
  groupId: string,
  orgId: string,
): Promise<GroupMemberStatus | null> {
  const [row] = await tx
    .select({ status: schema.groupMembers.status })
    .from(schema.groupMembers)
    .where(and(eq(schema.groupMembers.groupId, groupId), eq(schema.groupMembers.orgId, orgId)))
    .limit(1);
  return row?.status ?? null;
}

async function membersOf(tx: Transaction, groupId: string): Promise<GroupMemberSummary[]> {
  const rows = await tx
    .select({
      orgId: schema.groupMembers.orgId,
      status: schema.groupMembers.status,
      name: schema.organization.name,
    })
    .from(schema.groupMembers)
    .leftJoin(schema.organization, eq(schema.organization.id, schema.groupMembers.orgId))
    .where(eq(schema.groupMembers.groupId, groupId))
    .orderBy(asc(schema.organization.name));
  // A removed organisation is no longer visible (organisation directory): its name is empty.
  return rows.map((r) => ({ orgId: r.orgId, status: r.status, name: r.name ?? '' }));
}

async function organisationName(tx: Transaction, orgId: string): Promise<string> {
  const [row] = await tx
    .select({ name: schema.organization.name })
    .from(schema.organization)
    .where(eq(schema.organization.id, orgId))
    .limit(1);
  return row?.name ?? '';
}

/** The group as the acting organisation sees it. */
async function readGroup(
  tx: Transaction,
  groupId: string,
  actorOrgId: string,
): Promise<GroupForOrganisation> {
  const row = await groupRow(tx, groupId);
  if (!row) throw new PlaybookError('NOT_FOUND');
  const owned = row.ownerOrgId === actorOrgId;
  const status = owned ? undefined : await ownStatus(tx, groupId, actorOrgId);
  return {
    id: row.id,
    ownerOrgId: row.ownerOrgId,
    kind: row.kind,
    name: row.name,
    ...(row.description ? { description: row.description } : {}),
    members: await membersOf(tx, groupId),
    owned,
    ownerName: await organisationName(tx, row.ownerOrgId),
    ...(status ? { status } : {}),
  };
}

// ------------------------------------------------------------ list, create, view

/** Portfolios the organisation owns, and those it was invited to or belongs to (group.view). */
export const listGroups = defineService<
  { organizationId: string },
  OrganisationResource,
  GroupForOrganisation[]
>({
  action: 'group.view',
  resourceKind: 'group',
  input: {
    type: 'object',
    required: ['organizationId'],
    properties: { organizationId: uuid },
    additionalProperties: false,
  },
  load: (tx, input) => loadOrganisation(tx, input.organizationId),
  act: async ({ tx, resource }) => {
    const owned = await tx
      .select({ id: schema.groups.id })
      .from(schema.groups)
      .where(eq(schema.groups.ownerOrgId, resource.id))
      .orderBy(asc(schema.groups.name));
    const joined = await tx
      .select({ id: schema.groups.id })
      .from(schema.groupMembers)
      .innerJoin(schema.groups, eq(schema.groups.id, schema.groupMembers.groupId))
      .where(
        and(eq(schema.groupMembers.orgId, resource.id), ne(schema.groups.ownerOrgId, resource.id)),
      )
      .orderBy(asc(schema.groups.name));
    const groups: GroupForOrganisation[] = [];
    for (const { id } of [...owned, ...joined]) groups.push(await readGroup(tx, id, resource.id));
    return groups;
  },
});

export interface CreateGroupInput {
  organizationId: string;
  kind: GroupKind;
  name: string;
  description?: string;
}

/** Creates a portfolio or network owned by the organisation (group.create). */
export const createGroup = defineService<
  CreateGroupInput,
  OrganisationResource,
  GroupForOrganisation
>({
  action: 'group.create',
  resourceKind: 'group',
  input: {
    type: 'object',
    required: ['organizationId', 'kind', 'name'],
    properties: {
      organizationId: uuid,
      kind: { type: 'string', enum: [...GROUP_KINDS] },
      name: { type: 'string', minLength: 1, maxLength: 200, pattern: '\\S' },
      description: { type: 'string', maxLength: 2000 },
    },
    additionalProperties: false,
  },
  load: (tx, input) => loadOrganisation(tx, input.organizationId),
  act: async ({ tx, actor, input, resource }) => {
    const [row] = await tx
      .insert(schema.groups)
      .values({
        ownerOrgId: resource.id,
        kind: input.kind,
        name: input.name.trim(),
        description: input.description?.trim() || null,
        createdBy: actor.onBehalfOf ?? actor.id,
      })
      .returning({ id: schema.groups.id });
    return readGroup(tx, row!.id, resource.id);
  },
  auditDetails: (output) => ({ groupId: output.id, kind: output.kind }),
});

/** One portfolio, as the acting organisation sees it (group.view). */
export const getGroup = defineService<{ groupId: string }, GroupResource, GroupForOrganisation>({
  action: 'group.view',
  input: {
    type: 'object',
    required: ['groupId'],
    properties: { groupId: uuid },
    additionalProperties: false,
  },
  load: (tx, input, actor) => loadGroupForMember(tx, input.groupId, actor.orgId),
  act: ({ tx, actor, resource }) => readGroup(tx, resource.id, actor.orgId),
});

// ------------------------------------------------------------ answering

/** Accepts or declines the organisation's invitation to a portfolio (group.respond). */
export const respondToGroupInvitation = defineService<
  { groupId: string; accept: boolean },
  GroupResource,
  GroupForOrganisation
>({
  action: 'group.respond',
  input: {
    type: 'object',
    required: ['groupId', 'accept'],
    properties: { groupId: uuid, accept: { type: 'boolean' } },
    additionalProperties: false,
  },
  load: async (tx, input, actor) => {
    const resource = await loadGroupForMember(tx, input.groupId, actor.orgId);
    // The owner has no invitation to answer.
    return resource && resource.ownerOrgId !== actor.orgId ? resource : null;
  },
  act: async ({ tx, actor, input, resource }) => {
    const status = await ownStatus(tx, resource.id, actor.orgId);
    if (status !== 'invited')
      throw validationError([
        {
          field: '/accept',
          code: 'invalid',
          message: 'This invitation has already been answered.',
        },
      ]);
    await tx
      .update(schema.groupMembers)
      .set({
        status: input.accept ? 'active' : 'declined',
        respondedBy: actor.onBehalfOf ?? actor.id,
        respondedAt: new Date().toISOString(),
      })
      .where(
        and(
          eq(schema.groupMembers.groupId, resource.id),
          eq(schema.groupMembers.orgId, actor.orgId),
        ),
      );
    return readGroup(tx, resource.id, actor.orgId);
  },
  auditDetails: (output, { input }) => ({ groupId: output.id, accept: input.accept }),
});

/** The organisation leaves a portfolio it belongs to, or declines an open invitation (group.respond). */
const leaveGroup = defineService<
  { groupId: string; memberOrgId: string },
  GroupResource,
  { status: GroupMemberStatus }
>({
  action: 'group.respond',
  input: {
    type: 'object',
    required: ['groupId', 'memberOrgId'],
    properties: { groupId: uuid, memberOrgId: uuid },
    additionalProperties: false,
  },
  load: async (tx, input, actor) => {
    const resource = await loadGroupForMember(tx, input.groupId, actor.orgId);
    return resource && resource.ownerOrgId !== actor.orgId ? resource : null;
  },
  act: async ({ tx, actor, resource }) => {
    const status = await ownStatus(tx, resource.id, actor.orgId);
    if (status !== 'invited' && status !== 'active')
      throw validationError([
        { field: '/memberOrgId', code: 'invalid', message: 'You are not in this portfolio.' },
      ]);
    const next: GroupMemberStatus = status === 'invited' ? 'declined' : 'left';
    await tx
      .update(schema.groupMembers)
      .set({
        status: next,
        respondedBy: actor.onBehalfOf ?? actor.id,
        respondedAt: new Date().toISOString(),
      })
      .where(
        and(
          eq(schema.groupMembers.groupId, resource.id),
          eq(schema.groupMembers.orgId, actor.orgId),
        ),
      );
    return { status: next };
  },
  auditDetails: (output, { resource }) => ({ groupId: resource.id, status: output.status }),
});

// ------------------------------------------------------------ owner: invite and remove

export interface InviteGroupMemberInput {
  groupId: string;
  /** The invited organisation's address (its slug). */
  orgSlug: string;
}

/** An organisation's id from its address, through the sign-in connection. */
async function organisationBySlug(slug: string): Promise<string | null> {
  const [row] = await identity()
    .authDb.select({ id: schema.organization.id })
    .from(schema.organization)
    .where(eq(schema.organization.slug, slug))
    .limit(1);
  return row?.id ?? null;
}

/** A unique violation: another invitation for the same organisation was made at the same time. */
function isUniqueViolation(error: unknown): boolean {
  for (let e: unknown = error; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause)
    if ((e as { code?: unknown }).code === '23505') return true;
  return false;
}

/** The membership status of an organisation in a group, read as the actor before a write. */
function statusBeforeWrite(
  db: Database,
  actor: Actor,
  groupId: string,
  orgId: string,
): Promise<GroupMemberStatus | null> {
  return withActor(db, actor, (tx) => ownStatus(tx, groupId, orgId));
}

/**
 * Invites an organisation to a portfolio by its address (group.manage). A new invitation, or an
 * invitation again for one that declined, left or was removed. It stays inactive until accepted.
 * The write into the invited organisation runs in the same transaction as the audit rows.
 */
const inviteService = defineService<InviteGroupMemberInput, GroupResource, GroupForOrganisation>({
  action: 'group.manage',
  input: {
    type: 'object',
    required: ['groupId', 'orgSlug'],
    properties: { groupId: uuid, orgSlug: { type: 'string', minLength: 1, maxLength: 100 } },
    additionalProperties: false,
  },
  crossOrg: async (input, actor, db) => {
    const targetOrgId = await organisationBySlug(input.orgSlug.trim().toLowerCase());
    // No target, or the actor's own organisation: act reports it, with no write.
    if (!targetOrgId || targetOrgId === actor.orgId) return null;
    const status = await statusBeforeWrite(db, actor, input.groupId, targetOrgId);
    if (status === 'invited' || status === 'active') return null;
    return {
      operation: status === null ? 'group.invite' : 'group.update-membership',
      target: { orgId: targetOrgId, resourceKind: 'group', resourceId: input.groupId },
    };
  },
  load: (tx, input) => loadGroupToManage(tx, input.groupId),
  act: async ({ tx, actor, input, resource }) => {
    const targetOrgId = await organisationBySlug(input.orgSlug.trim().toLowerCase());
    if (!targetOrgId)
      throw new PlaybookError('NOT_FOUND', {
        message: 'We could not find an organisation with that address.',
        field: '/orgSlug',
      });
    if (targetOrgId === resource.ownerOrgId)
      throw validationError([
        {
          field: '/orgSlug',
          code: 'invalid',
          message: 'This is your own organisation. Invite another one.',
        },
      ]);
    const already = (status: GroupMemberStatus) =>
      validationError([
        {
          field: '/orgSlug',
          code: 'not-unique',
          message:
            status === 'active'
              ? 'This organisation is already in the portfolio.'
              : 'This organisation has already been invited.',
        },
      ]);
    const status = await ownStatus(tx, resource.id, targetOrgId);
    if (status === 'invited' || status === 'active') throw already(status);
    const person = actor.onBehalfOf ?? actor.id;
    try {
      if (status === null) {
        await tx.insert(schema.groupMembers).values({
          groupId: resource.id,
          orgId: targetOrgId,
          status: 'invited',
          invitedBy: person,
        });
      } else {
        // Declined, left or removed: invite again.
        await tx
          .update(schema.groupMembers)
          .set({
            status: 'invited',
            invitedBy: person,
            invitedAt: new Date().toISOString(),
            respondedBy: null,
            respondedAt: null,
          })
          .where(
            and(
              eq(schema.groupMembers.groupId, resource.id),
              eq(schema.groupMembers.orgId, targetOrgId),
            ),
          );
      }
    } catch (error) {
      if (isUniqueViolation(error)) throw already('invited');
      throw error;
    }
    return readGroup(tx, resource.id, actor.orgId);
  },
  auditDetails: (output, { input }) => ({ groupId: output.id, orgSlug: input.orgSlug }),
});

/** Removes an organisation from a portfolio, in the same transaction as the audit rows. */
const removeService = defineService<
  { groupId: string; memberOrgId: string },
  GroupResource,
  { status: GroupMemberStatus }
>({
  action: 'group.manage',
  input: {
    type: 'object',
    required: ['groupId', 'memberOrgId'],
    properties: { groupId: uuid, memberOrgId: uuid },
    additionalProperties: false,
  },
  crossOrg: async (input, actor, db) => {
    if (input.memberOrgId === actor.orgId) return null;
    const status = await statusBeforeWrite(db, actor, input.groupId, input.memberOrgId);
    if (status === null || status === 'removed') return null;
    return {
      operation: 'group.update-membership',
      target: { orgId: input.memberOrgId, resourceKind: 'group', resourceId: input.groupId },
    };
  },
  load: (tx, input) => loadGroupToManage(tx, input.groupId),
  act: async ({ tx, input, resource }) => {
    const status = await ownStatus(tx, resource.id, input.memberOrgId);
    if (status === null) throw new PlaybookError('NOT_FOUND');
    if (status === 'removed') return { status };
    await tx
      .update(schema.groupMembers)
      .set({ status: 'removed' })
      .where(
        and(
          eq(schema.groupMembers.groupId, resource.id),
          eq(schema.groupMembers.orgId, input.memberOrgId),
        ),
      );
    return { status: 'removed' };
  },
  auditDetails: (output, { input, resource }) => ({
    groupId: resource.id,
    memberOrgId: input.memberOrgId,
    status: output.status,
  }),
});

/**
 * Invites an organisation to a portfolio by its address (group.manage). A new invitation, or an
 * invitation again for one that declined, left or was removed. It stays inactive until accepted.
 */
export function inviteGroupMember(
  db: Database,
  actor: Actor,
  input: unknown,
  options?: ServiceOptions,
): Promise<GroupForOrganisation> {
  return inviteService(db, actor, input, options);
}

/**
 * Removes an organisation from a portfolio (the owner, group.manage), or, when memberOrgId is
 * the acting organisation, leaves it or declines its invitation (group.respond).
 */
export function removeGroupMember(
  db: Database,
  actor: Actor,
  input: unknown,
  options?: ServiceOptions,
): Promise<{ status: GroupMemberStatus }> {
  const memberOrgId = (input as { memberOrgId?: unknown } | null)?.memberOrgId;
  if (memberOrgId === actor.orgId) return leaveGroup(db, actor, input, options);
  return removeService(db, actor, input, options);
}
