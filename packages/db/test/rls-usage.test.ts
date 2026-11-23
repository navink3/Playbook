/**
 * WP-35: the operator usage helper rls_usage_totals. ai_calls and automation_runs are readable
 * only inside each organisation; the helper gives operators totals per organisation and month,
 * and nothing else to anyone else.
 */
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, withActor, type Transaction } from '../src/client/index.js';
import { createTestDatabase, type TestDatabase } from '../src/testing.js';

describe('WP-35 rls_usage_totals', () => {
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

  it('gives operators totals per organisation for one month (calls, tokens, cost, runs), and nothing to anyone else', async () => {
    await owner.query(
      `insert into "user" (id, name, email) values
         ('us-user-a', 'A', 'us-a@example.test'), ('us-user-b', 'B', 'us-b@example.test'),
         ('us-user-o', 'O', 'us-o@example.test');
       insert into organization (id, name, slug) values
         ('us-org-a', 'A', 'us-org-a'), ('us-org-b', 'B', 'us-org-b'), ('us-org-o', 'O', 'us-org-o');
       insert into member (id, organization_id, user_id, role) values
         ('us-m-a', 'us-org-a', 'us-user-a', 'owner'), ('us-m-b', 'us-org-b', 'us-user-b', 'owner'),
         ('us-m-o', 'us-org-o', 'us-user-o', 'viewer');
       insert into organization_platform (org_id, is_operator) values ('us-org-o', true);
       insert into ai_calls (org_id, actor_kind, actor_id, purpose, provider, model, sources,
                             input_tokens, output_tokens, cost_usd, status, created_at)
       values
         ('us-org-a', 'user', 'us-user-a', 'secret purpose', 'anthropic', 'm', '[{"kind":"entry"}]',
          100, 20, 0.5, 'succeeded', '2026-10-01T00:00:00Z'),
         ('us-org-a', 'user', 'us-user-a', 'secret purpose', 'anthropic', 'm', '[]',
          50, 5, 0.25, 'succeeded', '2026-10-31T23:59:59Z'),
         ('us-org-a', 'user', 'us-user-a', 'last month', 'anthropic', 'm', '[]',
          9999, 9999, 99, 'succeeded', '2026-09-30T23:59:59Z'),
         ('us-org-b', 'user', 'us-user-b', 'next month', 'anthropic', 'm', '[]',
          7, 7, 7, 'succeeded', '2026-11-01T00:00:00Z');
       insert into repositories (id, org_id, kind, slug, name, visibility, created_by) values
         ('us-repo-b', 'us-org-b', 'brain', 'brain', 'Brain', 'private', 'us-user-b');
       insert into automations (id, org_id, repository_id, entry_id, name, created_by_kind, created_by_id)
       values ('us-auto-b', 'us-org-b', 'us-repo-b', 'e', 'Automation', 'user', 'us-user-b');
       insert into automation_runs (org_id, automation_id, mode, spec_commit_id, spec_hash, spec,
                                    trigger, started_by_kind, started_by_id, status, created_at,
                                    started_at)
       values
         ('us-org-b', 'us-auto-b', 'live', 'c', 'h', '{}', '{}', 'user', 'us-user-b', 'succeeded',
          '2026-10-05T10:00:00Z', '2026-10-05T10:00:01Z'),
         ('us-org-b', 'us-auto-b', 'test', 'c', 'h', '{}', '{}', 'user', 'us-user-b', 'failed',
          '2026-10-06T10:00:00Z', '2026-10-06T10:00:01Z'),
         ('us-org-b', 'us-auto-b', 'live', 'c', 'h', '{}', '{}', 'user', 'us-user-b', 'cancelled',
          '2026-10-07T10:00:00Z', null);`,
    );
    const conn = createDatabase(tdb.appUrl, { max: 1 });
    const actor = (org: 'a' | 'b' | 'o') => ({
      kind: 'user' as const,
      id: `us-user-${org}`,
      orgId: `us-org-${org}`,
    });
    const totals = (org: 'a' | 'b' | 'o', month: string | null) =>
      withActor(conn.db, actor(org), async (tx: Transaction) =>
        (
          await tx.execute<Record<string, unknown>>(
            sql`select * from public.rls_usage_totals(${month}::date)`,
          )
        ).rows.map((r) => ({
          ...r,
          org_id: String(r.org_id),
          ai_cost_usd: Number(r.ai_cost_usd),
          month: String(r.month),
        })),
      );
    try {
      const october = await totals('o', '2026-10-15');
      expect(october).toEqual([
        {
          org_id: 'us-org-a',
          month: expect.stringMatching(/^2026-10-01/),
          ai_calls: '2',
          input_tokens: '150',
          output_tokens: '25',
          ai_cost_usd: 0.75,
          runs: '0',
        },
        {
          org_id: 'us-org-b',
          month: expect.stringMatching(/^2026-10-01/),
          ai_calls: '0',
          input_tokens: '0',
          output_tokens: '0',
          ai_cost_usd: 0,
          runs: '2',
        },
      ]);
      // Totals only: no column names a purpose, source, model or person.
      expect(Object.keys(october[0]!).sort()).toEqual(
        [
          'ai_calls',
          'ai_cost_usd',
          'input_tokens',
          'month',
          'org_id',
          'output_tokens',
          'runs',
        ].sort(),
      );
      // Months are calendar months in UTC.
      expect((await totals('o', '2026-11-01')).map((r) => r.org_id)).toEqual(['us-org-b']);
      expect(await totals('o', null)).toEqual([]);

      // A company, even one whose calls these are, gets nothing from the helper.
      expect(await totals('a', '2026-10-15')).toEqual([]);
      expect(await totals('b', '2026-10-15')).toEqual([]);

      // ai_calls stays readable only inside each organisation, operators included.
      const seen = await withActor(conn.db, actor('o'), (tx) =>
        tx.execute(sql`select id from ai_calls`),
      );
      expect(seen.rows).toEqual([]);
      const runs = await withActor(conn.db, actor('o'), (tx) =>
        tx.execute(sql`select id from automation_runs`),
      );
      expect(runs.rows).toEqual([]);
    } finally {
      await conn.close();
    }
  });
});
