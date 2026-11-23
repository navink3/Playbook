/**
 * Change request 027 A and B (C8 1.4.0, migration 0001): the organisation's pause switch in
 * organization_settings and why an automation is paused, under the row-level security the tables
 * already have: an organisation sets only its own switch.
 */
import { randomUUID } from 'node:crypto';
import { eq } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PAUSED_REASONS } from '@hub/contracts';
import { createDatabase, withActor } from '../src/client/index.js';
import { organizationSettings } from '../src/schema/index.js';
import { createTestDatabase, type TestDatabase } from '../src/testing.js';

describe('C8 1.4.0: the organisation pause switch and paused reasons (change request 027)', () => {
  let tdb: TestDatabase;
  let owner: pg.Client;
  let app: ReturnType<typeof createDatabase>;
  const orgA = randomUUID();
  const orgB = randomUUID();
  const person = randomUUID();

  beforeAll(async () => {
    tdb = await createTestDatabase();
    owner = new pg.Client({ connectionString: tdb.ownerUrl });
    await owner.connect();
    for (const id of [orgA, orgB])
      await owner.query(`insert into organization (id, name, slug) values ($1, $2, $3)`, [
        id,
        `Org ${id.slice(0, 6)}`,
        `org-${id}`,
      ]);
    await owner.query(`insert into "user" (id, name, email) values ($1, 'Pat', $2)`, [
      person,
      `${person}@example.test`,
    ]);
    await owner.query(
      `insert into member (organization_id, user_id, role) values ($1, $2, 'owner')`,
      [orgA, person],
    );
    await owner.query(`insert into organization_settings (org_id) values ($1)`, [orgB]);
    app = createDatabase(tdb.appUrl, { max: 2 });
  });

  afterAll(async () => {
    await app?.close();
    await owner?.end();
    await tdb?.drop();
  });

  it('adds the columns, with the paused-by person a real user and only known reasons stored', async () => {
    const { rows } = await owner.query<{
      table_name: string;
      column_name: string;
      data_type: string;
    }>(
      `select table_name, column_name, data_type from information_schema.columns
        where (table_name = 'organization_settings' and column_name like 'automations_paused%')
           or (table_name = 'automations' and column_name = 'paused_reason')
        order by table_name, column_name`,
    );
    expect(rows).toEqual([
      { table_name: 'automations', column_name: 'paused_reason', data_type: 'text' },
      {
        table_name: 'organization_settings',
        column_name: 'automations_paused_at',
        data_type: 'timestamp with time zone',
      },
      {
        table_name: 'organization_settings',
        column_name: 'automations_paused_by',
        data_type: 'text',
      },
    ]);
    await expect(
      owner.query(
        `insert into organization_settings (org_id, automations_paused_at, automations_paused_by)
         values ($1, now(), $2)`,
        [orgA, randomUUID()],
      ),
    ).rejects.toThrow(/foreign key/);

    const repository = randomUUID();
    await owner.query(
      `insert into repositories (id, org_id, kind, slug, name, created_by)
       values ($1, $2, 'brain', $3, 'Brain', $4)`,
      [repository, orgA, `brain-${repository}`, person],
    );
    const insert = (reason: string | null) =>
      owner.query(
        `insert into automations (id, org_id, repository_id, entry_id, name, state, paused_reason,
           created_by_kind, created_by_id)
         values ($1, $2, $3, $4, 'Check', 'paused', $5, 'user', $6)`,
        [randomUUID(), orgA, repository, randomUUID(), reason, person],
      );
    for (const reason of [...PAUSED_REASONS, null]) await insert(reason);
    await expect(insert('because')).rejects.toThrow(/automations_paused_reason_check/);
  });

  it("an organisation sets its own switch, and never another organisation's", async () => {
    const actor = { kind: 'user' as const, id: person, orgId: orgA };
    const s = organizationSettings;
    await withActor(app.db, actor, (tx) =>
      tx
        .insert(s)
        .values({
          orgId: orgA,
          automationsPausedAt: new Date().toISOString(),
          automationsPausedBy: person,
        })
        .onConflictDoUpdate({
          target: s.orgId,
          set: { automationsPausedAt: new Date().toISOString(), automationsPausedBy: person },
        }),
    );
    const changed = await withActor(app.db, actor, (tx) =>
      tx
        .update(s)
        .set({ automationsPausedAt: new Date().toISOString() })
        .where(eq(s.orgId, orgB))
        .returning({ orgId: s.orgId }),
    );
    expect(changed).toEqual([]);
    const { rows } = await owner.query(
      `select org_id, automations_paused_at is not null as paused, automations_paused_by
         from organization_settings order by org_id = $1 desc`,
      [orgA],
    );
    expect(rows).toEqual([
      { org_id: orgA, paused: true, automations_paused_by: person },
      { org_id: orgB, paused: false, automations_paused_by: null },
    ]);
  });
});
