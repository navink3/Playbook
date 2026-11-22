/**
 * Change request numbers: sequential per target repository, shown as #12 (C3). Every insert takes
 * a transaction-scoped advisory lock on the repository first, so two requests never race for a
 * number. The next number comes from the row-level security helper
 * rls_next_change_request_number (change request 011), which counts every request of the
 * repository both for the target organisation and for a contributor under contribution.deliver,
 * who cannot read the other requests.
 */
import { sql } from 'drizzle-orm';
import { schema, type Transaction } from '@hub/db';

type NewChangeRequest = typeof schema.changeRequests.$inferInsert;

/**
 * Inserts a change request with the next number of its target repository: in the actor's own
 * organisation, or in another organisation's inside withCrossOrg('contribution.deliver').
 */
export async function insertChangeRequest(
  tx: Transaction,
  values: Omit<NewChangeRequest, 'number'>,
): Promise<number> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('hub.change-request-number'), hashtext(${values.targetRepositoryId}))`,
  );
  const result = await tx.execute<{ next: number }>(
    sql`select public.rls_next_change_request_number(${values.targetRepositoryId}) as next`,
  );
  const number = Number(result.rows[0]!.next);
  await tx.insert(schema.changeRequests).values({ ...values, number });
  return number;
}
