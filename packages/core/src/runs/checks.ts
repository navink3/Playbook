/**
 * The checks a run passes when it starts and again before every step (C5 lifecycle rule 4), and
 * the limits per organisation.
 */
import { and, count, eq, gte, sql } from 'drizzle-orm';
import {
  DEFAULT_LIMITS,
  HubError,
  type Action,
  type Actor,
  type ErrorCode,
  type RunMode,
} from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import type { AccessResource } from '../access/index.js';
import type { RunRow } from './rows.js';
import { readAutomation, type AutomationRow } from './spec.js';

/** Why a run may not go on, and how it ends. */
export interface RunStop {
  status: 'failed' | 'cancelled';
  error: { code: ErrorCode; message: string; stepId?: string };
}

/** The C7 action a run of this mode is taken under: running live, or testing. */
export function runAction(mode: RunMode): Action {
  return mode === 'live' ? 'automation.run-manual' : 'automation.test-run';
}

/** The C7 action that cancels a run of this mode. */
export function cancelAction(mode: RunMode): Action {
  return mode === 'live' ? 'automation.pause' : 'automation.test-run';
}

/** The platform's own actor for the runner's bookkeeping in an organisation (never a decision). */
export function runnerIn(orgId: string): Actor {
  return { kind: 'system', id: 'automation-runner', orgId };
}

/** An automation as an access resource. */
export interface AutomationResource extends AccessResource {
  kind: 'automation';
  row: AutomationRow;
}

export function automationResource(row: AutomationRow): AutomationResource {
  return {
    kind: 'automation',
    id: row.id,
    orgId: row.orgId,
    createdBy: row.createdById,
    row,
  };
}

export async function loadAutomationResource(
  tx: Transaction,
  automationId: string,
): Promise<AutomationResource | null> {
  const row = await readAutomation(tx, automationId);
  return row ? automationResource(row) : null;
}

/** The organisation's pause switch for its automations (C8 organization_settings, change request 027). */
export interface OrganisationPause {
  paused: boolean;
  pausedAt?: string;
  pausedBy?: string;
}

/** The organisation's pause switch, as the transaction's actor sees it. */
export async function organisationPauseOf(
  tx: Transaction,
  orgId: string,
): Promise<OrganisationPause> {
  const o = schema.organizationSettings;
  const [row] = await tx
    .select({ at: o.automationsPausedAt, by: o.automationsPausedBy })
    .from(o)
    .where(eq(o.orgId, orgId))
    .limit(1);
  return row?.at
    ? {
        paused: true,
        pausedAt: new Date(row.at).toISOString(),
        ...(row.by ? { pausedBy: row.by } : {}),
      }
    : { paused: false };
}

/**
 * Whether the organisation's automations are paused: its own pause switch is on (change request
 * 027), or an operator set its runs a day to 0 (organization_limits, C9 setLimits). Live runs then
 * do not start, and runs under way stop before their next step, as for a paused automation.
 */
export async function organisationPaused(tx: Transaction, orgId: string): Promise<boolean> {
  if ((await organisationPauseOf(tx, orgId)).paused) return true;
  return (await runsPerDayLimit(tx, orgId)) === 0;
}

/** Runs an organisation may start a day: its limit, else DEFAULT_LIMITS.maxRunsPerOrgPerDay. */
export async function runsPerDayLimit(tx: Transaction, orgId: string): Promise<number> {
  const l = schema.organizationLimits;
  const [row] = await tx
    .select({ perDay: l.automationRunsPerDay })
    .from(l)
    .where(eq(l.orgId, orgId))
    .limit(1);
  return row?.perDay ?? DEFAULT_LIMITS.maxRunsPerOrgPerDay;
}

/** LIMIT_REACHED when the organisation has started as many runs today (UTC) as it may. */
export async function checkDailyLimit(tx: Transaction, orgId: string): Promise<void> {
  const limit = await runsPerDayLimit(tx, orgId);
  const r = schema.automationRuns;
  const [row] = await tx
    .select({ n: count() })
    .from(r)
    .where(
      and(
        eq(r.orgId, orgId),
        gte(r.queuedAt, sql`date_trunc('day', now() at time zone 'utc') at time zone 'utc'`),
        // A run stopped before it started (a chain stopped at its limit) does not count.
        sql`(${r.status} <> 'cancelled' or ${r.startedAt} is not null)`,
      ),
    );
  if ((row?.n ?? 0) >= limit)
    throw new HubError('LIMIT_REACHED', {
      message:
        limit === 0
          ? 'Automations are paused for your organisation.'
          : `Your organisation has started its ${limit} automation runs for today. Runs can start again tomorrow.`,
      details: { reason: 'runs-per-day', limit },
    });
}

/**
 * Why a run may not take its next step, or null when it may. A live run needs its automation
 * active, with the approved version the run is executing, and its organisation not paused. A test
 * run needs its automation not retired.
 */
export async function continuationProblem(tx: Transaction, run: RunRow): Promise<RunStop | null> {
  if (run.status === 'cancelled')
    return {
      status: 'cancelled',
      error: { code: 'AUTOMATION_PAUSED', message: 'This run was cancelled.' },
    };
  const automation = await readAutomation(tx, run.automationId);
  if (!automation)
    return {
      status: 'cancelled',
      error: { code: 'NOT_FOUND', message: 'The automation this run belongs to was removed.' },
    };
  if (run.mode === 'test') {
    return automation.state === 'retired'
      ? {
          status: 'cancelled',
          error: { code: 'AUTOMATION_NOT_APPROVED', message: 'This automation has been retired.' },
        }
      : null;
  }
  if (await organisationPaused(tx, run.orgId))
    return {
      status: 'cancelled',
      error: {
        code: 'AUTOMATION_PAUSED',
        message: 'Automations are paused for your organisation.',
      },
    };
  if (automation.state === 'paused')
    return {
      status: 'cancelled',
      error: {
        code: 'AUTOMATION_PAUSED',
        message: 'This automation was paused, so the run stopped.',
      },
    };
  if (
    automation.state !== 'active' ||
    automation.approvedSpecHash !== run.specHash ||
    automation.approvedCommitId !== run.specCommitId
  )
    return {
      status: 'failed',
      error: {
        code: 'AUTOMATION_NOT_APPROVED',
        message:
          'This version of the automation is no longer approved and active, so the run stopped.',
      },
    };
  return null;
}
