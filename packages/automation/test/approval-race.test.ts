/**
 * Review after Wave 9, finding 1: "approve" and "reject" sent for one approval at the same
 * moment. Exactly one is taken; the other is told it was already decided; and the approval, the
 * step and the run all say the same thing. Failed before the fix: both were accepted and the
 * approval record contradicted what the run did.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cancelRun, decideApproval, getRun, listPendingApprovals, startRun } from '@hub/core';
import { createRunner } from '../src/index.js';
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
  org = await h.organisation('Approval Race Joinery');
});
afterAll(async () => {
  await h?.close();
});

/** A live run waiting at its approval step, with the approval's id. */
async function waitingRun(name: string) {
  const s = script();
  const runner = createRunner({ executors: testExecutors(s) });
  const automation = await h.automation(
    org,
    spec(name, [calc('total', '1200 + 300'), approval('check'), note('pay', 'Payments sent')]),
  );
  const run = await startRun(h.db, org.editor, { automationId: automation.id, mode: 'live' });
  await runner.advance(h.db, { orgId: org.id, runId: run.id });
  const waiting = (await listPendingApprovals(h.db, org.approver, {})).items.find(
    (a) => a.runId === run.id,
  )!;
  return { s, runner, run, approvalId: waiting.id };
}

const outcome = (promise: Promise<unknown>) =>
  promise.then(
    () => 'accepted',
    (error: { code?: string }) => error.code ?? 'error',
  );

async function approvalStatus(approvalId: string): Promise<string> {
  const row = await h.owner.query<{ status: string }>(
    'select status from automation_approvals where id = $1',
    [approvalId],
  );
  return row.rows[0]!.status;
}

describe('review finding 1: an approval is decided once', () => {
  it('approve and reject at the same moment: one is taken, and every record agrees', async () => {
    for (let round = 0; round < 5; round += 1) {
      const { s, runner, run, approvalId } = await waitingRun(`Payment run ${round}`);
      const [approve, reject] = await Promise.all([
        outcome(decideApproval(h.db, org.approver, { approvalId, decision: 'approved' })),
        outcome(decideApproval(h.db, org.approver, { approvalId, decision: 'rejected' })),
      ]);
      expect([approve, reject].sort()).toEqual(['CONFLICT_STALE', 'accepted']);
      const decision = approve === 'accepted' ? 'approved' : 'rejected';

      const done = await runner.advance(h.db, { orgId: org.id, runId: run.id });
      const record = await getRun(h.db, org.viewer, { runId: run.id });
      expect(await approvalStatus(approvalId)).toBe(decision);
      expect(record.steps.find((x) => x.stepId === 'check')?.approval?.decision).toBe(decision);
      expect(done.outcome).toBe(decision === 'approved' ? 'succeeded' : 'failed');
      // The step after the approval ran only when the approval says approved.
      expect(s.calls.get('pay') ?? 0).toBe(decision === 'approved' ? 1 : 0);
    }
  });

  it('a decision and a cancellation at the same moment: a cancelled run is never revived', async () => {
    for (let round = 0; round < 5; round += 1) {
      const { s, runner, run, approvalId } = await waitingRun(`Cancelled payment run ${round}`);
      const [decided, cancelled] = await Promise.all([
        outcome(decideApproval(h.db, org.approver, { approvalId, decision: 'approved' })),
        outcome(cancelRun(h.db, org.owner, { runId: run.id })),
      ]);
      const done = await runner.advance(h.db, { orgId: org.id, runId: run.id });
      const record = await getRun(h.db, org.viewer, { runId: run.id });
      if (cancelled === 'accepted' && decided !== 'accepted') {
        // Cancelled first: the decision is refused and nothing is paid.
        expect(decided).toBe('CONFLICT_STALE');
        expect(record.status).toBe('cancelled');
        expect(s.calls.get('pay') ?? 0).toBe(0);
      } else if (decided === 'accepted' && cancelled === 'accepted') {
        // Decided first, then cancelled before the next step: it stays cancelled.
        expect(record.status).toBe('cancelled');
        expect(done.outcome).toBe('cancelled');
        expect(s.calls.get('pay') ?? 0).toBe(0);
      } else {
        throw new Error(`Unexpected outcomes: decide ${decided}, cancel ${cancelled}`);
      }
    }
  });
});
