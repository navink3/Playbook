/**
 * Change request 034 B: a company that leaves a portfolio, or is removed from it, stops sharing at
 * once. The portfolio owner can no longer read its shared metrics or their values, not even by a
 * direct query: row-level security, not the services, decides. Failed before the change.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema, withActor } from '@hub/db';
import { removeGroupMember, shareMetric } from '../src/index.js';
import { metric, writeBrain } from './brain-fixtures.js';
import { createPortfolioHarness, type PortfolioHarness } from './portfolio-fixtures.js';

let h: PortfolioHarness;

beforeAll(async () => {
  h = await createPortfolioHarness();
});
afterAll(async () => {
  await h?.close();
});

async function ownerRows(sharedMetricId: string) {
  return withActor(h.db, h.org.owner, async (tx) => ({
    metrics: (
      await tx
        .select({ id: schema.sharedMetrics.id })
        .from(schema.sharedMetrics)
        .where(eq(schema.sharedMetrics.id, sharedMetricId))
    ).length,
    values: (
      await tx
        .select({ asOf: schema.sharedMetricValues.asOf })
        .from(schema.sharedMetricValues)
        .where(eq(schema.sharedMetricValues.sharedMetricId, sharedMetricId))
    ).length,
  }));
}

describe('change request 034 B: shared metrics stop with membership', () => {
  it('the owner cannot read a removed member’s shared metrics, even directly', async () => {
    const member = h.members[4]!;
    const brain = await writeBrain(h, member.owner, [metric('Order backlog days')]);
    const shared = await shareMetric(h.db, member.admin, {
      groupId: h.group.id,
      brainEntryId: brain.entryIds[0]!,
      label: 'Backlog',
    });
    expect(await ownerRows(shared.id)).toEqual({ metrics: 1, values: 1 });
    await removeGroupMember(h.db, h.org.owner, { groupId: h.group.id, memberOrgId: member.id });
    expect(await ownerRows(shared.id)).toEqual({ metrics: 0, values: 0 });
  });

  it('the owner cannot read the metrics of a member that left, even directly', async () => {
    const member = h.members[3]!;
    const brain = await writeBrain(h, member.owner, [metric('Debtor days')]);
    const shared = await shareMetric(h.db, member.admin, {
      groupId: h.group.id,
      brainEntryId: brain.entryIds[0]!,
      label: 'Debtors',
    });
    expect(await ownerRows(shared.id)).toEqual({ metrics: 1, values: 1 });
    await removeGroupMember(h.db, member.owner, { groupId: h.group.id, memberOrgId: member.id });
    expect(await ownerRows(shared.id)).toEqual({ metrics: 0, values: 0 });
  });
});
