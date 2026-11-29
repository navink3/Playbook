/**
 * The job queue behind the automation runner: pg-boss in the hub_jobs schema (migration
 * 0005-job-queue.sql).
 *
 * Jobs carry ids only (and, for trigger events, the API event, which holds ids and labels). They
 * are how one worker finds work in every organisation, since row-level security shows hub_app one
 * organisation at a time. Everything a job points at is read through core services as the run's
 * actor.
 *
 * A job that belongs with a write is sent inside the service's transaction, so a run and its job
 * are committed together or not at all.
 */
import { sql } from 'drizzle-orm';
import { PgBoss, fromDrizzle, type Job, type JobWithMetadata, type SendOptions } from 'pg-boss';
import type { PlaybookEvent } from '@playbook/contracts';
import type { Database, Transaction } from '@playbook/db';

/** The schema pg-boss lives in (migration 0005-job-queue.sql). */
export const JOB_SCHEMA = 'hub_jobs';

/** The queues, all created by the migration. */
export const JOB_QUEUES = {
  /** One job per run, keyed by the run id: advance the run as far as it can go. */
  run: 'automation-run',
  /** A delayed wake-up of a run: a step's retry after its backoff, or an approval's expiry. */
  timer: 'automation-timer',
  /** An automation's schedule came round (pg-boss schedules, keyed by the automation id). */
  schedule: 'automation-schedule',
  /** An API event that can start automations. */
  event: 'automation-event',
} as const;

/** Advance this run. */
export interface RunJob {
  orgId: string;
  runId: string;
}

/** Wake this run at the job's start time. */
export interface TimerJob extends RunJob {
  reason: 'retry' | 'approval-expiry';
}

/** An automation's schedule fired. The schedule as it was registered, to check against its spec. */
export interface ScheduleJob {
  orgId: string;
  automationId: string;
  cron: string;
  timezone: string;
}

/** An API event that may start automations in its organisation. */
export type EventJob = PlaybookEvent;

export interface JobQueueOptions {
  /**
   * A worker instance also runs pg-boss's schedules (cron) and its upkeep (removing finished
   * jobs). Anything else only sends jobs.
   */
  worker?: boolean;
}

interface Instance {
  boss: PgBoss;
  started: Promise<PgBoss>;
  worker: boolean;
}

const instances = new Map<string, Instance>();

/** The connection string of the database a Database handle uses (its pg pool). */
function connectionStringOf(db: Database): string {
  const pool = (db as unknown as { $client?: { options?: { connectionString?: string } } }).$client;
  const url = pool?.options?.connectionString;
  if (!url) throw new Error('The job queue needs a database created from a connection string.');
  return url;
}

function create(url: string, worker: boolean): Instance {
  const boss = new PgBoss({
    connectionString: url,
    schema: JOB_SCHEMA,
    // The schema is the migration's: pg-boss may never change it, and refuses one it does not
    // expect.
    migrate: false,
    createSchema: false,
    schedule: worker,
    supervise: worker,
    registerInstance: worker,
    instanceName: worker ? 'hub-worker' : 'hub-sender',
    max: worker ? 4 : 2,
    application_name: worker ? 'hub-worker' : 'hub-jobs',
  });
  // pg-boss reports problems it survives as events; an unhandled 'error' event would end the
  // process.
  boss.on('error', (error) => {
    console.error(`Job queue: ${error instanceof Error ? error.message : String(error)}`);
  });
  const instance: Instance = { boss, started: boss.start(), worker };
  instance.started.catch(() => instances.delete(url));
  return instance;
}

/**
 * The job queue for a database, started on first use. A worker asks for `{ worker: true }` before
 * anything else uses the queue; a plain instance only sends jobs.
 */
export async function jobQueue(db: Database, options: JobQueueOptions = {}): Promise<PgBoss> {
  const url = connectionStringOf(db);
  let instance = instances.get(url);
  if (instance && options.worker && !instance.worker) {
    instances.delete(url);
    await (await instance.started).stop({ graceful: true, timeout: 5_000 });
    instance = undefined;
  }
  if (!instance) {
    instance = create(url, options.worker ?? false);
    instances.set(url, instance);
  }
  return instance.started;
}

/** Stops the job queue of one database, or of every database; waits for active jobs up to the timeout. */
export async function stopJobQueue(
  db?: Database,
  options: { timeout?: number } = {},
): Promise<void> {
  const urls = db ? [connectionStringOf(db)] : [...instances.keys()];
  await Promise.all(
    urls.map(async (url) => {
      const instance = instances.get(url);
      if (!instance) return;
      instances.delete(url);
      try {
        const boss = await instance.started;
        await boss.stop({ graceful: true, timeout: options.timeout ?? 10_000, close: true });
      } catch {
        // It never started, or is already stopped: nothing to stop.
      }
    }),
  );
}

