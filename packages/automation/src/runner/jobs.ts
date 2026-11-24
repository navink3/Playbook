/**
 * What the worker does with each job (core/runs job queues): advance a run, wake a run whose timer
 * came due, start the run of a schedule that fired, start the runs an event triggers.
 */
import {
  startScheduledRun,
  startTriggeredRuns,
  stopRunAfterWorkerFailures,
  wakeRun,
  workJobs,
  type JobHandlers,
  type JobWorkOptions,
} from '@hub/core';
import type { Database } from '@hub/db';
import type { Runner } from './runner.js';
import { previousFiring } from './schedule-time.js';

/** The job handlers for a database and a runner. */
export function automationJobHandlers(db: Database, runner: Runner): JobHandlers {
  return {
    run: async (job, attempt) => {
      try {
        await runner.advance(db, job);
      } catch (error) {
        // Logged every time, so the cause is on record (review after Wave 9, finding 6).
        console.error(
          `Automation run ${job.runId}: try ${attempt?.number ?? 1} could not carry it on: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
        // Left to the queue, which tries again after a wait, until its last try: then the run
        // is ended as failed and its people told, instead of staying "Running" for ever.
        if (!attempt?.last) throw error;
        await stopRunAfterWorkerFailures(db, job, attempt.number);
      }
    },
    timer: async (job) => {
      await wakeRun(db, null, job);
    },
    schedule: async (job, firedAt) => {
      const due = previousFiring(job.cron, job.timezone, firedAt);
      if (due) await startScheduledRun(db, { ...job, scheduledFor: due.toISOString() });
    },
    event: async (event) => {
      await startTriggeredRuns(db, event);
    },
  };
}

/** Starts working every automation queue with a runner; stop() waits for jobs under way. */
export function startAutomationWorker(
  db: Database,
  runner: Runner,
  options: JobWorkOptions = {},
): Promise<{ stop(options?: { timeout?: number }): Promise<void> }> {
  return workJobs(db, automationJobHandlers(db, runner), options);
}
