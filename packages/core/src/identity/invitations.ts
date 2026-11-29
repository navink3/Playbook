/**
 * Invitations to join an organisation by email. An owner or admin invites (member.invite); the
 * email links to /invitations/<id>; the person it was sent to signs in with that address and
 * accepts or declines. Accepting makes them a member with the invited role.
 */
import { and, eq, gt } from 'drizzle-orm';
import {
  PlaybookError,
  ORG_ROLES,
  validationError,
  type Actor,
  type OrgRole,
} from '@playbook/contracts';
import { schema, withActor, type Database } from '@playbook/db';
import { recordAudit } from '../audit/index.js';
import { composeEmail, sendEmail } from '../email/index.js';
import { defineService, inputSchema } from '../service/index.js';
import { identity, INVITATION_LIFETIME_SECONDS, organizationStore } from './auth.js';
import { loadOrganisation, type OrganisationResource } from './organizations.js';
import { roleWithArticle } from './roles.js';
import type { Invitation, InvitationForPerson, PersonRef } from './types.js';

const organizationId = { type: 'string', format: 'uuid' } as const;
const invitationId = { type: 'string', format: 'uuid' } as const;

function toInvitation(row: {
  id: string;
  email: string;
  role: OrgRole;
  status: string;
  expiresAt: string | Date;
}): Invitation {
  return {
    id: row.id,
    email: row.email,
    role: row.role,
    status: row.status,
    expiresAt: new Date(row.expiresAt).toISOString(),
  };
}

/** The link in an invitation email. */
export function invitationUrl(id: string): string {
  return `${identity().options.appUrl}/invitations/${id}`;
}

// ------------------------------------------------------------ list and invite

/** Invitations still waiting for an answer (member.view). */
export const listInvitations = defineService<
  { organizationId: string },
  OrganisationResource,
  Invitation[]
>({
  action: 'member.view',
  resourceKind: 'invitation',
  input: {
    type: 'object',
    required: ['organizationId'],
    properties: { organizationId },
    additionalProperties: false,
  },
  load: (tx, input) => loadOrganisation(tx, input.organizationId),
  act: async ({ tx, resource }) => {
    const rows = await tx
      .select({
        id: schema.invitation.id,
        email: schema.invitation.email,
        role: schema.invitation.role,
        status: schema.invitation.status,
        expiresAt: schema.invitation.expiresAt,
      })
      .from(schema.invitation)
      .where(
        and(
          eq(schema.invitation.organizationId, resource.id),
          eq(schema.invitation.status, 'pending'),
          gt(schema.invitation.expiresAt, new Date().toISOString()),
        ),
      )
      .orderBy(schema.invitation.email);
    return rows.map(toInvitation);
  },
});

export interface InviteMemberInput {
  organizationId: string;
  email: string;
  role: OrgRole;
}

/**
 * Invites someone by email with a role (member.invite) and sends the email. Only an owner may
 * invite another owner. An earlier invitation to the same address is replaced.
 */
