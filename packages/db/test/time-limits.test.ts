/**
 * Review after Wave 9, findings 7 and 14, against real PostgreSQL.
 *
 * 7: every connection made by createDatabase carries time limits, so a stuck statement or a
 * transaction left open cannot hold a connection for ever. Failed before the fix (no limits).
 * 14: withActor sends its six session settings in one statement, not six.
 */
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { sql } from 'drizzle-orm';
import { DATABASE_TIME_LIMITS, createDatabase, withActor } from '../src/index.js';
import { createTestDatabase, type TestDatabase } from '../src/testing.js';

let tdb: TestDatabase;

beforeAll(async () => {
  tdb = await createTestDatabase();
});
afterAll(async () => {
  await tdb?.drop();
});

describe('review finding 7: database connections have time limits', () => {
  it('every connection carries the statement and idle-transaction limits', async () => {
    const { pool, close } = createDatabase(tdb.appUrl, { max: 1 });
    try {
      const statement = await pool.query<{ ms: string }>(
        "select setting as ms from pg_settings where name = 'statement_timeout'",
      );
      const idle = await pool.query<{ ms: string }>(
        "select setting as ms from pg_settings where name = 'idle_in_transaction_session_timeout'",
      );
      expect(Number(statement.rows[0]!.ms)).toBe(DATABASE_TIME_LIMITS.statementMs);
      expect(Number(idle.rows[0]!.ms)).toBe(DATABASE_TIME_LIMITS.idleInTransactionMs);
      expect(pool.options.connectionTimeoutMillis).toBe(DATABASE_TIME_LIMITS.connectionMs);
    } finally {
      await close();
    }
  });

  it('a statement that runs past its limit is cancelled, and the connection is free again', async () => {
    const { pool, close } = createDatabase(tdb.appUrl, { max: 1, statementTimeoutMs: 200 });
    try {
      await expect(pool.query('select pg_sleep(3)')).rejects.toMatchObject({ code: '57014' });
      expect((await pool.query<{ ok: number }>('select 1 as ok')).rows[0]!.ok).toBe(1);
    } finally {
      await close();
    }
  });

  it('a transaction left open with nothing happening is ended by the server', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { db, pool, close } = createDatabase(tdb.appUrl, {
      max: 1,
      idleInTransactionTimeoutMs: 200,
    });
    try {
      await expect(
        db.transaction(async (tx) => {
          await tx.execute(sql`select 1`);
          await new Promise((resolve) => setTimeout(resolve, 1_000));
          await tx.execute(sql`select 1`);
        }),
      ).rejects.toThrow();
      expect((await pool.query<{ ok: number }>('select 1 as ok')).rows[0]!.ok).toBe(1);
    } finally {
      logged.mockRestore();
      await close();
    }
  });
});

describe('review finding 14: one statement says who is acting', () => {
  it('withActor sends its session settings in a single statement, and they all apply', async () => {
    const { db, close } = createDatabase(tdb.appUrl, { max: 1 });
    // Count the statements with set_config that one withActor sends.
    const counting = vi.spyOn(pg.Client.prototype, 'query');
    try {
      const actor = {
        kind: 'agent' as const,
        id: 'agent-1',
        orgId: 'org-1',
        onBehalfOf: 'person-1',
      };
      const settings = await withActor(db, actor, async (tx) => {
        const rows = await tx.execute<Record<string, string>>(
          sql`select current_setting('hub.actor_kind', true) as kind,
                     current_setting('hub.actor_id', true) as id,
                     current_setting('hub.org_id', true) as org,
                     current_setting('hub.on_behalf_of', true) as behalf`,
        );
        return rows.rows[0]!;
      });
      expect(settings).toEqual({
        kind: 'agent',
        id: 'agent-1',
        org: 'org-1',
        behalf: 'person-1',
      });
      const settingStatements = counting.mock.calls
        .map(([first]) =>
          typeof first === 'string' ? first : ((first as { text?: string })?.text ?? ''),
        )
        .filter((text) => text.includes('set_config'));
      expect(settingStatements).toHaveLength(1);
    } finally {
      counting.mockRestore();
      await close();
    }
  });
});
