/**
 * WP-01 isolation harness. Seeds organisations as hub_owner, then, as hub_app inside withActor,
 * attempts every read and write the rules in TABLE_ISOLATION forbid.
 */
import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CROSS_ORG_OPERATIONS,
  TABLE_ISOLATION,
  createDatabase,
  findIsolationGaps,
  readTableSecurity,
  withActor,
  withCrossOrg,
  withTokenResolution,
  type ActorContext,
  type CrossOrgOperationName,
  type Database,
  type Transaction,
} from '@hub/db';
import { createTestDatabase, type TestDatabase } from '@hub/db/testing';
import {
  PLATFORM_TABLES,
  ROWS,
  SINGLETON_TABLES,
  TENANT_TABLES,
  insertQuery,
  matchRow,
  ownedBy,
  type OrgFixture,
  type Row,
  type Scenario,
  seedScenario,
  addPerson,
} from './fixtures.js';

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

const userOf = (f: OrgFixture, orgId = f.org): ActorContext => ({
  kind: 'user',
  id: f.user,
  orgId,
});

interface Outcome {
  ok: boolean;
  rowCount: number;
  error?: string;
}

/** Runs one statement in its own transaction and reports whether it was refused. */
async function attempt(
  run: (fn: (tx: Transaction) => Promise<unknown>) => Promise<unknown>,
  q: SQL,
) {
  try {
    const result = (await run((tx) => tx.execute(q))) as { rowCount: number | null };
    return { ok: true, rowCount: result.rowCount ?? 0 } satisfies Outcome;
  } catch (e) {
    const error = (e as { cause?: Error }).cause?.message ?? (e as Error).message;
    return { ok: false, rowCount: 0, error } satisfies Outcome;
  }
}

const asActor = (actor: ActorContext) => (fn: (tx: Transaction) => Promise<unknown>) =>
  withActor(app.db, actor, fn);

const asCrossOrg =
  (actor: ActorContext, operation: CrossOrgOperationName, targetOrgId: string) =>
  (fn: (tx: Transaction) => Promise<unknown>) =>
    withCrossOrg(app.db, actor, operation, { orgId: targetOrgId, resourceKind: 'test' }, fn);

const asTokenResolver = (fn: (tx: Transaction) => Promise<unknown>) =>
  withTokenResolution(app.db, fn);

async function count(
  run: (fn: (tx: Transaction) => Promise<unknown>) => Promise<unknown>,
  q: SQL,
): Promise<number> {
  const result = (await run((tx) => tx.execute(q))) as { rows: { n: number }[] };
  return result.rows[0]!.n;
}

const countOwned = (table: string, org: string) =>
  sql`select count(*)::int as n from ${sql.identifier(table)} where ${ownedBy(table, org)}`;
const countAll = (table: string) => sql`select count(*)::int as n from ${sql.identifier(table)}`;
const firstOrgColumn = (table: string) => TABLE_ISOLATION[table]!.orgColumns[0]!;
const updateOwned = (table: string, org: string) => {
  const c = sql.identifier(firstOrgColumn(table));
  return sql`update ${sql.identifier(table)} set ${c} = ${c} where ${c} = ${org}`;
};
const deleteOwned = (table: string, org: string) =>
  sql`delete from ${sql.identifier(table)} where ${sql.identifier(firstOrgColumn(table))} = ${org}`;

const refused = (o: Outcome) => !o.ok || o.rowCount === 0;

/**
 * Tables where a row must hang off a parent of its own organisation. Inserting a row that claims
 * the attacker's organisation but points at the target's repository (or change request, group,
 * file, member) must be refused, or the target's readers would see the attacker's rows.
 */
const ATTACH_TABLES = [
  'repository_shares',
  'objects',
  'commits',
  'refs',
  'draft_changes',
  'releases',
  'provenance',
  'fork_updates',
  'fork_adoptions',
  'watches',
  'change_requests',
  'reviews',
  'review_comments',
  'files',
  'file_texts',
  'capture_sessions',
  'adaptations',
  'automations',
  'notifications',
  'notification_preferences',
  'shared_metrics',
  'shared_metric_values',
  'update_recommendations',
  'search_documents',
  'playbook_reviews',
  'playbook_review_replies',
];

const OPERATOR_TABLES = ['organization_platform', 'organization_limits'];

