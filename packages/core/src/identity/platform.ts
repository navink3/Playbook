/**
 * Platform status and usage limits (C7 rule 11). Only operators write organization_platform and
 * organization_limits; a missing row (or one the reader cannot see) means the defaults.
 */
import { eq, sql } from 'drizzle-orm';
import { DEFAULT_LIMITS } from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import { setting } from './environment.js';
import type { OrganisationLimits, PlatformStatus } from './types.js';

/** Status of an organisation with no organization_platform row. */
export const DEFAULT_PLATFORM_STATUS: PlatformStatus = {
  isOperator: false,
  publisherStatus: 'none',
  publisherStatusReason: null,
};

/** Limits of an organisation with no organization_limits row (or an empty column). */
export function defaultLimits(): OrganisationLimits {
  const ai = Number(setting('AI_DEFAULT_MONTHLY_LIMIT_USD', '50'));
  return {
    aiMonthlyLimitUsd: Number.isFinite(ai) && ai >= 0 ? ai : 50,
    automationRunsPerDay: DEFAULT_LIMITS.maxRunsPerOrgPerDay,
  };
}

/** An organisation's platform status, with the defaults when no row is stored. */
export async function platformStatusOf(tx: Transaction, orgId: string): Promise<PlatformStatus> {
  const [row] = await tx
    .select({
      isOperator: schema.organizationPlatform.isOperator,
      publisherStatus: schema.organizationPlatform.publisherStatus,
      publisherStatusReason: schema.organizationPlatform.publisherStatusReason,
    })
    .from(schema.organizationPlatform)
    .where(eq(schema.organizationPlatform.orgId, orgId))
    .limit(1);
  return row ?? { ...DEFAULT_PLATFORM_STATUS };
}

/** An organisation's usage limits, with the platform defaults for anything not set. */
export async function limitsOf(tx: Transaction, orgId: string): Promise<OrganisationLimits> {
  const defaults = defaultLimits();
  const [row] = await tx
    .select({
      aiMonthlyLimitUsd: schema.organizationLimits.aiMonthlyLimitUsd,
      automationRunsPerDay: schema.organizationLimits.automationRunsPerDay,
    })
    .from(schema.organizationLimits)
    .where(eq(schema.organizationLimits.orgId, orgId))
    .limit(1);
  return {
    aiMonthlyLimitUsd:
      row?.aiMonthlyLimitUsd != null ? Number(row.aiMonthlyLimitUsd) : defaults.aiMonthlyLimitUsd,
    automationRunsPerDay: row?.automationRunsPerDay ?? defaults.automationRunsPerDay,
  };
}

/**
 * The directory fields of an organisation's settings (its industry and publisher text), wherever
 * the organisation is visible and to operators; nulls otherwise. The settings row itself is
 * readable only inside the organisation, since it also holds who paused its automations and when
 * (security review S-13).
 */
export async function organisationDirectoryOf(
  tx: Transaction,
  organizationId: string,
): Promise<{ industryCode: string | null; publisherBio: string | null }> {
  const result = await tx.execute<{ industry_code: string | null; publisher_bio: string | null }>(
    sql`SELECT industry_code, publisher_bio FROM public.rls_organization_directory(${organizationId})`,
  );
  const row = result.rows[0];
  return { industryCode: row?.industry_code ?? null, publisherBio: row?.publisher_bio ?? null };
}
