/**
 * Visibility (C7), answered by the same SQL helpers the row-level security policies use
 * (packages/db/migrations/rls/0001-helpers.sql), so TypeScript and the database never disagree.
 * There is deliberately no second implementation of the visibility rules here.
 */
import { sql, type SQL } from 'drizzle-orm';
import type { Transaction } from '@hub/db';

async function booleanOf(tx: Transaction, query: SQL): Promise<boolean> {
  const result = await tx.execute<{ visible: boolean | null }>(query);
  return result.rows[0]?.visible === true;
}

/** Whether the actor of this transaction can see the repository (public.rls_can_see_repository). */
export function canSeeRepository(tx: Transaction, repositoryId: string): Promise<boolean> {
  return booleanOf(tx, sql`select public.rls_can_see_repository(${repositoryId}) as visible`);
}

/** Whether the actor of this transaction can see the organisation (public.rls_can_see_organization). */
export function canSeeOrganization(tx: Transaction, orgId: string): Promise<boolean> {
  return booleanOf(tx, sql`select public.rls_can_see_organization(${orgId}) as visible`);
}
