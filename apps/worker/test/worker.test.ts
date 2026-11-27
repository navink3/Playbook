/**
 * The worker end to end (WP-29): runs go through the real job queue (pg-boss in hub_jobs), from
 * being started to their end, through approvals, retries that wait for their timer, and the
 * automations that follow another one.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decideApproval, getRun, listPendingApprovals, listRuns, startRun } from '@hub/core';
import {
  approval,
  calc,
  createRunnerHarness,
  eventually,
  note,
  script,
  spec,
  testExecutors,
  type Organisation,
  type RunnerHarness,
} from '../../../packages/automation/test/runner-fixtures.js';
import { startWorker, type RunningWorker } from '../src/worker.js';

let h: RunnerHarness;
let org: Organisation;
let worker: RunningWorker;
const calls = script();

const finished = (runId: string) =>
  eventually(async () => {
    const run = await getRun(h.db, org.viewer, { runId });
    return ['succeeded', 'failed', 'cancelled'].includes(run.status) ? run : null;
  }, 30_000);

beforeAll(async () => {
  h = await createRunnerHarness();
  org = await h.organisation('WP-29 Worker Brewery');
  worker = await startWorker({
    db: h.db,
    executors: testExecutors(calls),
    keepAiGateway: true,
    work: { pollingIntervalSeconds: 0.5 },
    // Its own test (maintenance.test.ts) covers the housekeeping, on its own database.
    maintenance: false,
  });
});

afterAll(async () => {
  await worker?.stop({ timeout: 5_000 });
  await h?.close();
});

describe('WP-29 worker', () => {
  it('picks up a run, waits at its approval, and finishes it once approved', async () => {
    const automation = await h.automation(
      org,
      spec('Worker payment run', [
        calc('total', '20 + 22'),
        approval('check'),
        note('pay', 'Paid'),
      ]),
    );
    const run = await startRun(h.db, org.editor, { automationId: automation.id, mode: 'live' });
    const waiting = await eventually(async () => {
      const found = (await listPendingApprovals(h.db, org.approver, {})).items.find(
        (a) => a.runId === run.id,
      );
      return found;
    }, 30_000);
    expect(waiting.shown).toEqual({ total: 42 });
    expect(calls.calls.get('pay')).toBeUndefined();
    await decideApproval(h.db, org.approver, { approvalId: waiting.id, decision: 'approved' });
    const done = await finished(run.id);
    expect(done.status).toBe('succeeded');
    expect(calls.calls.get('pay')).toBe(1);
  });

  it('wakes a run for a retry after its backoff', async () => {
    calls.failTimes.set('flaky', 1);
    const automation = await h.automation(
      org,
      spec('Worker flaky feed', [
        calc('flaky', '7', { onError: { retry: { maxAttempts: 2, backoffSeconds: 6 } } }),
      ]),
    );
    const run = await startRun(h.db, org.editor, { automationId: automation.id, mode: 'live' });
    const done = await finished(run.id);
    expect(done.status).toBe('succeeded');
    expect(done.steps.map((x) => `${x.stepId}:${x.attempt}:${x.status}`)).toEqual([
      'flaky:1:failed',
      'flaky:2:succeeded',
    ]);
    const gap = Date.parse(done.steps[1]!.startedAt!) - Date.parse(done.steps[0]!.endedAt!);
    expect(gap).toBeGreaterThanOrEqual(5_500);
  });

  it('starts the automation that follows one that finished', async () => {
    const first = await h.automation(org, spec('Worker first', [calc('a', '1')]));
    const next = await h.automation(
      org,
      spec('Worker next', [calc('b', '2')], {
        trigger: {
          kind: 'event',
          event: 'automation.run-succeeded',
          filter: { automationId: first.id },
        },
      }),
    );
    const run = await startRun(h.db, org.editor, { automationId: first.id, mode: 'live' });
    expect((await finished(run.id)).status).toBe('succeeded');
    const followed = await eventually(async () => {
      const { items } = await listRuns(h.db, org.viewer, { automationId: next.id });
      return items[0] && ['succeeded', 'failed'].includes(items[0].status) ? items[0] : null;
    }, 30_000);
    expect(followed).toMatchObject({
      status: 'succeeded',
      trigger: { kind: 'event', parentRunId: run.id, chainDepth: 2 },
      startedBy: { id: org.approver.id },
    });
  });
});
