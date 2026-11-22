import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, withActor, withCrossOrg, type Transaction } from '../src/client/index.js';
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

  it('rls_next_change_request_number gives the next number to the target and to a contributor, and nothing to anyone else', async () => {
    await owner.query(
      `insert into "user" (id, name, email) values
         ('cr-user-a', 'A', 'cr-a@example.test'), ('cr-user-b', 'B', 'cr-b@example.test'),
         ('cr-user-c', 'C', 'cr-c@example.test');
       insert into organization (id, name, slug) values
         ('cr-org-a', 'A', 'cr-org-a'), ('cr-org-b', 'B', 'cr-org-b'), ('cr-org-c', 'C', 'cr-org-c');
       insert into member (id, organization_id, user_id, role) values
         ('cr-m-a', 'cr-org-a', 'cr-user-a', 'owner'), ('cr-m-b', 'cr-org-b', 'cr-user-b', 'owner'),
         ('cr-m-c', 'cr-org-c', 'cr-user-c', 'owner');
       insert into repositories (id, org_id, kind, slug, name, visibility, created_by) values
         ('cr-repo-a', 'cr-org-a', 'knowledge', 'numbers', 'Numbers', 'public', 'cr-user-a');
       insert into change_requests
         (org_id, number, kind, target_repository_id, source_ref, base_commit_id, head_commit_id,
          title, created_by_kind, created_by_id, contributor_org_id)
       select 'cr-org-a', n, case when n = 2 then 'contribution' else 'internal' end::change_request_kind,
              'cr-repo-a', 'draft/x', 'base', 'head', 'Request ' || n, 'user',
              case when n = 2 then 'cr-user-b' else 'cr-user-a' end,
              case when n = 2 then 'cr-org-b' end
         from generate_series(1, 3) as n;`,
    );
    const conn = createDatabase(tdb.appUrl, { max: 1 });
    const next = async (tx: Transaction, repository = 'cr-repo-a') =>
      Number(
        (
          await tx.execute<{ next: number }>(
            sql`select public.rls_next_change_request_number(${repository}) as next`,
          )
        ).rows[0]!.next,
      );
    const actor = (org: string) => ({
      kind: 'user' as const,
      id: `cr-user-${org}`,
      orgId: `cr-org-${org}`,
    });
    try {
      // The target organisation, and a contributor under contribution.deliver, get max + 1.
      expect(await withActor(conn.db, actor('a'), (tx) => next(tx))).toBe(4);
      expect(
        await withCrossOrg(
          conn.db,
          actor('b'),
          'contribution.deliver',
          { orgId: 'cr-org-a', resourceKind: 'change-request' },
          (tx) => next(tx),
        ),
      ).toBe(4);
      // Without the operation, or for another organisation, or for an unknown repository: 1.
      expect(await withActor(conn.db, actor('b'), (tx) => next(tx))).toBe(1);
      expect(await withActor(conn.db, actor('c'), (tx) => next(tx))).toBe(1);
      expect(await withActor(conn.db, actor('a'), (tx) => next(tx, 'no-such-repository'))).toBe(1);
      // The contributor still cannot read the target's other requests.
      const seen = await withActor(conn.db, actor('b'), (tx) =>
        tx.execute<{ number: number }>(
          sql`select number from change_requests where target_repository_id = 'cr-repo-a'`,
        ),
      );
      expect(seen.rows.map((r) => r.number)).toEqual([2]);
    } finally {
      await conn.close();
    }
  });
});
