/**
 * AI and automation usage by organisation, and usage limits (getUsage, setLimits; the permission
 * matrix operator.view-usage, operator.set-limits: AI is metered per company, with limits set by
 * operators). ai_calls and automation_runs are readable only inside each organisation, so usage
 * comes from rls_usage_totals, which gives operators totals only: never a prompt, purpose, source
 * or who made a call. Limits are organization_limits, which only operators write.
 */
import { asc, eq, inArray, isNotNull, or, sql } from 'drizzle-orm';
import { schema, type Transaction } from '@playbook/db';
import { defaultLimits, limitsOf, type OrganisationLimits } from '../identity/index.js';
import { defineService } from '../service/index.js';
import { loadTargetOrganisation } from './publishers.js';
import {
  actorIsOperator,
  operatorConsole,
  recordPlatformAudit,
  type PlatformResource,
} from './access.js';

/** One organisation's use in a month, with the limits that apply to it. */
export interface OrganisationUsage {
  orgId: string;
  name: string;
  aiCalls: number;
  inputTokens: number;
  outputTokens: number;
  aiCostUsd: number;
  /** Automation runs started in the month, test runs included. */
  runs: number;
  /** The AI spending limit a month, in US dollars: its own, or the platform default. */
  limitUsd: number;
  /** Automation runs it may start a day: its own, or the platform default. */
  runsPerDay: number;
  /** Whether an operator set either limit for it (rather than the platform defaults). */
  customLimits: boolean;
}

/** Usage: the month (YYYY-MM, UTC) and every organisation that used something or has limits set. */
export interface Usage {
  period: string;
  organisations: OrganisationUsage[];
}

export interface GetUsageInput {
  /** YYYY-MM. Default: the current month (UTC). */
  period?: string;
}

/** Limits as stored (Limits). A limit left out uses the platform default. */
export interface Limits {
  aiMonthlyLimitUsd?: number;
  automationRunsPerDay?: number;
}

export interface SetLimitsInput extends Limits {
  orgId: string;
}

/** The current month as YYYY-MM, in UTC. */
export function currentPeriod(now: Date = new Date()): string {
  return now.toISOString().slice(0, 7);
}

interface TotalsRow {
  org_id: string;
  ai_calls: string | number;
  input_tokens: string | number;
  output_tokens: string | number;
  ai_cost_usd: string | number;
  runs: string | number;
  [key: string]: unknown;
}

/**
 * Usage per organisation for one month, by organisation name (getUsage): AI calls, tokens and cost,
 * automation runs, and the limits that apply. Operators only; anyone else gets NOT_FOUND.
 */
export const getUsage = defineService<GetUsageInput, PlatformResource, Usage>({
  action: 'operator.view-usage',
  resourceKind: 'usage',
  input: {
    type: 'object',
    additionalProperties: false,
    properties: { period: { type: 'string', pattern: '^\\d{4}-(0[1-9]|1[0-2])$' } },
  },
  load: (tx) => operatorConsole(tx, 'usage', 'usage'),
  act: async ({ tx, input }) => {
    const period = input.period ?? currentPeriod();
    const totals = await tx.execute<TotalsRow>(
      sql`select * from public.rls_usage_totals(${`${period}-01`}::date)`,
    );
    const byOrg = new Map(totals.rows.map((row) => [row.org_id, row]));
    const l = schema.organizationLimits;
    const limited = await tx
      .select({ orgId: l.orgId })
      .from(l)
      .where(or(isNotNull(l.aiMonthlyLimitUsd), isNotNull(l.automationRunsPerDay)));
    const ids = [...new Set([...byOrg.keys(), ...limited.map((r) => r.orgId)])];
    if (ids.length === 0) return { period, organisations: [] };
    const o = schema.organization;
    const names = await tx
      .select({ id: o.id, name: o.name })
      .from(o)
      .where(inArray(o.id, ids))
      .orderBy(asc(sql`lower(${o.name})`), asc(o.id));
    const custom = new Set(limited.map((r) => r.orgId));
    const organisations: OrganisationUsage[] = [];
    for (const { id, name } of names) {
      const row = byOrg.get(id);
      const limits = await limitsOf(tx, id);
      organisations.push({
        orgId: id,
        name,
        aiCalls: Number(row?.ai_calls ?? 0),
        inputTokens: Number(row?.input_tokens ?? 0),
        outputTokens: Number(row?.output_tokens ?? 0),
        aiCostUsd: Number(row?.ai_cost_usd ?? 0),
        runs: Number(row?.runs ?? 0),
        limitUsd: limits.aiMonthlyLimitUsd,
        runsPerDay: limits.automationRunsPerDay,
        customLimits: custom.has(id),
      });
    }
    return { period, organisations };
  },
  auditDetails: (output) => ({ period: output.period, count: output.organisations.length }),
});

