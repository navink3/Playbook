/**
 * Spending limits. Month-to-date cost is the sum of the organisation's ai_calls this calendar
 * month (UTC). The limit is organization_limits.ai_monthly_limit_usd, set by operators, or
 * AI_DEFAULT_MONTHLY_LIMIT_USD when the organisation has none. At or over the limit, calls are
 * refused with AI_LIMIT_REACHED before any model is called.
 *
 * Calls in progress count at their reserved, worst-case cost (reserveSpending), and the check and
 * the reservation happen under one lock per organisation, so calls started together see each
 * other: the limit can be passed by at most the one call that was let through last.
 */
import { and, eq, gte, sql } from 'drizzle-orm';
import { PlaybookError } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import {
  ANTHROPIC_TIERS,
  FALLBACK_MONTHLY_LIMIT_USD,
  MODEL_PRICES,
  UNKNOWN_MODEL_PRICE,
  type ModelTier,
} from '../models.js';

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
    throw new PlaybookError('INTERNAL', {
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
    throw new PlaybookError('AI_LIMIT_REACHED', {
      details: { spentUsd: spending.spentUsd, limitUsd: spending.limitUsd },
    });
  return spending;
}

/**
 * The most a call can cost: every attempt using the tier's whole output allowance, with the prompt
 * counted at one token per three characters and at the dearer long-prompt rate where there is one.
 */
export function worstCaseCostUsd(
  tier: ModelTier,
  promptCharacters: number,
  attempts: number,
): number {
  const settings = ANTHROPIC_TIERS[tier];
  const p = MODEL_PRICES[settings.model] ?? UNKNOWN_MODEL_PRICE;
  const input = Math.max(p.inputPerMillion, p.longPrompt?.inputPerMillion ?? 0);
  const output = Math.max(p.outputPerMillion, p.longPrompt?.outputPerMillion ?? 0);
  const promptTokens = Math.ceil(promptCharacters / 3);
  return (attempts * (promptTokens * input + settings.maxTokens * output)) / 1_000_000;
}

/**
 * Checks the limit and holds the organisation's spending lock until the transaction ends, so the
 * caller can record its reservation (an in-progress ai_calls row) before another call checks.
 */
export async function reserveSpending(
  tx: Transaction,
  orgId: string,
  options: SpendingOptions = {},
): Promise<Spending> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`hub.ai-spend:${orgId}`}))`);
  return checkSpendingLimit(tx, orgId, options);
}
