/**
 * Portfolio rules: who may recommend and share, what can be recommended and shared, copying a value
 * again, and members who leave.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  getPortfolioAdoption,
  listMetricChoices,
  listSharedMetrics,
  recommendUpdate,
  removeGroupMember,
  revokeSharedMetric,
  shareMetric,
} from '../src/index.js';
import { metric, role, writeBrain } from './brain-fixtures.js';
import { expectPlaybookError } from './fixtures.js';
import { publishSource } from './forks-fixtures.js';
import { createPortfolioHarness, type PortfolioHarness } from './portfolio-fixtures.js';

let h: PortfolioHarness;

beforeAll(async () => {
  h = await createPortfolioHarness('Rules fund');
}, 120_000);
afterAll(async () => {
  await h.close();
});

describe('portfolio rules', () => {
  it('only the owner organisation’s owners, admins and approvers recommend, and only library releases', async () => {
    const source = await publishSource(h, { visibility: 'shared', name: 'Shared playbook' });
    await h.share(source.repository.id);
    const other = await publishSource(h, { visibility: 'public', name: 'Not shared playbook' });
    const input = {
      groupId: h.group.id,
      repositoryId: source.repository.id,
      releaseId: source.r10.id,
    };

    await expectPlaybookError(recommendUpdate(h.db, h.org.editor, input), 'FORBIDDEN');
    await expectPlaybookError(
      recommendUpdate(h.db, await h.agentFor(h.org.owner, 'admin'), input),
      'AGENT_NOT_ALLOWED',
    );
    await expectPlaybookError(recommendUpdate(h.db, h.members[0]!.owner, input), 'NOT_FOUND');
    await expectPlaybookError(recommendUpdate(h.db, h.bystander.owner, input), 'NOT_FOUND');

    const notShared = await expectPlaybookError(
      recommendUpdate(h.db, h.org.owner, {
        ...input,
        repositoryId: other.repository.id,
        releaseId: other.r10.id,
      }),
      'VALIDATION_FAILED',
    );
    expect(notShared.details?.issues?.[0]?.field).toBe('/repositoryId');
    const wrongRelease = await expectPlaybookError(
      recommendUpdate(h.db, h.org.owner, { ...input, releaseId: other.r10.id }),
      'VALIDATION_FAILED',
    );
    expect(wrongRelease.details?.issues?.[0]?.field).toBe('/releaseId');

    const done = await recommendUpdate(h.db, h.org.approver, input);
    expect(done).toMatchObject({ version: '1.0', repositoryName: 'Shared playbook' });
  });

  it('only an active member’s owners and admins share, and only metric values from their own Company Brain', async () => {
    const member = h.members[0]!;
    const brain = await writeBrain(h, member.owner, [metric('Order backlog'), role('Buyer')]);
    const [metricId, roleId] = brain.entryIds as [string, string];

    const choices = await listMetricChoices(h.db, member.admin, {});
    expect(choices).toEqual([
      {
        brainEntryId: metricId,
        name: 'Order backlog',
        value: { value: 12, unit: 'percent' },
        asOf: '2026-10-31',
      },
    ]);
    await expectPlaybookError(listMetricChoices(h.db, member.editor, {}), 'FORBIDDEN');

    const input = { groupId: h.group.id, brainEntryId: metricId, label: 'Order backlog' };
    await expectPlaybookError(shareMetric(h.db, member.editor, input), 'FORBIDDEN');
    await expectPlaybookError(
      shareMetric(h.db, await h.agentFor(member.owner, 'admin'), input),
      'AGENT_NOT_ALLOWED',
    );
    const notMetric = await expectPlaybookError(
      shareMetric(h.db, member.owner, { ...input, brainEntryId: roleId }),
      'VALIDATION_FAILED',
    );
    expect(notMetric.details?.issues?.[0]?.field).toBe('/brainEntryId');
    // Another company's entry is not in this company's brain.
    await expectPlaybookError(
      shareMetric(h.db, h.members[1]!.owner, { ...input }),
      'VALIDATION_FAILED',
    );
    // Invited but not joined.
    const invitedBrain = await writeBrain(h, h.invited.owner, [metric('Pipeline')]);
    const notJoined = await expectPlaybookError(
      shareMetric(h.db, h.invited.owner, {
        groupId: h.group.id,
        brainEntryId: invitedBrain.entryIds[0]!,
        label: 'Pipeline',
      }),
      'VALIDATION_FAILED',
    );
    expect(notJoined.details?.issues?.[0]?.field).toBe('/groupId');
    await expectPlaybookError(shareMetric(h.db, h.bystander.owner, input), 'NOT_FOUND');

    // Sharing copies the value; sharing again after it changes copies the new one too.
    const first = await shareMetric(h.db, member.owner, input);
    expect(first.values).toEqual([{ asOf: '2026-10-31', value: { value: 12, unit: 'percent' } }]);
    await writeBrain(h, member.owner, [
      {
        entryId: metricId,
        typeId: 'hub.company.metric',
        data: { name: 'Order backlog', value: { value: 15, unit: 'percent' }, asOf: '2026-11-30' },
      },
    ]);
    const owned = await listSharedMetrics(h.db, h.org.owner, { groupId: h.group.id });
    expect(owned.find((m) => m.id === first.id)?.values).toHaveLength(1);
    const again = await shareMetric(h.db, member.owner, { ...input, label: 'Backlog' });
    expect(again.id).toBe(first.id);
    expect(again.values).toEqual([
      { asOf: '2026-11-30', value: { value: 15, unit: 'percent' } },
      { asOf: '2026-10-31', value: { value: 12, unit: 'percent' } },
    ]);
    const [seen] = (await listSharedMetrics(h.db, h.org.admin, { groupId: h.group.id })).filter(
      (m) => m.id === first.id,
    );
    expect(seen).toMatchObject({ label: 'Backlog', orgId: member.id });
    expect(seen!.brainEntryId).toBeUndefined();

    // The owner organisation's editors do not see shared metrics; the member's viewers see its own.
    await expectPlaybookError(
      listSharedMetrics(h.db, h.org.editor, { groupId: h.group.id }),
      'NOT_FOUND',
    );
    const own = await listSharedMetrics(h.db, member.viewer, { groupId: h.group.id });
    expect(own.map((m) => [m.id, m.brainEntryId])).toEqual([[first.id, metricId]]);
    expect(await listSharedMetrics(h.db, h.members[1]!.owner, { groupId: h.group.id })).toEqual([]);

    // Stopping twice changes nothing.
    await revokeSharedMetric(h.db, member.owner, { groupId: h.group.id, sharedMetricId: first.id });
    const twice = await revokeSharedMetric(h.db, member.owner, {
      groupId: h.group.id,
      sharedMetricId: first.id,
    });
    expect(twice.revoked).toBe(true);
    // Sharing it once more starts a new shared metric with only the current value.
    const fresh = await shareMetric(h.db, member.owner, input);
    expect(fresh.id).not.toBe(first.id);
    expect(fresh.values).toHaveLength(1);
  });

  it('a member that leaves or is removed drops out of the owner’s metrics and adoption', async () => {
    const leaver = h.members[3]!;
    const removed = h.members[4]!;
    for (const member of [leaver, removed]) {
      const brain = await writeBrain(h, member.owner, [metric('Retention')]);
      await shareMetric(h.db, member.owner, {
        groupId: h.group.id,
        brainEntryId: brain.entryIds[0]!,
        label: 'Retention',
      });
    }
    const source = await publishSource(h, { visibility: 'shared', name: 'Leaving playbook' });
    await h.share(source.repository.id);
    const owners = async () =>
      new Set(
        (await listSharedMetrics(h.db, h.org.owner, { groupId: h.group.id })).map((m) => m.orgId),
      );
    expect([...(await owners())]).toEqual(expect.arrayContaining([leaver.id, removed.id]));

    await removeGroupMember(h.db, leaver.owner, { groupId: h.group.id, memberOrgId: leaver.id });
    await removeGroupMember(h.db, h.org.owner, { groupId: h.group.id, memberOrgId: removed.id });
    const after = await owners();
    expect(after.has(leaver.id) || after.has(removed.id)).toBe(false);
    const adoption = await getPortfolioAdoption(h.db, h.org.owner, { groupId: h.group.id });
    const members = adoption.repositories[0]!.members.map((m) => m.orgId);
    expect(members).toHaveLength(3);
    expect(members).not.toContain(leaver.id);
    expect(members).not.toContain(removed.id);
  });
});
