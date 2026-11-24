/**
 * Review after Wave 9, finding 5: a step that acts outside the Hub (an email, a notice to people,
 * an app action) and was under way when its worker stopped is not carried out again. Nobody can
 * tell whether it happened, so the run stops there, whatever the step's error path says, and the
 * people told of failed runs are told. Before the fix the step simply ran again.
 *
 * A worker that died mid-step is stood in for by a runner whose step never finishes: the step's
 * record is left "running", exactly as a killed process leaves it (runner.test.ts, acceptance 2,
 * kills a real process in a step that only works something out, which is still repeated).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Step } from '@hub/contracts';
import { getRun, startRun } from '@hub/core';
import { STEP_INTERRUPTED_MESSAGE, createRunner, type AnyStepExecutor } from '../src/index.js';
import {
  calc,
  createRunnerHarness,
  eventually,
  note,
  script,
  spec,
  statuses,
  testExecutors,
  type Organisation,
  type RunnerHarness,
} from './runner-fixtures.js';

let h: RunnerHarness;
let org: Organisation;

beforeAll(async () => {
  h = await createRunnerHarness();
  org = await h.organisation('Interrupted Step Bakery');
});
afterAll(async () => {
  await h?.close();
});

/** Executors of a worker that stops for good in the middle of the step named. */
function dyingIn(stepId: string, calls: string[]): AnyStepExecutor[] {
  return testExecutors(script()).map((executor) => ({
    ...executor,
    async execute(step: Step, ctx: never) {
      calls.push(step.id);
      if (step.id === stepId) await new Promise(() => undefined);
      return (executor.execute as (s: Step, c: never) => Promise<unknown>)(step, ctx);
    },
  })) as AnyStepExecutor[];
}

/** Starts a run and leaves it as a worker that died in `stepId` would: that step "running". */
async function runLeftIn(stepId: string, steps: Step[], mode: 'live' | 'test', name: string) {
  const automation = await h.automation(org, spec(name, steps));
  // Started by an admin: the failure notice goes to the builder, never to whoever started the run.
  const run = await startRun(h.db, org.admin, {
    automationId: automation.id,
    mode,
    ...(mode === 'test' ? { spec: automation.spec, specCommitId: automation.commitId } : {}),
  });
  const firstWorkerCalls: string[] = [];
  // Never finishes: the test goes on once the step is recorded as running.
  void createRunner({ executors: dyingIn(stepId, firstWorkerCalls) }).advance(h.db, {
    orgId: org.id,
    runId: run.id,
  });
  await eventually(async () =>
    statuses(await h.stepRows(run.id)).some(
      (status) => status.split(/[#:]/)[0] === stepId && status.endsWith(':running'),
    ),
  );
  return { run, firstWorkerCalls };
}

describe('review finding 5: an interrupted step that acts outside the Hub is not repeated', () => {
  it('a live notice left under way: not sent again, the run stops there, and people are told', async () => {
    const { run, firstWorkerCalls } = await runLeftIn(
      'tell',
      [
        calc('total', '1200 + 300'),
        // Its error path says "carry on": that is for a step known to have failed, not this.
        note('tell', 'Payments are ready', { onError: { then: 'continue' } }),
        calc('after', '1 + 1'),
      ],
      'live',
      'Payment notice',
    );
    expect(firstWorkerCalls).toEqual(['total', 'tell']);

    // Another worker picks the run up.
    const s = script();
    const result = await createRunner({ executors: testExecutors(s) }).advance(h.db, {
      orgId: org.id,
      runId: run.id,
    });
    expect(result.outcome).toBe('failed');
    expect(s.calls.get('tell')).toBeUndefined();
    expect(s.calls.get('after')).toBeUndefined();
    expect(statuses(await h.stepRows(run.id))).toEqual(['total:1:succeeded', 'tell:1:failed']);

    const record = await getRun(h.db, org.viewer, { runId: run.id });
    expect(record.status).toBe('failed');
    expect(record.error).toMatchObject({
      code: 'INTERNAL',
      stepId: 'tell',
      message: STEP_INTERRUPTED_MESSAGE,
    });
    expect(record.steps.find((x) => x.stepId === 'tell')?.error?.message).toBe(
      STEP_INTERRUPTED_MESSAGE,
    );
    // The failure notice went out, as for any failed run.
    const inbox = await h.owner.query<{ event: string }>(
      `select event from notifications where org_id = $1 and subject_id = $2`,
      [org.id, run.id],
    );
    expect(inbox.rows.length).toBeGreaterThan(0);
    for (const row of inbox.rows) expect(row.event).toBe('automation.run-failed');

    // However often a worker looks again, the step is never carried out.
    const again = await createRunner({ executors: testExecutors(s) }).advance(h.db, {
      orgId: org.id,
      runId: run.id,
    });
    expect(again.outcome).toBe('failed');
    expect(s.calls.get('tell')).toBeUndefined();
  });

  it('inside a for-each, an interrupted notice also stops the whole run', async () => {
    const each = {
      id: 'each',
      kind: 'for-each',
      label: 'For each supplier',
      config: {
        items: '["north", "south"]',
        maxItems: 10,
        as: 'supplier',
        steps: [note('ping', 'Order sent')],
      },
      // The for-each's own error path must not swallow it either.
      onError: { then: 'continue' },
    } as unknown as Step;
    const { run } = await runLeftIn('ping', [each, calc('after', '1 + 1')], 'live', 'Supplier run');
    const s = script();
    const result = await createRunner({ executors: testExecutors(s) }).advance(h.db, {
      orgId: org.id,
      runId: run.id,
    });
    expect(result.outcome).toBe('failed');
    expect(result.run?.error).toMatchObject({ stepId: 'ping', message: STEP_INTERRUPTED_MESSAGE });
    expect(s.calls.get('ping#north')).toBeUndefined();
    expect(s.calls.get('ping#south')).toBeUndefined();
    expect(s.calls.get('after')).toBeUndefined();
  });

  it('a test run only simulates such steps, so its interrupted step is simply done again', async () => {
    const { run } = await runLeftIn(
      'tell',
      [calc('total', '1'), note('tell', 'Payments are ready'), calc('after', '1 + 1')],
      'test',
      'Payment notice test',
    );
    const s = script();
    const result = await createRunner({ executors: testExecutors(s) }).advance(h.db, {
      orgId: org.id,
      runId: run.id,
    });
    expect(result.outcome).toBe('succeeded');
    expect(s.calls.get('tell')).toBe(1);
    expect(s.calls.get('after')).toBe(1);
  });
});
