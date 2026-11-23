/**
 * The background worker (WP-29): registers the AI gateway, as the web app does at start
 * (apps/web/src/instrumentation-node.ts), and works the automation job queues with a runner.
 * It reaches the database only through core services and the job queue core gives it.
 */
import { createAiGateway } from '@hub/ai';
import {
  createRunner,
  startAutomationWorker,
  type CreateStepServices,
  type Runner,
} from '@hub/automation';
import type { StepExecutor } from '@hub/contracts';
import { appDatabase, setAiGateway, type JobWorkOptions } from '@hub/core';
import { stepExecutors, stepServices } from './steps.js';

type Database = ReturnType<typeof appDatabase>;

export interface WorkerOptions {
  /** The database. Defaults to the application's (DATABASE_URL, hub_app). */
  db?: Database;
  /** The step executors. Defaults to the built-in steps. */
  executors?: readonly StepExecutor[];
  /** The step services. Defaults to the built-in ones. */
  createServices?: CreateStepServices;
  /** Leave the AI gateway as it is (tests register their own). */
  keepAiGateway?: boolean;
  work?: JobWorkOptions;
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
  const createServices = options.createServices ?? stepServices();
  const runner = createRunner({
    executors: options.executors ?? stepExecutors(),
    ...(createServices ? { createServices } : {}),
  });
  const working = await startAutomationWorker(db, runner, options.work);
  return { runner, stop: (stopOptions) => working.stop(stopOptions) };
}
