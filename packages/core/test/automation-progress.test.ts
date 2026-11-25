/**
 * Change request 042 against real PostgreSQL as hub_app: how an automation is doing, worked out
 * from its live runs (test runs never counted), and the goal a company sets for one of its
 * numbers, stored apart from the workflow so its state, test run and approval stand.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import pg from 'pg';
import type { Actor, AutomationSpec, Step } from '@hub/contracts';
import {
  builtInStepExecutors,
  createRunner,
  createStepServices,
  type AnyStepExecutor,
} from '@hub/automation';
import {
  activateAutomation,
  approveAutomation,
  clearAutomationGoal,
  createAutomation,
  getAutomation,
  getAutomationProgress,
  listAutomationProgress,
  setAutomationGoal,
  startRun,
  stopJobQueue,
  testRunAutomation,
} from '../src/index.js';
import { expectHubError } from './fixtures.js';
import { createRepositoryHarness, type RepositoryHarness } from './repositories-fixtures.js';

let h: RepositoryHarness;
let home: string;

beforeAll(async () => {
  h = await createRepositoryHarness();
  home = (await h.newRepository(h.org.owner, { name: 'Tracked automations' })).id;
});
afterAll(async () => {
  if (h) await stopJobQueue(h.db);
  await h?.close();
});

const workflow = (name: string): AutomationSpec => ({
  specVersion: 1,
  name,
  trigger: { kind: 'manual' },
  inputs: [
    {
      key: 'overdue',
      label: 'Overdue invoices',
      kind: 'number',
      required: true,
      binding: { kind: 'run-input' },
    },
  ],
  steps: [
    {
      id: 'count',
      kind: 'calculate',
      label: 'Invoices overdue',
      config: { expression: 'inputs.overdue', outputKind: 'number' },
    },
    {
      id: 'tell',
      kind: 'notify',
      label: 'Tell the finance team',
      config: { recipients: { roles: ['owner'] }, message: 'Overdue invoices counted.' },
    },
  ] as Step[],
});

const runner = createRunner({
  executors: builtInStepExecutors() as AnyStepExecutor[],
  createServices: (db, actor, run) => createStepServices(db, actor, run),
});

async function finish(actor: Actor, runId: string) {
  expect((await runner.advance(h.db, { orgId: actor.orgId, runId })).outcome).toBe('succeeded');
}

/** A switched-on automation that has run live twice (12, then 9 overdue) and been tested once. */
async function trackedAutomation(name: string) {
  const created = await createAutomation(h.db, h.org.editor, {
    repositoryId: home,
    name,
    spec: workflow(name),
  });
  const test = await testRunAutomation(h.db, h.org.editor, {
    automationId: created.id,
    inputs: { overdue: 40 },
  });
  await finish(h.org.editor, test.id);
  await approveAutomation(h.db, h.org.approver, { automationId: created.id });
  const on = await activateAutomation(h.db, h.org.approver, { automationId: created.id });
  for (const overdue of [12, 9]) {
    const run = await startRun(h.db, h.org.editor, {
      automationId: on.id,
      mode: 'live',
      inputs: { overdue },
    });
    await finish(h.org.editor, run.id);
  }
  return on;
}