/** What an outsider may read of the target's rows (any organisation column), by table. Others: 0. */
function expectedOutsideReads(reader: string): Record<string, number> {
  // organization_settings is the organisation's own (S-13); outsiders read its directory fields
  // through rls_organization_directory, never the row.
  const releasesOnly = {
    organization: 1,
    organization_platform: 1,
    repositories: 1,
    objects: 2,
    commits: 1,
    releases: 1,
    provenance: 1,
    files: 1,
    file_texts: 1,
    search_documents: 1,
  };
  switch (reader) {
    case 'C':
      return releasesOnly;
    case 'operator':
      // Operators read why any review was hidden (change request 046).
      return { ...releasesOnly, organization_limits: 1, playbook_review_moderation: 1 };
    case 'D':
      return { ...releasesOnly, groups: 1 };
    case 'B':
      return {
        ...releasesOnly,
        groups: 1,
        repositories: 2,
        objects: 3,
        commits: 2,
        releases: 2,
        fork_adoptions: 1,
        change_requests: 1,
        reviews: 1,
        review_comments: 1,
        shared_metrics: 2,
        shared_metric_values: 2,
        update_recommendations: 1,
      };
    default:
      throw new Error(reader);
  }
}

/** Tables whose rows can never be updated, by anyone. */
const NEVER_UPDATED = new Set(['audit_log', 'releases']);

