/**
 * The services the runner (packages/automation/src/runner) records a run through, as the run's
 * actor: open the run, start a step, record its result, ask for an approval, see whether it was
 * decided, finish. Each is a defineService call under the run's action (automation.run-manual for
 * live runs, automation.test-run for test runs), so the actor's right to run the automation is
 * checked again before every step, and each record is audited.
 *
 * openRun and startStep also check that the run may go on (checks.ts); when it may not, they end
 * the run and say why.
 */
import { and, eq, isNull, sql } from 'drizzle-orm';
import {
  HubError,
  type Actor,
  type Recipients,
  type RunMode,
  type SourceRef,
  type StepRunRecord,
  type StepRunStatus,
} from '@hub/contracts';
import { schema, type Database, type Transaction } from '@hub/db';
import type { AccessResource } from '../access/index.js';
import {
  defineService,
  type EmittedEvent,
  type Service,
  type ServiceContext,
} from '../service/index.js';
import { continuationProblem, runAction, type RunStop } from './checks.js';
import { wakeRunAt } from './queue.js';
import {
  FINISHED_RUN_STATUSES,
  lockRun,
  readRun,
  readStepRows,
  runViewOf,
  type RunForExecution,
  type RunRow,
  type RunView,
  type StepRow,
} from './rows.js';

/** The longest an approval waits (C5 decision 3: up to 30 days). */
export const MAX_APPROVAL_HOURS = 30 * 24;

export interface RunResource extends AccessResource {
  kind: 'automation-run';
  run: RunRow;
  automationName: string;
}

export async function loadRunResource(
  tx: Transaction,
  runId: string,
  options: { forUpdate?: boolean } = {},
): Promise<RunResource | null> {
  // Locked first when the service goes on to change the run on what it reads here.
  if (options.forUpdate) await lockRun(tx, runId);
  const found = await readRun(tx, runId);
  if (!found) return null;
  return {
    kind: 'automation-run',
    id: found.run.id,
    orgId: found.run.orgId,
    createdBy: found.run.startedById,
    ...(found.run.onBehalfOf ? { createdOnBehalfOf: found.run.onBehalfOf } : {}),
    run: found.run,
    automationName: found.automationName,
  };
}

type Emit = ServiceContext<unknown, RunResource>['emit'];

/** The payload of every run event: ids and labels the organisation's people may see. */
function runPayload(run: RunRow, automationName: string): EmittedEvent['payload'] {
  return { automationId: run.automationId, automationName, runId: run.id };
}

/** Ends a run with a status and error, and tells the author when it failed (C9 automation.run-failed). */
export async function endRun(
  tx: Transaction,
  run: RunRow,
  automationName: string,
  stop: RunStop,
  emit: Emit | null,
): Promise<RunRow> {
  const [row] = await tx
    .update(schema.automationRuns)
    .set({ status: stop.status, error: stop.error, endedAt: new Date().toISOString() })
    .where(eq(schema.automationRuns.id, run.id))
    .returning();
  if (stop.status === 'failed' && emit)
    emit({
      name: 'automation.run-failed',
      subject: { kind: 'automation-run', id: run.id },
      payload: runPayload(run, automationName),
    });
  return row!;
}

/** The step row for one attempt of a step (at an item), if there is one. */
async function stepRow(
  tx: Transaction,
  runId: string,
  key: StepKey,
  attempt?: number,
): Promise<StepRow | undefined> {
  const s = schema.automationRunSteps;
  const rows = await tx
    .select()
    .from(s)
    .where(
      and(
        eq(s.runId, runId),
        eq(s.stepId, key.stepId),
        key.itemIndex === undefined ? isNull(s.itemIndex) : eq(s.itemIndex, key.itemIndex),
        ...(attempt === undefined ? [] : [eq(s.attempt, attempt)]),
      ),
    )
    .orderBy(sql`${s.attempt} desc`)
    .limit(1);
  return rows[0];
}

