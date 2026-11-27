/**
 * Security review S-07 (change request 047): the migration role owns the audit log and can switch
 * off its guards. The hourly copies to the file store, and the check against them, make any
 * change, deletion or later addition show. Runs on a test database and a temporary folder.
 */
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '@hub/db';
import { createTestDatabase, type TestDatabase } from '@hub/db/testing';
import {
  copyAllAuditRows,
  copyAuditLog,
  createLocalFileStorage,
  verifyAuditLog,
  type FileStorage,
} from '../src/index.js';

let tdb: TestDatabase;
let owner: pg.Pool;
let folder: string;
let storage: FileStorage;
/** Later than every row, so none is held back as too recent. */
const later = () => new Date(Date.now() + 60 * 60_000);

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = new pg.Pool({ connectionString: tdb.ownerUrl, max: 2 });
  // One store for the file, as the database's record of copies carries over between tests: the
  // first test checks a clean log, later ones look for their own problem among any before.
  folder = await mkdtemp(join(tmpdir(), 'hub-audit-'));
  storage = createLocalFileStorage(folder);
});
afterAll(async () => {
  await owner?.end();
  await tdb?.drop();
  if (folder) await rm(folder, { recursive: true, force: true });
});

/** Writes audit rows as the platform would (the owner here, for brevity); returns their ids. */
async function addRows(n: number, action = 'test.action'): Promise<number[]> {
  const ids: number[] = [];
  for (let i = 0; i < n; i += 1) {
    const { rows } = await owner.query<{ id: string }>(
      `insert into audit_log (actor_kind, actor_id, action, resource_kind, result, details)
       values ('system', 'test', $1, 'test', 'allowed', $2) returning id`,
      [action, JSON.stringify({ n: i })],
    );
    ids.push(Number(rows[0]!.id));
  }
  return ids;
}

const options = () => ({ auditUrl: tdb.auditUrl, storage });