export const inviteMember = defineService<InviteMemberInput, OrganisationResource, Invitation>({
  action: 'member.invite',
  input: {
    type: 'object',
    required: ['organizationId', 'email', 'role'],
    properties: {
      organizationId,
      email: { type: 'string', format: 'email', maxLength: 320 },
      role: { type: 'string', enum: [...ORG_ROLES] },
    },
    additionalProperties: false,
  },
  load: (tx, input) => loadOrganisation(tx, input.organizationId),
  act: async ({ tx, actor, input, resource, decision }) => {
    if (input.role === 'owner' && decision.principal?.role !== 'owner')
      throw new PlaybookError('FORBIDDEN', {
        message: 'Only an owner can invite another owner.',
        cause: { reason: 'owner-protection' },
      });
    const email = input.email.toLowerCase();
    const { authDb } = identity();
    const [existing] = await authDb
      .select({ id: schema.member.id })
      .from(schema.member)
      .innerJoin(schema.user, eq(schema.user.id, schema.member.userId))
      .where(and(eq(schema.member.organizationId, resource.id), eq(schema.user.email, email)))
      .limit(1);
    if (existing)
      throw validationError([
        { field: '/email', code: 'not-unique', message: 'This person is already a member.' },
      ]);

    const store = await organizationStore();
    for (const earlier of await store.findPendingInvitation({
      email,
      organizationId: resource.id,
    }))
      await store.updateInvitation({ invitationId: earlier.id, status: 'canceled' });

    const [details] = await tx
      .select({ organisation: schema.organization.name, inviter: schema.user.name })
      .from(schema.organization)
      .innerJoin(schema.user, eq(schema.user.id, actor.onBehalfOf ?? actor.id))
      .where(eq(schema.organization.id, resource.id))
      .limit(1);
    if (!details) throw new PlaybookError('NOT_FOUND');

    const invitation = await store.createInvitation({
      invitation: { email, role: input.role, organizationId: resource.id, teamIds: [] },
      // The store reads only the inviter's id.
      user: { id: actor.onBehalfOf ?? actor.id },
    } as unknown as Parameters<typeof store.createInvitation>[0]);

    const days = Math.round(INVITATION_LIFETIME_SECONDS / 86_400);
    try {
      await sendEmail({
        to: email,
        subject: `${details.inviter} invited you to join ${details.organisation} on Playbook`,
        ...composeEmail({
          heading: `Join ${details.organisation} on Playbook`,
          paragraphs: [
            `${details.inviter} invited you to join ${details.organisation} as ${roleWithArticle(input.role)}.`,
            `Sign in or create an account with this email address (${email}) to accept. The invitation lasts ${days} days.`,
          ],
          action: { label: 'Accept the invitation', url: invitationUrl(invitation.id) },
          footer: 'If you were not expecting this, you can ignore this email.',
        }),
      });
    } catch (error) {
      await store.updateInvitation({ invitationId: invitation.id, status: 'canceled' });
      throw new PlaybookError('INTERNAL', {
        message: 'We could not send the invitation email. Nothing was changed. Try again.',
        cause: error,
      });
    }
    return toInvitation({ ...invitation, role: input.role });
  },
  auditDetails: (output) => ({ invitationId: output.id, role: output.role }),
});

// ------------------------------------------------------------ answering an invitation

const parseInvitation = inputSchema<{ invitationId: string }>({
  type: 'object',
  required: ['invitationId'],
  properties: { invitationId },
  additionalProperties: false,
});

interface StoredInvitation {
  id: string;
  organizationId: string;
  email: string;
  role: OrgRole;
  status: string;
  expiresAt: Date;
  inviterId: string;
}

async function storedInvitation(id: string): Promise<StoredInvitation | null> {
  const [row] = await identity()
    .authDb.select({
      id: schema.invitation.id,
      organizationId: schema.invitation.organizationId,
      email: schema.invitation.email,
      role: schema.invitation.role,
      status: schema.invitation.status,
      expiresAt: schema.invitation.expiresAt,
      inviterId: schema.invitation.inviterId,
    })
    .from(schema.invitation)
    .where(eq(schema.invitation.id, id))
    .limit(1);
  return row ? { ...row, expiresAt: new Date(row.expiresAt) } : null;
}

async function emailOf(userId: string): Promise<string | null> {
  const [row] = await identity()
    .authDb.select({ email: schema.user.email })
    .from(schema.user)
    .where(eq(schema.user.id, userId))
    .limit(1);
  return row?.email ?? null;
}

/** The invitation, if it was sent to this person's email address. Otherwise NOT_FOUND. */
async function invitationFor(person: PersonRef, raw: unknown): Promise<StoredInvitation> {
  const { invitationId: id } = parseInvitation(raw);
  if (person.kind !== 'user') throw new PlaybookError('AGENT_NOT_ALLOWED');
  const [invitation, email] = await Promise.all([storedInvitation(id), emailOf(person.id)]);
  if (!invitation || !email || invitation.email.toLowerCase() !== email.toLowerCase())
    throw new PlaybookError('NOT_FOUND');
  return invitation;
}