export interface StepKey {
  stepId: string;
  /** Inside a for-each: the item. */
  itemIndex?: number;
}

/** What the runner records about a step, beyond its key and attempt. */
export type StepRecordFields = Partial<
  Omit<StepRunRecord, 'stepId' | 'itemIndex' | 'attempt' | 'status'>
>;

/** Writes one attempt of a step: updates its row, or adds it. */
async function writeStep(
  tx: Transaction,
  run: RunRow,
  key: StepKey,
  attempt: number,
  status: StepRunStatus,
  fields: StepRecordFields,
): Promise<void> {
  const existing = await stepRow(tx, run.id, key, attempt);
  const record: StepRunRecord = {
    ...(existing?.record ?? {}),
    ...fields,
    stepId: key.stepId,
    ...(key.itemIndex !== undefined ? { itemIndex: key.itemIndex } : {}),
    attempt,
    status,
  };
  const columns = {
    status,
    record,
    ...(fields.aiCallId ? { aiCallId: fields.aiCallId } : {}),
    ...(fields.startedAt ? { startedAt: fields.startedAt } : {}),
    ...(fields.endedAt ? { endedAt: fields.endedAt } : {}),
  };
  if (existing) {
    await tx
      .update(schema.automationRunSteps)
      .set(columns)
      .where(eq(schema.automationRunSteps.id, existing.id));
  } else {
    await tx.insert(schema.automationRunSteps).values({
      runId: run.id,
      orgId: run.orgId,
      stepId: key.stepId,
      itemIndex: key.itemIndex ?? null,
      attempt,
      ...columns,
    });
  }
}

async function setRunStatus(tx: Transaction, run: RunRow, status: RunRow['status']): Promise<void> {
  await tx
    .update(schema.automationRuns)
    .set({
      status,
      ...(status === 'running' && !run.startedAt ? { startedAt: new Date().toISOString() } : {}),
    })
    .where(eq(schema.automationRuns.id, run.id));
}

const RUN_ID = { type: 'string', format: 'uuid' } as const;
const STEP_KEY = {
  stepId: { type: 'string', minLength: 1, maxLength: 200 },
  itemIndex: { type: 'integer', minimum: 0 },
} as const;

type ModeServices<I, O> = Record<RunMode, Service<I, O>>;

function forModes<I, O>(make: (mode: RunMode) => Service<I, O>): ModeServices<I, O> {
  return { live: make('live'), test: make('test') };
}

/** Any refusal for a finished run: the runner has nothing more to do. */
function finished(run: RunRow): boolean {
  return FINISHED_RUN_STATUSES.includes(run.status);
}

// ------------------------------------------------------------------ open

export type OpenedRun = { run: RunForExecution; stopped?: undefined } | { stopped: RunView };

const openRunServices = forModes((mode) =>
  defineService<{ runId: string }, RunResource, OpenedRun>({
    action: runAction(mode),
    resourceKind: 'automation-run',
    input: {
      type: 'object',
      required: ['runId'],
      additionalProperties: false,
      properties: { runId: RUN_ID },
    },
    load: (tx, input) => loadRunResource(tx, input.runId),
    act: async ({ tx, resource, emit }) => {
      let run = resource.run;
      const name = resource.automationName;
      if (!finished(run)) {
        const stop = await continuationProblem(tx, run);
        if (stop) run = await endRun(tx, run, name, stop, emit);
      }
      if (finished(run)) return { stopped: runViewOf(run, name, await readStepRows(tx, run.id)) };
      if (run.status === 'queued') {
        await setRunStatus(tx, run, 'running');
        run = (await readRun(tx, run.id))!.run;
      }
      return { run: { ...runViewOf(run, name, await readStepRows(tx, run.id)), spec: run.spec } };
    },
    auditDetails: (out) => ({ runId: 'run' in out ? out.run?.id : out.stopped.id }),
  }),
);

