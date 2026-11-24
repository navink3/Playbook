/**
 * The runner's own bookkeeping, as the platform's system actor in one organisation: finding who a
 * job's run acts as, and stopping a run (and pausing its automation) when that person may no
 * longer run it. Never a decision a person must make; everything else is done as the run's actor.
 */
import { and, eq } from 'drizzle-orm';
import type { Actor, PausedReason, RunMode, RunTrigger } from '@hub/contracts';
import { schema, withActor, type Database, type Transaction } from '@hub/db';
import { recordAudit } from '../audit/index.js';
import { notify } from '../notifications/deliver.js';
import { runnerIn } from './checks.js';
import { actorOfRun, FINISHED_RUN_STATUSES, type RunRow } from './rows.js';

/** Who a run acts as and what it is, read as the platform in the run's organisation. */
export interface RunJobContext {
  actor: Actor;
  mode: RunMode;
  status: RunRow['status'];
  trigger: RunTrigger;
  automationId: string;
}

/** The context of a job's run, or null when the run does not exist in that organisation. */
export async function runJobContext(
  db: Database,
  job: { orgId: string; runId: string },
): Promise<RunJobContext | null> {
  return withActor(db, runnerIn(job.orgId), async (tx) => {
    const r = schema.automationRuns;
    const [run] = await tx
      .select()
      .from(r)
      .where(and(eq(r.id, job.runId), eq(r.orgId, job.orgId)))
      .limit(1);
    if (!run) return null;
    return {
      actor: actorOfRun(run),
      mode: run.mode,
      status: run.status,
      trigger: run.trigger,
      automationId: run.automationId,
    };
  });
}

/**
 * Pauses an automation that cannot run as the person it runs as (scheduled and event runs act as
 * the person who activated it), and records why: on the automation (paused_reason, shown with the
 * paused state) and in the audit log. Returns whether it was paused.
 */
export async function pauseAutomationAsRunner(
  tx: Transaction,
  orgId: string,
  automationId: string,
  reason: Extract<PausedReason, 'actor-not-allowed' | 'no-activator'>,
  details: Record<string, unknown> = {},
): Promise<boolean> {
  const a = schema.automations;
  const paused = await tx
    .update(a)
    .set({ state: 'paused', pausedReason: reason, updatedAt: new Date().toISOString() })
    .where(and(eq(a.id, automationId), eq(a.orgId, orgId), eq(a.state, 'active')))
    .returning({ id: a.id });
  await recordAudit(tx, {
    actor: runnerIn(orgId),
    action: 'automation.pause',
    resourceKind: 'automation',
    resourceId: automationId,
    result: paused.length > 0 ? 'allowed' : 'failed',
    details: { reason, ...details },
  });
  return paused.length > 0;
}

/** Why a person can no longer run an automation, in plain language. */
export const LOST_ACTOR_MESSAGE =
  'The person this automation runs as can no longer run it, so it was paused. Someone allowed to activate it must check it and switch it on again.';

/**
 * Stops a run whose actor may no longer run it (no longer a member, or no longer allowed). A
 * scheduled or event run also pauses its automation (WP-29 note: do not run, pause, record why).
 */
export async function stopRunForLostActor(
  db: Database,
  job: { orgId: string; runId: string },
  code: string,
): Promise<void> {
  const stopped = await withActor(db, runnerIn(job.orgId), async (tx) => {
    const r = schema.automationRuns;
    const [found] = await tx
      .select({ run: r, automationName: schema.automations.name })
      .from(r)
      .innerJoin(schema.automations, eq(schema.automations.id, r.automationId))
      .where(and(eq(r.id, job.runId), eq(r.orgId, job.orgId)))
      .limit(1);
    if (!found || FINISHED_RUN_STATUSES.includes(found.run.status)) return null;
    const run = found.run;
    const unattended = run.trigger.kind === 'schedule' || run.trigger.kind === 'event';
    await tx
      .update(r)
      .set({
        status: 'failed',
        endedAt: new Date().toISOString(),
        error: {
          code: 'FORBIDDEN',
          message: unattended
            ? LOST_ACTOR_MESSAGE
            : 'The person who started this run can no longer run it, so it stopped.',
        },
      })
      .where(eq(r.id, run.id));
    await recordAudit(tx, {
      actor: runnerIn(job.orgId),
      action: 'run.stop',
      resourceKind: 'automation-run',
      resourceId: run.id,
      result: 'allowed',
      details: { reason: 'actor-not-allowed', code, actorId: run.startedById },
    });
    if (unattended)
      await pauseAutomationAsRunner(tx, run.orgId, run.automationId, 'actor-not-allowed', {
        runId: run.id,
        actorId: run.startedById,
        code,
      });
    return { run, automationName: found.automationName };
  });
  // Tell the author, as for any failed run (C9 automation.run-failed).
  if (stopped)
    await notify(db, runnerIn(job.orgId), {
      name: 'automation.run-failed',
      subject: { kind: 'automation-run', id: stopped.run.id },
      payload: {
        automationId: stopped.run.automationId,
        automationName: stopped.automationName,
        runId: stopped.run.id,
      },
    });
}

/** What a run record says when the worker gave up on the run after trying many times. */
export const RUN_ABANDONED_MESSAGE =
  'The Hub tried many times to carry this run on and could not, so it stopped. Nothing more will happen in this run. Run the automation again; if it keeps happening, contact support.';

/**
 * Ends a run the worker could not carry on, on the last try the job queue allows (review after
 * Wave 9, finding 6). Without this the job is dropped and the run would stay "Running" for ever
 * with nobody told. The run fails with a plain reason, its waiting approvals lapse, and the
 * people told of failed runs are told. True when a run was ended.
 */
export async function stopRunAfterWorkerFailures(
  db: Database,
  job: { orgId: string; runId: string },
  tries: number,
): Promise<boolean> {
  const stopped = await withActor(db, runnerIn(job.orgId), async (tx) => {
    const r = schema.automationRuns;
    const [found] = await tx
      .select({ run: r, automationName: schema.automations.name })
      .from(r)
      .innerJoin(schema.automations, eq(schema.automations.id, r.automationId))
      .where(and(eq(r.id, job.runId), eq(r.orgId, job.orgId)))
      .limit(1)
      .for('update', { of: r });
    if (!found || FINISHED_RUN_STATUSES.includes(found.run.status)) return null;
    const run = found.run;
    await tx
      .update(r)
      .set({
        status: 'failed',
        endedAt: new Date().toISOString(),
        error: { code: 'INTERNAL', message: RUN_ABANDONED_MESSAGE },
      })
      .where(eq(r.id, run.id));
    const p = schema.automationApprovals;
    await tx
      .update(p)
      .set({ status: 'expired' })
      .where(and(eq(p.runId, run.id), eq(p.status, 'pending')));
    await recordAudit(tx, {
      actor: runnerIn(job.orgId),
      action: 'run.stop',
      resourceKind: 'automation-run',
      resourceId: run.id,
      result: 'allowed',
      details: { reason: 'worker-could-not-continue', tries },
    });
    return { run, automationName: found.automationName };
  });
  // Tell the author, as for any failed run (C9 automation.run-failed).
  if (stopped)
    await notify(db, runnerIn(job.orgId), {
      name: 'automation.run-failed',
      subject: { kind: 'automation-run', id: stopped.run.id },
      payload: {
        automationId: stopped.run.automationId,
        automationName: stopped.automationName,
        runId: stopped.run.id,
      },
    });
  return stopped !== null;
}
