/**
 * WP-35: a suspended publisher's repositories are visible only inside its own organisation
 * (rls_can_see_repository). Seeds the WP-01 scenario as hub_owner, has an operator suspend
 * organisation A as hub_app, then reads every repository-scoped table as each outsider.
 */
import { sql, type SQL } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDatabase, withActor, type ActorContext, type Database } from '@hub/db';
import { createTestDatabase, type TestDatabase } from '@hub/db/testing';
import { seedScenario, type OrgFixture, type Scenario } from './fixtures.js';

let tdb: TestDatabase;
let owner: { db: Database; close(): Promise<void> };
let app: { db: Database; close(): Promise<void> };
let s: Scenario;

beforeAll(async () => {
  tdb = await createTestDatabase();
  owner = createDatabase(tdb.ownerUrl, { max: 2 });
  app = createDatabase(tdb.appUrl, { max: 4 });
  s = await seedScenario(owner.db);
});

afterAll(async () => {
  await app?.close();
  await owner?.close();
  await tdb?.drop();
});

const userOf = (f: OrgFixture): ActorContext => ({ kind: 'user', id: f.user, orgId: f.org });

async function count(actor: ActorContext, query: SQL): Promise<number> {
  return withActor(app.db, actor, async (tx) => {
    const result = await tx.execute<{ n: number }>(query);
    return Number(result.rows[0]!.n);
  });
}

/** Rows of A's public and shared repositories each table shows the actor. */
async function visible(actor: ActorContext): Promise<Record<string, number>> {
  const repos = sql`(${s.publicRepo}, ${s.sharedRepo})`;
  const tables: Record<string, SQL> = {
    repositories: sql`select count(*)::int as n from repositories where id in ${repos}`,
    releases: sql`select count(*)::int as n from releases where repository_id in ${repos}`,
    commits: sql`select count(*)::int as n from commits where repository_id in ${repos}`,
    objects: sql`select count(*)::int as n from objects where repository_id in ${repos}`,
    provenance: sql`select count(*)::int as n from provenance where repository_id in ${repos}`,
    search_documents: sql`select count(*)::int as n from search_documents where repository_id in ${repos}`,
    files: sql`select count(*)::int as n from files where published_in_repository_id in ${repos}`,
    organisation: sql`select count(*)::int as n from organization where id = ${s.a.org}
      and public.rls_can_see_organization(${s.a.org})`,
  };
  const out: Record<string, number> = {};
  for (const [name, query] of Object.entries(tables)) out[name] = await count(actor, query);
  return out;
}

async function setStatus(status: 'suspended' | 'verified' | 'none') {
  await withActor(app.db, userOf(s.operator), (tx) =>
    tx.execute(
      sql`update organization_platform set publisher_status = ${status}::publisher_status
          where org_id = ${s.a.org}`,
    ),
  );
}

describe('WP-35 suspended publishers', () => {
  it("a suspended publisher's repositories are visible only inside its own organisation, and again once reinstated", async () => {
    const own = await visible(userOf(s.a));
    const member = await visible(userOf(s.b)); // B: active member of A's portfolio
    const stranger = await visible(userOf(s.c));
    // Before: the public repository is visible to everyone, the shared one to B as well.
    expect(member.repositories).toBe(2);
    expect(stranger.repositories).toBe(1);
    for (const table of ['releases', 'commits', 'objects', 'search_documents', 'files'])
      expect(stranger[table], table).toBeGreaterThan(0);

    await setStatus('suspended');
    try {
      // Inside A nothing changes.
      expect(await visible(userOf(s.a))).toEqual(own);
      // Outside A, nothing of either repository is left: not to a portfolio member, a stranger,
      // an invited organisation or an operator. Organisations in a portfolio with A still see
      // A itself (C7 directory rule); for the others it was visible only through its releases.
      for (const outsider of [s.b, s.c, s.d, s.operator]) {
        const { organisation, ...seen } = await visible(userOf(outsider));
        for (const [table, n] of Object.entries(seen))
          expect(n, `${outsider.name} ${table}`).toBe(0);
        expect(organisation, outsider.name).toBe(outsider === s.b || outsider === s.d ? 1 : 0);
      }
      // Helpers built on visibility agree.
      expect(
        await count(
          userOf(s.c),
          sql`select count(*)::int as n where public.rls_can_read_published(${s.publicRepo})`,
        ),
      ).toBe(0);
      expect(
        await count(userOf(s.c), sql`select public.rls_fork_count(${s.publicRepo}) as n`),
      ).toBe(0);
      // B's fork is its own copy: it keeps every row of it (C3: the last version is kept).
      expect(
        await count(
          userOf(s.b),
          sql`select count(*)::int as n from repositories where id = ${s.forkRepo}`,
        ),
      ).toBe(1);
      // A company cannot lift its own suspension.
      await withActor(app.db, userOf(s.a), (tx) =>
        tx.execute(
          sql`update organization_platform set publisher_status = 'none'
              where org_id = ${s.a.org}`,
        ),
      );
      expect((await visible(userOf(s.c))).repositories).toBe(0);
    } finally {
      await setStatus('verified');
    }
    // Reinstated (and verified): visible again exactly as before.
    expect(await visible(userOf(s.b))).toEqual(member);
    expect(await visible(userOf(s.c))).toEqual(stranger);
  });
});