/**
 * Opens a run for the runner: checks it may go on (ending it if not), marks a queued run running,
 * and returns it with its spec and every step record so far.
 */
export function openRun(
  db: Database,
  actor: Actor,
  mode: RunMode,
  input: { runId: string },
): Promise<OpenedRun> {
  return openRunServices[mode](db, actor, input);
}

// ------------------------------------------------------------------ start a step

export interface StartStepInput extends StepKey {
  runId: string;
  attempt: number;
  /** The values the step reads: the inputs it refers to, and the item inside a for-each. */
  inputs?: Record<string, unknown>;
}

export type StartedStep = { ok: true; stopped?: undefined } | { ok: false; stopped: RunView };

const startStepServices = forModes((mode) =>
  defineService<StartStepInput, RunResource, StartedStep>({
    action: runAction(mode),
    resourceKind: 'automation-run',
    input: {
      type: 'object',
      required: ['runId', 'stepId', 'attempt'],
      additionalProperties: false,
      properties: {
        runId: RUN_ID,
        ...STEP_KEY,
        attempt: { type: 'integer', minimum: 1 },
        inputs: { type: 'object' },
      },
    },
    load: (tx, input) => loadRunResource(tx, input.runId),
    act: async ({ tx, input, resource, emit }) => {
      let run = resource.run;
      const name = resource.automationName;
      if (!finished(run)) {
        const stop = await continuationProblem(tx, run);
        if (stop)
          run = await endRun(
            tx,
            run,
            name,
            { ...stop, error: { ...stop.error, stepId: input.stepId } },
            emit,
          );
      }
      if (finished(run))
        return { ok: false, stopped: runViewOf(run, name, await readStepRows(tx, run.id)) };
      if (run.status !== 'running') await setRunStatus(tx, run, 'running');
      await writeStep(tx, run, input, input.attempt, 'running', {
        startedAt: new Date().toISOString(),
        ...(input.inputs ? { inputs: input.inputs } : {}),
      });
      return { ok: true };
    },
    auditDetails: (_out, { input }) => ({
      runId: input.runId,
      stepId: input.stepId,
      attempt: input.attempt,
    }),
  }),
);

/**
 * Before a step: checks the run may go on (C5: the version must still be approved and active, the
 * automation and organisation not paused, the run not cancelled, and the actor still allowed),
 * ending the run if not; otherwise records the step as running.
 */
export function startStep(
  db: Database,
  actor: Actor,
  mode: RunMode,
  input: StartStepInput,
): Promise<StartedStep> {
  return startStepServices[mode](db, actor, input);
}

// ------------------------------------------------------------------ record a step

export interface RecordStepInput extends StepKey {
  runId: string;
  attempt: number;
  status: 'succeeded' | 'simulated' | 'failed' | 'running';
  output?: unknown;
  inputs?: Record<string, unknown>;
  decision?: StepRunRecord['decision'];
  /** A step simulated in a test run: what it would have done (C5 1.1.0, change request 027 C). */
  simulated?: StepRunRecord['simulated'];
  sources?: SourceRef[];
  aiCallId?: string;
  error?: { code: string; message: string };
  /** Steps this one jumped over, at the same level: recorded as skipped, with why. */
  skipped?: { stepId: string; explanation: string }[];
  /** Try again: the next attempt and when it may start. */
  retry?: { attempt: number; at: string };
}

