/**
 * People in an organisation: list them, invite by email, change a role, remove someone, leave.
 *
 * Core authorises with the permission matrix first (defineService), then Better Auth writes member
 * and invitation through the sign-in connection, then the audit row is written. PERMISSION_RULES
 * owner-protection: an admin cannot remove an owner, change an owner's role or make anyone an
 * owner, and an organisation always keeps at least one owner. Changes to one organisation's members
 * are serialised with a transaction lock, so two owners cannot both step down at once.
 */
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { PlaybookError, ORG_ROLES, type Actor, type OrgRole } from '@playbook/contracts';
import { schema, withActor, type Database, type Transaction } from '@playbook/db';
import type { AccessResource } from '../access/index.js';
import { recordAudit } from '../audit/index.js';
import { defineService, inputSchema } from '../service/index.js';
import { identity, organizationStore } from './auth.js';
import { loadOrganisation, type OrganisationResource } from './organizations.js';
import type { Member } from './types.js';

const organizationId = { type: 'string', format: 'uuid' } as const;
const memberId = { type: 'string', format: 'uuid' } as const;
const role = { type: 'string', enum: [...ORG_ROLES] } as const;

export interface MemberResource extends AccessResource {
  kind: 'member';
  userId: string;
  role: OrgRole;
}

