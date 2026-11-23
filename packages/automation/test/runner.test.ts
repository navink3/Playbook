/**
 * WP-29 acceptance tests: the automation runner, against real PostgreSQL, with test step
 * executors standing in for WP-30's.
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { HubError } from '@hub/contracts';
import {
  decideApproval,
  getRun,
  listPendingApprovals,
  pauseOrganisationAutomations,
  resumeOrganisationAutomations,
  scheduleOf,
  startRun,
  syncAutomationSchedule,
} from '@hub/core';
import { automationJobHandlers, createRunner, previousFiring } from '../src/index.js';
import {
  approval,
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

async function refusal(promise: Promise<unknown>): Promise<HubError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HubError) return error;
    throw error;
  }
  throw new Error('Expected a refusal.');
}

beforeAll(async () => {
  h = await createRunnerHarness();
  org = await h.organisation('WP-29 Runner Joinery');
});

afterAll(async () => {
  await h?.close();
});

describe('WP-29 automation runner: acceptance', () => {
  it('1. An unapproved spec is refused', async () => {
    const s = script();
    const runner = createRunner({ executors: testExecutors(s) });
    const workflow = spec('Weekly totals', [calc('total', '2 + 3'), note('tell', 'Totals ready')]);

    // Not active: approved but never switched on, or back in draft.
    for (const state of ['approved', 'draft', 'tested', 'retired']) {
      const automation = await h.automation(org, workflow, { state });
      const error = await refusal(
        startRun(h.db, org.editor, { automationId: automation.id, mode: 'live' }),
      );
      expect(error.code, state).toBe('AUTOMATION_NOT_APPROVED');
    }
    // Paused.
    const paused = await h.automation(org, workflow, { state: 'paused' });
    expect(
      (await refusal(startRun(h.db, org.editor, { automationId: paused.id, mode: 'live' }))).code,
    ).toBe('AUTOMATION_PAUSED');

    // Active, but the version in the repository is not the one that was approved.
    const tampered = await h.automation(org, workflow);
    await h.setAutomation(tampered.id, { approved_spec_hash: `sha256:${'0'.repeat(64)}` });
    expect(
      (await refusal(startRun(h.db, org.editor, { automationId: tampered.id, mode: 'live' }))).code,
    ).toBe('AUTOMATION_NOT_APPROVED');
    // Active, with an approved commit that is not where the entry is.
    const wrongVersion = await h.automation(org, workflow);
    await h.setAutomation(wrongVersion.id, { approved_commit_id: null });
    expect(
      (await refusal(startRun(h.db, org.editor, { automationId: wrongVersion.id, mode: 'live' })))
        .code,
    ).toBe('AUTOMATION_NOT_APPROVED');

    // Checked when the run starts: queued while active, sent back to draft before the worker
    // picked it up.
    const automation = await h.automation(org, workflow);
    const queued = await startRun(h.db, org.editor, { automationId: automation.id, mode: 'live' });
    expect(queued.status).toBe('queued');
    await h.setAutomation(automation.id, { state: 'draft', approved_spec_hash: null });
    const atStart = await runner.advance(h.db, { orgId: org.id, runId: queued.id });
    expect(atStart.outcome).toBe('failed');
    expect(atStart.run?.error?.code).toBe('AUTOMATION_NOT_APPROVED');
    expect(await h.stepRows(queued.id)).toEqual([]);

    // And before every step: approval withdrawn while the first step runs.
    const second = await h.automation(org, workflow);
    s.during.set('total', async () => {
      await h.setAutomation(second.id, { approved_spec_hash: `sha256:${'1'.repeat(64)}` });
    });
    const run = await startRun(h.db, org.editor, { automationId: second.id, mode: 'live' });
    const result = await runner.advance(h.db, { orgId: org.id, runId: run.id });
    s.during.delete('total');
    expect(result.outcome).toBe('failed');
    expect(result.run?.error).toMatchObject({ code: 'AUTOMATION_NOT_APPROVED', stepId: 'tell' });
    expect(statuses(await h.stepRows(run.id))).toEqual(['total:1:succeeded']);
    expect(s.calls.get('tell')).toBeUndefined();
  });

  it('2. After a crash mid-run, the run resumes and repeats no completed step', async () => {
    const workflow = spec('Month end', [
      note('first', 'Starting month end'),
      calc('slow', '40 + 2'),
      note('last', 'Month end done'),
    ]);
    const automation = await h.automation(org, workflow);
    const run = await startRun(h.db, org.editor, { automationId: automation.id, mode: 'live' });

    const directory = join(
      import.meta.dirname,
      '..',
      '..',
      '..',
      'test-results',
      `wp29-crash-${run.id}`,
    );
    mkdirSync(directory, { recursive: true });
    try {
      // One process (tsx as a loader, not its command line, which runs the script in a child).
      const child = spawn(
        process.execPath,
        [
          '--import',
          'tsx',
          join(import.meta.dirname, 'crash-child.ts'),
          h.tdb.appUrl,
          org.id,
          run.id,
          directory,
        ],
        { stdio: 'ignore', cwd: join(import.meta.dirname, '..', '..', '..') },
      );
      const exited = new Promise<NodeJS.Signals | null>((resolve) =>
        child.on('exit', (_code, signal) => resolve(signal)),
      );
      try {
        await eventually(async () => existsSync(join(directory, 'hanging')), 60_000);
      } finally {
        // The worker dies in the middle of the second step.
        child.kill('SIGKILL');
      }
      expect(await exited).toBe('SIGKILL');

      expect(statuses(await h.stepRows(run.id))).toEqual(['first:1:succeeded', 'slow:1:running']);
      expect(readFileSync(join(directory, 'calls.log'), 'utf8').trim().split('\n')).toEqual([
        'first',
        'slow',
      ]);

      // Another worker picks the run up (pg-boss redelivers the job once the heartbeat stops).
      const s = script();
      const result = await createRunner({ executors: testExecutors(s) }).advance(h.db, {
        orgId: org.id,
        runId: run.id,
      });
      expect(result.outcome).toBe('succeeded');
      expect(s.calls.get('first')).toBeUndefined();
      expect(s.calls.get('slow')).toBe(1);
      expect(s.calls.get('last')).toBe(1);
      const rows = await h.stepRows(run.id);
      expect(statuses(rows)).toEqual(['first:1:succeeded', 'slow:1:succeeded', 'last:1:succeeded']);
      expect(rows.find((r) => r.step_id === 'slow')?.record.output).toBe(42);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('3. A run waits at an approval until decided', async () => {
    const s = script();
    const runner = createRunner({ executors: testExecutors(s) });
    const workflow = spec('Supplier payment run', [
      calc('total', '1200 + 300'),
      approval('check'),
      note('pay', 'Payments sent'),
    ]);
    const automation = await h.automation(org, workflow);
    const run = await startRun(h.db, org.editor, { automationId: automation.id, mode: 'live' });

    const first = await runner.advance(h.db, { orgId: org.id, runId: run.id });
    expect(first.outcome).toBe('waiting-for-approval');
    expect((await getRun(h.db, org.viewer, { runId: run.id })).status).toBe('waiting-for-approval');
    expect(s.calls.get('pay')).toBeUndefined();

    // It stays waiting, however often the worker looks.
    expect((await runner.advance(h.db, { orgId: org.id, runId: run.id })).outcome).toBe(
      'waiting-for-approval',
    );
    expect(s.calls.get('pay')).toBeUndefined();
    expect(s.calls.get('total')).toBe(1);

    // The approver sees it, with what the step shows; an editor is not one of its approvers.
    const pending = await listPendingApprovals(h.db, org.approver, {});
    const waiting = pending.items.find((a) => a.runId === run.id)!;
    expect(waiting).toMatchObject({
      stepId: 'check',
      message: 'Please check the figures.',
      shown: { total: 1500 },
      automationName: 'Supplier payment run',
      status: 'pending',
    });
    expect((await listPendingApprovals(h.db, org.editor, {})).items).toEqual([]);
    expect(
      (
        await refusal(
          decideApproval(h.db, org.editor, { approvalId: waiting.id, decision: 'approved' }),
        )
      ).code,
    ).toBe('FORBIDDEN');

    await decideApproval(h.db, org.approver, {
      approvalId: waiting.id,
      decision: 'approved',
      comment: 'Figures match the invoices.',
    });
    const done = await runner.advance(h.db, { orgId: org.id, runId: run.id });
    expect(done.outcome).toBe('succeeded');
    expect(s.calls.get('pay')).toBe(1);
    const record = await getRun(h.db, org.viewer, { runId: run.id });
    expect(record.approvedBy?.id).toBe(org.approver.id);
    expect(record.steps.find((x) => x.stepId === 'check')?.approval).toMatchObject({
      decision: 'approved',
      decidedBy: { id: org.approver.id },
      comment: 'Figures match the invoices.',
    });
    expect(
      (
        await refusal(
          decideApproval(h.db, org.approver, { approvalId: waiting.id, decision: 'rejected' }),
        )
      ).code,
    ).toBe('CONFLICT_STALE');

    // Rejection ends it.
    const another = await startRun(h.db, org.editor, { automationId: automation.id, mode: 'live' });
    await runner.advance(h.db, { orgId: org.id, runId: another.id });
    const asked = (await listPendingApprovals(h.db, org.approver, {})).items.find(
      (a) => a.runId === another.id,
    )!;
    await decideApproval(h.db, org.approver, { approvalId: asked.id, decision: 'rejected' });
    const rejected = await runner.advance(h.db, { orgId: org.id, runId: another.id });
    expect(rejected.outcome).toBe('failed');
    expect(rejected.run?.error).toMatchObject({ code: 'AUTOMATION_NOT_APPROVED', stepId: 'check' });
    expect(s.calls.get('pay')).toBe(1);
  });

  it('4. Retries and failures are in the run record', async () => {
    const s = script();
    const runner = createRunner({ executors: testExecutors(s) });
    s.failTimes.set('fetch', 2);
    const retried = spec('Price check', [
      calc('fetch', '10 * 3', { onError: { retry: { maxAttempts: 3, backoffSeconds: 1 } } }),
      note('tell', 'Prices checked'),
    ]);
    const automation = await h.automation(org, retried);
    const run = await startRun(h.db, org.editor, { automationId: automation.id, mode: 'live' });
    expect((await runner.advance(h.db, { orgId: org.id, runId: run.id })).outcome).toBe(
      'succeeded',
    );
    const record = await getRun(h.db, org.viewer, { runId: run.id });
    expect(record.steps.map((x) => `${x.stepId}:${x.attempt}:${x.status}`)).toEqual([
      'fetch:1:failed',
      'fetch:2:failed',
      'fetch:3:succeeded',
      'tell:1:succeeded',
    ]);
    expect(record.steps[0]?.error).toEqual({
      code: 'CONNECTION_FAILED',
      message: 'Attempt 1 could not reach the app.',
    });
    expect(record.steps[2]?.output).toBe(30);

    // A step that keeps failing: tried as often as it may, then the run fails, saying where.
    s.failTimes.set('stubborn', 99);
    const failing = spec('Stock sync', [
      calc('stubborn', '1', { onError: { retry: { maxAttempts: 2, backoffSeconds: 1 } } }),
      note('after', 'Synced'),
    ]);
    const failingAutomation = await h.automation(org, failing);
    const failed = await startRun(h.db, org.editor, {
      automationId: failingAutomation.id,
      mode: 'live',
    });
    const result = await runner.advance(h.db, { orgId: org.id, runId: failed.id });
    expect(result.outcome).toBe('failed');
    expect(result.run?.status).toBe('failed');
    expect(result.run?.error).toEqual({
      code: 'CONNECTION_FAILED',
      message: 'Attempt 2 could not reach the app.',
      stepId: 'stubborn',
    });
    expect(result.run?.steps.map((x) => `${x.stepId}:${x.attempt}:${x.status}`)).toEqual([
      'stubborn:1:failed',
      'stubborn:2:failed',
    ]);
    expect(s.calls.get('after')).toBeUndefined();

    // With a backoff, the retry waits: the run says when it will try again.
    s.failTimes.set('later', 1);
    const backoff = spec('Bank feed', [
      calc('later', '5', { onError: { retry: { maxAttempts: 2, backoffSeconds: 600 } } }),
    ]);
    const backoffAutomation = await h.automation(org, backoff);
    const waiting = await startRun(h.db, org.editor, {
      automationId: backoffAutomation.id,
      mode: 'live',
    });
    expect((await runner.advance(h.db, { orgId: org.id, runId: waiting.id })).outcome).toBe(
      'waiting-to-retry',
    );
    const rows = await h.stepRows(waiting.id);
    expect(statuses(rows)).toEqual(['later:1:failed', 'later:2:pending']);
    const at = Date.parse(String(rows[1]?.record.startedAt));
    expect(at - Date.now()).toBeGreaterThan(590_000);
    // Woken early, it still waits.
    expect((await runner.advance(h.db, { orgId: org.id, runId: waiting.id })).outcome).toBe(
      'waiting-to-retry',
    );
    expect(s.calls.get('later')).toBe(1);
    // Its timer is in the job queue for that time.
    const { rows: timers } = await h.owner.query(
      `select start_after from hub_jobs.job where name = 'automation-timer' and data->>'runId' = $1`,
      [waiting.id],
    );
    expect(timers).toHaveLength(1);
    expect(Math.abs(Date.parse(timers[0].start_after) - at)).toBeLessThan(2_000);
  });

  it('5. A schedule fires once per period', async () => {
    const s = script();
    const runner = createRunner({ executors: testExecutors(s) });
    const workflow = spec('Hourly stock check', [calc('stock', '7')], {
      trigger: { kind: 'schedule', cron: '0 * * * *', timezone: 'Europe/London' },
    });
    const automation = await h.automation(org, workflow);
    // Activation registers the schedule in the job queue.
    expect(
      (await syncAutomationSchedule(h.db, org.approver, { automationId: automation.id })).schedule,
    ).toEqual({
      cron: '0 * * * *',
      timezone: 'Europe/London',
    });
    expect(await scheduleOf(h.db, automation.id)).toEqual({
      cron: '0 * * * *',
      timezone: 'Europe/London',
    });

    const jobs = automationJobHandlers(h.db, runner);
    const job = {
      orgId: org.id,
      automationId: automation.id,
      cron: '0 * * * *',
      timezone: 'Europe/London',
    };
    // The same period, delivered three times (a retry, a second worker, a late job).
    await jobs.schedule(job, new Date('2026-11-23T10:00:04Z'));
    await jobs.schedule(job, new Date('2026-11-23T10:00:04Z'));
    await jobs.schedule(job, new Date('2026-11-23T10:59:59Z'));
    const runsAfterOne = await h.owner.query(
      `select id, trigger, started_by_id from automation_runs where automation_id = $1`,
      [automation.id],
    );
    expect(runsAfterOne.rows).toHaveLength(1);
    expect(runsAfterOne.rows[0].trigger).toEqual({
      kind: 'schedule',
      scheduledFor: '2026-11-23T10:00:00.000Z',
    });
    // Scheduled runs act as the person who activated the automation.
    expect(runsAfterOne.rows[0].started_by_id).toBe(org.approver.id);

    // The next period starts a second run.
    await jobs.schedule(job, new Date('2026-11-23T11:00:02Z'));
    const { rows } = await h.owner.query(
      `select trigger->>'scheduledFor' as at from automation_runs where automation_id = $1 order by created_at`,
      [automation.id],
    );
    expect(rows.map((r) => r.at)).toEqual(['2026-11-23T10:00:00.000Z', '2026-11-23T11:00:00.000Z']);
    const ids = (
      await h.owner.query(`select id from automation_runs where automation_id = $1`, [
        automation.id,
      ])
    ).rows.map((r) => r.id as string);
    for (const runId of ids)
      expect((await runner.advance(h.db, { orgId: org.id, runId })).outcome).toBe('succeeded');
    expect(s.calls.get('stock')).toBe(2);

    // When it fires, it is due at the latest matching minute in its own time zone.
    expect(
      previousFiring('30 9 * * 1-5', 'Europe/London', new Date('2026-07-06T09:00:00Z')),
    ).toEqual(new Date('2026-07-06T08:30:00Z'));
    expect(previousFiring('0 * * * *', 'UTC', new Date('2026-11-23T10:59:59Z'))).toEqual(
      new Date('2026-11-23T10:00:00Z'),
    );
  });

  it('6. The pause switch stops new steps immediately', async () => {
    const s = script();
    const runner = createRunner({ executors: testExecutors(s) });
    const workflow = spec('Invoice chasing', [
      note('one', 'Chasing'),
      note('two', 'Chased'),
      note('three', 'Done'),
    ]);

    // Per automation: paused while its first step runs.
    const automation = await h.automation(org, workflow);
    s.during.set('one', () => h.setAutomation(automation.id, { state: 'paused' }));
    const run = await startRun(h.db, org.editor, { automationId: automation.id, mode: 'live' });
    const result = await runner.advance(h.db, { orgId: org.id, runId: run.id });
    s.during.delete('one');
    expect(result.outcome).toBe('cancelled');
    expect(result.run?.error).toMatchObject({ code: 'AUTOMATION_PAUSED', stepId: 'two' });
    expect(statuses(await h.stepRows(run.id))).toEqual(['one:1:succeeded']);
    expect(s.calls.get('two')).toBeUndefined();

    // Per organisation (change request 027 A): the organisation's own switch, held in its
    // settings, stops every run under way before its next step and refuses new live runs. Only
    // owners and admins may use it, and each automation keeps its own state underneath.
    const other = await h.organisation('WP-29 Runner Paused Bakery');
    const first = await h.automation(other, workflow);
    const second = await h.automation(other, workflow);
    const pausedAlready = await h.automation(other, workflow, { state: 'paused' });
    const runs = [
      await startRun(h.db, other.editor, { automationId: first.id, mode: 'live' }),
      await startRun(h.db, other.editor, { automationId: second.id, mode: 'live' }),
    ];
    const calls = script();
    const pausing = createRunner({ executors: testExecutors(calls) });
    calls.during.set('one', async () => {
      calls.during.delete('one');
      for (const person of [other.approver, other.editor])
        expect((await refusal(pauseOrganisationAutomations(h.db, person, {}))).code).toBe(
          'FORBIDDEN',
        );
      const paused = await pauseOrganisationAutomations(h.db, other.admin, {});
      expect(paused).toMatchObject({ paused: true, pausedBy: other.admin.id });
    });
    for (const r of runs)
      expect((await pausing.advance(h.db, { orgId: other.id, runId: r.id })).outcome).toBe(
        'cancelled',
      );
    expect(calls.calls.get('one')).toBe(1);
    expect(calls.calls.get('two')).toBeUndefined();
    const refused = await refusal(
      startRun(h.db, other.editor, { automationId: first.id, mode: 'live' }),
    );
    expect(refused.code).toBe('AUTOMATION_PAUSED');
    expect(refused.message).toBe('Automations are paused for your organisation.');
    const { rows: settings } = await h.owner.query(
      `select automations_paused_at, automations_paused_by from organization_settings
        where org_id = $1`,
      [other.id],
    );
    expect(settings[0]).toMatchObject({ automations_paused_by: other.admin.id });
    expect(settings[0]!.automations_paused_at).not.toBeNull();
    const states = async () =>
      (
        await h.owner.query(`select id, state::text from automations where org_id = $1`, [other.id])
      ).rows.reduce<Record<string, string>>((o, r) => ({ ...o, [r.id]: r.state }), {});
    // Nothing was paused one by one: resuming leaves each automation as it was.
    const before = { [first.id]: 'active', [second.id]: 'active', [pausedAlready.id]: 'paused' };
    expect(await states()).toEqual(before);
    expect(await resumeOrganisationAutomations(h.db, other.owner, {})).toEqual({ paused: false });
    expect(await states()).toEqual(before);
    expect(
      (await startRun(h.db, other.editor, { automationId: first.id, mode: 'live' })).status,
    ).toBe('queued');
    expect(
      (
        await refusal(
          startRun(h.db, other.editor, { automationId: pausedAlready.id, mode: 'live' }),
        )
      ).code,
    ).toBe('AUTOMATION_PAUSED');
    // Nothing in the first organisation was paused.
    expect(
      (
        await startRun(h.db, org.editor, {
          automationId: (await h.automation(org, workflow)).id,
          mode: 'live',
        })
      ).status,
    ).toBe('queued');

    // An operator's limit of no runs a day pauses an organisation's runs too.
    const third = await h.automation(org, workflow);
    const stopped = await startRun(h.db, org.editor, { automationId: third.id, mode: 'live' });
    await h.owner.query(
      `insert into organization_limits (org_id, automation_runs_per_day) values ($1, 0)
       on conflict (org_id) do update set automation_runs_per_day = 0`,
      [org.id],
    );
    try {
      const outcome = await runner.advance(h.db, { orgId: org.id, runId: stopped.id });
      expect(outcome.outcome).toBe('cancelled');
      expect(outcome.run?.error?.message).toBe('Automations are paused for your organisation.');
    } finally {
      await h.owner.query(`delete from organization_limits where org_id = $1`, [org.id]);
    }
  });
});