const recordStepServices = (db: Database) =>
  forModes((mode) =>
    defineService<RecordStepInput, RunResource, { costUsd: number }>({
      action: runAction(mode),
      resourceKind: 'automation-run',
      input: {
        type: 'object',
        required: ['runId', 'stepId', 'attempt', 'status'],
        additionalProperties: false,
        properties: {
          runId: RUN_ID,
          ...STEP_KEY,
          attempt: { type: 'integer', minimum: 1 },
          status: { enum: ['succeeded', 'simulated', 'failed', 'running'] },
          output: {},
          inputs: { type: 'object' },
          decision: { type: 'object' },
          simulated: {
            type: 'object',
            required: ['description'],
            additionalProperties: false,
            properties: { description: { type: 'string', minLength: 1, maxLength: 5000 } },
          },
          sources: { type: 'array' },
          aiCallId: { type: 'string' },
          error: { type: 'object' },
          skipped: { type: 'array' },
          retry: { type: 'object' },
        },
      },
      load: (tx, input) => loadRunResource(tx, input.runId),
      act: async ({ tx, input, resource }) => {
        const run = resource.run;
        // A step that finished after its run was cancelled is still recorded: it happened.
        const ended = finished(run);
        const now = new Date().toISOString();
        await writeStep(tx, run, input, input.attempt, input.status, {
          ...(input.status !== 'running' ? { endedAt: now } : {}),
          ...(input.output !== undefined ? { output: input.output } : {}),
          ...(input.inputs ? { inputs: input.inputs } : {}),
          ...(input.decision ? { decision: input.decision } : {}),
          ...(input.simulated ? { simulated: input.simulated } : {}),
          ...(input.sources ? { sources: input.sources } : {}),
          ...(input.aiCallId ? { aiCallId: input.aiCallId } : {}),
          ...(input.error ? { error: input.error } : {}),
        });
        for (const skipped of input.skipped ?? [])
          await writeStep(
            tx,
            run,
            {
              stepId: skipped.stepId,
              ...(input.itemIndex !== undefined ? { itemIndex: input.itemIndex } : {}),
            },
            1,
            'skipped',
            {
              startedAt: now,
              endedAt: now,
              decision: { matched: 'Skipped', explanation: skipped.explanation },
            },
          );
        if (input.retry && !ended) {
          await writeStep(tx, run, input, input.retry.attempt, 'pending', {
            startedAt: input.retry.at,
          });
          await wakeRunAt(
            db,
            tx,
            { orgId: run.orgId, runId: run.id, reason: 'retry' },
            new Date(input.retry.at),
          );
        }
        let costUsd = Number(run.costUsd);
        if (input.aiCallId) {
          const [call] = await tx
            .select({ cost: schema.aiCalls.costUsd })
            .from(schema.aiCalls)
            .where(eq(schema.aiCalls.id, input.aiCallId))
            .limit(1);
          if (call && Number(call.cost) > 0) {
            costUsd += Number(call.cost);
            await tx
              .update(schema.automationRuns)
              .set({ costUsd: costUsd.toFixed(6) })
              .where(eq(schema.automationRuns.id, run.id));
          }
        }
        return { costUsd };
      },
      auditDetails: (_out, { input }) => ({
        runId: input.runId,
        stepId: input.stepId,
        attempt: input.attempt,
        status: input.status,
        ...(input.error ? { code: input.error.code } : {}),
        ...(input.retry ? { retryAt: input.retry.at } : {}),
      }),
    }),
  );

const recorders = new WeakMap<Database, ModeServices<RecordStepInput, { costUsd: number }>>();

/**
 * Records a step's result (or, with status running, what a for-each will go through), the steps it
 * jumped over as skipped, and a retry when one is due; adds an AI call's cost to the run.
 */
export function recordStep(
  db: Database,
  actor: Actor,
  mode: RunMode,
  input: RecordStepInput,
): Promise<{ costUsd: number }> {
  let services = recorders.get(db);
  if (!services) {
    services = recordStepServices(db);
    recorders.set(db, services);
  }
  return services[mode](db, actor, input);
}

// ------------------------------------------------------------------ approvals

export interface RequestApprovalInput extends StepKey {
  runId: string;
  attempt: number;
  approvers: Recipients;
  /** What the approvers are shown, already worked out. */
  shown?: Record<string, unknown>;
  timeoutHours?: number;
}