function stillOpen(invitation: StoredInvitation): void {
  if (invitation.status !== 'pending' || invitation.expiresAt.getTime() <= Date.now())
    throw validationError([
      {
        field: '/invitationId',
        code: 'invalid',
        message:
          invitation.status === 'pending'
            ? 'This invitation has expired. Ask for a new one.'
            : 'This invitation has already been answered or withdrawn.',
      },
    ]);
}

/**
 * The invitation as the signed-in person sees it. Sent to another address: only that fact, with
 * no organisation name. Unknown: NOT_FOUND.
 */
export async function getInvitationForPerson(
  person: PersonRef,
  raw: unknown,
): Promise<InvitationForPerson> {
  const { invitationId: id } = parseInvitation(raw);
  const invitation = await storedInvitation(id);
  if (!invitation) throw new PlaybookError('NOT_FOUND');
  const email = await emailOf(person.id);
  if (!email || invitation.email.toLowerCase() !== email.toLowerCase())
    return { id, forThisPerson: false };
  const { authDb } = identity();
  const [organisation] = await authDb
    .select({ name: schema.organization.name })
    .from(schema.organization)
    .where(eq(schema.organization.id, invitation.organizationId))
    .limit(1);
  const [inviter] = await authDb
    .select({ name: schema.user.name })
    .from(schema.user)
    .where(eq(schema.user.id, invitation.inviterId))
    .limit(1);
  return {
    id,
    forThisPerson: true,
    organisationName: organisation?.name ?? '',
    inviterName: inviter?.name ?? '',
    role: invitation.role,
    status: invitation.status,
    expired: invitation.expiresAt.getTime() <= Date.now(),
  };
}

/**
 * Accepts an invitation sent to the person's email address: they become a member with the
 * invited role, and the organisation becomes the one their session works in. Recorded as
 * invitation.accept in the organisation's audit log.
 */
export async function acceptInvitation(
  db: Database,
  person: PersonRef & { sessionToken?: string },
  raw: unknown,
): Promise<{ organizationId: string; role: OrgRole; memberId: string }> {
  const invitation = await invitationFor(person, raw);
  stillOpen(invitation);
  const store = await organizationStore();
  // Claim the invitation first, so it can be used once only.
  const claimed = await store.updateInvitation({
    invitationId: invitation.id,
    status: 'accepted',
    fromStatus: 'pending',
  } as Parameters<typeof store.updateInvitation>[0]);
  if (!claimed) stillOpen({ ...invitation, status: 'accepted' });

  const existing = await store.checkMembership({
    userId: person.id,
    organizationId: invitation.organizationId,
  });
  const member =
    existing ??
    (await store.createMember({
      organizationId: invitation.organizationId,
      userId: person.id,
      role: invitation.role,
    }));

  const actor: Actor = { kind: 'user', id: person.id, orgId: invitation.organizationId };
  await withActor(db, actor, (tx) =>
    recordAudit(tx, {
      actor,
      action: 'invitation.accept',
      resourceKind: 'invitation',
      resourceId: invitation.id,
      result: 'allowed',
      details: {
        invitationId: invitation.id,
        memberId: member.id,
        role: existing ? existing.role : invitation.role,
        inviterId: invitation.inviterId,
      },
    }),
  );
  if (person.sessionToken) {
    const context = await identity().auth.$context;
    await context.internalAdapter.updateSession(person.sessionToken, {
      activeOrganizationId: invitation.organizationId,
    });
  }
  return {
    organizationId: invitation.organizationId,
    role: (existing?.role as OrgRole | undefined) ?? invitation.role,
    memberId: member.id,
  };
}

/**
 * Declines an invitation sent to the person's email address. The person is not a member, so
 * nothing can be written to the organisation's audit log; the invitation keeps the answer
 * (status rejected), which the organisation sees.
 */
export async function declineInvitation(person: PersonRef, raw: unknown): Promise<void> {
  const invitation = await invitationFor(person, raw);
  stillOpen(invitation);
  const store = await organizationStore();
  await store.updateInvitation({
    invitationId: invitation.id,
    status: 'rejected',
    fromStatus: 'pending',
  } as Parameters<typeof store.updateInvitation>[0]);
}
