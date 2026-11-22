import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDatabase,
  withActor,
  withCrossOrg,
  withTokenResolution,
  type Transaction,
} from '../src/client/index.js';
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

  /** Three organisations, each with an owner, for the helper tests below; `p` names the set. */
  async function threeOrganisations(p: string) {
    await owner.query(
      `insert into "user" (id, name, email) values
         ('${p}-user-a', 'A', '${p}-a@example.test'), ('${p}-user-b', 'B', '${p}-b@example.test'),
         ('${p}-user-c', 'C', '${p}-c@example.test');
       insert into organization (id, name, slug) values
         ('${p}-org-a', 'A', '${p}-org-a'), ('${p}-org-b', 'B', '${p}-org-b'),
         ('${p}-org-c', 'C', '${p}-org-c');
       insert into member (id, organization_id, user_id, role) values
         ('${p}-m-a', '${p}-org-a', '${p}-user-a', 'owner'),
         ('${p}-m-b', '${p}-org-b', '${p}-user-b', 'owner'),
         ('${p}-m-c', '${p}-org-c', '${p}-user-c', 'owner');`,
    );
    return (org: 'a' | 'b' | 'c') => ({
      kind: 'user' as const,
      id: `${p}-user-${org}`,
      orgId: `${p}-org-${org}`,
    });
  }

  /** The SQLSTATE a call fails with, or 'written' when it succeeds. */
  async function outcome(fn: () => Promise<unknown>): Promise<string | undefined> {
    try {
      await fn();
    } catch (error) {
      const cause = (error as { cause?: { code?: string } }).cause;
      return cause?.code ?? (error as { code?: string }).code;
    }
    return 'written';
  }

  it('rls_fork_count counts the forks of a repository the actor can see, and gives 0 otherwise (change request 019)', async () => {
    const actor = await threeOrganisations('fc');
    await owner.query(
      `insert into repositories (id, org_id, kind, slug, name, visibility, created_by) values
         ('fc-public', 'fc-org-a', 'knowledge', 'public', 'Public', 'public', 'fc-user-a'),
         ('fc-private', 'fc-org-a', 'knowledge', 'private', 'Private', 'private', 'fc-user-a'),
         ('fc-fork-b', 'fc-org-b', 'knowledge', 'fork-b', 'Fork B', 'private', 'fc-user-b'),
         ('fc-fork-c', 'fc-org-c', 'knowledge', 'fork-c', 'Fork C', 'private', 'fc-user-c'),
         ('fc-fork-p', 'fc-org-b', 'knowledge', 'fork-p', 'Fork P', 'private', 'fc-user-b');
       insert into fork_adoptions (fork_repository_id, org_id, source_repository_id, fork_org_id,
                                   forked_release_id, current_release_id)
       values ('fc-fork-b', 'fc-org-a', 'fc-public', 'fc-org-b', 'r', 'r'),
              ('fc-fork-c', 'fc-org-a', 'fc-public', 'fc-org-c', 'r', 'r'),
              ('fc-fork-p', 'fc-org-a', 'fc-private', 'fc-org-b', 'r', 'r');`,
    );
    const conn = createDatabase(tdb.appUrl, { max: 1 });
    const count = (org: 'a' | 'b' | 'c', repository: string) =>
      withActor(conn.db, actor(org), async (tx) =>
        Number(
          (await tx.execute<{ n: number }>(sql`select public.rls_fork_count(${repository}) as n`))
            .rows[0]!.n,
        ),
      );
    try {
      // Everyone who can see the public repository gets the same count, though only its owner
      // can read the fork_adoptions rows.
      expect(await count('a', 'fc-public')).toBe(2);
      expect(await count('b', 'fc-public')).toBe(2);
      expect(await count('c', 'fc-public')).toBe(2);
      // A private repository: its owner gets the count; an organisation that cannot see it gets
      // 0, whatever forks there are; so does an unknown repository.
      expect(await count('a', 'fc-private')).toBe(1);
      expect(await count('c', 'fc-private')).toBe(0);
      expect(await count('a', 'no-such-repository')).toBe(0);
      // Who forked stays hidden: C still reads no fork_adoptions row of B's.
      const rows = await withActor(conn.db, actor('c'), (tx) =>
        tx.execute<{ fork: string }>(
          sql`select fork_repository_id as fork from fork_adoptions
               where source_repository_id = 'fc-public'`,
        ),
      );
      expect(rows.rows.map((r) => r.fork)).toEqual(['fc-fork-c']);
    } finally {
      await conn.close();
    }
  });

  it('rls_watching_orgs names the organisations that watch a repository, to its owner only (change request 017)', async () => {
    const actor = await threeOrganisations('wo');
    await owner.query(
      `insert into repositories (id, org_id, kind, slug, name, visibility, created_by) values
         ('wo-public', 'wo-org-a', 'knowledge', 'public', 'Public', 'public', 'wo-user-a');
       insert into watches (user_id, org_id, repository_id) values
         ('wo-user-a', 'wo-org-a', 'wo-public'), ('wo-user-b', 'wo-org-b', 'wo-public'),
         ('wo-user-c', 'wo-org-c', 'wo-public');`,
    );
    const conn = createDatabase(tdb.appUrl, { max: 1 });
    const watching = (org: 'a' | 'b' | 'c', repository = 'wo-public') =>
      withActor(conn.db, actor(org), async (tx) =>
        (
          await tx.execute<{ org: string }>(
            sql`select public.rls_watching_orgs(${repository}) as org`,
          )
        ).rows
          .map((r) => r.org)
          .sort(),
      );
    try {
      expect(await watching('a')).toEqual(['wo-org-a', 'wo-org-b', 'wo-org-c']);
      // A watcher elsewhere learns nothing, nor does anyone about an unknown repository.
      expect(await watching('b')).toEqual([]);
      expect(await watching('c')).toEqual([]);
      expect(await watching('a', 'no-such-repository')).toEqual([]);
      // Who watches stays inside each organisation: A still reads only its own watch rows.
      const rows = await withActor(conn.db, actor('a'), (tx) =>
        tx.execute<{ user_id: string }>(
          sql`select user_id from watches where repository_id = 'wo-public'`,
        ),
      );
      expect(rows.rows.map((r) => r.user_id)).toEqual(['wo-user-a']);
    } finally {
      await conn.close();
    }
  });

  it('rls_audit_unknown_token writes one fixed platform audit row while resolving a token, and hub_app can write no other (change request 018)', async () => {
    const actor = await threeOrganisations('ut');
    const known = 'b'.repeat(64);
    await owner.query(
      `insert into access_tokens (org_id, holder_kind, user_id, name, token_hash, prefix, scopes)
       values ('ut-org-a', 'user', 'ut-user-a', 'Known', '${known}', 'hub_known123', '{read}')`,
    );
    const unknown = 'a'.repeat(64);
    const conn = createDatabase(tdb.appUrl, { max: 1 });
    const record = (tx: Transaction, hash: string, prefix: string) =>
      tx.execute(sql`select public.rls_audit_unknown_token(${hash}, ${prefix})`);
    const platformRows = async () =>
      (
        await owner.query<{ n: number }>(
          `select count(*)::int as n from audit_log where org_id is null`,
        )
      ).rows[0]!.n;
    try {
      const before = await platformRows();
      await withTokenResolution(conn.db, (tx) => record(tx, unknown, 'hub_Abc-_123'));
      const { rows } = await owner.query(
        `select org_id, actor_kind, actor_id, on_behalf_of, action, resource_kind, resource_id,
                result, details
           from audit_log where details->>'prefix' = 'hub_Abc-_123'`,
      );
      expect(rows).toEqual([
        {
          org_id: null,
          actor_kind: 'system',
          actor_id: 'token-resolver',
          on_behalf_of: null,
          action: 'token.use',
          resource_kind: 'token',
          resource_id: null,
          result: 'denied',
          details: { reason: 'unknown', prefix: 'hub_Abc-_123' },
        },
      ]);

      // Outside token resolution, for a known token, or with anything but a hash and a prefix:
      // refused, and nothing is written.
      expect(
        await outcome(() =>
          withActor(conn.db, actor('a'), (tx) => record(tx, unknown, 'hub_12345678')),
        ),
      ).toBe('42501');
      expect(
        await outcome(() =>
          withTokenResolution(conn.db, (tx) => record(tx, known, 'hub_12345678')),
        ),
      ).toBe('42501');
      expect(
        await outcome(() =>
          withTokenResolution(conn.db, (tx) => record(tx, unknown, 'anything at all')),
        ),
      ).toBe('22023');
      expect(
        await outcome(() =>
          withTokenResolution(conn.db, (tx) => record(tx, 'xyz', 'hub_12345678')),
        ),
      ).toBe('22023');

      // hub_app still cannot write a platform row of its own, inside token resolution or as a
      // company that is not an operator.
      const insert = (tx: Transaction) =>
        tx.execute(
          sql`insert into audit_log (org_id, actor_kind, actor_id, action, resource_kind, result)
              values (null, 'system', 'token-resolver', 'token.use', 'token', 'denied')`,
        );
      expect(await outcome(() => withTokenResolution(conn.db, insert))).toBe('42501');
      expect(await outcome(() => withActor(conn.db, actor('a'), insert))).toBe('42501');
      expect(await platformRows()).toBe(before + 1);

      // Operators read it; a company does not.
      const seen = await withActor(conn.db, actor('a'), (tx) =>
        tx.execute(sql`select id from audit_log where org_id is null`),
      );
      expect(seen.rows).toEqual([]);
    } finally {
      await conn.close();
    }
  });
});