const requestApprovalServices = (db: Database) =>
  forModes((mode) =>
    defineService<RequestApprovalInput, RunResource, { approvalId: string; expiresAt: string }>({
      action: runAction(mode),
      resourceKind: 'automation-run',
      input: {
        type: 'object',
        required: ['runId', 'stepId', 'attempt', 'approvers'],
        additionalProperties: false,
        properties: {
          runId: RUN_ID,
          ...STEP_KEY,
          attempt: { type: 'integer', minimum: 1 },
          approvers: {
            type: 'object',
            additionalProperties: false,
            properties: {
              roles: {
                type: 'array',
                items: { enum: ['owner', 'admin', 'approver', 'editor', 'viewer'] },
              },
              userIds: { type: 'array', items: { type: 'string' } },
            },
          },
          shown: { type: 'object' },
          timeoutHours: { type: 'number', exclusiveMinimum: 0 },
        },
      },
      load: (tx, input) => loadRunResource(tx, input.runId),
      act: async ({ tx, input, resource, emit }) => {
        const run = resource.run;
        if (finished(run))
          throw new HubError('CONFLICT_STALE', { message: 'This run has already ended.' });
        const hours = Math.min(input.timeoutHours ?? MAX_APPROVAL_HOURS, MAX_APPROVAL_HOURS);
        const expiresAt = new Date(Date.now() + hours * 3_600_000).toISOString();
        const [approval] = await tx
          .insert(schema.automationApprovals)
          .values({
            runId: run.id,
            orgId: run.orgId,
            stepId: input.stepId,
            approvers: input.approvers,
            shown: input.shown ?? {},
            expiresAt,
          })
          .returning({ id: schema.automationApprovals.id });
        await writeStep(tx, run, input, input.attempt, 'waiting-for-approval', {
          output: { approvalId: approval!.id },
          ...(input.shown ? { inputs: input.shown } : {}),
        });
        await setRunStatus(tx, run, 'waiting-for-approval');
        emit({
          name: 'automation.approval-needed',
          subject: { kind: 'automation-approval', id: approval!.id },
          payload: { ...runPayload(run, resource.automationName), approvalId: approval!.id },
        });
        await wakeRunAt(
          db,
          tx,
          { orgId: run.orgId, runId: run.id, reason: 'approval-expiry' },
          new Date(Date.parse(expiresAt) + 1_000),
        );
        return { approvalId: approval!.id, expiresAt };
      },
      auditDetails: (out, { input }) => ({
        runId: input.runId,
        stepId: input.stepId,
        approvalId: out.approvalId,
      }),
    }),
  );

const approvalRequesters = new WeakMap<
  Database,
  ModeServices<RequestApprovalInput, { approvalId: string; expiresAt: string }>
>();

/**
 * Pauses a run at an approval step: records the approval and the step as waiting, sets the run
 * waiting for approval, tells the approvers (C9 automation.approval-needed) and wakes the run when
 * the approval expires.
 */
export function requestApproval(
  db: Database,
  actor: Actor,
  mode: RunMode,
  input: RequestApprovalInput,
): Promise<{ approvalId: string; expiresAt: string }> {
  let services = approvalRequesters.get(db);
  if (!services) {
    services = requestApprovalServices(db);
    approvalRequesters.set(db, services);
  }
  return services[mode](db, actor, input);
}

export type ApprovalState =
  { status: 'pending'; expiresAt?: string } | { status: 'approved' | 'rejected' | 'expired' };

