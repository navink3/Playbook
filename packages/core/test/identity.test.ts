/**
 * Identity and organisations against real PostgreSQL and Mailpit: invitations, members, roles and
 * the services around them.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '@playbook/contracts';
import { schema, withActor } from '@playbook/db';
import { eq } from 'drizzle-orm';
import {
  acceptInvitation,
  actorFor,
  changeMemberRole,
  createGroup,
  createOrganization,
  declineInvitation,
  defaultLimits,
  getActor,
  getInvitationForPerson,
  getOrganization,
  getSignedInPerson,
  inviteGroupMember,
  inviteMember,
  leaveOrganization,
  limitsOf,
  listInvitations,
  listMembers,
  listMyOrganizations,
  platformStatusOf,
  removeMember,
  requestPasswordReset,
  resetPassword,
  respondToGroupInvitation,
  signIn,
  switchOrganization,
  updateOrganization,
} from '../src/index.js';
import { expectPlaybookError } from './fixtures.js';
import { createIdentityHarness, emailTo, type IdentityHarness } from './identity-fixtures.js';

let h: IdentityHarness;

beforeAll(async () => {
  h = await createIdentityHarness();
});
afterAll(async () => {
  await h.close();
});

function memberIdOf(members: { id: string; userId: string }[], userId: string): string {
  const member = members.find((m) => m.userId === userId);
  if (!member) throw new Error('member not found');
  return member.id;
}

describe('invitations', () => {
  it('An invitation accepted from its Mailpit email link joins with the invited role.', async () => {
    const { orgId, owner } = await h.createOwnedOrganisation('Northwind Trading');
    const invitee = await h.signUpPerson('Imogen Approver');

    const invitation = await inviteMember(h.db, owner, {
      organizationId: orgId,
      email: invitee.email.toUpperCase(),
      role: 'approver',
    });
    expect(invitation).toMatchObject({ email: invitee.email, role: 'approver', status: 'pending' });
    expect(await listInvitations(h.db, owner, { organizationId: orgId })).toHaveLength(1);

    // The email arrives in Mailpit with a link to the invitation page.
    const email = await emailTo(invitee.email);
    expect(email.subject).toContain('Northwind Trading');
    expect(email.text).toContain('an Approver');
    const link = /https?:\/\/\S+\/invitations\/([0-9a-f-]{36})/.exec(email.text);
    expect(link).not.toBeNull();
    expect(email.html).toContain(link![0]);
    const token = link![1]!;

    // The page shows the invitation to the person it was sent to.
    const seen = await getInvitationForPerson(
      { kind: 'user', id: invitee.userId },
      { invitationId: token },
    );
    expect(seen).toMatchObject({
      forThisPerson: true,
      organisationName: 'Northwind Trading',
      role: 'approver',
      status: 'pending',
      expired: false,
    });

    // Accepting from the link joins with the invited role and makes it the active organisation.
    const joined = await acceptInvitation(
      h.db,
      { kind: 'user', id: invitee.userId, sessionToken: invitee.sessionToken },
      { invitationId: token },
    );
    expect(joined).toMatchObject({ organizationId: orgId, role: 'approver' });
    const actor = await getActor(new Headers({ cookie: invitee.cookie }), h.db);
    expect(actor).toEqual({ kind: 'user', id: invitee.userId, orgId });
    const members = await listMembers(h.db, actor!, { organizationId: orgId });
    expect(members.find((m) => m.userId === invitee.userId)).toMatchObject({
      role: 'approver',
      email: invitee.email,
      name: 'Imogen Approver',
    });
    expect(await listInvitations(h.db, owner, { organizationId: orgId })).toHaveLength(0);
    const audit = await h.auditRows({ action: 'invitation.accept', actorId: invitee.userId });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ org_id: orgId, result: 'allowed' });

    // The link works once.
    await expectPlaybookError(
      acceptInvitation(h.db, { kind: 'user', id: invitee.userId }, { invitationId: token }),
      'VALIDATION_FAILED',
    );
  });

  it('an invitation for another address is not found, and its page shows nothing about it', async () => {
    const { orgId, owner } = await h.createOwnedOrganisation('Private Name Ltd');
    const invitation = await inviteMember(h.db, owner, {
      organizationId: orgId,
      email: h.uniqueEmail('someone'),
      role: 'editor',
    });
    const stranger = await h.signUpPerson('Stranger');
    const seen = await getInvitationForPerson(
      { kind: 'user', id: stranger.userId },
      { invitationId: invitation.id },
    );
    expect(seen).toEqual({ id: invitation.id, forThisPerson: false });
    await expectPlaybookError(
      acceptInvitation(
        h.db,
        { kind: 'user', id: stranger.userId },
        { invitationId: invitation.id },
      ),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      getInvitationForPerson({ kind: 'user', id: stranger.userId }, { invitationId: randomUUID() }),
      'NOT_FOUND',
    );
  });

  it('a declined invitation cannot be accepted afterwards', async () => {
    const { orgId, owner } = await h.createOwnedOrganisation();
    const invitee = await h.signUpPerson();
    const invitation = await inviteMember(h.db, owner, {
      organizationId: orgId,
      email: invitee.email,
      role: 'viewer',
    });
    await declineInvitation({ kind: 'user', id: invitee.userId }, { invitationId: invitation.id });
    await expectPlaybookError(
      acceptInvitation(h.db, { kind: 'user', id: invitee.userId }, { invitationId: invitation.id }),
      'VALIDATION_FAILED',
    );
    expect(await listMyOrganizations({ kind: 'user', id: invitee.userId })).toEqual([]);
  });

  it('only owners and admins invite, only an owner invites an owner, and members are not invited twice', async () => {
    const { orgId, owner, person } = await h.createOwnedOrganisation();
    const { actor: admin } = await h.joinAs(orgId, owner, 'admin');
    const { actor: editor } = await h.joinAs(orgId, owner, 'editor');
    await expectPlaybookError(
      inviteMember(h.db, editor, { organizationId: orgId, email: h.uniqueEmail(), role: 'viewer' }),
      'FORBIDDEN',
    );
    await expectPlaybookError(
      inviteMember(h.db, admin, { organizationId: orgId, email: h.uniqueEmail(), role: 'owner' }),
      'FORBIDDEN',
    );
    await inviteMember(h.db, admin, {
      organizationId: orgId,
      email: h.uniqueEmail(),
      role: 'editor',
    });
    const again = await expectPlaybookError(
      inviteMember(h.db, owner, { organizationId: orgId, email: person.email, role: 'viewer' }),
      'VALIDATION_FAILED',
    );
    expect(again.details?.issues?.[0]).toMatchObject({ field: '/email', code: 'not-unique' });
    await expectPlaybookError(
      inviteMember(h.db, owner, { organizationId: orgId, email: 'not an email', role: 'viewer' }),
      'VALIDATION_FAILED',
    );
  });
});

describe('organisations and members', () => {
  it("A member of one organisation cannot list another's members (NOT_FOUND).", async () => {
    const a = await h.createOwnedOrganisation('Alpha');
    const b = await h.createOwnedOrganisation('Bravo');
    await expectPlaybookError(listMembers(h.db, a.owner, { organizationId: b.orgId }), 'NOT_FOUND');
    await expectPlaybookError(
      listInvitations(h.db, a.owner, { organizationId: b.orgId }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      getOrganization(h.db, a.owner, { organizationId: b.orgId }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      listMembers(h.db, a.owner, { organizationId: randomUUID() }),
      'NOT_FOUND',
    );

    // Still NOT_FOUND when the organisations share a portfolio, so each can see the other's name.
    const group = await createGroup(h.db, a.owner, {
      organizationId: a.orgId,
      kind: 'portfolio',
      name: 'Alpha portfolio',
    });
    const [bravo] = await listMyOrganizations({ kind: 'user', id: b.owner.id });
    await inviteGroupMember(h.db, a.owner, { groupId: group.id, orgSlug: bravo!.slug });
    await respondToGroupInvitation(h.db, b.owner, { groupId: group.id, accept: true });
    await expectPlaybookError(listMembers(h.db, a.owner, { organizationId: b.orgId }), 'NOT_FOUND');
    await expectPlaybookError(listMembers(h.db, b.owner, { organizationId: a.orgId }), 'NOT_FOUND');

    // A person who is not a member, claiming the organisation, gets nothing either.
    const outsider: Actor = { kind: 'user', id: a.owner.id, orgId: b.orgId };
    await expectPlaybookError(
      listMembers(h.db, outsider, { organizationId: b.orgId }),
      'NOT_FOUND',
    );
    expect(await listMembers(h.db, b.owner, { organizationId: b.orgId })).toHaveLength(1);
  });

  it('Role changes and removals appear in the audit log with actor and old and new role.', async () => {
    const { orgId, owner } = await h.createOwnedOrganisation('Audit Ltd');
    const { actor: admin } = await h.joinAs(orgId, owner, 'admin');
    const { actor: editor } = await h.joinAs(orgId, owner, 'editor');
    const members = await listMembers(h.db, owner, { organizationId: orgId });
    const editorMemberId = memberIdOf(members, editor.id);

    const changed = await changeMemberRole(h.db, admin, {
      organizationId: orgId,
      memberId: editorMemberId,
      role: 'approver',
    });
    expect(changed).toMatchObject({ id: editorMemberId, role: 'approver' });

    await removeMember(h.db, owner, { organizationId: orgId, memberId: editorMemberId });
    expect(
      (await listMembers(h.db, owner, { organizationId: orgId })).map((m) => m.userId),
    ).not.toContain(editor.id);
    expect(await actorFor(h.db, { userId: editor.id, activeOrganizationId: orgId })).toBeNull();

    const [roleChange] = await h.auditRows({ action: 'member.change-role', actorId: admin.id });
    expect(roleChange).toMatchObject({
      org_id: orgId,
      actor_kind: 'user',
      actor_id: admin.id,
      resource_kind: 'member',
      resource_id: editorMemberId,
      result: 'allowed',
      details: { userId: editor.id, oldRole: 'editor', newRole: 'approver' },
    });
    const [removal] = await h.auditRows({ action: 'member.remove', actorId: owner.id });
    expect(removal).toMatchObject({
      org_id: orgId,
      actor_id: owner.id,
      resource_id: editorMemberId,
      result: 'allowed',
      details: { userId: editor.id, oldRole: 'approver', newRole: null },
    });
  });

  it("An admin cannot remove an owner or change an owner's role; the last owner cannot leave.", async () => {
    const { orgId, owner } = await h.createOwnedOrganisation('Protected Ltd');
    const { actor: admin } = await h.joinAs(orgId, owner, 'admin');
    const { actor: viewer } = await h.joinAs(orgId, owner, 'viewer');
    const members = await listMembers(h.db, owner, { organizationId: orgId });
    const ownerMemberId = memberIdOf(members, owner.id);
    const viewerMemberId = memberIdOf(members, viewer.id);

    // An admin cannot remove an owner or change an owner's role, or make anyone an owner.
    await expectPlaybookError(
      removeMember(h.db, admin, { organizationId: orgId, memberId: ownerMemberId }),
      'FORBIDDEN',
    );
    await expectPlaybookError(
      changeMemberRole(h.db, admin, {
        organizationId: orgId,
        memberId: ownerMemberId,
        role: 'viewer',
      }),
      'FORBIDDEN',
    );
    await expectPlaybookError(
      changeMemberRole(h.db, admin, {
        organizationId: orgId,
        memberId: viewerMemberId,
        role: 'owner',
      }),
      'FORBIDDEN',
    );
    // Below admin, people cannot manage members at all.
    await expectPlaybookError(
      removeMember(h.db, viewer, { organizationId: orgId, memberId: ownerMemberId }),
      'FORBIDDEN',
    );

    // The last owner cannot leave, or step down.
    await expectPlaybookError(
      leaveOrganization(h.db, owner, { organizationId: orgId }),
      'FORBIDDEN',
    );
    await expectPlaybookError(
      changeMemberRole(h.db, owner, {
        organizationId: orgId,
        memberId: ownerMemberId,
        role: 'admin',
      }),
      'FORBIDDEN',
    );
    expect(
      (await listMembers(h.db, owner, { organizationId: orgId })).find((m) => m.userId === owner.id)
        ?.role,
    ).toBe('owner');

    // Each refusal is in the audit log.
    const denials = (await h.auditRows()).filter(
      (r) => r.org_id === orgId && r.result === 'denied',
    );
    expect(denials.map((r) => r.action).sort()).toEqual(
      [
        'member.change-role',
        'member.change-role',
        'member.change-role',
        'member.leave',
        'member.remove',
        'member.remove',
      ].sort(),
    );

    // With a second owner, the first may leave.
    await changeMemberRole(h.db, owner, {
      organizationId: orgId,
      memberId: viewerMemberId,
      role: 'owner',
    });
    await leaveOrganization(h.db, owner, { organizationId: orgId });
    expect(await actorFor(h.db, { userId: owner.id, activeOrganizationId: orgId })).toBeNull();
    // An owner can step down another owner while one remains, but not the last one.
    const remaining = await listMembers(h.db, viewer, { organizationId: orgId });
    expect(remaining.filter((m) => m.role === 'owner').map((m) => m.userId)).toEqual([viewer.id]);
    await expectPlaybookError(
      leaveOrganization(h.db, viewer, { organizationId: orgId }),
      'FORBIDDEN',
    );
    const [left] = await h
      .auditRows({ action: 'member.leave', actorId: owner.id })
      .then((rows) => rows.filter((r) => r.result === 'allowed'));
    expect(left).toMatchObject({ org_id: orgId, details: { oldRole: 'owner', newRole: null } });
  });

  it('creating an organisation makes the person its owner, with settings and an audit row', async () => {
    const person = await h.signUpPerson('Founder');
    const slug = `founder-${randomBytes(4).toString('hex')}`;
    const organisation = await createOrganization(
      h.db,
      { kind: 'user', id: person.userId },
      { name: '  Founder & Co  ', slug, industryCode: undefined },
    );
    expect(organisation).toMatchObject({ name: 'Founder & Co', slug, publisherStatus: 'none' });
    expect(await listMyOrganizations({ kind: 'user', id: person.userId })).toEqual([
      { id: organisation.id, name: 'Founder & Co', slug, role: 'owner' },
    ]);
    const owner: Actor = { kind: 'user', id: person.userId, orgId: organisation.id };
    const settings = await withActor(h.db, owner, (tx) =>
      tx
        .select()
        .from(schema.organizationSettings)
        .where(eq(schema.organizationSettings.orgId, organisation.id)),
    );
    expect(settings).toHaveLength(1);
    expect(await h.auditRows({ action: 'org.create', actorId: person.userId })).toHaveLength(1);

    // The address is unique, and must look like one.
    const taken = await expectPlaybookError(
      createOrganization(h.db, { kind: 'user', id: person.userId }, { name: 'Other', slug }),
      'VALIDATION_FAILED',
    );
    expect(taken.details?.issues?.[0]).toMatchObject({ field: '/slug', code: 'not-unique' });
    await expectPlaybookError(
      createOrganization(
        h.db,
        { kind: 'user', id: person.userId },
        { name: 'X', slug: 'Bad Slug' },
      ),
      'VALIDATION_FAILED',
    );
    // An unknown industry leaves nothing behind.
    const badSlug = `bad-industry-${randomBytes(4).toString('hex')}`;
    await expectPlaybookError(
      createOrganization(
        h.db,
        { kind: 'user', id: person.userId },
        { name: 'Bad industry', slug: badSlug, industryCode: 'not-an-industry' },
      ),
      'VALIDATION_FAILED',
    );
    expect(
      (await listMyOrganizations({ kind: 'user', id: person.userId })).map((o) => o.slug),
    ).toEqual([slug]);
  });

  it('owners and admins update the profile; others cannot', async () => {
    const { orgId, owner } = await h.createOwnedOrganisation('Profile Ltd');
    const { actor: editor } = await h.joinAs(orgId, owner, 'editor');
    const [industry] = await withActor(h.db, owner, (tx) =>
      tx.select({ code: schema.industries.code }).from(schema.industries).limit(1),
    );
    const updated = await updateOrganization(h.db, owner, {
      organizationId: orgId,
      name: 'Profile Group',
      publisherBio: 'Operators of retail businesses.',
      ...(industry ? { industryCode: industry.code } : {}),
    });
    expect(updated).toMatchObject({
      name: 'Profile Group',
      publisherBio: 'Operators of retail businesses.',
      ...(industry ? { industryCode: industry.code } : {}),
    });
    expect(await getOrganization(h.db, editor, { organizationId: orgId })).toMatchObject({
      name: 'Profile Group',
    });
    await expectPlaybookError(
      updateOrganization(h.db, editor, { organizationId: orgId, name: 'Mine now' }),
      'FORBIDDEN',
    );
  });
});

describe('sessions and the request actor', () => {
  it('getActor returns the signed-in person in their active organisation, verified, or null', async () => {
    const a = await h.createOwnedOrganisation('Active One');
    const b = await h.createOwnedOrganisation('Active Two');
    const headers = new Headers({ cookie: a.person.cookie });

    // No active organisation yet on this session.
    expect(await getActor(headers, h.db)).toBeNull();
    expect(await getSignedInPerson(headers)).toMatchObject({
      userId: a.person.userId,
      email: a.person.email,
      activeOrganizationId: null,
    });
    await switchOrganization(h.db, a.person, { organizationId: a.orgId });
    expect(await getActor(headers, h.db)).toEqual({
      kind: 'user',
      id: a.person.userId,
      orgId: a.orgId,
    });

    // Switching to an organisation the person is not in is NOT_FOUND and changes nothing.
    await expectPlaybookError(
      switchOrganization(h.db, a.person, { organizationId: b.orgId }),
      'NOT_FOUND',
    );
    expect((await getActor(headers, h.db))?.orgId).toBe(a.orgId);

    // Signed out, or a made-up cookie: no actor.
    expect(await getActor(new Headers(), h.db)).toBeNull();
    expect(
      await getActor(new Headers({ cookie: 'better-auth.session_token=forged' }), h.db),
    ).toBeNull();
    expect(await getActor(new Request('http://localhost/', { headers }), h.db)).not.toBeNull();
  });

  it('signing in starts in the first organisation; a wrong password is refused plainly', async () => {
    const { orgId, person } = await h.createOwnedOrganisation('Sign In Ltd');
    const session = await signIn({ email: person.email, password: 'a long test password' });
    const [stored] = await h.identity.authDb
      .select({ activeOrganizationId: schema.session.activeOrganizationId })
      .from(schema.session)
      .where(eq(schema.session.token, session.sessionToken));
    expect(stored?.activeOrganizationId).toBe(orgId);
    const wrong = await expectPlaybookError(
      signIn({ email: person.email, password: 'not the password' }),
      'UNAUTHENTICATED',
    );
    expect(wrong.message).toBe('The email address or password is not right.');
  });

  it('a password reset email sets a new password', async () => {
    const person = await h.signUpPerson('Forgetful');
    await requestPasswordReset({ email: person.email });
    const email = await emailTo(person.email);
    const token = /reset-password\?token=([^\s"&]+)/.exec(email.text)?.[1];
    expect(token).toBeTruthy();
    await resetPassword({ token: decodeURIComponent(token!), password: 'a brand new password' });
    await expectPlaybookError(
      signIn({ email: person.email, password: 'a long test password' }),
      'UNAUTHENTICATED',
    );
    expect((await signIn({ email: person.email, password: 'a brand new password' })).userId).toBe(
      person.userId,
    );
    await expectPlaybookError(
      resetPassword({ token: decodeURIComponent(token!), password: 'another new password' }),
      'VALIDATION_FAILED',
    );
    // Unknown addresses look the same as known ones.
    await requestPasswordReset({ email: h.uniqueEmail('nobody') });
  });
});

describe('platform status and limits', () => {
  it('a missing row means the defaults; an operator-set row is read', async () => {
    const { orgId, owner } = await h.createOwnedOrganisation('Limits Ltd');
    await withActor(h.db, owner, async (tx) => {
      expect(await platformStatusOf(tx, orgId)).toEqual({
        isOperator: false,
        publisherStatus: 'none',
        publisherStatusReason: null,
      });
      expect(await limitsOf(tx, orgId)).toEqual(defaultLimits());
    });
    await h.owner.query(
      `insert into organization_platform (org_id, publisher_status) values ($1, 'verified')`,
      [orgId],
    );
    await h.owner.query(
      `insert into organization_limits (org_id, ai_monthly_limit_usd) values ($1, 12.5)`,
      [orgId],
    );
    await withActor(h.db, owner, async (tx) => {
      expect((await platformStatusOf(tx, orgId)).publisherStatus).toBe('verified');
      expect(await limitsOf(tx, orgId)).toEqual({
        aiMonthlyLimitUsd: 12.5,
        automationRunsPerDay: defaultLimits().automationRunsPerDay,
      });
    });
    expect(defaultLimits().automationRunsPerDay).toBe(500);
  });
});
