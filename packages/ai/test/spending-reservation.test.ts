/**
 * Review after Wave 3, finding 9: calls started together cannot all pass the monthly limit.
 * Each call reserves its worst-case cost under the organisation's spending lock before the model
 * is asked. Before the fix, every call read the same month-to-date figure and all went through.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SourceRef } from '@hub/contracts';
import { ScriptedProvider, generateStructured, worstCaseCostUsd } from '../src/index.js';
import { createHarness, entry, type Harness } from './fixtures.js';

const schema = {
  type: 'object',
  additionalProperties: false,
  required: ['answer'],
  properties: { answer: { type: 'string' } },
} as const;

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
});
afterAll(async () => {
  await h?.close();
});

describe('review finding 9: the monthly limit holds for calls started together', () => {
  it('lets one call through near the limit and refuses the rest, and records the real cost', async () => {
    const orgId = await h.createOrganisation('Concurrent');
    const owner = await h.createMember(orgId, 'owner');
    const repository = await h.createRepository(orgId, owner.id);
    const e = entry({ title: 'Payment terms' });
    const source: SourceRef = {
      kind: 'entry',
      repositoryId: repository,
      entryId: e.id,
      commitId: await h.createVersion(repository, orgId, owner, [e]),
    };
    // 10 cents left of a 50 dollar limit.
    await h.setLimit(orgId, 50);
    await h.addSpend(owner, 49.9);

    const provider = new ScriptedProvider();
    for (let i = 0; i < 30; i += 1)
      provider.queue('answers.ask', { output: { answer: 'Thirty days.' }, costUsd: 0.05 });
    const call = () =>
      generateStructured(
        h.db,
        owner,
        {
          purpose: 'answers.ask',
          system: 'Answer from the sources.',
          task: 'What are the payment terms?',
          sources: [source],
          outputSchema: schema,
          modelTier: 'standard',
        },
        { provider },
      );
    const results = await Promise.allSettled(Array.from({ length: 30 }, call));

    const through = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter(
      (r) => r.status === 'rejected' && (r.reason as { code?: string }).code === 'AI_LIMIT_REACHED',
    );
    // 10 cents left and each call really costs 5: one call gets through, or two when the first
    // has finished (and recorded its real cost) before the second is checked. Never more.
    expect(through.length).toBeGreaterThanOrEqual(1);
    expect(through.length).toBeLessThanOrEqual(2);
    expect(refused).toHaveLength(30 - through.length);
    expect(provider.requests).toHaveLength(through.length);

    // Each call that went through is recorded at its real cost, not its reservation, and the
    // month's total passes the limit by at most one call.
    const rows = await h.aiCalls(orgId);
    const succeeded = rows.filter((r) => r.status === 'succeeded');
    expect(succeeded).toHaveLength(through.length);
    for (const row of succeeded) expect(row.cost_usd).toBe('0.050000');
    expect(rows.filter((r) => r.status === 'in-progress')).toEqual([]);
    const total = rows.reduce((sum, r) => sum + Number(r.cost_usd), 0);
    expect(total).toBeLessThanOrEqual(50 + 0.05 + 1e-9);
  });

  it('reserves the most a call can cost', () => {
    // Claude Sonnet 5.5 at 2 and 10 dollars per million tokens, 32,000 output tokens, two attempts.
    expect(worstCaseCostUsd('standard', 3_000, 2)).toBeCloseTo(
      (2 * (1_000 * 2 + 32_000 * 10)) / 1e6,
    );
  });
});
