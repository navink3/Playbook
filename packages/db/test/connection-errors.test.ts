/**
 * Review after Wave 9, finding 2: a process using createDatabase survives the server closing its
 * connections, as on a database restart. Before the fix the 'error' event had no listener and
 * ended the process (vitest reports it as an unhandled error, which fails the run).
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDatabase } from '../src/index.js';
import { createTestDatabase, type TestDatabase } from '../src/testing.js';

let tdb: TestDatabase;

beforeAll(async () => {
  tdb = await createTestDatabase();
});
afterAll(async () => {
  await tdb?.drop();
});

/** Closes one connection from the server's side, as hub_owner (who owns it). */
async function closeFromServer(pid: number): Promise<void> {
  const admin = new pg.Client({ connectionString: tdb.ownerUrl });
  await admin.connect();
  try {
    await admin.query('select pg_terminate_backend($1)', [pid]);
  } finally {
    await admin.end();
  }
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 500));

describe('review finding 2: a lost database connection does not end the process', () => {
  it('a connection waiting in the pool is closed by the server: logged, and the next query works', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { pool, close } = createDatabase(tdb.ownerUrl, { max: 1 });
    try {
      const client = await pool.connect();
      const pid = (await client.query<{ pid: number }>('select pg_backend_pid() as pid')).rows[0]!
        .pid;
      client.release();
      await closeFromServer(pid);
      await settle();
      expect(logged.mock.calls.some(([line]) => String(line).includes('connection was lost'))).toBe(
        true,
      );
      const again = await pool.query<{ ok: number }>('select 1 as ok');
      expect(again.rows[0]!.ok).toBe(1);
    } finally {
      logged.mockRestore();
      await close();
    }
  });

  it('a connection in the middle of a transaction is closed: the transaction fails, the process and pool carry on', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { db, pool, close } = createDatabase(tdb.ownerUrl, { max: 1 });
    try {
      await expect(
        db.transaction(async (tx) => {
          const found = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`);
          await closeFromServer(found.rows[0]!.pid);
          await settle();
          await tx.execute(sql`select 1`);
        }),
      ).rejects.toThrow();
      const again = await pool.query<{ ok: number }>('select 1 as ok');
      expect(again.rows[0]!.ok).toBe(1);
    } finally {
      logged.mockRestore();
      await close();
    }
  });
});