const checkApprovalServices = forModes((mode) =>
  defineService<StepKey & { runId: string }, RunResource, ApprovalState>({
    action: runAction(mode),
    resourceKind: 'automation-run',
    input: {
      type: 'object',
      required: ['runId', 'stepId'],
      additionalProperties: false,
      properties: { runId: RUN_ID, ...STEP_KEY },
    },
    // Locked: an approval expiring here and a person deciding it must not both go through.
    load: (tx, input) => loadRunResource(tx, input.runId, { forUpdate: true }),
    act: async ({ tx, input, resource }) => {
      const run = resource.run;
      const step = await stepRow(tx, run.id, input);
      const approvalId = (step?.record.output as { approvalId?: string } | undefined)?.approvalId;
      if (!step || !approvalId) throw new HubError('NOT_FOUND');
      const p = schema.automationApprovals;
      const [approval] = await tx.select().from(p).where(eq(p.id, approvalId)).limit(1);
      if (!approval) throw new HubError('NOT_FOUND');
      if (approval.status !== 'pending') return { status: approval.status };
      if (!approval.expiresAt || Date.parse(approval.expiresAt) > Date.now())
        return {
          status: 'pending',
          ...(approval.expiresAt ? { expiresAt: new Date(approval.expiresAt).toISOString() } : {}),
        };
      // C5 decision 3: an expired approval counts as rejected.
      await tx.update(p).set({ status: 'expired' }).where(eq(p.id, approval.id));
      await writeStep(tx, run, input, step.attempt, 'failed', {
        endedAt: new Date().toISOString(),
        output: { approvalId, decision: 'expired' },
        error: {
          code: 'AUTOMATION_NOT_APPROVED',
          message: 'Nobody decided this approval in time, so it counts as rejected.',
        },
      });
      if (!finished(run)) await setRunStatus(tx, run, 'running');
      return { status: 'expired' };
    },
    auditDetails: (out, { input }) => ({
      runId: input.runId,
      stepId: input.stepId,
      status: out.status,
    }),
  }),
);

/** Whether a waiting approval step was decided; an approval past its time is marked expired. */
export function checkApproval(
  db: Database,
  actor: Actor,
  mode: RunMode,
  input: StepKey & { runId: string },
): Promise<ApprovalState> {
  return checkApprovalServices[mode](db, actor, input);
}

// ------------------------------------------------------------------ finish

export interface FinishRunInput {
  runId: string;
  status: 'succeeded' | 'failed' | 'cancelled';
  error?: { code: string; message: string; stepId?: string };
}

const finishRunServices = forModes((mode) =>
  defineService<FinishRunInput, RunResource, RunView>({
    action: runAction(mode),
    resourceKind: 'automation-run',
    input: {
      type: 'object',
      required: ['runId', 'status'],
      additionalProperties: false,
      properties: {
        runId: RUN_ID,
        status: { enum: ['succeeded', 'failed', 'cancelled'] },
        error: { type: 'object' },
      },
    },
    load: (tx, input) => loadRunResource(tx, input.runId),
    act: async ({ tx, input, resource, emit }) => {
      let run = resource.run;
      const name = resource.automationName;
      if (finished(run)) return runViewOf(run, name, await readStepRows(tx, run.id));
      if (input.status === 'succeeded') {
        const [row] = await tx
          .update(schema.automationRuns)
          .set({ status: 'succeeded', endedAt: new Date().toISOString() })
          .where(eq(schema.automationRuns.id, run.id))
          .returning();
        run = row!;
        if (run.mode === 'live')
          emit({
            name: 'automation.run-succeeded',
            subject: { kind: 'automation-run', id: run.id },
            payload: { ...runPayload(run, name), chainDepth: run.trigger.chainDepth ?? 1 },
          });
      } else {
        run = await endRun(
          tx,
          run,
          name,
          {
            status: input.status,
            error: (input.error ?? {
              code: 'INTERNAL',
              message: 'The run stopped.',
            }) as RunStop['error'],
          },
          emit,
        );
      }
      return runViewOf(run, name, await readStepRows(tx, run.id));
    },
    auditDetails: (out) => ({ runId: out.id, status: out.status }),
  }),
);

/** Ends a run: succeeded (C9 automation.run-succeeded, for live runs), failed (automation.run-failed) or cancelled. */
export function finishRun(
  db: Database,
  actor: Actor,
  mode: RunMode,
  input: FinishRunInput,
): Promise<RunView> {
  return finishRunServices[mode](db, actor, input);
}
