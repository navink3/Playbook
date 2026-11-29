/**
 * Portfolios (groups) against real PostgreSQL: membership, and the rules around it. "Inactive" is
 * checked where it matters: a repository shared with the portfolio is visible to a member
 * organisation only while its membership is active.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withActor } from '@playbook/db';
import {
  canSeeRepository,
  createGroup,
  getGroup,
  inviteGroupMember,
  listGroups,
  listMyOrganizations,
  removeGroupMember,
  respondToGroupInvitation,
} from '../src/index.js';
import { expectPlaybookError } from './fixtures.js';
import { createIdentityHarness, type IdentityHarness } from './identity-fixtures.js';

let h: IdentityHarness;

beforeAll(async () => {
  h = await createIdentityHarness();
});
afterAll(async () => {
  await h.close();
});

async function slugOf(userId: string, orgId: string): Promise<string> {
  const organisation = (await listMyOrganizations({ kind: 'user', id: userId })).find(
    (o) => o.id === orgId,
  );
  if (!organisation) throw new Error('organisation not found');
  return organisation.slug;
}

/** A repository in the owner organisation, shared with the group. */
async function shareWithGroup(ownerOrgId: string, createdBy: string, groupId: string) {
  const repositoryId = await h.createRepository(ownerOrgId, createdBy, { visibility: 'shared' });
  await h.owner.query(
    `insert into repository_shares (repository_id, org_id, grantee_kind, grantee_id, created_by)
     values ($1, $2, 'group', $3, $4)`,
    [repositoryId, ownerOrgId, groupId, createdBy],
  );
  return repositoryId;
}

