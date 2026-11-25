/**
 * Working out progress from run records, with no database access: what the live runs did, why
 * they failed, the numbers each top-level step worked out, and how far a goal has come. The
 * services read the rows and call these.
 */
import type {
  AutomationSpec,
  RunStatus,
  Step,
  StepKind,
  StepRunRecord,
  StepRunStatus,
} from '@hub/contracts';
import { allSteps } from '../runs/rows.js';
import {
  MAX_FAILURE_KINDS,
  MAX_RESULT_POINTS,
  type ActionCounts,
  type AutomationGoal,
  type FailureKind,
  type GoalDirection,
  type GoalStatus,
  type ResultPoint,
  type ResultSeries,
  type RunCounts,
} from './model.js';

/** A live run as progress reads it. */
export interface ProgressRun {
  id: string;
  status: RunStatus;
  queuedAt: string;
  endedAt?: string;
  /** The copy of the workflow the run kept. */
  spec: AutomationSpec;
  error?: { code?: string; message?: string } | null;
}

/**
 * The parts of a step record progress uses. The services read only these from the database, never
 * the whole record, which holds everything the step read and produced (review after the plumbing,
 * progress and scan, finding 3).
 */
export interface ProgressStepRecord {
  /** Present when the step was an approval that was decided. */
  approval?: unknown;
  error?: { message?: string };
  /** The step's output, kept only when it is a number (numberOf) and the step is top-level. */
  output?: unknown;
  endedAt?: string;
}

/** One step record of a live run. */
export interface ProgressStep {
  runId: string;
  stepId: string;
  itemIndex: number | null;
  attempt: number;
  status: StepRunStatus;
  record: ProgressStepRecord | StepRunRecord;
  endedAt?: string;
}

const IN_PROGRESS: readonly RunStatus[] = ['queued', 'running', 'waiting-for-approval'];

/** Live runs by outcome. */
export function countRuns(runs: readonly { status: RunStatus }[]): RunCounts {
  const counts: RunCounts = { total: 0, succeeded: 0, failed: 0, cancelled: 0, inProgress: 0 };
  for (const run of runs) {
    counts.total += 1;
    if (run.status === 'succeeded') counts.succeeded += 1;
    else if (run.status === 'failed') counts.failed += 1;
    else if (run.status === 'cancelled') counts.cancelled += 1;
    else if (IN_PROGRESS.includes(run.status)) counts.inProgress += 1;
  }
  return counts;
}

/** Each step of a workflow by id, at any level. */
function stepsById(spec: AutomationSpec): Map<string, Step> {
  return new Map(allSteps(spec.steps).map((s) => [s.id, s]));
}

const ACTION_OF: Partial<Record<StepKind, keyof ActionCounts>> = {
  email: 'emailsSent',
  notify: 'noticesSent',
  report: 'reportsSaved',
  'connector-tool': 'appActions',
  'ai-task': 'aiTasks',
};

/**
 * What the live runs did: each step that succeeded, by kind (an email sent once per item of a
 * for-each counts once per item), and each approval decided. Simulated steps never count; live
 * runs have none.
 */
export function countActions(
  runs: readonly ProgressRun[],
  steps: readonly ProgressStep[],
): ActionCounts {
  const counts: ActionCounts = {
    emailsSent: 0,
    noticesSent: 0,
    reportsSaved: 0,
    appActions: 0,
    aiTasks: 0,
    approvalsDecided: 0,
  };
  const specs = new Map(runs.map((r) => [r.id, stepsById(r.spec)]));
  for (const step of steps) {
    if (step.record.approval) counts.approvalsDecided += 1;
    if (step.status !== 'succeeded') continue;
    const kind = specs.get(step.runId)?.get(step.stepId)?.kind;
    const action = kind ? ACTION_OF[kind] : undefined;
    if (action) counts[action] += 1;
  }
  return counts;
}

/**
 * The commonest failures, by the step that failed and the reason it gave, most frequent first.
 * A run that failed with no failed step (stopped by a limit, refused at the start) is listed
 * under its own reason.
 */
export function groupFailures(
  runs: readonly ProgressRun[],
  steps: readonly ProgressStep[],
  limit = MAX_FAILURE_KINDS,
): FailureKind[] {
  const failedStepOf = new Map<string, ProgressStep>();
  for (const step of steps) {
    if (step.status !== 'failed') continue;
    const seen = failedStepOf.get(step.runId);
    if (!seen || (step.endedAt ?? '') >= (seen.endedAt ?? '')) failedStepOf.set(step.runId, step);
  }
  const kinds = new Map<string, FailureKind>();
  for (const run of runs) {
    if (run.status !== 'failed') continue;
    const step = failedStepOf.get(run.id);
    const reason =
      step?.record.error?.message ?? run.error?.message ?? 'It stopped without saying why.';
    const at = run.endedAt ?? run.queuedAt;
    const key = `${step?.stepId ?? ''}\u0000${reason}`;
    const kind = kinds.get(key);
    if (kind) {
      kind.count += 1;
      if (at > kind.lastAt) kind.lastAt = at;
      continue;
    }
    const label = step ? stepsById(run.spec).get(step.stepId)?.label : undefined;
    kinds.set(key, {
      ...(step ? { stepId: step.stepId } : {}),
      ...(label ? { stepLabel: label } : {}),
      reason,
      count: 1,
      lastAt: at,
    });
  }
  return [...kinds.values()]
    .sort((a, b) => b.count - a.count || b.lastAt.localeCompare(a.lastAt))
    .slice(0, limit);
}