describe('WP-01 tenancy and isolation', () => {
  it('1. every cross-organisation read and write on every table that the rules forbid is refused or returns nothing', async () => {
    const pairs: [string, OrgFixture, OrgFixture, Record<string, number>][] = [
      ['C reads A', s.c, s.a, expectedOutsideReads('C')],
      ['D reads A', s.d, s.a, expectedOutsideReads('D')],
      ['B reads A', s.b, s.a, expectedOutsideReads('B')],
      ['operator reads A', s.operator, s.a, expectedOutsideReads('operator')],
      [
        'A reads B',
        s.a,
        s.b,
        {
          organization: 1,
          organization_platform: 1,
          group_members: 1,
          fork_adoptions: 1,
          change_requests: 1,
          reviews: 1,
          review_comments: 1,
          shared_metrics: 1,
          shared_metric_values: 1,
        },
      ],
      ['A reads C', s.a, s.c, {}],
      ['B reads C', s.b, s.c, {}],
      ['C reads operator', s.c, s.operator, {}],
    ];
    const failures: string[] = [];
    for (const [label, reader, target, expected] of pairs) {
      const run = asActor(userOf(reader));
      for (const table of TENANT_TABLES) {
        const seen = await count(run, countOwned(table, target.org));
        if (seen !== (expected[table] ?? 0))
          failures.push(`${label}: ${table} returned ${seen}, expected ${expected[table] ?? 0}`);

        // Operators may write every organisation's platform status and limits (test 6).
        if (reader === s.operator && OPERATOR_TABLES.includes(table)) continue;
        const insert = await attempt(run, insertQuery(table, ROWS[table]!(target)));
        if (insert.ok) failures.push(`${label}: ${table} insert into target allowed`);
        // B, an active member of A's group, may share a metric with A (its owner).
        const mayShare = table === 'shared_metrics' && reader === s.b && target === s.a;
        if (ATTACH_TABLES.includes(table) && !mayShare) {
          const row = { ...ROWS[table]!(target), [firstOrgColumn(table)]: reader.org };
          const attach = await attempt(run, insertQuery(table, row));
          if (attach.ok) failures.push(`${label}: ${table} attach to target's parent allowed`);
        }
        const update = await attempt(run, updateOwned(table, target.org));
        if (!refused(update)) failures.push(`${label}: ${table} update changed ${update.rowCount}`);
        const remove = await attempt(run, deleteOwned(table, target.org));
        if (!refused(remove)) failures.push(`${label}: ${table} delete removed ${remove.rowCount}`);
      }
      for (const table of PLATFORM_TABLES) {
        const insert = await attempt(run, insertQuery(table, ROWS[table]!(target)));
        if (insert.ok && reader !== s.operator)
          failures.push(`${label}: platform table ${table} written by a non-operator`);
      }
    }
    expect(failures).toEqual([]);
  });

  it('1a. inside its own organisation an actor can read and write every table its write rule allows', async () => {
    const failures: string[] = [];
    const run = asActor(userOf(s.c));
    for (const table of TENANT_TABLES) {
      const rule = TABLE_ISOLATION[table]!;
      if ((await count(run, countOwned(table, s.c.org))) < 1)
        failures.push(`${table}: own rows not readable`);
      if (rule.write !== 'org') continue;
      const update = await attempt(run, updateOwned(table, s.c.org));
      // audit_log is append-only (WP-06); releases never change (change request 006).
      if (!NEVER_UPDATED.has(table) && !(update.ok && update.rowCount >= 1))
        failures.push(`${table}: own update refused (${update.error ?? update.rowCount})`);
      if (table === 'group_members') continue; // inserted only through group.invite
      if (SINGLETON_TABLES.has(table)) {
        // The key is fixed by the parent: delete the seeded row and insert it again.
        const seeded = s.c.seeded[table]!;
        const where = matchRow(seeded);
        try {
          const removed = await withActor(app.db, userOf(s.c), async (tx) => {
            const r = await tx.execute(sql`delete from ${sql.identifier(table)} where ${where}`);
            await tx.execute(insertQuery(table, seeded));
            return r.rowCount;
          });
          if (removed !== 1) failures.push(`${table}: own delete removed ${removed}`);
        } catch (e) {
          failures.push(`${table}: own delete and insert refused: ${(e as Error).message}`);
        }
        continue;
      }
      const insert = await attempt(run, insertQuery(table, ROWS[table]!(s.c)));
      if (!insert.ok) failures.push(`${table}: own insert refused: ${insert.error}`);
    }
    // Operators write platform data.
    for (const table of PLATFORM_TABLES) {
      const byOperator = await attempt(
        asActor(userOf(s.operator)),
        insertQuery(table, ROWS[table]!(s.operator)),
      );
      if (!byOperator.ok) failures.push(`${table}: operator insert refused: ${byOperator.error}`);
      if ((await count(asActor(userOf(s.c)), countAll(table))) < 1)
        failures.push(`${table}: platform data not readable`);
    }
    expect(failures).toEqual([]);
  });

  it('2. a table in TABLE_ISOLATION without row-level security enabled, or without a policy, fails the suite; hub_app owns no table', async () => {
    const c = new pg.Client({ connectionString: tdb.ownerUrl });
    await c.connect();
    try {
      expect(await findIsolationGaps(c)).toEqual([]);
      const security = await readTableSecurity(c);
      for (const [table, rule] of Object.entries(TABLE_ISOLATION)) {
        if (rule.read === 'auth') continue;
        expect(security[table]?.enabled, table).toBe(true);
        expect(security[table]?.appPolicyCommands, table).toContain('SELECT');
      }
      for (const [table, sec] of Object.entries(security))
        expect(sec.owner, table).not.toBe('hub_app');
    } finally {
      await c.end();
    }
  });

  it('3. a query outside withActor returns no tenant rows', async () => {
    const plain = new pg.Client({ connectionString: tdb.appUrl });
    await plain.connect();
    try {
      for (const table of TENANT_TABLES) {
        const { rows } = await plain.query<{ n: number }>(
          `select count(*)::int as n from "${table}"`,
        );
        expect(rows[0]!.n, table).toBe(0);
        const ownerCount = await owner.db.execute(countAll(table));
        expect((ownerCount.rows[0] as { n: number }).n, `${table} is seeded`).toBeGreaterThan(0);
      }
      // Session settings left over from a finished transaction do not leak either.
      await withActor(app.db, userOf(s.a), async () => undefined);
      for (const table of TENANT_TABLES) {
        const r = await app.db.execute(countAll(table));
        expect((r.rows[0] as { n: number }).n, table).toBe(0);
      }
    } finally {
      await plain.end();
    }
  });

  it("a repository shared with a portfolio is readable by the portfolio's owner as well as its active members", async () => {
    // A portfolio owned by C with no members at all, so only the owner rule can grant access.
    const group = randomUUID();
    await withActor(app.db, userOf(s.c), (tx) =>
      tx.execute(insertQuery('groups', { ...ROWS.groups!(s.c), id: group })),
    );
    const releasesOf = sql`select count(*)::int as n from releases where repository_id = ${s.sharedRepo}`;
    expect(await count(asActor(userOf(s.c)), releasesOf)).toBe(0);
    const share = {
      repository_id: s.sharedRepo,
      org_id: s.a.org,
      grantee_kind: 'group',
      grantee_id: group,
      created_by: s.a.user,
    };
    await withActor(app.db, userOf(s.a), (tx) =>
      tx.execute(insertQuery('repository_shares', share)),
    );
    try {
      expect(await count(asActor(userOf(s.c)), releasesOf)).toBeGreaterThan(0); // C owns the portfolio
      expect(await count(asActor(userOf(s.d)), releasesOf)).toBe(0); // D is in neither portfolio as an active member
    } finally {
      await withActor(app.db, userOf(s.a), (tx) =>
        tx.execute(
          sql`delete from repository_shares where repository_id = ${s.sharedRepo} and grantee_id = ${group}`,
        ),
      );
    }
  });

  it('4. outside the owning organisation: released content of a visible repository is readable; unreleased versions, drafts, refs and company-private objects are not', async () => {
    for (const reader of [s.b, s.c, s.d]) {
      const run = asActor(userOf(reader));
      const objects = await run((tx) =>
        tx.execute(sql`select hash from objects where repository_id = ${s.publicRepo}`),
      );
      expect(
        (objects as { rows: { hash: string }[] }).rows.map((r) => r.hash).sort(),
        reader.name,
      ).toEqual([...s.releasedObjects].sort());
      const commits = await run((tx) =>
        tx.execute(sql`select id from commits where repository_id = ${s.publicRepo}`),
      );
      expect((commits as { rows: { id: string }[] }).rows.map((r) => r.id)).toEqual([
        s.releasedCommit,
      ]);
      const releases = await run((tx) =>
        tx.execute(sql`select id from releases where repository_id = ${s.publicRepo}`),
      );
      expect((releases as { rows: { id: string }[] }).rows.map((r) => r.id)).toEqual([
        s.publicRelease,
      ]);
      const provenance = await run((tx) =>
        tx.execute(sql`select id from provenance where repository_id = ${s.publicRepo}`),
      );
      expect((provenance as { rows: { id: string }[] }).rows.map((r) => r.id)).toEqual([
        s.publishedProvenance,
      ]);
      const files = await run((tx) =>
        tx.execute(sql`select id from files where org_id = ${s.a.org}`),
      );
      expect((files as { rows: { id: string }[] }).rows.map((r) => r.id)).toEqual([
        s.publishedFile,
      ]);
      for (const q of [
        sql`select 1 from objects where hash in (${s.unreleasedObject}, ${s.privateObject})`,
        sql`select 1 from commits where id = ${s.unreleasedCommit}`,
        sql`select 1 from provenance where id = ${s.unpublishedProvenance}`,
        sql`select 1 from refs where repository_id = ${s.publicRepo}`,
        sql`select 1 from draft_changes where repository_id = ${s.publicRepo}`,
        sql`select 1 from repositories where id in (${s.a.repo}, ${s.brainRepo})`,
        sql`select 1 from objects where repository_id in (${s.a.repo}, ${s.brainRepo})`,
        sql`select 1 from commits where repository_id in (${s.a.repo}, ${s.brainRepo})`,
        sql`select 1 from releases where repository_id in (${s.a.repo}, ${s.brainRepo})`,
      ])
        expect(await count(run, sql`select count(*)::int as n from (${q}) q`), reader.name).toBe(0);
    }
    // Shared with A's group: its active member B reads the release; invited D and stranger C do not.
    const sharedReleases = sql`select count(*)::int as n from releases where repository_id = ${s.sharedRepo}`;
    expect(await count(asActor(userOf(s.b)), sharedReleases)).toBe(1);
    expect(await count(asActor(userOf(s.c)), sharedReleases)).toBe(0);
    expect(await count(asActor(userOf(s.d)), sharedReleases)).toBe(0);
    // Inside A, everything is readable, including the company-private object.
    expect(
      await count(
        asActor(userOf(s.a)),
        sql`select count(*)::int as n from objects where repository_id = ${s.publicRepo}`,
      ),
    ).toBe(4);
  });

  describe('5. each CROSS_ORG_OPERATIONS entry can write its tables in its target organisation only, and nothing once the transaction ends', () => {
    /** Every write an operation does not list must be refused, even into its target organisation. */
    async function unlistedWritesRefused(
      run: (fn: (tx: Transaction) => Promise<unknown>) => Promise<unknown>,
      operation: CrossOrgOperationName,
      target: OrgFixture,
    ): Promise<string[]> {
      const writes = CROSS_ORG_OPERATIONS[operation].writes as Record<string, readonly string[]>;
      const failures: string[] = [];
      for (const table of [...TENANT_TABLES, ...PLATFORM_TABLES]) {
        if (!writes[table]?.includes('insert')) {
          const o = await attempt(run, insertQuery(table, ROWS[table]!(target)));
          if (o.ok) failures.push(`${operation}: ${table} insert allowed`);
        }
        if (!writes[table]?.includes('update') && TABLE_ISOLATION[table]!.orgColumns.length) {
          const o = await attempt(run, updateOwned(table, target.org));
          if (!refused(o)) failures.push(`${operation}: ${table} update changed ${o.rowCount}`);
        }
        if (TABLE_ISOLATION[table]!.orgColumns.length) {
          const o = await attempt(run, deleteOwned(table, target.org));
          if (!refused(o)) failures.push(`${operation}: ${table} delete removed ${o.rowCount}`);
        }
      }
      return failures;
    }

    it('contribution.deliver: objects, commits, refs and change requests of the target only', async () => {
      const actor = userOf(s.b);
      const deliver = asCrossOrg(actor, 'contribution.deliver', s.a.org);
      const changeRequest = randomUUID();
      const refName = `contribution/${changeRequest}`;
      const objectRow: Row = { ...ROWS.objects!(s.a), repository_id: s.publicRepo };
      const commitRow: Row = { ...ROWS.commits!(s.a), repository_id: s.publicRepo };
      const newHead = randomUUID();
      const changeRequestRow: Row = {
        ...ROWS.change_requests!(s.a),
        id: changeRequest,
        kind: 'contribution',
        target_repository_id: s.publicRepo,
        source_ref: refName,
        contributor_org_id: s.b.org,
        contributor_fork_id: s.forkRepo,
        created_by_id: s.b.user,
      };
      await deliver(async (tx) => {
        await tx.execute(insertQuery('change_requests', changeRequestRow));
        await tx.execute(insertQuery('objects', objectRow));
        await tx.execute(insertQuery('commits', commitRow));
        await tx.execute(
          insertQuery('refs', {
            repository_id: s.publicRepo,
            org_id: s.a.org,
            name: refName,
            kind: 'contribution',
            commit_id: commitRow.id,
          }),
        );
        const moved = await tx.execute(
          sql`update refs set commit_id = ${newHead} where repository_id = ${s.publicRepo}
                and name = ${refName} and commit_id = ${commitRow.id as string}`,
        );
        expect(moved.rowCount).toBe(1);
        const updated = await tx.execute(
          sql`update change_requests set head_commit_id = ${newHead} where id = ${changeRequest}`,
        );
        expect(updated.rowCount).toBe(1);
      });
      // The source organisation sees what was delivered.
      const run = asActor(userOf(s.a));
      expect(
        await count(run, sql`select count(*)::int as n from refs where name = ${refName}`),
      ).toBe(1);

      // Within the operation, only contribution-shaped rows of the target are allowed.
      const refusedRows: [string, Row][] = [
        ['refs', { ...ROWS.refs!(s.a), repository_id: s.publicRepo }],
        ['objects', { ...objectRow, hash: randomUUID(), published: true }],
        ['objects', { ...objectRow, hash: randomUUID(), company_private: true }],
        ['commits', { ...commitRow, id: randomUUID(), published: true }],
        [
          'change_requests',
          { ...changeRequestRow, id: randomUUID(), number: 7, contributor_org_id: s.c.org },
        ],
        ['change_requests', { ...changeRequestRow, id: randomUUID(), number: 8, kind: 'internal' }],
        // Another organisation's repository, while the target is A.
        ['objects', ROWS.objects!(s.c)],
        ['commits', ROWS.commits!(s.c)],
        ['change_requests', ROWS.change_requests!(s.c)],
      ];
      for (const [table, row] of refusedRows)
        expect((await attempt(deliver, insertQuery(table, row))).ok, table).toBe(false);
      // Another contributor's contribution ref, and A's own refs, cannot be moved.
      expect(
        refused(
          await attempt(
            deliver,
            sql`update refs set commit_id = commit_id where org_id = ${s.a.org} and name <> ${refName}`,
          ),
        ),
      ).toBe(true);
      expect(await unlistedWritesRefused(deliver, 'contribution.deliver', s.a)).toEqual([]);

      // Once the transaction has ended, the same writes are refused.
      const after = asActor(actor);
      expect(
        (await attempt(after, insertQuery('objects', { ...objectRow, hash: randomUUID() }))).ok,
      ).toBe(false);
      expect(
        refused(
          await attempt(after, sql`update refs set commit_id = commit_id where name = ${refName}`),
        ),
      ).toBe(true);
      expect(
        refused(
          await attempt(
            after,
            sql`update change_requests set title = 'x' where id = ${changeRequest}`,
          ),
        ),
      ).toBe(true);
    });

    it("contribution.comment: a comment on the contributor's own contribution only", async () => {
      const actor = userOf(s.b);
      const comment = asCrossOrg(actor, 'contribution.comment', s.a.org);
      const row: Row = {
        ...ROWS.review_comments!(s.a),
        change_request_id: s.contribution,
        contributor_org_id: s.b.org,
        author_id: s.b.user,
      };
      expect((await attempt(comment, insertQuery('review_comments', row))).ok).toBe(true);
      for (const bad of [
        { ...row, id: randomUUID(), change_request_id: s.a.changeRequest }, // not a contribution of B
        { ...row, id: randomUUID(), contributor_org_id: s.c.org },
        { ...ROWS.review_comments!(s.c), contributor_org_id: s.b.org }, // not the target
      ])
        expect((await attempt(comment, insertQuery('review_comments', bad))).ok).toBe(false);
      expect(await unlistedWritesRefused(comment, 'contribution.comment', s.a)).toEqual([]);
      expect(
        (
          await attempt(
            asActor(actor),
            insertQuery('review_comments', { ...row, id: randomUUID() }),
          )
        ).ok,
      ).toBe(false);
    });

    it('notification.deliver: notifications for members of the target only', async () => {
      const actor = userOf(s.b);
      const deliver = asCrossOrg(actor, 'notification.deliver', s.a.org);
      const row = ROWS.notifications!(s.a);
      expect((await attempt(deliver, insertQuery('notifications', row))).ok).toBe(true);
      for (const bad of [
        { ...ROWS.notifications!(s.a), user_id: s.b.user }, // not a member of A
        ROWS.notifications!(s.c), // not the target
      ])
        expect((await attempt(deliver, insertQuery('notifications', bad))).ok).toBe(false);
      expect(await unlistedWritesRefused(deliver, 'notification.deliver', s.a)).toEqual([]);
      // B cannot read what it delivered, and cannot deliver again once the transaction has ended.
      expect(
        await count(
          asActor(actor),
          sql`select count(*)::int as n from notifications where id = ${row.id as string}`,
        ),
      ).toBe(0);
      expect(
        (await attempt(asActor(actor), insertQuery('notifications', ROWS.notifications!(s.a)))).ok,
      ).toBe(false);
    });

    it('group.invite: an invitation into a group the actor owns, for the target only', async () => {
      const actor = userOf(s.a);
      const invite = asCrossOrg(actor, 'group.invite', s.c.org);
      const row = { group_id: s.a.group, org_id: s.c.org, status: 'invited', invited_by: s.a.user };
      expect((await attempt(invite, insertQuery('group_members', row))).ok).toBe(true);
      for (const bad of [
        { ...row, group_id: s.b.group }, // a group A does not own
        { ...row, group_id: s.a.group, org_id: s.operator.org }, // not the target
      ])
        expect((await attempt(invite, insertQuery('group_members', bad))).ok).toBe(false);
      const newGroup = randomUUID();
      await withActor(app.db, actor, (tx) =>
        tx.execute(insertQuery('groups', { ...ROWS.groups!(s.a), id: newGroup })),
      );
      expect(
        (
          await attempt(
            invite,
            insertQuery('group_members', { ...row, group_id: newGroup, status: 'active' }),
          )
        ).ok,
      ).toBe(false);
      expect(await unlistedWritesRefused(invite, 'group.invite', s.c)).toEqual([]);
      expect(
        (
          await attempt(
            asActor(actor),
            insertQuery('group_members', { ...row, group_id: newGroup }),
          )
        ).ok,
      ).toBe(false);
    });

    it('group.update-membership: the owner removes or re-invites a member of its own group only', async () => {
      const actor = userOf(s.a);
      const group = randomUUID();
      await withActor(app.db, actor, (tx) =>
        tx.execute(insertQuery('groups', { ...ROWS.groups!(s.a), id: group })),
      );
      const invite = asCrossOrg(actor, 'group.invite', s.c.org);
      const row = { group_id: group, org_id: s.c.org, status: 'invited', invited_by: s.a.user };
      expect((await attempt(invite, insertQuery('group_members', row))).ok).toBe(true);
      // The member declines, inside its own organisation.
      expect(
        (
          await attempt(
            asActor(userOf(s.c)),
            sql`update group_members set status = 'declined' where group_id = ${group} and org_id = ${s.c.org}`,
          )
        ).rowCount,
      ).toBe(1);
      const manage = asCrossOrg(actor, 'group.update-membership', s.c.org);
      const setStatus = (status: string, g: string = group, o: string = s.c.org) =>
        sql`update group_members set status = ${status} where group_id = ${g} and org_id = ${o}`;
      expect((await attempt(manage, setStatus('invited'))).rowCount).toBe(1); // re-invite
      expect((await attempt(manage, setStatus('removed'))).rowCount).toBe(1); // remove
      expect((await attempt(manage, setStatus('active'))).ok).toBe(false); // cannot make it active
      // Not in a group the actor does not own, and not for another organisation.
      expect((await attempt(manage, setStatus('removed', s.b.group, s.c.org))).rowCount).toBe(0);
      const other = asCrossOrg(actor, 'group.update-membership', s.b.org);
      expect((await attempt(other, setStatus('invited'))).rowCount).toBe(0);
      // Not without the operation.
      expect((await attempt(asActor(actor), setStatus('invited'))).rowCount).toBe(0);
      expect(await unlistedWritesRefused(manage, 'group.update-membership', s.c)).toEqual([]);
    });

    it('token.resolve: reads tokens, agents and members and records token use, nothing else', async () => {
      const tokens = await count(asTokenResolver, countAll('access_tokens'));
      expect(tokens).toBeGreaterThanOrEqual(5);
      expect(await count(asTokenResolver, countAll('agent_accounts'))).toBeGreaterThanOrEqual(5);
      expect(await count(asTokenResolver, countAll('member'))).toBeGreaterThanOrEqual(5);
      const used = await attempt(
        asTokenResolver,
        sql`update access_tokens set last_used_at = now() where token_hash = ${s.a.seeded.access_tokens!.token_hash as string}`,
      );
      expect(used).toMatchObject({ ok: true, rowCount: 1 });
      for (const table of TENANT_TABLES.filter(
        (t) => !['access_tokens', 'agent_accounts', 'member'].includes(t),
      ))
        expect(await count(asTokenResolver, countAll(table)), table).toBe(0);
      const failures: string[] = [];
      for (const f of [s.a, s.c])
        failures.push(...(await unlistedWritesRefused(asTokenResolver, 'token.resolve', f)));
      expect(failures).toEqual([]);
      // A user acting normally cannot use token.resolve's reach.
      expect(
        await count(
          asActor(userOf(s.c)),
          sql`select count(*)::int as n from access_tokens where org_id = ${s.a.org}`,
        ),
      ).toBe(0);
      const plain = await app.db.execute(countAll('access_tokens'));
      expect((plain.rows[0] as { n: number }).n).toBe(0);
    });

    it('covers every CROSS_ORG_OPERATIONS entry', () => {
      expect(Object.keys(CROSS_ORG_OPERATIONS).sort()).toEqual([
        'contribution.comment',
        'contribution.deliver',
        'group.invite',
        'group.update-membership',
        'notification.deliver',
        'token.resolve',
      ]);
    });
  });

  it('6. a company cannot change its own organization_platform or organization_limits row; an operator can', async () => {
    const company = asActor(userOf(s.a));
    for (const q of [
      sql`update organization_platform set is_operator = true where org_id = ${s.a.org}`,
      sql`update organization_platform set publisher_status = 'verified' where org_id = ${s.a.org}`,
      sql`update organization_limits set automation_runs_per_day = 1000000 where org_id = ${s.a.org}`,
      sql`delete from organization_limits where org_id = ${s.a.org}`,
      sql`delete from organization_platform where org_id = ${s.a.org}`,
    ])
      expect(refused(await attempt(company, q))).toBe(true);
    for (const table of ['organization_platform', 'organization_limits'])
      expect((await attempt(company, insertQuery(table, ROWS[table]!(s.a)))).ok, table).toBe(false);
    // A company can still change its own settings.
    expect(
      await attempt(
        company,
        sql`update organization_settings set publisher_bio = 'New' where org_id = ${s.a.org}`,
      ),
    ).toMatchObject({ ok: true, rowCount: 1 });

    const operator = asActor(userOf(s.operator));
    expect(
      await attempt(
        operator,
        sql`update organization_platform set publisher_status = 'verified' where org_id = ${s.a.org}`,
      ),
    ).toMatchObject({ ok: true, rowCount: 1 });
    expect(
      await attempt(
        operator,
        sql`update organization_limits set automation_runs_per_day = 50 where org_id = ${s.a.org}`,
      ),
    ).toMatchObject({ ok: true, rowCount: 1 });
    // Not even an operator changes its own platform row.
    expect(
      refused(
        await attempt(
          operator,
          sql`update organization_platform set is_operator = false where org_id = ${s.operator.org}`,
        ),
      ),
    ).toBe(true);
    // And an operator cannot write a company's settings or read its private content.
    expect(
      refused(
        await attempt(
          operator,
          sql`update organization_settings set publisher_bio = 'x' where org_id = ${s.a.org}`,
        ),
      ),
    ).toBe(true);
    expect(
      await count(
        operator,
        sql`select count(*)::int as n from repositories where id = ${s.a.repo}`,
      ),
    ).toBe(0);
  });

  it('6a. a user in an operator organisation can register a type: read its platform row, add an entry type, record its own audit row', async () => {
    const operator = userOf(s.operator);
    const type = ROWS.entry_types!(s.operator);
    await withActor(app.db, operator, async (tx) => {
      const platform = await tx.execute(
        sql`select is_operator from organization_platform where org_id = ${s.operator.org}`,
      );
      expect(platform.rows).toEqual([{ is_operator: true }]);
      await tx.execute(insertQuery('entry_types', { ...type, published_by: s.operator.user }));
      await tx.execute(
        insertQuery('audit_log', { ...ROWS.audit_log!(s.operator), action: 'type.register' }),
      );
    });
    expect(
      await count(
        asActor(userOf(s.c)),
        sql`select count(*)::int as n from entry_types where id = ${type.id as string}`,
      ),
    ).toBe(1);
    // A company that is not an operator cannot.
    expect(
      (await attempt(asActor(userOf(s.c)), insertQuery('entry_types', ROWS.entry_types!(s.c)))).ok,
    ).toBe(false);
  });

  it('7. a user who is not a member of the organisation in hub.org_id sees nothing', async () => {
    const agentOfA = s.a.agent;
    const outsiderOfA = await addPerson(owner.db, s.c.org, 'C colleague');
    const disabledAgent = randomUUID();
    await owner.db.execute(
      insertQuery('agent_accounts', {
        ...ROWS.agent_accounts!(s.a),
        id: disabledAgent,
        disabled_at: new Date().toISOString(),
      }),
    );
    const impostors: [string, ActorContext][] = [
      ['a member of C claiming A', userOf(s.c, s.a.org)],
      ['a new member of C claiming A', { kind: 'user', id: outsiderOfA, orgId: s.a.org }],
      ['an unknown user', { kind: 'user', id: randomUUID(), orgId: s.a.org }],
      ['an unknown organisation', { kind: 'user', id: s.a.user, orgId: randomUUID() }],
      [
        "A's agent acting for a non-member",
        { kind: 'agent', id: agentOfA, orgId: s.a.org, onBehalfOf: s.c.user },
      ],
      [
        "A's agent claiming C",
        { kind: 'agent', id: agentOfA, orgId: s.c.org, onBehalfOf: s.c.user },
      ],
      [
        "A's disabled agent",
        { kind: 'agent', id: disabledAgent, orgId: s.a.org, onBehalfOf: s.a.user },
      ],
      ['a system actor in no organisation', { kind: 'system', id: 'job', orgId: randomUUID() }],
    ];
    for (const [label, actor] of impostors) {
      const run = asActor(actor);
      for (const table of TENANT_TABLES)
        expect(await count(run, countAll(table)), `${label}: ${table}`).toBe(0);
      for (const table of ['repositories', 'objects', 'audit_log', 'notifications'])
        expect(
          (await attempt(run, insertQuery(table, ROWS[table]!(s.a)))).ok,
          `${label}: ${table}`,
        ).toBe(false);
    }
    // The genuine agent, acting for a member, sees A's rows.
    expect(
      await count(
        asActor({ kind: 'agent', id: agentOfA, orgId: s.a.org, onBehalfOf: s.a.user }),
        sql`select count(*)::int as n from repositories where org_id = ${s.a.org}`,
      ),
      // Four from the scenario and the base row, and the fork A reviews (change request 046).
    ).toBe(5);
  });

  it('8. the application role cannot disable row-level security', async () => {
    const statements = [
      'alter table repositories disable row level security',
      'alter table objects no force row level security',
      'drop policy repositories_select on repositories',
      'create policy everything on repositories for select to hub_app using (true)',
      'alter policy repositories_select on repositories using (true)',
      'alter table organization_platform owner to hub_app',
      'set role hub_owner',
      'set role hub_rls',
      'set role hub_auth',
      'create or replace function public.rls_org_id() returns text language sql as $$ select null::text $$',
      'alter function public.rls_is_operator() owner to hub_app',
    ];
    const c = new pg.Client({ connectionString: tdb.appUrl });
    await c.connect();
    try {
      for (const statement of statements)
        await expect(c.query(statement), statement).rejects.toThrow();
      // Turning row security off makes a protected query fail rather than bypass the policies.
      await c.query('set row_security = off');
      await expect(c.query('select * from repositories')).rejects.toThrow(/row-level security/);
      await c.query('reset row_security');
      const { rows } = await c.query<{ rolbypassrls: boolean }>(
        'select rolbypassrls from pg_roles where rolname = current_user',
      );
      expect(rows[0]!.rolbypassrls).toBe(false);
    } finally {
      await c.end();
    }
    // Inside withActor too.
    await expect(
      withActor(app.db, userOf(s.a), (tx) =>
        tx.execute(sql`alter table repositories disable row level security`),
      ),
    ).rejects.toThrow();
  });
});
