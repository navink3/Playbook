import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CROSS_ORG_OPERATIONS,
  SESSION_SETTINGS,
  createDatabase,
  withActor,
  withCrossOrg,
  withTokenResolution,
  type Database,
} from '../src/client/index.js';
import { TABLE_ISOLATION } from '../src/schema/index.js';
import { createTestDatabase, type TestDatabase } from '../src/testing.js';

const settingsQuery = sql.raw(
  `select ${Object.values(SESSION_SETTINGS)
    .map((s) => `current_setting('${s}', true) as "${s}"`)
    .join(', ')}`,
);

describe('C8 database access layer', () => {
  let tdb: TestDatabase;
  let conn: { db: Database; close(): Promise<void> };
  beforeAll(async () => {
    tdb = await createTestDatabase();
    conn = createDatabase(tdb.appUrl, { max: 2 });
    // Row-level security checks the actor is real, so seed one with the owner connection.
    const owner = new pg.Client({ connectionString: tdb.ownerUrl });
    await owner.connect();
    try {
      await owner.query(
        `insert into "user" (id, name, email) values ('user-1', 'User', 'user-1@example.test');
         insert into organization (id, name, slug) values ('org-a', 'A', 'org-a'), ('org-b', 'B', 'org-b');
         insert into member (id, organization_id, user_id, role) values ('m-1', 'org-a', 'user-1', 'owner');`,
      );
    } finally {
      await owner.end();
    }
  });
  afterAll(async () => {
    await conn?.close();
    await tdb?.drop();
  });

  const actor = { kind: 'user' as const, id: 'user-1', orgId: 'org-a' };

  it('withActor sets the session settings for the transaction only', async () => {
    const inside = await withActor(conn.db, actor, (tx) => tx.execute(settingsQuery));
    expect(inside.rows[0]).toMatchObject({
      [SESSION_SETTINGS.actorKind]: 'user',
      [SESSION_SETTINGS.actorId]: 'user-1',
      [SESSION_SETTINGS.orgId]: 'org-a',
      [SESSION_SETTINGS.crossOrgOperation]: '',
    });
    const outside = await conn.db.execute(settingsQuery);
    const values = Object.values(outside.rows[0] ?? {});
    for (const v of values) expect(v === null || v === '').toBe(true);
  });

  it('refuses an agent without the person it acts for, and an actor without an organisation', async () => {
    await expect(
      withActor(conn.db, { kind: 'agent', id: 'a', orgId: 'org-a' }, async () => 1),
    ).rejects.toThrow();
    await expect(
      withActor(conn.db, { kind: 'user', id: 'u', orgId: '' }, async () => 1),
    ).rejects.toThrow();
  });

  it('withCrossOrg names one target, writes an audit row, and refuses unknown operations', async () => {
    const result = await withCrossOrg(
      conn.db,
      actor,
      'notification.deliver',
      { orgId: 'org-b', resourceKind: 'notification' },
      async (tx) => tx.execute(settingsQuery),
    );
    expect(result.rows[0]).toMatchObject({
      [SESSION_SETTINGS.crossOrgOperation]: 'notification.deliver',
      [SESSION_SETTINGS.crossOrgTarget]: 'org-b',
    });
    const audit = await withActor(conn.db, actor, (tx) =>
      tx.execute(
        sql`select action, details from audit_log where action = 'cross-org.notification.deliver'`,
      ),
    );
    expect(audit.rows).toHaveLength(1);
    await expect(
      withCrossOrg(
        conn.db,
        actor,
        'nope' as never,
        { orgId: 'org-b', resourceKind: 'x' },
        async () => 1,
      ),
    ).rejects.toThrow();
    await expect(
      withCrossOrg(
        conn.db,
        actor,
        'group.invite',
        { orgId: 'org-a', resourceKind: 'x' },
        async () => 1,
      ),
    ).rejects.toThrow();
  });

  it('withTokenResolution sets only the token.resolve operation', async () => {
    const r = await withTokenResolution(conn.db, (tx) => tx.execute(settingsQuery));
    expect(r.rows[0]).toMatchObject({
      [SESSION_SETTINGS.crossOrgOperation]: 'token.resolve',
      [SESSION_SETTINGS.orgId]: '',
    });
  });

  it('every cross-organisation operation names real tables that the isolation table allows', () => {
    for (const [name, op] of Object.entries(CROSS_ORG_OPERATIONS)) {
      for (const table of [...Object.keys(op.writes), ...('reads' in op ? op.reads : [])])
        expect(TABLE_ISOLATION, `${name}: ${table}`).toHaveProperty(table);
    }
  });
});