describe('portfolios', () => {
  it('Group membership is inactive until the invited organisation accepts; a decline leaves it inactive; the owner can remove and re-invite.', async () => {
    const fund = await h.createOwnedOrganisation('Fund Partners');
    const company = await h.createOwnedOrganisation('Portfolio Company');
    const group = await createGroup(h.db, fund.owner, {
      organizationId: fund.orgId,
      kind: 'portfolio',
      name: 'Fund I',
    });
    const repositoryId = await shareWithGroup(fund.orgId, fund.owner.id, group.id);
    const companySees = () =>
      withActor(h.db, company.owner, (tx) => canSeeRepository(tx, repositoryId));
    const statusSeenByOwner = async () =>
      (await getGroup(h.db, fund.owner, { groupId: group.id })).members?.find(
        (m) => m.orgId === company.orgId,
      )?.status;
    const companySlug = await slugOf(company.owner.id, company.orgId);

    // Invited: inactive. The company sees the invitation, not the shared repository.
    await inviteGroupMember(h.db, fund.owner, { groupId: group.id, orgSlug: companySlug });
    expect(await statusSeenByOwner()).toBe('invited');
    expect(await companySees()).toBe(false);
    const [invited] = await listGroups(h.db, company.owner, { organizationId: company.orgId });
    expect(invited).toMatchObject({
      id: group.id,
      owned: false,
      ownerName: 'Fund Partners',
      status: 'invited',
    });
    const [crossInvite] = await h.auditRows({ action: 'cross-org.group.invite' });
    expect(crossInvite).toMatchObject({
      org_id: fund.orgId,
      actor_id: fund.owner.id,
      details: { targetOrgId: company.orgId },
    });

    // Declined: still inactive, and it cannot then accept.
    await respondToGroupInvitation(h.db, company.owner, { groupId: group.id, accept: false });
    expect(await statusSeenByOwner()).toBe('declined');
    expect(await companySees()).toBe(false);
    await expectPlaybookError(
      respondToGroupInvitation(h.db, company.owner, { groupId: group.id, accept: true }),
      'VALIDATION_FAILED',
    );

    // The owner invites again; accepting makes the membership active.
    await inviteGroupMember(h.db, fund.owner, { groupId: group.id, orgSlug: companySlug });
    expect(await statusSeenByOwner()).toBe('invited');
    expect(await companySees()).toBe(false);
    await respondToGroupInvitation(h.db, company.owner, { groupId: group.id, accept: true });
    expect(await statusSeenByOwner()).toBe('active');
    expect(await companySees()).toBe(true);

    // The owner removes the company: inactive again, and the portfolio is no longer visible to it.
    await removeGroupMember(h.db, fund.owner, { groupId: group.id, memberOrgId: company.orgId });
    expect(await statusSeenByOwner()).toBe('removed');
    expect(await companySees()).toBe(false);
    expect(await listGroups(h.db, company.owner, { organizationId: company.orgId })).toEqual([]);
    await expectPlaybookError(getGroup(h.db, company.owner, { groupId: group.id }), 'NOT_FOUND');

    // And can invite it once more.
    await inviteGroupMember(h.db, fund.owner, { groupId: group.id, orgSlug: companySlug });
    expect(await statusSeenByOwner()).toBe('invited');
    await respondToGroupInvitation(h.db, company.owner, { groupId: group.id, accept: true });
    expect(await companySees()).toBe(true);

    const updates = await h.auditRows({ action: 'cross-org.group.update-membership' });
    expect(updates).toHaveLength(3);
    const responses = await h.auditRows({ action: 'group.respond', actorId: company.owner.id });
    expect(responses.filter((r) => r.result === 'allowed')).toHaveLength(3);
  });

  it('a member organisation can leave; nobody else can manage the portfolio', async () => {
    const fund = await h.createOwnedOrganisation('Second Fund');
    const company = await h.createOwnedOrganisation('Second Company');
    const { actor: editor } = await h.joinAs(fund.orgId, fund.owner, 'editor');
    await expectPlaybookError(
      createGroup(h.db, editor, { organizationId: fund.orgId, kind: 'network', name: 'Nope' }),
      'FORBIDDEN',
    );
    const group = await createGroup(h.db, fund.owner, {
      organizationId: fund.orgId,
      kind: 'network',
      name: 'Peers',
      description: 'Companies that share with each other.',
    });
    const companySlug = await slugOf(company.owner.id, company.orgId);
    await expectPlaybookError(
      inviteGroupMember(h.db, editor, { groupId: group.id, orgSlug: companySlug }),
      'FORBIDDEN',
    );
    await inviteGroupMember(h.db, fund.owner, { groupId: group.id, orgSlug: companySlug });
    await expectPlaybookError(
      inviteGroupMember(h.db, fund.owner, { groupId: group.id, orgSlug: companySlug }),
      'VALIDATION_FAILED',
    );
    await expectPlaybookError(
      inviteGroupMember(h.db, fund.owner, { groupId: group.id, orgSlug: 'no-such-organisation' }),
      'NOT_FOUND',
    );
    await respondToGroupInvitation(h.db, company.owner, { groupId: group.id, accept: true });

    // The member organisation cannot manage the owner's portfolio.
    await expectPlaybookError(
      inviteGroupMember(h.db, company.owner, { groupId: group.id, orgSlug: 'anyone' }),
      'FORBIDDEN',
    );
    await expectPlaybookError(
      removeGroupMember(h.db, company.owner, { groupId: group.id, memberOrgId: fund.orgId }),
      'FORBIDDEN',
    );

    // It leaves.
    expect(
      await removeGroupMember(h.db, company.owner, {
        groupId: group.id,
        memberOrgId: company.orgId,
      }),
    ).toEqual({ status: 'left' });
    const [left] = await listGroups(h.db, company.owner, { organizationId: company.orgId });
    expect(left?.status).toBe('left');

    // A stranger's portfolio is not found.
    const stranger = await h.createOwnedOrganisation('Stranger');
    await expectPlaybookError(getGroup(h.db, stranger.owner, { groupId: group.id }), 'NOT_FOUND');
    await expectPlaybookError(
      respondToGroupInvitation(h.db, stranger.owner, { groupId: group.id, accept: true }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      getGroup(h.db, stranger.owner, { groupId: randomUUID() }),
      'NOT_FOUND',
    );
  });
});
