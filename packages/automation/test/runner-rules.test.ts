/**
 * The runner's other rules (WP-29): control flow, chains and event triggers, who a run acts as,
 * limits, test runs, cancelling, approvals that expire, events and isolation.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  HubError,
  type Actor,
  type HubEvent,
  type StepExecutor,
  type StepServices,
} from '@hub/contracts';
import {
  cancelRun,
  decideApproval,
  getRun,
  listRuns,
  startRun,
  startTriggeredRuns,
  type EventJob,
} from '@hub/core';
import {
  automationJobHandlers,
  builtInStepExecutor,
  createRunner,
  formulaOnlyServices,
  type AnyStepExecutor,
} from '../src/index.js';
import {
  approval,
  calc,
  createRunnerHarness,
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
let outside: Organisation;

async function refusal(promise: Promise<unknown>): Promise<HubError> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof HubError) return error;
    throw error;
  }
  throw new Error('Expected a refusal.');
}

/** Trigger events queued for the worker since a time, read from the job queue. */
async function queuedEvents(since: Date): Promise<EventJob[]> {
  const { rows } = await h.owner.query(
    `select data from hub_jobs.job where name = 'automation-event' and created_on >= $1 order by created_on`,
    [since],
  );
  return rows.map((r) => r.data as EventJob);
}

function event(name: HubEvent['name'], payload: HubEvent['payload'], orgId = org.id): HubEvent {
  return {
    id: randomUUID(),
    name,
    orgId,
    occurredAt: new Date().toISOString(),
    subject: { kind: 'dataset', id: String(payload.datasetId ?? randomUUID()) },
    payload,
  };
}

beforeAll(async () => {
  h = await createRunnerHarness();
  org = await h.organisation('WP-29 Rules Ironmongers');
  outside = await h.organisation('WP-29 Rules Outsiders');
});

afterAll(async () => {
  await h?.close();
});

