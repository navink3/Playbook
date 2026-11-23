/**
 * Change request 032: getOrganisation gives the organisation's automation pause switch to its own
 * members, and an organisation seen from outside (as a directory entry) never carries it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createGroup,
  getCreator,
  getOrganization,
  inviteGroupMember,
  listMyOrganizations,
  pauseOrganisationAutomations,
  resumeOrganisationAutomations,
  respondToGroupInvitation,
  updateOrganization,
} from '../src/index.js';
import { createIdentityHarness, type IdentityHarness } from './identity-fixtures.js';

let h: IdentityHarness;

beforeAll(async () => {
  h = await createIdentityHarness();
});
afterAll(async () => {
  await h.close();
});

describe('change request 032: the organisation shows its pause switch', () => {
  it('a member sees automationsPaused change with the switch; an outsider who can see the organisation does not see it', async () => {
    const a = await h.createOwnedOrganisation('Pause Alpha');
    const b = await h.createOwnedOrganisation('Pause Bravo');
    const { actor: viewer } = await h.joinAs(a.orgId, a.owner, 'viewer');

    expect(
      (await getOrganization(h.db, viewer, { organizationId: a.orgId })).automationsPaused,
    ).toEqual({ paused: false });

    await pauseOrganisationAutomations(h.db, a.owner, {});
    const paused = await getOrganization(h.db, viewer, { organizationId: a.orgId });
    expect(paused.automationsPaused).toMatchObject({ paused: true, pausedBy: a.owner.id });
    expect(paused.automationsPaused?.pausedAt).toEqual(expect.any(String));
    // The organisation an update returns carries it too.
    expect(
      (await updateOrganization(h.db, a.owner, { organizationId: a.orgId, name: 'Pause Alpha' }))
        .automationsPaused,
    ).toMatchObject({ paused: true });

    // Bravo shares a portfolio with Alpha, so it sees Alpha in the directory (its creator page),
    // without the switch.
    const group = await createGroup(h.db, a.owner, {
      organizationId: a.orgId,
      kind: 'portfolio',
      name: 'Pause portfolio',
    });
    const [bravo] = await listMyOrganizations({ kind: 'user', id: b.owner.id });
    await inviteGroupMember(h.db, a.owner, { groupId: group.id, orgSlug: bravo!.slug });
    await respondToGroupInvitation(h.db, b.owner, { groupId: group.id, accept: true });
    const seen = await getCreator(h.db, b.owner, { orgSlug: paused.slug });
    expect(seen.organisation.id).toBe(a.orgId);
    expect(seen.organisation).not.toHaveProperty('automationsPaused');

    await resumeOrganisationAutomations(h.db, a.owner, {});
    expect(
      (await getOrganization(h.db, viewer, { organizationId: a.orgId })).automationsPaused,
    ).toEqual({ paused: false });
  });
});