/** A step's output as a number: a plain number, or a quantity with its unit. */
export function numberOf(output: unknown): { value: number; unit?: string } | undefined {
  if (typeof output === 'number') return Number.isFinite(output) ? { value: output } : undefined;
  if (output && typeof output === 'object' && !Array.isArray(output)) {
    const { value, unit } = output as { value?: unknown; unit?: unknown };
    if (
      typeof value === 'number' &&
      Number.isFinite(value) &&
      typeof unit === 'string' &&
      Object.keys(output).length === 2
    )
      return { value, unit };
  }
  return undefined;
}

interface Reading {
  runId: string;
  at: string;
  value: number;
  unit?: string;
}

/**
 * The value each top-level step worked out in each run: its last successful attempt. Steps inside
 * a for-each are left out (one run gives many values).
 */
export function readingsOf(
  runs: readonly ProgressRun[],
  steps: readonly ProgressStep[],
): Map<string, Reading[]> {
  const runsById = new Map(runs.map((r) => [r.id, r]));
  const best = new Map<string, ProgressStep>();
  for (const step of steps) {
    if (step.itemIndex !== null || step.status !== 'succeeded') continue;
    const run = runsById.get(step.runId);
    if (!run || !run.spec.steps.some((s) => s.id === step.stepId)) continue;
    const key = `${step.runId}\u0000${step.stepId}`;
    const seen = best.get(key);
    if (!seen || step.attempt > seen.attempt) best.set(key, step);
  }
  const byStep = new Map<string, Reading[]>();
  for (const step of best.values()) {
    const found = numberOf(step.record.output);
    if (!found) continue;
    const run = runsById.get(step.runId)!;
    const at = step.record.endedAt ?? step.endedAt ?? run.endedAt ?? run.queuedAt;
    const list = byStep.get(step.stepId) ?? [];
    list.push({
      runId: step.runId,
      at: new Date(at).toISOString(),
      value: found.value,
      ...(found.unit ? { unit: found.unit } : {}),
    });
    byStep.set(step.stepId, list);
  }
  for (const list of byStep.values()) list.sort((a, b) => a.at.localeCompare(b.at));
  return byStep;
}

/** Day averages, for a series with more points than a chart can show. */
function byDay(readings: readonly Reading[]): ResultPoint[] {
  const days = new Map<string, { sum: number; runs: number }>();
  for (const r of readings) {
    const day = r.at.slice(0, 10);
    const d = days.get(day) ?? { sum: 0, runs: 0 };
    d.sum += r.value;
    d.runs += 1;
    days.set(day, d);
  }
  return [...days.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, d]) => ({ at: `${day}T00:00:00.000Z`, value: d.sum / d.runs, runs: d.runs }));
}

/**
 * One series per top-level step that worked out a number, in the order of the workflow as it
 * stands (steps no longer in it after). Points in another unit than the latest one are left out,
 * so a changed workflow never mixes pounds and hours on one chart.
 */
export function resultSeries(
  readings: ReadonlyMap<string, readonly Reading[]>,
  current: AutomationSpec | undefined,
  fallbackLabels: ReadonlyMap<string, string>,
  maxPoints = MAX_RESULT_POINTS,
): ResultSeries[] {
  const order = new Map((current?.steps ?? []).map((s, i) => [s.id, i]));
  const labels = new Map((current?.steps ?? []).map((s) => [s.id, s.label]));
  const series: ResultSeries[] = [];
  for (const [stepId, all] of readings) {
    const last = all[all.length - 1];
    if (!last) continue;
    const kept = all.filter((r) => r.unit === last.unit);
    const rolledUp = kept.length > maxPoints;
    series.push({
      stepId,
      label: labels.get(stepId) ?? fallbackLabels.get(stepId) ?? stepId,
      ...(last.unit ? { unit: last.unit } : {}),
      points: rolledUp
        ? byDay(kept)
        : kept.map((r) => ({ at: r.at, value: r.value, runId: r.runId })),
      latest: { at: last.at, value: last.value },
      rolledUp,
    });
  }
  return series.sort(
    (a, b) =>
      (order.get(a.stepId) ?? Number.MAX_SAFE_INTEGER) -
        (order.get(b.stepId) ?? Number.MAX_SAFE_INTEGER) || a.label.localeCompare(b.label),
  );
}

/** Whether the current value has reached the target. */
export function reached(direction: GoalDirection, current: number, target: number): boolean {
  return direction === 'higher' ? current >= target : current <= target;
}

/**
 * How far a goal has come, 0 to 1: the share of the way from the starting value to the target.
 * Without a starting value (or one already at the target) it is 1 once reached and 0 before.
 * Moving the wrong way counts as 0, never below.
 */
export function goalProgress(
  direction: GoalDirection,
  target: number,
  current: number,
  start?: number,
): number {
  if (reached(direction, current, target)) return 1;
  if (start === undefined || start === target) return 0;
  const share = (current - start) / (target - start);
  return Math.min(1, Math.max(0, share));
}

/** A stored goal with what it means now. */
export function goalView(
  goal: Omit<AutomationGoal, 'label' | 'current' | 'progress' | 'status'>,
  current: AutomationSpec | undefined,
  latest: { at: string; value: number; unit?: string } | undefined,
): AutomationGoal {
  const step = current?.steps.find((s) => s.id === goal.stepId);
  const usable = latest && (latest.unit ?? undefined) === (goal.unit ?? undefined);
  let status: GoalStatus;
  if (!step) status = 'no-longer-worked-out';
  else if (!usable) status = 'no-value-yet';
  else status = reached(goal.direction, latest.value, goal.target) ? 'achieved' : 'in-progress';
  return {
    ...goal,
    label: step?.label ?? goal.stepId,
    ...(usable ? { current: { at: latest.at, value: latest.value } } : {}),
    ...(usable
      ? {
          progress: goalProgress(goal.direction, goal.target, latest.value, goal.startingValue),
        }
      : {}),
    status,
  };
}
