/**
 * How automations are doing, and their goals (change request 042, C9 1.13.0). Reading needs
 * automation.view; setting or clearing a goal needs automation.edit. Everything is worked out from
 * the live runs' records; only the goal is stored, in automation_goals, apart from the workflow, so
 * it never touches an automation's state, test run or approval. Outside the organisation every
 * operation is NOT_FOUND, as for automations.
 */
import { and, desc, eq, gte, inArray, isNull, sql } from 'drizzle-orm';
import {
  HubError,
  validationError,
  type AutomationSpec,
  type RunStatus,
  type StepRunStatus,
} from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import { nextScheduledTime } from '@hub/automation/validate';
import {
  currentSpecOf,
  loadAutomation,
  settleTested,
  type LifecycleResource,
} from '../automations/load.js';
import type { AutomationRow } from '../automations/load.js';
import { organisationResource, type OrganisationResource } from '../repositories/load.js';
import { iso } from '../runs/rows.js';
import { defineService } from '../service/index.js';
import {
  countActions,
  countRuns,
  goalView,
  groupFailures,
  numberOf,
  readingsOf,
  resultSeries,
  type ProgressRun,
  type ProgressStep,
} from './calculate.js';
import {
  DEFAULT_PROGRESS_PERIOD,
  GOAL_DIRECTIONS,
  PROGRESS_PERIODS,
  type AutomationGoal,
  type AutomationProgress,
  type AutomationProgressSummary,
  type GoalDirection,
  type ProgressPeriod,
  type RunMoment,
} from './model.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const UUID = { type: 'string', format: 'uuid' } as const;
const DAYS = { enum: [...PROGRESS_PERIODS] } as const;

function periodOf(days: ProgressPeriod | undefined, now: Date) {
  const length = days ?? DEFAULT_PROGRESS_PERIOD;
  return {
    days: length,
    from: new Date(now.getTime() - length * DAY_MS).toISOString(),
    to: now.toISOString(),
  };
}

type GoalRow = typeof schema.automationGoals.$inferSelect;

/**
 * A step's output when it is a number or a quantity ({ value, unit } and nothing else), worked
 * out in the database so a large output is never sent to the app; null otherwise. The same test
 * as numberOf, which checks it again.
 */
function numericOutput(record: typeof schema.automationRunSteps.record) {
  const output = sql`${record} -> 'output'`;
  return sql<unknown>`case
    when jsonb_typeof(${output}) = 'number' then ${output}
    when jsonb_typeof(${output}) = 'object'
      and jsonb_typeof(${output} -> 'value') = 'number'
      and jsonb_typeof(${output} -> 'unit') = 'string'
      and (select count(*) from jsonb_object_keys(${output})) = 2
      then ${output}
    else null end`;
}

/**
 * The live runs of an automation queued since `from`, oldest first. Each distinct workflow is
 * read once (by its hash), not once for every run.
 */
async function liveRunsSince(
  tx: Transaction,
  automationId: string,
  from: string,
): Promise<ProgressRun[]> {
  const r = schema.automationRuns;
  const rows = await tx
    .select({
      id: r.id,
      status: r.status,
      queuedAt: r.queuedAt,
      endedAt: r.endedAt,
      specHash: r.specHash,
      error: r.error,
    })
    .from(r)
    .where(and(eq(r.automationId, automationId), eq(r.mode, 'live'), gte(r.queuedAt, from)))
    .orderBy(r.queuedAt, r.id);
  const specs = await specsByHash(tx, automationId, [...new Set(rows.map((row) => row.specHash))]);
  return rows.map((row) => ({
    id: row.id,
    status: row.status,
    queuedAt: iso(row.queuedAt)!,
    ...(row.endedAt ? { endedAt: iso(row.endedAt)! } : {}),
    spec: specs.get(row.specHash)!,
    error: (row.error as ProgressRun['error']) ?? null,
  }));
}

/** One copy of each of an automation's workflows that ran, by hash. */
async function specsByHash(
  tx: Transaction,
  automationId: string,
  hashes: readonly string[],
): Promise<Map<string, AutomationSpec>> {
  const out = new Map<string, AutomationSpec>();
  if (hashes.length === 0) return out;
  const r = schema.automationRuns;
  const one = await tx
    .selectDistinctOn([r.specHash], { id: r.id })
    .from(r)
    .where(and(eq(r.automationId, automationId), inArray(r.specHash, [...hashes])))
    .orderBy(r.specHash, r.id);
  const rows = await tx
    .select({ specHash: r.specHash, spec: r.spec })
    .from(r)
    .where(
      inArray(
        r.id,
        one.map((x) => x.id),
      ),
    );
  for (const row of rows) out.set(row.specHash, row.spec);
  return out;
}

