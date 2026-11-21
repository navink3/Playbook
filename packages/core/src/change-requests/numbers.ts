/**
 * Change request numbers: sequential per target repository, shown as #12 (C3). Every insert takes
 * a transaction-scoped advisory lock on the repository first, so two requests never race for a
 * number.
 *
 * The target organisation reads every request of its repository and takes the highest number plus
 * one. A contributing organisation cannot read the others (row-level security shows it only its
 * own contributions), so it finds the next free number by trying inserts inside savepoints, which
 * roll back: a unique-index refusal means the number is taken. Numbers are contiguous, so a
 * doubling search followed by a binary search finds it in about 2·log2(n) tries. Change request
 * 011 asks for a database helper that returns the number directly.
 */
import { sql } from 'drizzle-orm';
import { HubError } from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';

type NewChangeRequest = typeof schema.changeRequests.$inferInsert;

async function lockNumbers(tx: Transaction, repositoryId: string): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext('hub.change-request-number'), hashtext(${repositoryId}))`,
  );
}

function isUniqueViolation(error: unknown): boolean {
  for (let e: unknown = error, depth = 0; e && depth < 5; depth++) {
    if ((e as { code?: unknown }).code === '23505') return true;
    e = (e as { cause?: unknown }).cause;
  }
  return false;
}

class ProbeRollback extends Error {}

/** Whether the number is free: an insert with it succeeds (and is then rolled back). */
async function isFree(tx: Transaction, values: NewChangeRequest, number: number): Promise<boolean> {
  try {
    await tx.transaction(async (savepoint) => {
      await savepoint.insert(schema.changeRequests).values({ ...values, number });
      throw new ProbeRollback();
    });
  } catch (error) {
    if (error instanceof ProbeRollback) return true;
    if (isUniqueViolation(error)) return false;
    throw error;
  }
  return true;
}

/** Inserts a change request in the actor's own organisation with the next number. */
export async function insertInternal(
  tx: Transaction,
  values: Omit<NewChangeRequest, 'number'>,
): Promise<number> {
  await lockNumbers(tx, values.targetRepositoryId);
  const result = await tx.execute<{ next: number }>(
    sql`select coalesce(max(number), 0) + 1 as next from public.change_requests
         where target_repository_id = ${values.targetRepositoryId}`,
  );
  const number = Number(result.rows[0]!.next);
  await tx.insert(schema.changeRequests).values({ ...values, number });
  return number;
}

/** Inserts a contribution into another organisation's repository with the next free number. */
export async function insertContribution(
  tx: Transaction,
  values: Omit<NewChangeRequest, 'number'>,
): Promise<number> {
  await lockNumbers(tx, values.targetRepositoryId);
  const row = { ...values, number: 0 };
  // Doubling: `taken` is known to be in use (0 stands for "none"), `free` is free.
  let taken = 0;
  let free = 1;
  while (!(await isFree(tx, row, free))) {
    taken = free;
    free *= 2;
    if (free > 2 ** 30)
      throw new HubError('INTERNAL', { details: { reason: 'No free change request number.' } });
  }
  // Binary search for the lowest free number above the highest taken one.
  while (free - taken > 1) {
    const middle = Math.floor((taken + free) / 2);
    if (await isFree(tx, row, middle)) free = middle;
    else taken = middle;
  }
  await tx.insert(schema.changeRequests).values({ ...values, number: free });
  return free;
}
