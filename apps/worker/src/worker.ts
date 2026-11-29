/**
 * The background worker: registers the AI gateway, as the web app does at start
 * (apps/web/src/instrumentation-node.ts), works the automation job queues with a runner, and does
 * the hourly housekeeping (maintenance.ts: the audit log copy and the limit sweep). It reaches the
 * database only through core services and the job queue core gives it.
 */
import { createAiGateway } from '@playbook/ai';
import {
  createRunner,
  startAutomationWorker,
  type AnyStepExecutor,
  type CreateStepServices,
  type Runner,
} from '@playbook/automation';
import { appDatabase, setAiGateway, type JobWorkOptions } from '@playbook/core';
import { startMaintenance, type MaintenanceOptions } from './maintenance.js';
import { stepExecutors, stepServices } from './steps.js';

type Database = ReturnType<typeof appDatabase>;

export interface WorkerOptions {
  /** The database. Defaults to the application's (DATABASE_URL, hub_app). */
  db?: Database;
  /** The step executors. Defaults to the built-in steps. */
  executors?: readonly AnyStepExecutor[];
  /** The step services. Defaults to the built-in ones. */
  createServices?: CreateStepServices;
  /** Leave the AI gateway as it is (tests register their own). */
  keepAiGateway?: boolean;
  work?: JobWorkOptions;
  /** The hourly audit log copy and limit sweep; false leaves them out (tests of the queues). */
  maintenance?: MaintenanceOptions | false;
}

export interface RunningWorker {
  runner: Runner;
  /** Stops taking jobs and waits for those under way, up to the timeout. */
  stop(options?: { timeout?: number }): Promise<void>;
}

/** Starts the worker. */
export async function startWorker(options: WorkerOptions = {}): Promise<RunningWorker> {
  if (!options.keepAiGateway) setAiGateway(createAiGateway());
  const db = options.db ?? appDatabase();
  const runner = createRunner({
    executors: options.executors ?? stepExecutors(),
    createServices: options.createServices ?? stepServices(),
  });
  const working = await startAutomationWorker(db, runner, options.work);
  const maintenance =
    options.maintenance === false ? undefined : startMaintenance(db, options.maintenance);
  return {
    runner,
    async stop(stopOptions) {
      await maintenance?.stop();
      await working.stop(stopOptions);
    },
  };
}