/** Sends a job, inside the transaction when one is given (committed with it, or not at all). */
export async function sendJob(
  db: Database,
  tx: Transaction | null,
  queue: (typeof JOB_QUEUES)[keyof typeof JOB_QUEUES],
  data: object,
  options: SendOptions = {},
): Promise<string | null> {
  const boss = await jobQueue(db);
  return boss.send(queue, data, {
    ...options,
    ...(tx ? { db: fromDrizzle(tx as never, sql as never) } : {}),
  });
}

/** Wakes a run: one job per run waits at most, so a wake-up for a run already queued is dropped. */
export function wakeRun(db: Database, tx: Transaction | null, job: RunJob): Promise<string | null> {
  return sendJob(
    db,
    tx,
    JOB_QUEUES.run,
    { orgId: job.orgId, runId: job.runId },
    {
      singletonKey: job.runId,
    },
  );
}

/** Wakes a run at a time: a timer job, which wakes the run when it comes due. */
export function wakeRunAt(
  db: Database,
  tx: Transaction | null,
  job: TimerJob,
  at: Date,
): Promise<string | null> {
  return sendJob(db, tx, JOB_QUEUES.timer, { ...job }, { startAfter: at });
}

/** Which try of a job this is, so a handler can act on the last one the queue allows. */
export interface JobTry {
  /** 1 for the first try. */
  number: number;
  /** No further try follows: if this one fails, the queue drops the job. */
  last: boolean;
}

/** Handlers for each queue. Errors are left to pg-boss, which retries the job with backoff. */
export interface JobHandlers {
  run(job: RunJob, attempt?: JobTry): Promise<void>;
  timer(job: TimerJob): Promise<void>;
  schedule(job: ScheduleJob, firedAt: Date): Promise<void>;
  event(job: EventJob): Promise<void>;
}

export interface WorkOptions {
  /** How many runs one worker advances at once. Default 4. */
  runConcurrency?: number;
  /** Seconds between polls for new jobs. Default 2. */
  pollingIntervalSeconds?: number;
}

/** Starts working every automation queue on the database's job queue (a worker instance). */
export async function workJobs(
  db: Database,
  handlers: JobHandlers,
  options: WorkOptions = {},
): Promise<{ stop(options?: { timeout?: number }): Promise<void> }> {
  const boss = await jobQueue(db, { worker: true });
  const polling = { pollingIntervalSeconds: options.pollingIntervalSeconds ?? 2 };
  const each =
    <T>(handle: (job: Job<T>) => Promise<void>) =>
    async (jobs: Job<T>[]) => {
      for (const job of jobs) await handle(job);
    };
  const ids = [
    await boss.work(
      JOB_QUEUES.run,
      {
        ...polling,
        localConcurrency: options.runConcurrency ?? 4,
        includeMetadata: true as const,
      },
      async (jobs: JobWithMetadata<RunJob>[]) => {
        for (const job of jobs)
          await handlers.run(job.data, {
            number: job.retryCount + 1,
            last: job.retryCount >= job.retryLimit,
          });
      },
    ),
    await boss.work<TimerJob>(
      JOB_QUEUES.timer,
      polling,
      each((job) => handlers.timer(job.data)),
    ),
    await boss.work(
      JOB_QUEUES.schedule,
      { pollingIntervalSeconds: polling.pollingIntervalSeconds, includeMetadata: true as const },
      async (jobs: JobWithMetadata<ScheduleJob>[]) => {
        for (const job of jobs) await handlers.schedule(job.data, new Date(job.createdOn));
      },
    ),
    await boss.work<EventJob>(
      JOB_QUEUES.event,
      polling,
      each((job) => handlers.event(job.data)),
    ),
  ];
  return {
    async stop(stopOptions = {}) {
      for (const queue of Object.values(JOB_QUEUES)) await boss.offWork(queue, { wait: true });
      void ids;
      await stopJobQueue(db, stopOptions);
    },
  };
}

/** Registers (or replaces) an automation's schedule. Fires into the schedule queue. */
export async function setSchedule(db: Database, job: ScheduleJob): Promise<void> {
  const boss = await jobQueue(db);
  await boss.schedule(
    JOB_QUEUES.schedule,
    job.cron,
    { ...job },
    {
      tz: job.timezone,
      key: job.automationId,
    },
  );
}

/** Removes an automation's schedule, if it has one. */
export async function removeSchedule(db: Database, automationId: string): Promise<void> {
  const boss = await jobQueue(db);
  await boss.unschedule(JOB_QUEUES.schedule, automationId);
}

/** The schedule registered for an automation, if any. */
export async function scheduleOf(
  db: Database,
  automationId: string,
): Promise<{ cron: string; timezone: string } | null> {
  const boss = await jobQueue(db);
  const found = await boss.getSchedule(JOB_QUEUES.schedule, automationId);
  return found ? { cron: found.cron, timezone: found.timezone } : null;
}
