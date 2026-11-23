/** Security review S-21: `npm run grant-operator` records who ran it, on a test database of its own. */
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { hostname, userInfo } from 'node:os';
import { resolve } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDatabase, type TestDatabase } from '@hub/db/testing';

const SCRIPT = resolve(import.meta.dirname, '../grant-operator.mjs');
let db: TestDatabase;
let owner: pg.Client;

beforeAll(async () => {
  db = await createTestDatabase();
  owner = new pg.Client({ connectionString: db.ownerUrl });
  await owner.connect();
});
afterAll(async () => {
  await owner?.end();
  await db?.drop();
});

function run(args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) =>
    execFile(
      process.execPath,
      [SCRIPT, ...args],
      { env: { ...process.env, DATABASE_MIGRATION_URL: db.ownerUrl }, timeout: 60_000 },
      (error, stdout, stderr) =>
        done({ code: error ? Number(error.code ?? 1) : 0, stdout, stderr }),
    ),
  );
}

describe('grant-operator command', () => {
  it('S-21: refuses to run without --by, and records the name, the computer user and the reason', async () => {
    const id = randomUUID();
    const slug = `staff-${id.slice(0, 8)}`;
    await owner.query(`insert into organization (id, name, slug) values ($1, 'Hub staff', $2)`, [
      id,
      slug,
    ]);

    const nameless = await run([slug]);
    expect(nameless.code).not.toBe(0);
    expect(nameless.stderr).toMatch(/--by/);
    const before = await owner.query(`select count(*)::int as n from audit_log`);

    const granted = await run([slug, '--by', 'Test Owner', '--reason', 'Runs the console']);
    expect(granted.stderr).toBe('');
    expect(granted.code).toBe(0);
    expect(granted.stdout).toContain('is now a Hub operator organisation');
    const { rows } = await owner.query<{ actor_id: string; details: Record<string, unknown> }>(
      `select actor_id, details from audit_log where action = 'operator.grant' and resource_id = $1`,
      [id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.actor_id).toBe('grant-operator');
    expect(rows[0]!.details).toEqual({
      orgId: id,
      isOperator: true,
      previous: false,
      by: 'Test Owner',
      account: userInfo().username,
      host: hostname(),
      reason: 'Runs the console',
    });
    const after = await owner.query(`select count(*)::int as n from audit_log`);
    expect(after.rows[0].n - before.rows[0].n).toBe(1);
  });
});
