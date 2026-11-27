/**
 * The worker's hourly housekeeping (change request 047): one round copies the audit log to the
 * file store (S-07) and removes expired limit counts (S-09), on a test database and folder.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { configureFileStorage, createLocalFileStorage, verifyAuditLog } from '@hub/core';
import { createDatabase } from '@hub/db';
import { createTestDatabase, type TestDatabase } from '@hub/db/testing';
import { startMaintenance } from '../src/maintenance.js';

let tdb: TestDatabase;
let folder: string;

beforeAll(async () => {
  tdb = await createTestDatabase();
  folder = await mkdtemp(join(tmpdir(), 'hub-maintenance-'));
  configureFileStorage(createLocalFileStorage(folder));
});
afterAll(async () => {
  configureFileStorage(null);
  await tdb?.drop();
  if (folder) await rm(folder, { recursive: true, force: true });
});

describe('the worker’s hourly housekeeping', () => {
  it('copies the audit log and sweeps expired limit counts, and a failure does not stop it', async () => {
    const owner = new pg.Client({ connectionString: tdb.ownerUrl });
    await owner.connect();
    const app = createDatabase(tdb.appUrl, { max: 2 });
    const db = app.db;
    const messages: string[] = [];
    try {
      // An audit row old enough to copy, and an expired limit count.
      await owner.query(
        `insert into audit_log (actor_kind, actor_id, action, resource_kind, result, created_at)
         values ('system', 'test', 'test.action', 'test', 'allowed', now() - interval '1 hour')`,
      );
      await owner.query(
        `insert into hub_limits.hits (counter, key, at_ms, expires_ms)
         values ('sign-in-email', repeat('a', 64), 1700000000000, 1700000060000)`,
      );
      const maintenance = startMaintenance(db, {
        auditUrl: tdb.auditUrl,
        intervalMs: 60 * 60_000,
        log: (m) => messages.push(m),
      });
      await maintenance.runOnce();
      await maintenance.stop();
      expect(messages.join('\n')).toMatch(/copied 1 audit rows/);
      const check = await verifyAuditLog({ auditUrl: tdb.auditUrl });
      expect(check).toMatchObject({ copies: 1, rowsChecked: 1, problems: [] });
      const left = await owner.query('select 1 from hub_limits.hits');
      expect(left.rowCount).toBe(0);

      // A copy that cannot connect is logged and tried again next time; the sweep still runs.
      const failing = startMaintenance(db, {
        auditUrl: 'postgres://hub_auditor:wrong@localhost:5432/' + tdb.name,
        log: (m) => messages.push(m),
      });
      await failing.runOnce();
      await failing.stop();
      expect(messages.join('\n')).toMatch(/audit log copy failed, and will be tried again/);
    } finally {
      await owner.end();
      await app.close();
    }
  });
});
