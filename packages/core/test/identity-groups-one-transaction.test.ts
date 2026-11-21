/**
 * Review after Wave 3, finding 7: a portfolio invitation, or a removal, is written into the other
 * organisation in the same transaction as its audit rows, on one database connection. Before the
 * fix the write ran in a second transaction opened inside the first, so it committed on its own
 * and needed two connections at once: with only one, the call waited for ever.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase } from '@hub/db';
import {
  createGroup,
  getGroup,
  inviteGroupMember,
  listMyOrganizations,
  removeGroupMember,
} from '../src/index.js';
import { expectHubError } from './fixtures.js';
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

/** Fails instead of hanging when a call cannot finish. */
function within<T>(ms: number, promise: Promise<T>): Promise<T> {
  return Promise.race([
    promise,
    new Promise<T>((_, reject) =>
      setTimeout(() => reject(new Error(`Did not finish within ${ms} ms`)), ms),
    ),
  ]);
}

describe('review finding 7: writes into another organisation share one transaction', () => {
  it('invites and removes with a single database connection', async () => {
    const fund = await h.createOwnedOrganisation('One Connection Fund');
    const company = await h.createOwnedOrganisation('One Connection Company');
    const group = await createGroup(h.db, fund.owner, {
      organizationId: fund.orgId,
      kind: 'portfolio',
      name: 'Fund II',
    });
    const single = createDatabase(h.tdb.appUrl, { max: 1 });
    try {
      const orgSlug = await slugOf(company.owner.id, company.orgId);
      await within(
        10_000,
        inviteGroupMember(single.db, fund.owner, { groupId: group.id, orgSlug }),
      );
      await within(
        10_000,
        removeGroupMember(single.db, fund.owner, { groupId: group.id, memberOrgId: company.orgId }),
      );
      await within(
        10_000,
        inviteGroupMember(single.db, fund.owner, { groupId: group.id, orgSlug }),
      );
    } finally {
      await single.close();
    }
    const members = (await getGroup(h.db, fund.owner, { groupId: group.id })).members ?? [];
    expect(members.find((m) => m.orgId === company.orgId)?.status).toBe('invited');
  });

  it('two invitations of one organisation at once: one is made, the other is told plainly', async () => {
    const fund = await h.createOwnedOrganisation('Race Fund');
    const company = await h.createOwnedOrganisation('Race Company');
    const group = await createGroup(h.db, fund.owner, {
      organizationId: fund.orgId,
      kind: 'portfolio',
      name: 'Fund III',
    });
    const orgSlug = await slugOf(company.owner.id, company.orgId);
    const results = await Promise.allSettled([
      inviteGroupMember(h.db, fund.owner, { groupId: group.id, orgSlug }),
      inviteGroupMember(h.db, fund.owner, { groupId: group.id, orgSlug }),
    ]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    const failed = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
    expect((failed.reason as { code: string }).code).toBe('VALIDATION_FAILED');
    // And a third, later, is refused the same way.
    await expectHubError(
      inviteGroupMember(h.db, fund.owner, { groupId: group.id, orgSlug }),
      'VALIDATION_FAILED',
    );
  });

  it('records the cross-organisation write and the action together', async () => {
    const fund = await h.createOwnedOrganisation('Audit Fund');
    const company = await h.createOwnedOrganisation('Audit Company');
    const group = await createGroup(h.db, fund.owner, {
      organizationId: fund.orgId,
      kind: 'portfolio',
      name: 'Fund IV',
    });
    await inviteGroupMember(h.db, fund.owner, {
      groupId: group.id,
      orgSlug: await slugOf(company.owner.id, company.orgId),
    });
    const { rows } = await h.owner.query<{ action: string; result: string }>(
      `select action, result from audit_log where org_id = $1 and resource_id = $2 order by id`,
      [fund.orgId, group.id],
    );
    expect(rows.map((r) => `${r.action}:${r.result}`)).toEqual(
      expect.arrayContaining(['cross-org.group.invite:allowed', 'group.manage:allowed']),
    );
  });
});