describe('WP-29 runner rules', () => {
  it('follows a chosen path and repeats steps for each item, recording skipped steps and decisions', async () => {
    const s = script();
    const runner = createRunner({ executors: testExecutors(s) });
    const workflow = spec('Reorder stock', [
      calc('total', '3'),
      {
        id: 'big',
        kind: 'branch',
        label: 'Is it a big order?',
        config: {
          cases: [{ when: 'steps.total.output > 2', goto: 'many', label: 'More than two' }],
          otherwise: 'few',
        },
      },
      note('few', 'A small order'),
      {
        id: 'many',
        kind: 'for-each',
        label: 'Each supplier',
        config: {
          items: '[1, 2, 3, 4]',
          maxItems: 3,
          as: 'supplier',
          steps: [calc('double', 'item * 2'), note('each', 'Ordered')],
        },
      },
      calc('sum', '$sum(steps.many.output.double)'),
    ]);
    const automation = await h.automation(org, workflow);
    const run = await startRun(h.db, org.editor, { automationId: automation.id, mode: 'live' });
    expect((await runner.advance(h.db, { orgId: org.id, runId: run.id })).outcome).toBe(
      'succeeded',
    );
    const record = await getRun(h.db, org.viewer, { runId: run.id });
    const by = (id: string, item?: number) =>
      record.steps.find((x) => x.stepId === id && x.itemIndex === item);
    expect(by('few')?.status).toBe('skipped');
    expect(by('few')?.decision?.explanation).toBe(
      'Not needed: after step 2 ("Is it a big order?") the run went on to step 4 ("Each supplier").',
    );
    expect(by('big')?.decision).toEqual({
      matched: 'More than two',
      explanation: '"steps.total.output > 2" was true.',
    });
    expect(by('many')?.decision).toEqual({
      matched: '3 items',
      explanation:
        'There were 4 items. The most this step goes through is 3, so the last 1 were left out.',
    });
    expect([0, 1, 2].map((i) => by('double', i)?.output)).toEqual([2, 4, 6]);
    expect(by('double', 3)).toBeUndefined();
    expect(by('many')?.output).toEqual([
      { double: 2, each: { told: { roles: ['owner'] } } },
      { double: 4, each: { told: { roles: ['owner'] } } },
      { double: 6, each: { told: { roles: ['owner'] } } },
    ]);
    expect(by('sum')?.output).toBe(12);
    expect(s.calls.get('few')).toBeUndefined();
  });

  it('starts automations from events as their activator, only where the filter matches', async () => {
    const runner = createRunner({ executors: testExecutors(script()) });
    const datasetId = randomUUID();
    const watching = await h.automation(
      org,
      spec('Refresh margins', [calc('margin', '0.4')], {
        trigger: { kind: 'event', event: 'dataset.updated', filter: { datasetId } },
      }),
      { activatedBy: org.admin },
    );
    expect(
      await startTriggeredRuns(h.db, event('dataset.updated', { datasetId: randomUUID() })),
    ).toEqual([]);
    const started = await startTriggeredRuns(
      h.db,
      event('dataset.updated', { datasetId, datasetName: 'Prices' }),
    );
    expect(started).toHaveLength(1);
    expect(started[0]).toMatchObject({
      automationId: watching.id,
      trigger: { kind: 'event', event: 'dataset.updated' },
      startedBy: { kind: 'user', id: org.admin.id },
    });
    expect((await runner.advance(h.db, { orgId: org.id, runId: started[0]!.id })).outcome).toBe(
      'succeeded',
    );
    // Another organisation's event starts nothing here.
    expect(
      await startTriggeredRuns(h.db, event('dataset.updated', { datasetId }, outside.id)),
    ).toEqual([]);
  });

  it('stops a chain of automations after three and records where it stopped', async () => {
    const chainOrg = await h.organisation('WP-29 Rules Chain Bakery');
    const s = script();
    const runner = createRunner({ executors: testExecutors(s) });
    const first = await h.automation(chainOrg, spec('Chain one', [calc('one', '1')]));
    const follow = (name: string, after: string) =>
      h.automation(
        chainOrg,
        spec(name, [calc(`step-${name.split(' ')[1]}`, '1')], {
          trigger: {
            kind: 'event',
            event: 'automation.run-succeeded',
            filter: { automationId: after },
          },
        }),
      );
    const second = await follow('Chain two', first.id);
    const third = await follow('Chain three', second.id);
    const fourth = await follow('Chain four', third.id);

    const since = new Date(Date.now() - 1000);
    let run = await startRun(h.db, chainOrg.editor, { automationId: first.id, mode: 'live' });
    const jobs = automationJobHandlers(h.db, runner);
    const seen = new Set<string>();
    for (const expected of [second.id, third.id, fourth.id]) {
      await runner.advance(h.db, { orgId: chainOrg.id, runId: run.id });
      // The finished run's event was queued for the worker; the worker starts what follows it.
      // Only this organisation's events: earlier tests' runs may have finished within the second.
      const events = (await queuedEvents(since)).filter(
        (e) => e.orgId === chainOrg.id && !seen.has(e.id),
      );
      expect(events.map((e) => e.name)).toEqual(['automation.run-succeeded']);
      seen.add(events[0]!.id);
      await jobs.event(events[0]!);
      const { items } = await listRuns(h.db, chainOrg.viewer, { automationId: expected });
      expect(items).toHaveLength(1);
      run = items[0]!;
    }
    // The fourth would be number 4 in the chain: it is recorded, and never runs.
    expect(run).toMatchObject({
      status: 'cancelled',
      trigger: { kind: 'event', event: 'automation.run-succeeded', chainDepth: 4 },
      error: { code: 'LIMIT_REACHED' },
    });
    expect(run.error?.message).toContain('a chain stops after 3');
    expect(s.calls.get('step-four')).toBeUndefined();
    const chainOfThird = await listRuns(h.db, chainOrg.viewer, { automationId: third.id });
    expect(chainOfThird.items[0]?.trigger.chainDepth).toBe(3);
  });

  it('does not run as a person who may no longer run it: the automation is paused and audited', async () => {
    const lostOrg = await h.organisation('WP-29 Rules Lost Florist');
    const runner = createRunner({ executors: testExecutors(script()) });
    const leaver = await h.member(lostOrg.id, 'approver', 'Leaver');
    const scheduled = await h.automation(
      lostOrg,
      spec('Daily summary', [calc('x', '1')], {
        trigger: { kind: 'schedule', cron: '0 8 * * *', timezone: 'UTC' },
      }),
      { activatedBy: leaver },
    );
    await h.owner.query(`delete from member where organization_id = $1 and user_id = $2`, [
      lostOrg.id,
      leaver.id,
    ]);
    await automationJobHandlers(h.db, runner).schedule(
      { orgId: lostOrg.id, automationId: scheduled.id, cron: '0 8 * * *', timezone: 'UTC' },
      new Date('2026-11-23T08:00:10Z'),
    );
    expect(
      (
        await h.owner.query(
          `select count(*)::int as n from automation_runs where automation_id = $1`,
          [scheduled.id],
        )
      ).rows[0].n,
    ).toBe(0);
    // Why it was paused is kept with it, for the screens (change request 027 B).
    expect(
      (
        await h.owner.query(`select state, paused_reason from automations where id = $1`, [
          scheduled.id,
        ])
      ).rows[0],
    ).toEqual({ state: 'paused', paused_reason: 'actor-not-allowed' });
    const audit = await h.owner.query(
      `select actor_kind, actor_id, result, details from audit_log where action = 'automation.pause' and resource_id = $1`,
      [scheduled.id],
    );
    expect(audit.rows).toEqual([
      {
        actor_kind: 'system',
        actor_id: 'automation-runner',
        result: 'allowed',
        details: expect.objectContaining({
          reason: 'actor-not-allowed',
          actorId: leaver.id,
          trigger: 'schedule',
        }),
      },
    ]);

    // Mid-run: an event run whose activator is made a viewer while its first step runs.
    const s = script();
    const pausing = createRunner({ executors: testExecutors(s) });
    const demoted = await h.member(lostOrg.id, 'approver', 'Demoted');
    const datasetId = randomUUID();
    const watching = await h.automation(
      lostOrg,
      spec('Price watch', [note('one', 'a'), note('two', 'b')], {
        trigger: { kind: 'event', event: 'dataset.updated', filter: { datasetId } },
      }),
      { activatedBy: demoted },
    );
    const [run] = await startTriggeredRuns(
      h.db,
      event('dataset.updated', { datasetId }, lostOrg.id),
    );
    s.during.set('one', async () => {
      await h.owner.query(
        `update member set role = 'viewer' where organization_id = $1 and user_id = $2`,
        [lostOrg.id, demoted.id],
      );
    });
    expect((await pausing.advance(h.db, { orgId: lostOrg.id, runId: run!.id })).outcome).toBe(
      'failed',
    );
    expect(s.calls.get('two')).toBeUndefined();
    const row = await h.runRow(run!.id);
    expect(row.status).toBe('failed');
    expect(row.error).toMatchObject({ code: 'FORBIDDEN' });
    expect(
      (
        await h.owner.query(`select state, paused_reason from automations where id = $1`, [
          watching.id,
        ])
      ).rows[0],
    ).toEqual({ state: 'paused', paused_reason: 'actor-not-allowed' });

    // Nobody recorded as having switched it on: paused, and the reason says so.
    const orphan = await h.automation(
      lostOrg,
      spec('Weekly summary', [calc('x', '1')], {
        trigger: { kind: 'schedule', cron: '0 9 * * 1', timezone: 'UTC' },
      }),
    );
    await h.setAutomation(orphan.id, { activated_by: null });
    await automationJobHandlers(h.db, runner).schedule(
      { orgId: lostOrg.id, automationId: orphan.id, cron: '0 9 * * 1', timezone: 'UTC' },
      new Date('2026-11-23T09:00:10Z'),
    );
    expect(
      (
        await h.owner.query(`select state, paused_reason from automations where id = $1`, [
          orphan.id,
        ])
      ).rows[0],
    ).toEqual({ state: 'paused', paused_reason: 'no-activator' });
    // Its builder hears that it failed.
    const told = await h.owner.query(
      `select title from notifications where org_id = $1 and user_id = $2`,
      [lostOrg.id, lostOrg.editor.id],
    );
    expect(told.rows.map((r) => r.title)).toContain('Price watch failed');

    // A person's own manual run stops too, but leaves the automation as it is.
    const manual = await h.automation(
      lostOrg,
      spec('Manual check', [note('one', 'a'), note('two', 'b')]),
    );
    const editor = await h.member(lostOrg.id, 'editor', 'Editor who leaves');
    const own = await startRun(h.db, editor, { automationId: manual.id, mode: 'live' });
    await h.owner.query(`delete from member where organization_id = $1 and user_id = $2`, [
      lostOrg.id,
      editor.id,
    ]);
    expect((await pausing.advance(h.db, { orgId: lostOrg.id, runId: own.id })).outcome).toBe(
      'failed',
    );
    expect((await h.runRow(own.id)).error).toMatchObject({ code: 'FORBIDDEN' });
    expect(
      (await h.owner.query(`select state from automations where id = $1`, [manual.id])).rows[0]
        .state,
    ).toBe('active');
  });

  it('keeps a run within its limits: app calls, and a step that takes too long', async () => {
    let calls = 0;
    const tool: StepExecutor<'connector-tool'> = {
      kind: 'connector-tool',
      async execute(step, ctx) {
        return {
          status: 'succeeded',
          output: (await ctx.services.callTool(step.config.connectionId, step.config.toolId, {}))
            .output,
        };
      },
    };
    const services: StepServices = {
      ...formulaOnlyServices(),
      callTool: async () => ({ output: { call: ++calls }, sources: [] }),
    };
    const s = script();
    const runner = createRunner({
      executors: [...testExecutors(s), tool],
      createServices: () => services,
    });
    const connectionId = randomUUID();
    const action = (id: string) => ({
      id,
      kind: 'connector-tool' as const,
      label: `Look up ${id}`,
      config: { connectionId, toolId: 'list-records', input: {} },
      onError: { then: 'continue' as const },
    });
    const automation = await h.automation(
      org,
      spec('Look ups', [action('a'), action('b'), action('c')], {
        limits: { maxConnectorCalls: 2 },
      }),
    );
    const run = await startRun(h.db, org.editor, { automationId: automation.id, mode: 'live' });
    const result = await runner.advance(h.db, { orgId: org.id, runId: run.id });
    expect(result.outcome).toBe('failed');
    // A run limit ends the run even though the step's error path says carry on.
    expect(result.run?.error).toMatchObject({ code: 'LIMIT_REACHED', stepId: 'c' });
    expect(result.run?.error?.message).toBe(
      'This run has made the 2 app calls it may make, so it stopped.',
    );
    expect(
      statuses(
        result.run!.steps.map((x) => ({
          step_id: x.stepId,
          item_index: x.itemIndex ?? null,
          attempt: x.attempt,
          status: x.status,
          record: {},
        })),
      ),
    ).toEqual(['a:1:succeeded', 'b:1:succeeded', 'c:1:failed']);
    expect(calls).toBe(2);

    // A step over its own time limit fails (and here its error path carries on).
    s.during.set('slow', () => new Promise((resolve) => setTimeout(resolve, 1500)));
    const slow = await h.automation(
      org,
      spec('Slow sum', [
        calc('slow', '1', { timeoutSeconds: 1, onError: { then: 'continue' } }),
        calc('after', '2'),
      ]),
    );
    const slowRun = await startRun(h.db, org.editor, { automationId: slow.id, mode: 'live' });
    const slowResult = await runner.advance(h.db, { orgId: org.id, runId: slowRun.id });
    expect(slowResult.outcome).toBe('succeeded');
    expect(slowResult.run?.steps[0]).toMatchObject({
      stepId: 'slow',
      status: 'failed',
      error: {
        code: 'LIMIT_REACHED',
        message: 'This step took longer than its time limit (1 second), so it was stopped.',
      },
    });
    expect(slowResult.run?.steps[1]).toMatchObject({
      stepId: 'after',
      status: 'succeeded',
      output: 2,
    });
  });

  it('limits the runs an organisation starts in a day', async () => {
    const busy = await h.organisation('WP-29 Rules Busy Dairy');
    await h.owner.query(
      `insert into organization_limits (org_id, automation_runs_per_day) values ($1, 2)`,
      [busy.id],
    );
    const automation = await h.automation(busy, spec('Busy', [calc('x', '1')]));
    await startRun(h.db, busy.editor, { automationId: automation.id, mode: 'live' });
    await startRun(h.db, busy.editor, {
      automationId: automation.id,
      mode: 'test',
      spec: automation.spec,
      specCommitId: automation.commitId,
    });
    const error = await refusal(
      startRun(h.db, busy.editor, { automationId: automation.id, mode: 'live' }),
    );
    expect(error.code).toBe('LIMIT_REACHED');
    expect(error.message).toBe(
      'Your organisation has started its 2 automation runs for today. Runs can start again tomorrow.',
    );
  });

  it('runs a test run with every side effect simulated, before approval, and tells no one', async () => {
    const s = script();
    const runner = createRunner({ executors: testExecutors(s) });
    const workflow = spec('Draft reminder', [
      calc('total', '9'),
      approval('check', ['tell']),
      note('tell', 'Reminder'),
    ]);
    const draft = await h.automation(org, workflow, { state: 'draft' });
    await h.setAutomation(draft.id, { approved_commit_id: null, approved_spec_hash: null });
    expect(
      (await refusal(startRun(h.db, org.editor, { automationId: draft.id, mode: 'live' }))).code,
    ).toBe('AUTOMATION_NOT_APPROVED');
    const since = new Date(Date.now() - 1000);
    const run = await startRun(h.db, org.editor, {
      automationId: draft.id,
      mode: 'test',
      spec: workflow,
      specCommitId: draft.commitId,
    });
    expect(run.trigger).toEqual({ kind: 'test' });
    const result = await runner.advance(h.db, { orgId: org.id, runId: run.id });
    expect(result.outcome).toBe('succeeded');
    expect(result.run?.mode).toBe('test');
    expect(result.run?.steps.map((x) => `${x.stepId}:${x.status}`)).toEqual([
      'total:succeeded',
      'check:simulated',
      'tell:simulated',
    ]);
    // C5 1.1.0 (change request 027 C): a simulated step keeps its description in `simulated`,
    // in the run record as stored, and is not dressed up as a decision.
    expect(result.run?.steps[2]?.simulated).toEqual({ description: 'Would tell the owners.' });
    expect(result.run?.steps[2]?.decision).toBeUndefined();
    expect(result.run?.steps[1]?.simulated?.description).toContain('nobody is asked to approve');
    const stored = (await h.stepRows(run.id)).find((r) => r.step_id === 'tell')!;
    expect(stored.record).toMatchObject({ simulated: { description: 'Would tell the owners.' } });
    expect(
      (
        await h.owner.query(
          `select count(*)::int as n from automation_approvals where run_id = $1`,
          [run.id],
        )
      ).rows[0].n,
    ).toBe(0);
    // A test run finishing starts no other automation.
    expect((await queuedEvents(since)).filter((e) => e.payload.automationId === draft.id)).toEqual(
      [],
    );
    // Agents may test, never run live (C7).
    const agentId = randomUUID();
    await h.owner.query(
      `insert into agent_accounts (id, org_id, name, role_ceiling, created_by) values ($1, $2, 'Helper', 'editor', $3)`,
      [agentId, org.id, org.editor.id],
    );
    const agent: Actor = { kind: 'agent', id: agentId, orgId: org.id, onBehalfOf: org.editor.id };
    const live = await h.automation(org, workflow);
    expect(
      (await refusal(startRun(h.db, agent, { automationId: live.id, mode: 'live' }))).code,
    ).toBe('AGENT_NOT_ALLOWED');
    const agentTest = await startRun(h.db, agent, {
      automationId: live.id,
      mode: 'test',
      spec: workflow,
      specCommitId: live.commitId,
    });
    expect(agentTest.startedBy).toEqual(agent);
  });

  it('cancels a run before its next step, for those allowed, and expires approvals nobody decides', async () => {
    const s = script();
    const runner = createRunner({ executors: testExecutors(s) });
    const automation = await h.automation(
      org,
      spec('Cancel me', [note('one', 'a'), note('two', 'b')]),
    );
    const run = await startRun(h.db, org.editor, { automationId: automation.id, mode: 'live' });
    expect((await refusal(cancelRun(h.db, org.viewer, { runId: run.id }))).code).toBe('FORBIDDEN');
    expect((await refusal(cancelRun(h.db, outside.owner, { runId: run.id }))).code).toBe(
      'NOT_FOUND',
    );
    s.during.set('one', async () => {
      await cancelRun(h.db, org.editor, { runId: run.id });
    });
    const result = await runner.advance(h.db, { orgId: org.id, runId: run.id });
    s.during.delete('one');
    expect(result.outcome).toBe('cancelled');
    expect(s.calls.get('two')).toBeUndefined();
    expect((await refusal(cancelRun(h.db, org.editor, { runId: run.id }))).code).toBe(
      'CONFLICT_STALE',
    );

    // An approval past its time counts as rejected; its error path is followed.
    const expiring = await h.automation(
      org,
      spec('Expiring', [
        calc('total', '1'),
        approval('check', [], { onError: { then: { goto: 'fallback' } } }),
        note('approved', 'Go'),
        note('fallback', 'Nobody answered'),
      ]),
    );
    const waiting = await startRun(h.db, org.editor, { automationId: expiring.id, mode: 'live' });
    expect((await runner.advance(h.db, { orgId: org.id, runId: waiting.id })).outcome).toBe(
      'waiting-for-approval',
    );
    const { rows } = await h.owner.query(`select id from automation_approvals where run_id = $1`, [
      waiting.id,
    ]);
    await h.owner.query(
      `update automation_approvals set expires_at = now() - interval '1 minute' where run_id = $1`,
      [waiting.id],
    );
    expect(
      (
        await refusal(
          decideApproval(h.db, org.approver, { approvalId: rows[0].id, decision: 'approved' }),
        )
      ).message,
    ).toBe('This approval has expired, so it counts as rejected.');
    const done = await runner.advance(h.db, { orgId: org.id, runId: waiting.id });
    expect(done.outcome).toBe('succeeded');
    expect(done.run?.steps.map((x) => `${x.stepId}:${x.status}`)).toEqual([
      'total:succeeded',
      'check:failed',
      'approved:skipped',
      'fallback:succeeded',
    ]);
    expect(
      (
        await h.owner.query(`select status::text from automation_approvals where id = $1`, [
          rows[0].id,
        ])
      ).rows[0].status,
    ).toBe('expired');
  });

  it('tells approvers an approval is needed and the builder when a run fails', async () => {
    const tellOrg = await h.organisation('WP-29 Rules Telling Mill');
    const s = script();
    s.failTimes.set('broken', 99);
    const runner = createRunner({ executors: testExecutors(s) });
    const asking = await h.automation(
      tellOrg,
      spec('Ask first', [calc('total', '1'), approval('check')]),
    );
    const run = await startRun(h.db, tellOrg.editor, { automationId: asking.id, mode: 'live' });
    await runner.advance(h.db, { orgId: tellOrg.id, runId: run.id });
    const failing = await h.automation(tellOrg, spec('Breaks', [calc('broken', '1')]));
    const broken = await startRun(h.db, tellOrg.admin, { automationId: failing.id, mode: 'live' });
    await runner.advance(h.db, { orgId: tellOrg.id, runId: broken.id });
    const inbox = await h.owner.query(
      `select user_id, title from notifications where org_id = $1 order by created_at`,
      [tellOrg.id],
    );
    expect(inbox.rows).toEqual(
      expect.arrayContaining([
        { user_id: tellOrg.approver.id, title: 'Approval needed: Ask first' },
        { user_id: tellOrg.editor.id, title: 'Breaks failed' },
      ]),
    );
    // Only the approvers hear of the approval; the admin who started the failed run is not told.
    expect(
      inbox.rows.filter((r) => r.title === 'Approval needed: Ask first').map((r) => r.user_id),
    ).toEqual([tellOrg.approver.id]);
    expect(
      inbox.rows.some((r) => r.user_id === tellOrg.admin.id && r.title === 'Breaks failed'),
    ).toBe(false);
  });

  it('tells the roles and people a spec names in onFailure.notify when a run fails (change request 027 E)', async () => {
    const tellOrg = await h.organisation('WP-29 Rules Failure Notice Dairy');
    const s = script();
    s.failTimes.set('broken', 99);
    const runner = createRunner({ executors: testExecutors(s) });
    const failing = await h.automation(
      tellOrg,
      spec('Stock count', [calc('broken', '1')], {
        onFailure: { notify: { roles: ['owner'], userIds: [tellOrg.viewer.id] } },
      }),
    );
    const broken = await startRun(h.db, tellOrg.admin, { automationId: failing.id, mode: 'live' });
    expect((await runner.advance(h.db, { orgId: tellOrg.id, runId: broken.id })).outcome).toBe(
      'failed',
    );
    const inbox = await h.owner.query<{ user_id: string; event: string; title: string }>(
      `select user_id, event, title from notifications where org_id = $1 and subject_id = $2`,
      [tellOrg.id, broken.id],
    );
    // The builder (the author) and everyone onFailure.notify names; never the person who started
    // the run, nor anyone else.
    expect(inbox.rows.map((r) => r.user_id).sort()).toEqual(
      [tellOrg.editor.id, tellOrg.owner.id, tellOrg.viewer.id].sort(),
    );
    for (const row of inbox.rows)
      expect(row).toMatchObject({ event: 'automation.run-failed', title: 'Stock count failed' });
  });

  it('records the sources a step read, through the run limits (change request 028 B)', async () => {
    const sourceOrg = await h.organisation('WP-29 Rules Sources Bakery');
    const datasetId = randomUUID();
    const services: StepServices = {
      ...formulaOnlyServices(),
      // C5 1.1.0: a read gives its sources with its value, whatever services the runner wraps.
      readBinding: async () => ({
        value: [{ revenue: 1200 }],
        sources: [{ kind: 'dataset', datasetId, version: 1 }],
      }),
    };
    const runner = createRunner({
      executors: [builtInStepExecutor('read-data')! as AnyStepExecutor],
      createServices: () => services,
    });
    const reading = await h.automation(
      sourceOrg,
      spec('Read sales', [
        {
          id: 'sales',
          kind: 'read-data',
          label: 'Read the sales',
          config: { source: { kind: 'dataset', datasetId } },
        },
      ]),
    );
    const run = await startRun(h.db, sourceOrg.editor, { automationId: reading.id, mode: 'live' });
    expect((await runner.advance(h.db, { orgId: sourceOrg.id, runId: run.id })).outcome).toBe(
      'succeeded',
    );
    const [row] = await h.stepRows(run.id);
    expect(row!.record).toMatchObject({
      status: 'succeeded',
      output: [{ revenue: 1200 }],
      sources: [{ kind: 'dataset', datasetId, version: 1 }],
    });
  });

  it('keeps runs inside their organisation and checks run inputs', async () => {
    const automation = await h.automation(
      org,
      spec('Quote', [calc('price', 'inputs.amount * 2')], {
        inputs: [
          {
            key: 'amount',
            label: 'Amount',
            kind: 'number',
            required: true,
            binding: { kind: 'run-input' },
          },
        ],
      }),
    );
    const missing = await refusal(
      startRun(h.db, org.editor, { automationId: automation.id, mode: 'live' }),
    );
    expect(missing.code).toBe('VALIDATION_FAILED');
    expect(missing.details?.issues).toEqual([
      {
        field: '/inputs/amount',
        code: 'required',
        message: '"Amount" is needed to start this automation.',
      },
    ]);
    const run = await startRun(h.db, org.editor, {
      automationId: automation.id,
      mode: 'live',
      inputs: { amount: 21 },
    });
    const result = await createRunner({ executors: testExecutors(script()) }).advance(h.db, {
      orgId: org.id,
      runId: run.id,
    });
    expect(result.run?.steps[0]).toMatchObject({ output: 42, inputs: { amount: 21 } });

    for (const call of [
      () => getRun(h.db, outside.owner, { runId: run.id }),
      () => listRuns(h.db, outside.owner, { automationId: automation.id }),
      () =>
        startRun(h.db, outside.owner, {
          automationId: automation.id,
          mode: 'live',
          inputs: { amount: 1 },
        }),
    ])
      expect((await refusal(call())).code).toBe('NOT_FOUND');
    // A job naming the wrong organisation finds nothing.
    expect((await createRunner().advance(h.db, { orgId: outside.id, runId: run.id })).outcome).toBe(
      'not-found',
    );
  });
});
