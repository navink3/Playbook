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

  it('every table names organisation columns that exist', () => {
    for (const t of schemaTables) {
      const columns = t.columns.map((c) => c.name);
      for (const col of TABLE_ISOLATION[t.name]!.orgColumns)
        expect(columns, `${t.name}.${col}`).toContain(col);
    }
  });

  it('sign-in data is reachable only through the sign-in role', async () => {
    const app = new pg.Client({ connectionString: db.appUrl });
    const auth = new pg.Client({ connectionString: db.authUrl });
    await app.connect();
    await auth.connect();
    try {
      await expect(app.query('select id, name, image from "user"')).resolves.toBeTruthy();
      await expect(app.query('select email from "user"')).rejects.toThrow(/permission denied/);
      await expect(app.query('select * from session')).rejects.toThrow(/permission denied/);
      await expect(app.query('select password from account')).rejects.toThrow(/permission denied/);
      await expect(
        app.query("insert into organization (id, name, slug) values ('o', 'O', 'o')"),
      ).rejects.toThrow(/permission denied/);
      await expect(app.query('update audit_log set action = action')).rejects.toThrow(
        /permission denied/,
      );
      await expect(auth.query('select * from session')).resolves.toBeTruthy();
      await expect(auth.query('select * from repositories')).rejects.toThrow(/permission denied/);
      await expect(auth.query('select * from organization_platform')).rejects.toThrow(
        /permission denied/,
      );
    } finally {
      await app.end();
      await auth.end();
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