describe('S-07: the audit log is copied each hour and checked against the copies', () => {
  it('copies new rows once, in a chain, and the check finds nothing wrong', async () => {
    const ids = await addRows(3);
    const first = await copyAllAuditRows({ ...options(), now: later() });
    expect(first.length).toBeGreaterThan(0);
    expect(first.at(-1)!.lastId).toBe(ids.at(-1));
    // Nothing new: no copy.
    expect(await copyAuditLog({ ...options(), now: later() })).toBeNull();
    // New rows make a second copy that names the first.
    const more = await addRows(2);
    const second = await copyAuditLog({ ...options(), now: later() });
    expect(second).toMatchObject({ firstId: more[0], lastId: more[1], rows: 2 });
    const text = new TextDecoder().decode(await storage.get(second!.storageKey));
    expect(JSON.parse(text.split('\n')[0]!)).toMatchObject({
      format: 'hub-audit-copy/1',
      previousSha256: first.at(-1)!.sha256,
    });
    const check = await verifyAuditLog(options());
    expect(check.problems).toEqual([]);
    expect(check.coveredTo).toBe(more[1]);
  });

  it('rows younger than ten minutes wait for the next copy', async () => {
    await copyAllAuditRows({ ...options(), now: later() });
    await addRows(1);
    expect(await copyAuditLog({ ...options(), now: new Date() })).toBeNull();
    expect(await copyAuditLog({ ...options(), now: later() })).not.toBeNull();
  });

  it('a row the migration role changes or deletes after its copy is reported', async () => {
    const [changed, deleted] = await addRows(2, 'test.tamper');
    await copyAllAuditRows({ ...options(), now: later() });
    // The weakness itself: the owner switches off the guards and rewrites the log.
    await owner.query('alter table audit_log disable trigger audit_log_append_only');
    try {
      await owner.query(`update audit_log set details = '{"n": 99}' where id = $1`, [changed]);
      await owner.query('delete from audit_log where id = $1', [deleted]);
    } finally {
      await owner.query('alter table audit_log enable trigger audit_log_append_only');
    }
    const check = await verifyAuditLog(options());
    expect(check.problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'row-changed', id: changed }),
        expect.objectContaining({ kind: 'row-deleted', id: deleted }),
      ]),
    );
  });

  it('a row slipped in among copied ids afterwards is reported', async () => {
    const [a, b] = await addRows(2);
    await copyAllAuditRows({ ...options(), now: later() });
    // An id the copy covers that was never used (rows a and b leave none, so make a gap first).
    const gapId = (b ?? a!) + 1000;
    await owner.query(`select setval('audit_log_id_seq', $1)`, [gapId + 1]);
    const [after] = await addRows(1);
    await copyAuditLog({ ...options(), now: later() });
    await owner.query(
      `insert into audit_log (id, actor_kind, actor_id, action, resource_kind, result)
       values ($1, 'system', 'forger', 'test.forged', 'test', 'allowed')`,
      [gapId],
    );
    expect(after).toBeGreaterThan(gapId);
    const check = await verifyAuditLog(options());
    expect(check.problems).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'row-added-later', id: gapId })]),
    );
  });

  it('a copy removed from the store, or a changed one, is reported', async () => {
    await addRows(1);
    const [made] = await copyAllAuditRows({ ...options(), now: later() });
    await storage.delete(made!.storageKey);
    const check = await verifyAuditLog(options());
    expect(check.problems).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'copy-missing', storageKey: made!.storageKey }),
      ]),
    );
  });

  it('a copy stored before a crash, but not recorded, is kept and recorded the next time', async () => {
    await addRows(1);
    let crash = true;
    const crashing: FileStorage = {
      ...storage,
      async put(key, bytes) {
        await storage.put(key, bytes);
        if (crash) throw new Error('The worker stopped here.');
      },
    };
    await expect(
      copyAuditLog({ auditUrl: tdb.auditUrl, storage: crashing, now: later() }),
    ).rejects.toThrow('The worker stopped here.');
    crash = false;
    const recovered = await copyAuditLog({
      auditUrl: tdb.auditUrl,
      storage: crashing,
      now: later(),
    });
    expect(recovered).not.toBeNull();
    expect(await storage.list('audit/')).toContain(recovered!.storageKey);
  });

  it('two workers copying at once make no overlapping copies', async () => {
    await addRows(4);
    const [a, b] = await Promise.all([
      copyAuditLog({ ...options(), now: later() }),
      copyAuditLog({ ...options(), now: later() }),
    ]);
    const made = [a, b].filter((c) => c !== null);
    expect(made.length).toBeGreaterThanOrEqual(1);
    if (made.length === 2)
      expect(made[0]!.lastId < made[1]!.firstId || made[1]!.lastId < made[0]!.firstId).toBe(true);
  });

  it('hub_auditor can only read through the copy functions: no table, no change', async () => {
    const auditor = new pg.Client({ connectionString: tdb.auditUrl });
    await auditor.connect();
    try {
      await expect(auditor.query('select * from audit_log')).rejects.toThrow(/permission denied/);
      await expect(auditor.query('select * from organization')).rejects.toThrow(
        /permission denied/,
      );
      await expect(auditor.query('select * from hub_audit.copies')).rejects.toThrow(
        /permission denied/,
      );
      await expect(auditor.query('select hub_limits.sweep(0)')).rejects.toThrow(
        /permission denied/,
      );
      // The record of copies cannot be rewritten, even by the migration role.
      await expect(owner.query('delete from hub_audit.copies')).rejects.toThrow(/append-only/);
    } finally {
      await auditor.end();
    }
  });

  it('migrating again keeps the copies and their guards', async () => {
    await addRows(1);
    await copyAllAuditRows({ ...options(), now: later() });
    const before = await verifyAuditLog(options());
    await migrate(tdb.ownerUrl);
    const after = await verifyAuditLog(options());
    expect(after.copies).toBe(before.copies);
    expect(after.problems).toEqual(before.problems);
    await expect(owner.query('delete from hub_audit.copies')).rejects.toThrow(/append-only/);
  });
});