describe('change request 042: automation progress', () => {
  it('counts live runs only, says what they did, and charts the numbers they worked out', async () => {
    const on = await trackedAutomation('Overdue invoices');
    const progress = await getAutomationProgress(h.db, h.org.viewer, {
      automationId: on.id,
      days: 7,
    });
    expect(progress).toMatchObject({
      automationId: on.id,
      name: 'Overdue invoices',
      state: 'active',
      period: { days: 7 },
      activity: {
        runs: { total: 2, succeeded: 2, failed: 0, cancelled: 0, inProgress: 0 },
        did: { noticesSent: 2, emailsSent: 0 },
        lastRun: { status: 'succeeded' },
        failures: [],
      },
    });
    expect(progress.activity.nextRunAt).toBeUndefined();
    expect(progress.results).toHaveLength(1);
    expect(progress.results[0]).toMatchObject({
      stepId: 'count',
      label: 'Invoices overdue',
      rolledUp: false,
      latest: { value: 9 },
    });
    // The test run's 40 is never charted.
    expect(progress.results[0]!.points.map((p) => p.value)).toEqual([12, 9]);
    expect(progress.goal).toBeUndefined();
  });

  it('a goal starts from the latest value, shows how far along it is, and leaves the approval as it was', async () => {
    const on = await trackedAutomation('Overdue invoices to chase');
    const goal = await setAutomationGoal(h.db, h.org.editor, {
      automationId: on.id,
      stepId: 'count',
      direction: 'lower',
      target: 3,
      dueOn: '2027-03-31',
    });
    expect(goal).toMatchObject({
      stepId: 'count',
      label: 'Invoices overdue',
      direction: 'lower',
      target: 3,
      startingValue: 9,
      dueOn: '2027-03-31',
      current: { value: 9 },
      progress: 0,
      status: 'in-progress',
      setBy: { kind: 'user', id: h.org.editor.id },
    });
    expect(goal.unit).toBeUndefined();

    const after = await getAutomation(h.db, h.org.viewer, { automationId: on.id });
    expect(after).toMatchObject({
      state: 'active',
      approvedSpecHash: on.approvedSpecHash,
      versionId: on.versionId,
      changedSinceApproval: false,
    });

    // Another live run with 6 overdue: halfway down from 9 to 3.
    const run = await startRun(h.db, h.org.editor, {
      automationId: on.id,
      mode: 'live',
      inputs: { overdue: 6 },
    });
    await finish(h.org.editor, run.id);
    const progress = await getAutomationProgress(h.db, h.org.viewer, { automationId: on.id });
    expect(progress.goal).toMatchObject({ current: { value: 6 }, progress: 0.5 });

    const listed = await listAutomationProgress(h.db, h.org.viewer, {});
    expect(listed.find((i) => i.automationId === on.id)).toMatchObject({
      runs: { total: 3, succeeded: 3 },
      goal: { status: 'in-progress', progress: 0.5 },
    });

    const audit = await h.auditRows({ action: 'automation.edit' });
    expect(
      audit.some(
        (r) => r.resource_id === on.id && r.result === 'allowed' && r.details?.stepId === 'count',
      ),
    ).toBe(true);

    // Setting it again replaces it; clearing removes it and nothing else.
    const again = await setAutomationGoal(h.db, h.org.editor, {
      automationId: on.id,
      stepId: 'count',
      direction: 'lower',
      target: 0,
    });
    expect(again).toMatchObject({ target: 0, startingValue: 6, status: 'in-progress' });
    expect(again.dueOn).toBeUndefined();
    expect(await clearAutomationGoal(h.db, h.org.editor, { automationId: on.id })).toEqual({
      removed: true,
    });
    expect(
      (await getAutomationProgress(h.db, h.org.viewer, { automationId: on.id })).goal,
    ).toBeUndefined();
    expect((await getAutomation(h.db, h.org.viewer, { automationId: on.id })).state).toBe('active');
  });

  it('reads only what progress shows from the database, however much each step read', async () => {
    // Review after the plumbing, progress and scan, finding 3: every step record was read whole.
    const on = await trackedAutomation('Overdue invoices, large records');
    const runs = await h.owner.query<{ id: string }>(
      `select id from automation_runs where automation_id = $1 and mode = 'live'`,
      [on.id],
    );
    expect(runs.rows).toHaveLength(2);
    // Each step of each live run is given 1 MB of what it read, as a step that reads a table has.
    await h.owner.query(
      `update automation_run_steps set record = jsonb_set(record, '{inputs}', jsonb_build_object('rows', repeat('x', 1000000)))
        where run_id = any($1::text[])`,
      [runs.rows.map((r) => r.id)],
    );
    let bytes = 0;
    const query = pg.Client.prototype.query;
    const spy = vi.spyOn(pg.Client.prototype, 'query').mockImplementation(function (
      this: pg.Client,
      ...args: unknown[]
    ) {
      const result = Reflect.apply(query, this, args) as unknown;
      if (result instanceof Promise)
        return result.then((r: { rows?: unknown[] }) => {
          bytes += JSON.stringify(r?.rows ?? []).length;
          return r;
        });
      return result;
    } as typeof query);
    try {
      const progress = await getAutomationProgress(h.db, h.org.viewer, { automationId: on.id });
      expect(progress.results[0]!.points.map((p) => p.value)).toEqual([12, 9]);
      expect(progress.activity.did.noticesSent).toBe(2);
    } finally {
      spy.mockRestore();
    }
    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThan(200_000);
  });

  it('a goal must track a top-level step of the workflow as it stands', async () => {
    const on = await trackedAutomation('Overdue invoices, wrong step');
    const error = await expectHubError(
      setAutomationGoal(h.db, h.org.editor, {
        automationId: on.id,
        stepId: 'not-a-step',
        direction: 'higher',
        target: 1,
      }),
      'VALIDATION_FAILED',
    );
    expect(JSON.stringify(error.details)).toContain('/stepId');
  });

  it('a goal cannot be due on a date already past', async () => {
    // Review after the plumbing, progress and scan, finding 9.
    const on = await trackedAutomation('Overdue invoices, late goal');
    const past = new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const error = await expectHubError(
      setAutomationGoal(h.db, h.org.editor, {
        automationId: on.id,
        stepId: 'count',
        direction: 'lower',
        target: 1,
        dueOn: past,
      }),
      'VALIDATION_FAILED',
    );
    expect(error.details?.issues?.[0]).toMatchObject({ field: '/dueOn' });
    const today = new Date().toISOString().slice(0, 10);
    expect(
      await setAutomationGoal(h.db, h.org.editor, {
        automationId: on.id,
        stepId: 'count',
        direction: 'lower',
        target: 1,
        dueOn: today,
      }),
    ).toMatchObject({ dueOn: today });
  });

  it('a viewer reads progress but cannot set a goal', async () => {
    const on = await trackedAutomation('Overdue invoices, viewer');
    await expectHubError(
      setAutomationGoal(h.db, h.org.viewer, {
        automationId: on.id,
        stepId: 'count',
        direction: 'lower',
        target: 1,
      }),
      'FORBIDDEN',
    );
    await expectHubError(
      clearAutomationGoal(h.db, h.org.viewer, { automationId: on.id }),
      'FORBIDDEN',
    );
  });

  it('another organisation finds nothing: not the progress, not the goal, not the list', async () => {
    const on = await trackedAutomation('Overdue invoices, private');
    await setAutomationGoal(h.db, h.org.editor, {
      automationId: on.id,
      stepId: 'count',
      direction: 'lower',
      target: 2,
    });
    await expectHubError(
      getAutomationProgress(h.db, h.outside.owner, { automationId: on.id }),
      'NOT_FOUND',
    );
    await expectHubError(
      setAutomationGoal(h.db, h.outside.owner, {
        automationId: on.id,
        stepId: 'count',
        direction: 'higher',
        target: 100,
      }),
      'NOT_FOUND',
    );
    await expectHubError(
      clearAutomationGoal(h.db, h.outside.owner, { automationId: on.id }),
      'NOT_FOUND',
    );
    const theirs = await listAutomationProgress(h.db, h.outside.owner, {});
    expect(theirs.some((i) => i.automationId === on.id)).toBe(false);
    // The goal is still the company's own.
    expect(
      (await getAutomationProgress(h.db, h.org.viewer, { automationId: on.id })).goal,
    ).toMatchObject({ target: 2 });
  });
});
