import { is } from 'drizzle-orm';
import { PgTable, getTableConfig } from 'drizzle-orm/pg-core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import * as schema from '../src/schema/index.js';
import { TABLE_ISOLATION } from '../src/schema/index.js';
import { createTestDatabase, type TestDatabase } from '../src/testing.js';

const schemaTables = (Object.values(schema) as unknown[])
  .filter((v): v is PgTable => is(v, PgTable))
  .map((t) => getTableConfig(t));

describe('C8 database schema', () => {
  let db: TestDatabase;
  beforeAll(async () => {
    db = await createTestDatabase();
  });
  afterAll(async () => {
    await db?.drop();
  });

  it('migrates onto an empty database', async () => {
    const c = new pg.Client({ connectionString: db.ownerUrl });
    await c.connect();
    try {
      const { rows } = await c.query<{ table_name: string }>(
        "select table_name from information_schema.tables where table_schema = 'public' and table_type = 'BASE TABLE'",
      );
      expect(rows.map((r) => r.table_name).sort()).toEqual(schemaTables.map((t) => t.name).sort());
    } finally {
      await c.end();
    }
  });

  it('migrating twice is harmless', async () => {
    const { migrate } = await import('../src/migrate.js');
    await expect(migrate(db.ownerUrl)).resolves.toBeUndefined();
  });

  it('classifies every table for isolation, and nothing else', () => {
    expect(Object.keys(TABLE_ISOLATION).sort()).toEqual(schemaTables.map((t) => t.name).sort());
  });

  it('every org, repository and dual table has the organisation columns it names', () => {
    for (const t of schemaTables) {
      const iso = TABLE_ISOLATION[t.name]!;
      const columns = t.columns.map((c) => c.name);
      const required =
        iso.class === 'org' && t.name in { member: 1, invitation: 1 }
          ? ['organization_id']
          : iso.orgColumns;
      for (const col of required) expect(columns, `${t.name}.${col}`).toContain(col);
    }
  });

  it('the application role can connect, read and write, but cannot bypass row-level security', async () => {
    const c = new pg.Client({ connectionString: db.appUrl });
    await c.connect();
    try {
      const { rows } = await c.query<{ rolbypassrls: boolean; rolsuper: boolean }>(
        'select rolbypassrls, rolsuper from pg_roles where rolname = current_user',
      );
      expect(rows[0]).toEqual({ rolbypassrls: false, rolsuper: false });
      await expect(c.query('select count(*) from repositories')).resolves.toBeTruthy();
      await expect(
        c.query('alter table repositories disable row level security'),
      ).rejects.toThrow();
    } finally {
      await c.end();
    }
  });
});
