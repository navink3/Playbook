/**
 * Review after Wave 9, finding 6: a run the worker cannot carry on. Each failed try is logged and
 * left to the job queue to try again; on the queue's last try the run is ended as failed with a
 * plain reason and the people told of failed runs are told. Before the fix the job was dropped
 * and the run stayed "Running" for ever, with nothing logged.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { RUN_ABANDONED_MESSAGE, getRun, listPendingApprovals, startRun } from '@hub/core';
import { automationJobHandlers, createRunner, type Runner } from '../src/index.js';
import {
  approval,
  calc,
  createRunnerHarness,
  note,
  script,
  spec,
  testExecutors,
  type Organisation,
  type RunnerHarness,
} from './runner-fixtures.js';

let h: RunnerHarness;
let org: Organisation;

beforeAll(async () => {
  h = await createRunnerHarness();
  org = await h.organisation('Abandoned Run Dairy');
});
afterAll(async () => {
  await h?.close();
});

/** A runner that fails to carry any run on, as when something it depends on is broken. */
function brokenRunner(): Runner {
  const real = createRunner({ executors: testExecutors(script()) });
  return {
    ...real,
    advance: async () => {
      throw new Error('could not reach the step records');
    },
  };
}

describe('review finding 6: a run the worker cannot carry on does not stay running for ever', () => {
  it('a failed try is logged and left to the queue; the last try ends the run and tells people', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const automation = await h.automation(org, spec('Stock count', [calc('count', '1 + 1')]));
      // Started by an admin: the notice goes to the builder, not to whoever started the run.
      const run = await startRun(h.db, org.admin, { automationId: automation.id, mode: 'live' });
      const jobs = automationJobHandlers(h.db, brokenRunner());
      const job = { orgId: org.id, runId: run.id };

      // An earlier try: the error goes back to the queue, which will try again; the run goes on.
      await expect(jobs.run(job, { number: 3, last: false })).rejects.toThrow(
        'could not reach the step records',
      );
      expect((await getRun(h.db, org.viewer, { runId: run.id })).status).not.toBe('failed');
      expect(String(logged.mock.calls.at(-1)?.[0])).toContain(`Automation run ${run.id}: try 3`);

      // The last try: no error goes back (the queue has nothing more to do); the run has ended.
      await jobs.run(job, { number: 21, last: true });
      const record = await getRun(h.db, org.viewer, { runId: run.id });
      expect(record.status).toBe('failed');
      expect(record.endedAt).toBeDefined();
      expect(record.error).toMatchObject({ code: 'INTERNAL', message: RUN_ABANDONED_MESSAGE });

      const inbox = await h.owner.query<{ event: string }>(
        `select event from notifications where org_id = $1 and subject_id = $2`,
        [org.id, run.id],
      );
      expect(inbox.rows.length).toBeGreaterThan(0);
      for (const row of inbox.rows) expect(row.event).toBe('automation.run-failed');
      const audit = await h.owner.query<{ details: { reason: string; tries: number } }>(
        `select details from audit_log where org_id = $1 and action = 'run.stop' and resource_id = $2`,
        [org.id, run.id],
      );
      expect(audit.rows.map((r) => r.details)).toEqual([
        { reason: 'worker-could-not-continue', tries: 21 },
      ]);

      // A later wake-up of the ended run changes nothing.
      await jobs.run(job, { number: 22, last: true });
      expect((await getRun(h.db, org.viewer, { runId: run.id })).status).toBe('failed');
    } finally {
      logged.mockRestore();
    }
  });

  it('a run abandoned while waiting for an approval takes its approval with it', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    try {
      const s = script();
      const automation = await h.automation(
        org,
        spec('Payment run', [calc('total', '1'), approval('check'), note('pay', 'Paid')]),
      );
      const run = await startRun(h.db, org.admin, { automationId: automation.id, mode: 'live' });
      await createRunner({ executors: testExecutors(s) }).advance(h.db, {
        orgId: org.id,
        runId: run.id,
      });
      const waiting = (await listPendingApprovals(h.db, org.approver, {})).items.find(
        (a) => a.runId === run.id,
      );
      expect(waiting).toBeDefined();

      await automationJobHandlers(h.db, brokenRunner()).run(
        { orgId: org.id, runId: run.id },
        { number: 21, last: true },
      );
      expect((await getRun(h.db, org.viewer, { runId: run.id })).status).toBe('failed');
      expect(
        (await listPendingApprovals(h.db, org.approver, {})).items.find((a) => a.runId === run.id),
      ).toBeUndefined();
      expect(s.calls.get('pay')).toBeUndefined();
    } finally {
      logged.mockRestore();
    }
  });

  it('a runner that works is not affected: the run is carried to its end as before', async () => {
    const s = script();
    const automation = await h.automation(org, spec('Quick sum', [calc('sum', '2 + 2')]));
    const run = await startRun(h.db, org.editor, { automationId: automation.id, mode: 'live' });
    await automationJobHandlers(h.db, createRunner({ executors: testExecutors(s) })).run(
      { orgId: org.id, runId: run.id },
      { number: 1, last: false },
    );
    expect((await getRun(h.db, org.viewer, { runId: run.id })).status).toBe('succeeded');
  });
});
