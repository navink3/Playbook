/**
 * Security review S-07: `npm run audit:verify` passes on an untouched audit log and fails, naming
 * the row, once the migration role has changed one. On a test database and folder of its own.
 */
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { copyAllAuditRows, createLocalFileStorage } from '@hub/core';
import { createTestDatabase, type TestDatabase } from '@hub/db/testing';

const ROOT = resolve(import.meta.dirname, '../..');
let db: TestDatabase;
let owner: pg.Client;
let folder: string;

beforeAll(async () => {
  db = await createTestDatabase();
  owner = new pg.Client({ connectionString: db.ownerUrl });
  await owner.connect();
  folder = await mkdtemp(join(tmpdir(), 'hub-audit-verify-'));
});
afterAll(async () => {
  await owner?.end();
  await db?.drop();
  if (folder) await rm(folder, { recursive: true, force: true });
});

function run(): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((done) =>
    execFile(
      'npx',
      ['tsx', join(ROOT, 'scripts', 'audit-verify.ts')],
      {
        cwd: ROOT,
        env: {
          ...process.env,
          DATABASE_AUDIT_URL: db.auditUrl,
          STORAGE_DRIVER: 'local',
          STORAGE_LOCAL_ROOT: folder,
        },
        timeout: 120_000,
      },
      (error, stdout, stderr) =>
        done({ code: error ? Number(error.code ?? 1) : 0, stdout, stderr }),
    ),
  );
}

describe('audit:verify command', () => {
  it('S-07: passes on an untouched log, and fails naming a row the migration role changed', async () => {
    const { rows } = await owner.query<{ id: string }>(
      `insert into audit_log (actor_kind, actor_id, action, resource_kind, result, created_at)
       values ('system', 'test', 'test.action', 'test', 'allowed', now() - interval '1 hour')
       returning id`,
    );
    const id = Number(rows[0]!.id);
    await copyAllAuditRows({ auditUrl: db.auditUrl, storage: createLocalFileStorage(folder) });

    const clean = await run();
    expect(clean.code, clean.stderr).toBe(0);
    expect(clean.stdout).toContain('Nothing was changed, deleted or added after it was copied.');

    await owner.query('alter table audit_log disable trigger audit_log_append_only');
    try {
      await owner.query(`update audit_log set actor_id = 'someone else' where id = $1`, [id]);
    } finally {
      await owner.query('alter table audit_log enable trigger audit_log_append_only');
    }
    const tampered = await run();
    expect(tampered.code).toBe(1);
    expect(tampered.stderr).toContain(`Audit row ${id} was changed after it was copied.`);
  });
});
