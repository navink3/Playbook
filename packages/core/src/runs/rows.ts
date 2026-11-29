/**
 * Run records as stored (automation_runs, automation_run_steps, automation_approvals) and as
 * services return them (RunRecord, Run and Approval).
 */
import { and, asc, eq, sql } from 'drizzle-orm';
import {
  riskOfStep,
  type Actor,
  type AutomationSpec,
  type Recipients,
  type RunRecord,
  type RunStatus,
  type Step,
  type StepRunRecord,
  type StepRunStatus,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';

export type RunRow = typeof schema.automationRuns.$inferSelect;
export type StepRow = typeof schema.automationRunSteps.$inferSelect;
export type ApprovalRow = typeof schema.automationApprovals.$inferSelect;

/** A run as services return it: the automation spec run record, its automation's name and when it was queued. */
export interface RunView extends RunRecord {
  automationName: string;
  queuedAt: string;
}

/** A run with the spec it executes, for the runner. */
export interface RunForExecution extends RunView {
  spec: AutomationSpec;
}

/** An approval step waiting for (or given) a decision (Approval). */
export interface ApprovalView {
  id: string;
  runId: string;
  automationId: string;
  automationName: string;
  stepId: string;
  /** The step's message to the approvers. */
  message: string;
  /** What the approvers are shown, worked out when the run reached the step. */
  shown: Record<string, unknown>;
  /** The steps this approval allows, with their risk. */
  covers: { stepId: string; label: string; risk: string }[];
  approvers: Recipients;
  status: 'pending' | 'approved' | 'rejected' | 'expired';
  requestedAt: string;
  expiresAt?: string;
  decidedBy?: Actor;
  decidedAt?: string;
  comment?: string;
}

/** Runs that have ended. */
export const FINISHED_RUN_STATUSES: readonly RunStatus[] = ['succeeded', 'failed', 'cancelled'];

/** A step record that is settled: the step will not run again (at this item). */
export const SETTLED_STEP_STATUSES: readonly StepRunStatus[] = [
  'succeeded',
  'simulated',
  'skipped',
  'failed',
];

export function iso(value: string | Date | null | undefined): string | undefined {
  if (value === null || value === undefined) return undefined;
  return new Date(value).toISOString();
}

/** Every step in a spec, for-each steps followed by the steps inside them. */
export function allSteps(steps: readonly Step[]): Step[] {
  return steps.flatMap((s) => (s.kind === 'for-each' ? [s, ...allSteps(s.config.steps)] : [s]));
}

/** One step of a spec by id, at any level. */
export function findStep(spec: AutomationSpec, stepId: string): Step | undefined {
  return allSteps(spec.steps).find((s) => s.id === stepId);
}

export function actorOfRun(row: RunRow): Actor {
  return {
    kind: row.startedByKind,
    id: row.startedById,
    orgId: row.orgId,
    ...(row.onBehalfOf ? { onBehalfOf: row.onBehalfOf } : {}),
  };
}

/** A stored step row as its automation spec record (the row's columns win over the record's copy). */
export function stepRecordOf(row: StepRow): StepRunRecord {
  const startedAt = iso(row.startedAt);
  const endedAt = iso(row.endedAt);
  return {
    ...row.record,
    stepId: row.stepId,
    ...(row.itemIndex !== null ? { itemIndex: row.itemIndex } : {}),
    attempt: row.attempt,
    status: row.status,
    ...(startedAt ? { startedAt } : {}),
    ...(endedAt ? { endedAt } : {}),
    ...(row.aiCallId ? { aiCallId: row.aiCallId } : {}),
  };
}

/** The step rows of a run, in the order they happened. */
export async function readStepRows(tx: Transaction, runId: string): Promise<StepRow[]> {
  const s = schema.automationRunSteps;
  return tx
    .select()
    .from(s)
    .where(eq(s.runId, runId))
    .orderBy(asc(sql`coalesce(${s.startedAt}, ${s.endedAt})`), asc(s.attempt), asc(s.stepId));
}

/** The view of a run, with its step records. */
export function runViewOf(row: RunRow, automationName: string, steps: StepRow[]): RunView {
  const records = steps.map(stepRecordOf);
  const approved = records.filter((r) => r.approval?.decision === 'approved').at(-1);
  const startedAt = iso(row.startedAt);
  const endedAt = iso(row.endedAt);
  const error = row.error as RunRecord['error'] | null;
  return {
    id: row.id,
    automationId: row.automationId,
    automationName,
    orgId: row.orgId,
    mode: row.mode,
    specCommitId: row.specCommitId,
    specHash: row.specHash,
    basedOn: (row.basedOn ?? []) as RunRecord['basedOn'],
    trigger: row.trigger,
    startedBy: actorOfRun(row),
    ...(approved?.approval ? { approvedBy: approved.approval.decidedBy } : {}),
    status: row.status,
    queuedAt: iso(row.queuedAt)!,
    ...(startedAt ? { startedAt } : {}),
    ...(endedAt ? { endedAt } : {}),
    steps: records,
    costUsd: Number(row.costUsd),
    ...(error ? { error } : {}),
  };
}

/**
 * Holds a run's row for the rest of the transaction, so two changes to one run (two decisions on
 * its approval, a decision and a cancellation, an expiry) happen one after the other and each
 * sees what the other did. Always taken before any of the run's approval rows.
 */
export async function lockRun(tx: Transaction, runId: string): Promise<void> {
  const r = schema.automationRuns;
  await tx.select({ id: r.id }).from(r).where(eq(r.id, runId)).for('update');
}

/** A run and its automation's name, as the transaction's actor sees them. */
export async function readRun(
  tx: Transaction,
  runId: string,
): Promise<{ run: RunRow; automationName: string } | null> {
  const r = schema.automationRuns;
  const a = schema.automations;
  const [found] = await tx
    .select({ run: r, automationName: a.name })
    .from(r)
    .innerJoin(a, eq(a.id, r.automationId))
    .where(eq(r.id, runId))
    .limit(1);
  return found ?? null;
}

/** The approvals of a run's step, newest first (one per item inside a for-each). */
export async function readApprovalRows(
  tx: Transaction,
  runId: string,
  stepId?: string,
): Promise<ApprovalRow[]> {
  const p = schema.automationApprovals;
  return tx
    .select()
    .from(p)
    .where(stepId ? and(eq(p.runId, runId), eq(p.stepId, stepId)) : eq(p.runId, runId))
    .orderBy(sql`${p.requestedAt} desc`);
}

export function approvalViewOf(
  row: ApprovalRow,
  run: Pick<RunRow, 'automationId' | 'spec'>,
  automationName: string,
): ApprovalView {
  const step = findStep(run.spec, row.stepId);
  const config = step?.kind === 'approval' ? step.config : undefined;
  const covers = (config?.covers ?? []).map((id) => {
    const covered = findStep(run.spec, id);
    return {
      stepId: id,
      label: covered?.label ?? id,
      // An app action whose risk cannot be looked up here counts as consequential.
      risk: covered ? riskOfStep(covered, () => 'consequential') : 'consequential',
    };
  });
  const expiresAt = iso(row.expiresAt);
  const decidedAt = iso(row.decidedAt);
  return {
    id: row.id,
    runId: row.runId,
    automationId: run.automationId,
    automationName,
    stepId: row.stepId,
    message: config?.message ?? '',
    shown: (row.shown ?? {}) as Record<string, unknown>,
    covers,
    approvers: (row.approvers ?? {}) as Recipients,
    status: row.status,
    requestedAt: iso(row.requestedAt)!,
    ...(expiresAt ? { expiresAt } : {}),
    ...(row.decidedBy
      ? { decidedBy: { kind: 'user' as const, id: row.decidedBy, orgId: row.orgId } }
      : {}),
    ...(decidedAt ? { decidedAt } : {}),
    ...(row.comment ? { comment: row.comment } : {}),
  };
}
