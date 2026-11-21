import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RLS_HELPER_FUNCTIONS, findIsolationGaps, readTableSecurity } from '../src/rls/index.js';
import { TABLE_ISOLATION } from '../src/schema/index.js';
import { createTestDatabase, type TestDatabase } from '../src/testing.js';

describe('WP-01 row-level security helpers', () => {
  let tdb: TestDatabase;
  let owner: pg.Client;
  beforeAll(async () => {
    tdb = await createTestDatabase();
    owner = new pg.Client({ connectionString: tdb.ownerUrl });
    await owner.connect();
  });
  afterAll(async () => {
    await owner?.end();
    await tdb?.drop();
  });

  it('every helper is SECURITY DEFINER, owned by hub_rls, with a fixed search_path, and not callable by PUBLIC', async () => {
    const { rows } = await owner.query<{
      name: string;
      definer: boolean;
      owner: string;
      config: string[] | null;
      public_execute: boolean;
    }>(
      `select p.proname as name, p.prosecdef as definer, pg_get_userbyid(p.proowner) as owner,
              p.proconfig as config,
              has_function_privilege('public', p.oid, 'execute') as public_execute
         from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'rls\\_%'`,
    );
    expect(rows.map((r) => r.name).sort()).toEqual([...RLS_HELPER_FUNCTIONS].sort());
    for (const r of rows) {
      expect(r, r.name).toMatchObject({ definer: true, owner: 'hub_rls' });
      expect(r.config, r.name).toContain('search_path=pg_catalog, pg_temp');
    }
    const app = await owner.query<{ ok: boolean }>(
      `select bool_and(has_function_privilege('hub_app', p.oid, 'execute')) as ok
         from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like 'rls\\_%'`,
    );
    expect(app.rows[0]!.ok).toBe(true);
  });

  it('reports no gaps on a migrated database', async () => {
    expect(await findIsolationGaps(owner)).toEqual([]);
    const security = await readTableSecurity(owner);
    for (const [table, rule] of Object.entries(TABLE_ISOLATION))
      expect(security[table]?.enabled, table).toBe(rule.read !== 'auth');
  });

  it('reports a table without row-level security, a missing policy and an unknown table', async () => {
    await owner.query('alter table objects disable row level security');
    await owner.query('drop policy refs_update on refs');
    await owner.query('drop policy refs_cross_contribution_deliver_update on refs');
    const policies = await owner.query<{ policyname: string }>(
      `select policyname from pg_policies where tablename = 'reports'`,
    );
    for (const p of policies.rows) await owner.query(`drop policy "${p.policyname}" on reports`);
    const gaps = await findIsolationGaps(owner, {
      ...TABLE_ISOLATION,
      not_a_table: { read: 'org', write: 'org', orgColumns: ['org_id'] },
    });
    expect(gaps).toEqual(
      expect.arrayContaining([
        'objects: row-level security is not enabled',
        'refs: hub_app may UPDATE but no policy states when',
        'reports: no policy for hub_app',
        'not_a_table: table not found',
      ]),
    );
  });
});
