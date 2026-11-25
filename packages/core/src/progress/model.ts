/**
 * How an automation is doing (change request 042): what it did over a period, the numbers it
 * worked out, and the goal the company set for one of them. Worked out from the run records; only
 * the goal is stored.
 */
import type { ActorKind, AutomationState, RunStatus } from '@hub/contracts';

/** The periods progress can be read over, in days. */
export const PROGRESS_PERIODS = [7, 30, 90] as const;
export type ProgressPeriod = (typeof PROGRESS_PERIODS)[number];
export const DEFAULT_PROGRESS_PERIOD: ProgressPeriod = 30;

/** Beyond this many runs a chart shows one point a day. */
export const MAX_RESULT_POINTS = 200;

/** How many kinds of failure are listed, commonest first. */
export const MAX_FAILURE_KINDS = 5;

export const GOAL_DIRECTIONS = ['higher', 'lower'] as const;
/** Whether a higher or a lower number is better. */
export type GoalDirection = (typeof GOAL_DIRECTIONS)[number];

/** Live runs over the period, by outcome. Test runs are never counted. */
export interface RunCounts {
  total: number;
  succeeded: number;
  failed: number;
  cancelled: number;
  /** Queued, running or waiting for an approval. */
  inProgress: number;
}

/** What the automation's live runs did over the period. */
export interface ActionCounts {
  emailsSent: number;
  noticesSent: number;
  reportsSaved: number;
  /** Calls to connected apps' tools. */
  appActions: number;
  aiTasks: number;
  approvalsDecided: number;
}

/** One kind of failure: the step that failed and why, and how often. */
export interface FailureKind {
  /** Absent when the run failed before or between steps. */
  stepId?: string;
  stepLabel?: string;
  reason: string;
  count: number;
  lastAt: string;
}

export interface RunMoment {
  runId: string;
  status: RunStatus;
  at: string;
}

export interface AutomationActivity {
  runs: RunCounts;
  did: ActionCounts;
  /** The latest live run, whenever it was. */
  lastRun?: RunMoment;
  /** When its schedule next starts a run; only for an automation that is switched on. */
  nextRunAt?: string;
  failures: FailureKind[];
}

export interface ResultPoint {
  at: string;
  value: number;
  /** The run it came from; absent on a point that stands for a day. */
  runId?: string;
  /** On a point that stands for a day: how many runs it averages. */
  runs?: number;
}

/** A number one top-level step works out, one point per live run. */
export interface ResultSeries {
  stepId: string;
  label: string;
  /** For a quantity. */
  unit?: string;
  points: ResultPoint[];
  /** The most recent value, whenever it was worked out. */
  latest?: { at: string; value: number };
  /** True when there were more runs than MAX_RESULT_POINTS, so each point is a day's average. */
  rolledUp: boolean;
}

export type GoalStatus = 'achieved' | 'in-progress' | 'no-value-yet' | 'no-longer-worked-out';

export interface AutomationGoal {
  stepId: string;
  /** The step's label in the workflow as it stands; the step id when it is no longer there. */
  label: string;
  direction: GoalDirection;
  target: number;
  unit?: string;
  /** The latest value when the goal was set. */
  startingValue?: number;
  /** YYYY-MM-DD. */
  dueOn?: string;
  current?: { at: string; value: number };
  /** How far from the starting value to the target, 0 to 1. Absent with no current value. */
  progress?: number;
  status: GoalStatus;
  setBy: { kind: ActorKind; id: string };
  setAt: string;
}

/** One automation's progress (C9 AutomationProgress). */
export interface AutomationProgress {
  automationId: string;
  name: string;
  state: AutomationState;
  period: { days: ProgressPeriod; from: string; to: string };
  activity: AutomationActivity;
  results: ResultSeries[];
  goal?: AutomationGoal;
}

/** One automation in the organisation's progress list (C9 AutomationProgressSummary). */
export interface AutomationProgressSummary {
  automationId: string;
  name: string;
  state: AutomationState;
  runs: RunCounts;
  lastRun?: RunMoment;
  nextRunAt?: string;
  goal?: AutomationGoal;
}