/** What progress needs of each step record of these runs, and nothing more. */
async function stepsOf(tx: Transaction, runIds: readonly string[]): Promise<ProgressStep[]> {
  if (runIds.length === 0) return [];
  const s = schema.automationRunSteps;
  const rows = await tx
    .select({
      runId: s.runId,
      stepId: s.stepId,
      itemIndex: s.itemIndex,
      attempt: s.attempt,
      status: s.status,
      approval: sql<boolean>`(${s.record} -> 'approval') is not null`,
      errorMessage: sql<string | null>`${s.record} -> 'error' ->> 'message'`,
      output: sql<unknown>`case when ${s.itemIndex} is null then ${numericOutput(s.record)} end`,
      recordEndedAt: sql<string | null>`${s.record} ->> 'endedAt'`,
      endedAt: s.endedAt,
    })
    .from(s)
    .where(inArray(s.runId, [...runIds]));
  return rows.map((row) => ({
    runId: row.runId,
    stepId: row.stepId,
    itemIndex: row.itemIndex,
    attempt: row.attempt,
    status: row.status as StepRunStatus,
    record: {
      ...(row.approval ? { approval: true } : {}),
      ...(row.errorMessage !== null ? { error: { message: row.errorMessage } } : {}),
      ...(row.output !== null && row.output !== undefined ? { output: row.output } : {}),
      ...(row.recordEndedAt ? { endedAt: row.recordEndedAt } : {}),
    },
    ...(row.endedAt ? { endedAt: iso(row.endedAt)! } : {}),
  }));
}

/** The latest live run of each automation, whenever it was. */
async function lastRunsOf(
  tx: Transaction,
  automationIds: readonly string[],
): Promise<Map<string, RunMoment>> {
  const out = new Map<string, RunMoment>();
  if (automationIds.length === 0) return out;
  const r = schema.automationRuns;
  const rows = await tx
    .selectDistinctOn([r.automationId], {
      automationId: r.automationId,
      id: r.id,
      status: r.status,
      queuedAt: r.queuedAt,
      endedAt: r.endedAt,
    })
    .from(r)
    .where(and(inArray(r.automationId, [...automationIds]), eq(r.mode, 'live')))
    .orderBy(r.automationId, desc(r.queuedAt), desc(r.id));
  for (const row of rows)
    out.set(row.automationId, {
      runId: row.id,
      status: row.status,
      at: iso(row.endedAt ?? row.queuedAt)!,
    });
  return out;
}

/** The latest number one top-level step worked out in a live run, whenever it was. */
async function latestReading(
  tx: Transaction,
  automationId: string,
  stepId: string,
): Promise<{ at: string; value: number; unit?: string } | undefined> {
  const r = schema.automationRuns;
  const s = schema.automationRunSteps;
  const rows = await tx
    .select({
      output: numericOutput(s.record),
      recordEndedAt: sql<string | null>`${s.record} ->> 'endedAt'`,
      endedAt: s.endedAt,
      queuedAt: r.queuedAt,
    })
    .from(s)
    .innerJoin(r, eq(r.id, s.runId))
    .where(
      and(
        eq(r.automationId, automationId),
        eq(r.mode, 'live'),
        eq(s.stepId, stepId),
        isNull(s.itemIndex),
        eq(s.status, 'succeeded'),
      ),
    )
    .orderBy(desc(sql`coalesce(${s.endedAt}, ${r.queuedAt})`), desc(s.attempt))
    .limit(20);
  for (const row of rows) {
    const found = numberOf(row.output);
    if (!found) continue;
    return {
      at: new Date(row.recordEndedAt ?? row.endedAt ?? row.queuedAt).toISOString(),
      value: found.value,
      ...(found.unit ? { unit: found.unit } : {}),
    };
  }
  return undefined;
}

/** When the schedule of a switched-on automation next starts a run. */
function nextRunOf(row: AutomationRow, spec: AutomationSpec | null, now: Date): string | undefined {
  if (row.state !== 'active' || spec?.trigger.kind !== 'schedule') return undefined;
  return nextScheduledTime(spec.trigger.cron, spec.trigger.timezone, now)?.toISOString();
}

function storedGoal(
  row: GoalRow,
): Omit<AutomationGoal, 'label' | 'current' | 'progress' | 'status'> {
  return {
    stepId: row.stepId,
    direction: row.direction,
    target: row.target,
    ...(row.unit !== null ? { unit: row.unit } : {}),
    ...(row.startingValue !== null ? { startingValue: row.startingValue } : {}),
    ...(row.dueOn !== null ? { dueOn: row.dueOn } : {}),
    setBy: { kind: row.setByKind, id: row.setById },
    setAt: iso(row.updatedAt)!,
  };
}

