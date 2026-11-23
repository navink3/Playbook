/**
 * What the worker does with each job (core/runs job queues): advance a run, wake a run whose timer
 * came due, start the run of a schedule that fired, start the runs an event triggers.
 */
import {
  startScheduledRun,
  startTriggeredRuns,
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
    run: async (job) => {
      await runner.advance(db, job);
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