/** An organisation's limits as stored, for the limits form. */
export async function storedLimits(tx: Transaction, orgId: string): Promise<Limits> {
  const l = schema.organizationLimits;
  const [row] = await tx
    .select({ ai: l.aiMonthlyLimitUsd, runs: l.automationRunsPerDay })
    .from(l)
    .where(eq(l.orgId, orgId))
    .limit(1);
  return {
    ...(row?.ai != null ? { aiMonthlyLimitUsd: Number(row.ai) } : {}),
    ...(row?.runs != null ? { automationRunsPerDay: row.runs } : {}),
  };
}

/** One organisation's limits for the limits form: as stored, and the defaults that fill gaps. */
export interface OrganisationLimitsView {
  orgId: string;
  name: string;
  /** What an operator stored; a limit left out uses the default. */
  limits: Limits;
  defaults: OrganisationLimits;
}

/**
 * One organisation's limits as stored, with the platform defaults (operator.view-usage).
 * Operators only; anyone else gets NOT_FOUND.
 */
export const getOrganisationLimits = defineService<
  { orgId: string },
  { kind: 'organisation'; id: string; orgId: string },
  OrganisationLimitsView
>({
  action: 'operator.view-usage',
  resourceKind: 'organisation',
  input: {
    type: 'object',
    required: ['orgId'],
    additionalProperties: false,
    properties: { orgId: { type: 'string', minLength: 1, maxLength: 100 } },
  },
  load: async (tx, input) =>
    (await actorIsOperator(tx)) ? loadTargetOrganisation(tx, input.orgId) : null,
  act: async ({ tx, input }) => {
    const o = schema.organization;
    const [row] = await tx.select({ name: o.name }).from(o).where(eq(o.id, input.orgId)).limit(1);
    return {
      orgId: input.orgId,
      name: row!.name,
      limits: await storedLimits(tx, input.orgId),
      defaults: defaultLimits(),
    };
  },
});

/**
 * Sets an organisation's usage limits (setLimits). The body replaces what is stored: a limit left
 * out goes back to the platform default. An AI limit of 0 turns AI off for the organisation; 0 runs
 * a day pauses its automations. Operators only; takes effect on the next call or run.
 */
export const setLimits = defineService<
  SetLimitsInput,
  { kind: 'organisation'; id: string; orgId: string },
  Limits
>({
  action: 'operator.set-limits',
  resourceKind: 'organisation',
  input: {
    type: 'object',
    required: ['orgId'],
    additionalProperties: false,
    properties: {
      orgId: { type: 'string', minLength: 1, maxLength: 100 },
      aiMonthlyLimitUsd: { type: 'number', minimum: 0, maximum: 1_000_000 },
      automationRunsPerDay: { type: 'integer', minimum: 0, maximum: 1_000_000 },
    },
  },
  load: (tx, input) => loadTargetOrganisation(tx, input.orgId),
  act: async ({ tx, actor, input }) => {
    const before = await storedLimits(tx, input.orgId);
    const values = {
      aiMonthlyLimitUsd:
        input.aiMonthlyLimitUsd === undefined ? null : String(input.aiMonthlyLimitUsd),
      automationRunsPerDay: input.automationRunsPerDay ?? null,
      updatedBy: actor.kind === 'user' ? actor.id : null,
      updatedAt: new Date().toISOString(),
    };
    const l = schema.organizationLimits;
    await tx
      .insert(l)
      .values({ orgId: input.orgId, ...values })
      .onConflictDoUpdate({ target: l.orgId, set: values });
    const after = await storedLimits(tx, input.orgId);
    await recordPlatformAudit(tx, actor, {
      action: 'operator.set-limits',
      resourceKind: 'organisation',
      resourceId: input.orgId,
      details: { before, after },
    });
    return after;
  },
  auditDetails: (output) => ({ ...output }),
});