/** Holds the organisation's member lock until the transaction ends. */
async function lockMembers(tx: Transaction, orgId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`hub.members:${orgId}`}, 0))`,
  );
}

async function ownerCount(tx: Transaction, orgId: string): Promise<number> {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(schema.member)
    .where(and(eq(schema.member.organizationId, orgId), eq(schema.member.role, 'owner')));
  return row?.count ?? 0;
}

async function loadMember(
  tx: Transaction,
  orgId: string,
  id: string,
): Promise<MemberResource | null> {
  const [row] = await tx
    .select({ id: schema.member.id, userId: schema.member.userId, role: schema.member.role })
    .from(schema.member)
    .where(and(eq(schema.member.id, id), eq(schema.member.organizationId, orgId)))
    .limit(1);
  return row ? { kind: 'member', id: row.id, orgId, userId: row.userId, role: row.role } : null;
}

/** Email addresses of people, read through the sign-in connection (hub_app cannot read them). */
export async function emailsOf(userIds: readonly string[]): Promise<Map<string, string>> {
  if (userIds.length === 0) return new Map();
  const rows = await identity()
    .authDb.select({ id: schema.user.id, email: schema.user.email })
    .from(schema.user)
    .where(inArray(schema.user.id, [...userIds]));
  return new Map(rows.map((r) => [r.id, r.email]));
}

async function readMembers(tx: Transaction, orgId: string, ids?: string[]): Promise<Member[]> {
  const rows = await tx
    .select({
      id: schema.member.id,
      userId: schema.member.userId,
      role: schema.member.role,
      createdAt: schema.member.createdAt,
      name: schema.user.name,
    })
    .from(schema.member)
    .innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
    .where(
      and(
        eq(schema.member.organizationId, orgId),
        ids ? inArray(schema.member.id, ids) : undefined,
      ),
    )
    .orderBy(asc(schema.user.name), asc(schema.member.createdAt));
  const emails = await emailsOf(rows.map((r) => r.userId));
  return rows.map((r) => ({
    id: r.id,
    userId: r.userId,
    name: r.name,
    email: emails.get(r.userId) ?? '',
    role: r.role,
    createdAt: new Date(r.createdAt).toISOString(),
  }));
}

function ownerOnly(message: string): PlaybookError {
  return new PlaybookError('FORBIDDEN', { message, cause: { reason: 'owner-protection' } });
}

const LAST_OWNER =
  'An organisation must always have at least one owner. Make someone else an owner first.';

// ------------------------------------------------------------ list

/** Everyone in the organisation, with their email address and role (member.view). */
export const listMembers = defineService<
  { organizationId: string },
  OrganisationResource,
  Member[]
>({
  action: 'member.view',
  input: {
    type: 'object',
    required: ['organizationId'],
    properties: { organizationId },
    additionalProperties: false,
  },
  load: (tx, input) => loadOrganisation(tx, input.organizationId),
  act: ({ tx, resource }) => readMembers(tx, resource.id),
});

// ------------------------------------------------------------ change role

export interface ChangeRoleInput {
  organizationId: string;
  memberId: string;
  role: OrgRole;
}

/** Changes a member's role (member.change-role), keeping owner-protection. */
export const changeMemberRole = defineService<ChangeRoleInput, MemberResource, Member>({
  action: 'member.change-role',
  input: {
    type: 'object',
    required: ['organizationId', 'memberId', 'role'],
    properties: { organizationId, memberId, role },
    additionalProperties: false,
  },
  load: (tx, input) => loadMember(tx, input.organizationId, input.memberId),
  act: async ({ tx, input, resource, decision }) => {
    await lockMembers(tx, resource.orgId!);
    const current = await loadMember(tx, resource.orgId!, resource.id);
    if (!current) throw new PlaybookError('NOT_FOUND');
    resource.role = current.role;
    const actorRole = decision.principal?.role;
    if ((current.role === 'owner' || input.role === 'owner') && actorRole !== 'owner')
      throw ownerOnly('Only an owner can change who is an owner.');
    if (
      current.role === 'owner' &&
      input.role !== 'owner' &&
      (await ownerCount(tx, resource.orgId!)) <= 1
    )
      throw ownerOnly(LAST_OWNER);
    if (current.role !== input.role)
      await (await organizationStore()).updateMember(resource.id, input.role);
    const [member] = await readMembers(tx, resource.orgId!, [resource.id]);
    if (!member) throw new PlaybookError('NOT_FOUND');
    return member;
  },
  auditDetails: (output, { resource }) => ({
    memberId: output.id,
    userId: output.userId,
    oldRole: resource.role,
    newRole: output.role,
  }),
});

// ------------------------------------------------------------ remove

/** Removes someone from the organisation (member.remove), keeping owner-protection. */
export const removeMember = defineService<
  { organizationId: string; memberId: string },
  MemberResource,
  { memberId: string; userId: string; role: OrgRole }
>({
  action: 'member.remove',
  input: {
    type: 'object',
    required: ['organizationId', 'memberId'],
    properties: { organizationId, memberId },
    additionalProperties: false,
  },
  load: (tx, input) => loadMember(tx, input.organizationId, input.memberId),
  act: async ({ tx, actor, resource, decision }) => {
    await lockMembers(tx, resource.orgId!);
    const current = await loadMember(tx, resource.orgId!, resource.id);
    if (!current) throw new PlaybookError('NOT_FOUND');
    if (current.userId === actor.id)
      throw new PlaybookError('FORBIDDEN', {
        message: 'To leave this organisation, use Leave organisation.',
      });
    if (current.role === 'owner' && decision.principal?.role !== 'owner')
      throw ownerOnly('Only an owner can remove an owner.');
    if (current.role === 'owner' && (await ownerCount(tx, resource.orgId!)) <= 1)
      throw ownerOnly(LAST_OWNER);
    await (
      await organizationStore()
    ).deleteMember({
      memberId: current.id,
      organizationId: resource.orgId!,
      userId: current.userId,
    });
    return { memberId: current.id, userId: current.userId, role: current.role };
  },
  auditDetails: (output) => ({
    memberId: output.memberId,
    userId: output.userId,
    oldRole: output.role,
    newRole: null,
  }),
});

// ------------------------------------------------------------ leave

const parseLeave = inputSchema<{ organizationId: string }>({
  type: 'object',
  required: ['organizationId'],
  properties: { organizationId },
  additionalProperties: false,
});

/**
 * The person leaves the organisation the actor is acting in. Any member may, except the last owner.
 * the permission matrix has no matrix row for leaving (it is not managing other people), so it is
 * recorded as member.leave; the audit row is written while the person is still a member.
 */
export async function leaveOrganization(
  db: Database,
  actor: Actor,
  raw: unknown,
): Promise<{ memberId: string }> {
  const input = parseLeave(raw);
  if (actor.kind !== 'user') throw new PlaybookError('AGENT_NOT_ALLOWED');
  if (input.organizationId !== actor.orgId) throw new PlaybookError('NOT_FOUND');
  try {
    return await withActor(db, actor, async (tx) => {
      await lockMembers(tx, actor.orgId);
      const [own] = await tx
        .select({ id: schema.member.id, role: schema.member.role })
        .from(schema.member)
        .where(
          and(eq(schema.member.organizationId, actor.orgId), eq(schema.member.userId, actor.id)),
        )
        .limit(1);
      if (!own) throw new PlaybookError('NOT_FOUND');
      if (own.role === 'owner' && (await ownerCount(tx, actor.orgId)) <= 1)
        throw ownerOnly(
          'You are the only owner. Make someone else an owner before you leave the organisation.',
        );
      await recordAudit(tx, {
        actor,
        action: 'member.leave',
        resourceKind: 'member',
        resourceId: own.id,
        result: 'allowed',
        details: { memberId: own.id, userId: actor.id, oldRole: own.role, newRole: null },
      });
      await (
        await organizationStore()
      ).deleteMember({ memberId: own.id, organizationId: actor.orgId, userId: actor.id });
      return { memberId: own.id };
    });
  } catch (thrown) {
    const error =
      thrown instanceof PlaybookError ? thrown : new PlaybookError('INTERNAL', { cause: thrown });
    await withActor(db, actor, (tx) =>
      recordAudit(tx, {
        actor,
        action: 'member.leave',
        resourceKind: 'member',
        result: error.code === 'FORBIDDEN' || error.code === 'NOT_FOUND' ? 'denied' : 'failed',
        details: { code: error.code },
      }),
    ).catch(() => undefined);
    throw error;
  }
}
