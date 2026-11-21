/**
 * Spending limits. Month-to-date cost is the sum of the organisation's ai_calls this calendar
 * month (UTC). The limit is organization_limits.ai_monthly_limit_usd, set by operators, or
 * AI_DEFAULT_MONTHLY_LIMIT_USD when the organisation has none. At or over the limit, calls are
 * refused with AI_LIMIT_REACHED before any model is called.
 */
import { and, eq, gte, sql } from 'drizzle-orm';
import { HubError } from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import { FALLBACK_MONTHLY_LIMIT_USD } from '../models.js';

/** The first instant of the calendar month (UTC) that `now` falls in. */
export function monthStart(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

/**
 * The limit for organisations without their own, from AI_DEFAULT_MONTHLY_LIMIT_USD, or
 * FALLBACK_MONTHLY_LIMIT_USD when that is not set. A value that is not a number is an error.
 */
export function defaultMonthlyLimitUsd(
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  const raw = env.AI_DEFAULT_MONTHLY_LIMIT_USD?.trim();
  if (!raw) return FALLBACK_MONTHLY_LIMIT_USD;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0)
    throw new HubError('INTERNAL', {
      message: 'The default AI spending limit is not set correctly.',
    });
  return value;
}

/** The organisation's AI cost so far this month, in US dollars. */
export async function monthToDateSpendUsd(
  tx: Transaction,
  orgId: string,
  now: Date = new Date(),
): Promise<number> {
  const [row] = await tx
    .select({ total: sql<string>`coalesce(sum(${schema.aiCalls.costUsd}), 0)::text` })
    .from(schema.aiCalls)
    .where(
      and(
        eq(schema.aiCalls.orgId, orgId),
        gte(schema.aiCalls.createdAt, monthStart(now).toISOString()),
      ),
    );
  return Number(row?.total ?? 0);
}

/** The organisation's monthly AI limit in US dollars: its own, or the default. */
export async function monthlyLimitUsd(
  tx: Transaction,
  orgId: string,
  options: { defaultLimitUsd?: number } = {},
): Promise<number> {
  const [row] = await tx
    .select({ limit: schema.organizationLimits.aiMonthlyLimitUsd })
    .from(schema.organizationLimits)
    .where(eq(schema.organizationLimits.orgId, orgId))
    .limit(1);
  if (row?.limit !== null && row?.limit !== undefined) return Number(row.limit);
  return options.defaultLimitUsd ?? defaultMonthlyLimitUsd();
}

export interface Spending {
  spentUsd: number;
  limitUsd: number;
  remainingUsd: number;
}

export interface SpendingOptions {
  now?: Date;
  defaultLimitUsd?: number;
}

/** Month-to-date spending against the limit. */
export async function readSpending(
  tx: Transaction,
  orgId: string,
  options: SpendingOptions = {},
): Promise<Spending> {
  const spentUsd = await monthToDateSpendUsd(tx, orgId, options.now);
  const limitUsd = await monthlyLimitUsd(tx, orgId, options);
  return { spentUsd, limitUsd, remainingUsd: Math.max(0, limitUsd - spentUsd) };
}

/** Throws AI_LIMIT_REACHED when the organisation has spent its monthly limit. */
export async function checkSpendingLimit(
  tx: Transaction,
  orgId: string,
  options: SpendingOptions = {},
): Promise<Spending> {
  const spending = await readSpending(tx, orgId, options);
  if (spending.spentUsd >= spending.limitUsd)
    throw new HubError('AI_LIMIT_REACHED', {
      details: { spentUsd: spending.spentUsd, limitUsd: spending.limitUsd },
    });
  return spending;
}