async function goalRowOf(tx: Transaction, automationId: string): Promise<GoalRow | undefined> {
  const g = schema.automationGoals;
  const rows = await tx.select().from(g).where(eq(g.automationId, automationId)).limit(1);
  return rows[0];
}

async function goalFor(
  tx: Transaction,
  row: GoalRow | undefined,
  spec: AutomationSpec | null,
): Promise<AutomationGoal | undefined> {
  if (!row) return undefined;
  return goalView(
    storedGoal(row),
    spec ?? undefined,
    await latestReading(tx, row.automationId, row.stepId),
  );
}

// ------------------------------------------------------------ read

export interface GetAutomationProgressInput {
  automationId: string;
  days?: ProgressPeriod;
}

/** How one automation is doing over a period (C9 getAutomationProgress). */
export const getAutomationProgress = defineService<
  GetAutomationProgressInput,
  LifecycleResource,
  AutomationProgress
>({
  action: 'automation.view',
  resourceKind: 'automation',
  input: {
    type: 'object',
    required: ['automationId'],
    additionalProperties: false,
    properties: { automationId: UUID, days: DAYS },
  },
  load: (tx, input) => loadAutomation(tx, input.automationId),
  act: async ({ tx, input, resource }) => {
    const now = new Date();
    const period = periodOf(input.days, now);
    const current = await currentSpecOf(tx, resource.row);
    const row = await settleTested(tx, resource.row, current);
    const runs = await liveRunsSince(tx, row.id, period.from);
    const steps = await stepsOf(
      tx,
      runs.map((r) => r.id),
    );
    const lastRun = (await lastRunsOf(tx, [row.id])).get(row.id);
    const nextRunAt = nextRunOf(row, current.spec, now);
    const fallbackLabels = new Map<string, string>();
    for (const run of runs) for (const s of run.spec.steps) fallbackLabels.set(s.id, s.label);
    const goal = await goalFor(tx, await goalRowOf(tx, row.id), current.spec);
    return {
      automationId: row.id,
      name: row.name,
      state: row.state,
      period,
      activity: {
        runs: countRuns(runs),
        did: countActions(runs, steps),
        ...(lastRun ? { lastRun } : {}),
        ...(nextRunAt ? { nextRunAt } : {}),
        failures: groupFailures(runs, steps),
      },
      results: resultSeries(readingsOf(runs, steps), current.spec ?? undefined, fallbackLabels),
      ...(goal ? { goal } : {}),
    };
  },
  auditDetails: (out) => ({ automationId: out.automationId, days: out.period.days }),
});

export interface ListAutomationProgressInput {
  orgId?: string;
  days?: ProgressPeriod;
}

/**
 * How each of the organisation's automations is doing, newest first (C9 listAutomationProgress).
 * Retired automations are left out unless they ran in the period.
 */
export const listAutomationProgress = defineService<
  ListAutomationProgressInput,
  OrganisationResource,
  AutomationProgressSummary[]
>({
  action: 'automation.view',
  resourceKind: 'organisation',
  input: {
    type: 'object',
    additionalProperties: false,
    properties: { orgId: { type: 'string', minLength: 1 }, days: DAYS },
  },
  load: async (_tx, input, actor) => organisationResource(actor, input.orgId),
  act: async ({ tx, input, resource }) => {
    const now = new Date();
    const period = periodOf(input.days, now);
    const a = schema.automations;
    const automations = await tx
      .select()
      .from(a)
      .where(eq(a.orgId, resource.id))
      .orderBy(desc(a.createdAt), desc(a.id));
    const ids = automations.map((x) => x.id);
    const r = schema.automationRuns;
    const counted =
      ids.length === 0
        ? []
        : await tx
            .select({ automationId: r.automationId, status: r.status })
            .from(r)
            .where(
              and(inArray(r.automationId, ids), eq(r.mode, 'live'), gte(r.queuedAt, period.from)),
            );
    const statusesOf = new Map<string, { status: RunStatus }[]>();
    for (const c of counted) {
      const list = statusesOf.get(c.automationId) ?? [];
      list.push({ status: c.status });
      statusesOf.set(c.automationId, list);
    }
    const lastRuns = await lastRunsOf(tx, ids);
    const g = schema.automationGoals;
    const goals =
      ids.length === 0 ? [] : await tx.select().from(g).where(inArray(g.automationId, ids));
    const goalsOf = new Map(goals.map((x) => [x.automationId, x]));

    const out: AutomationProgressSummary[] = [];
    for (const found of automations) {
      const ran = statusesOf.get(found.id) ?? [];
      if (found.state === 'retired' && ran.length === 0) continue;
      const current = await currentSpecOf(tx, found);
      const row = await settleTested(tx, found, current);
      const runs = countRuns(ran);
      const lastRun = lastRuns.get(row.id);
      const nextRunAt = nextRunOf(row, current.spec, now);
      const goal = await goalFor(tx, goalsOf.get(row.id), current.spec);
      out.push({
        automationId: row.id,
        name: row.name,
        state: row.state,
        runs,
        ...(lastRun ? { lastRun } : {}),
        ...(nextRunAt ? { nextRunAt } : {}),
        ...(goal ? { goal } : {}),
      });
    }
    return out;
  },
  auditDetails: (out) => ({ count: out.length }),
});

// ------------------------------------------------------------ goals

export interface SetAutomationGoalInput {
  automationId: string;
  stepId: string;
  direction: GoalDirection;
  target: number;
  dueOn?: string;
}

/**
 * The earliest date a goal may be due: today wherever the person is. Today's date twelve hours
 * ago in UTC is no later than today's date anywhere on Earth, so nobody's today is refused
 * (review after the plumbing, progress and scan, finding 9).
 */
function earliestDueDate(now: Date): string {
  return new Date(now.getTime() - 12 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

function retired(): HubError {
  return new HubError('AUTOMATION_NOT_APPROVED', {
    message: 'This automation has been retired, so it has no goal.',
  });
}

/**
 * Sets the goal for one number the automation works out, replacing any goal it had (C9
 * setAutomationGoal). The step must be a top-level step of the workflow as it stands. The
 * starting value is the latest value the step worked out; the unit is that value's, or the
 * calculation's when it has not run yet.
 */
export const setAutomationGoal = defineService<
  SetAutomationGoalInput,
  LifecycleResource,
  AutomationGoal
>({
  action: 'automation.edit',
  resourceKind: 'automation',
  input: {
    type: 'object',
    required: ['automationId', 'stepId', 'direction', 'target'],
    additionalProperties: false,
    properties: {
      automationId: UUID,
      stepId: { type: 'string', minLength: 1, maxLength: 200 },
      direction: { enum: [...GOAL_DIRECTIONS] },
      target: { type: 'number' },
      dueOn: { type: 'string', format: 'date' },
    },
  },
  load: (tx, input) => loadAutomation(tx, input.automationId, { forUpdate: true }),
  act: async ({ tx, input, resource, actor }) => {
    const row = resource.row;
    if (row.state === 'retired') throw retired();
    if (!Number.isFinite(input.target))
      throw validationError([
        { field: '/target', code: 'invalid', message: 'The target must be a number.' },
      ]);
    if (input.dueOn !== undefined && input.dueOn < earliestDueDate(new Date()))
      throw validationError([
        { field: '/dueOn', code: 'out-of-range', message: 'Choose today or a later date.' },
      ]);
    const current = await currentSpecOf(tx, row);
    const step = current.spec?.steps.find((s) => s.id === input.stepId);
    if (!step)
      throw validationError([
        {
          field: '/stepId',
          code: 'invalid',
          message: 'Choose a step of the workflow as it stands (not one inside a "for each").',
        },
      ]);
    const latest = await latestReading(tx, row.id, step.id);
    const unit =
      latest?.unit ?? (step.kind === 'calculate' && !latest ? step.config.unit : undefined) ?? null;
    const values = {
      stepId: step.id,
      direction: input.direction,
      target: input.target,
      unit,
      startingValue: latest && (latest.unit ?? null) === unit ? latest.value : null,
      dueOn: input.dueOn ?? null,
      setByKind: actor.kind,
      setById: actor.id,
      updatedAt: new Date().toISOString(),
    };
    const g = schema.automationGoals;
    const [saved] = await tx
      .insert(g)
      .values({ orgId: row.orgId, automationId: row.id, ...values })
      .onConflictDoUpdate({ target: g.automationId, set: values })
      .returning();
    return goalView(storedGoal(saved!), current.spec ?? undefined, latest);
  },
  auditDetails: (out, { input }) => ({
    automationId: input.automationId,
    stepId: out.stepId,
    direction: out.direction,
  }),
});

/** Removes an automation's goal (C9 clearAutomationGoal). Nothing else changes. */
export const clearAutomationGoal = defineService<
  { automationId: string },
  LifecycleResource,
  { removed: boolean }
>({
  action: 'automation.edit',
  resourceKind: 'automation',
  input: {
    type: 'object',
    required: ['automationId'],
    additionalProperties: false,
    properties: { automationId: UUID },
  },
  load: (tx, input) => loadAutomation(tx, input.automationId, { forUpdate: true }),
  act: async ({ tx, resource }) => {
    const g = schema.automationGoals;
    const removed = await tx
      .delete(g)
      .where(eq(g.automationId, resource.row.id))
      .returning({ id: g.id });
    return { removed: removed.length > 0 };
  },
  auditDetails: (out, { input }) => ({ automationId: input.automationId, removed: out.removed }),
});
