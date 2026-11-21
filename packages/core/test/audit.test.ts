/** Acceptance test 2: the audit log is append-only for every role. */
import { sql } from 'drizzle-orm';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '@hub/contracts';
import { migrate, withActor } from '@hub/db';
import { recordAudit } from '../src/index.js';
import { createHarness, type Harness } from './fixtures.js';

let h: Harness;
let orgId: string;
let member: Actor;

beforeAll(async () => {
  h = await createHarness();
  orgId = await h.createOrganisation();
  member = await h.createMember(orgId, 'admin');
});

afterAll(async () => {
  await h.close();
});

async function refusedAs(url: string, statement: string): Promise<string | null> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    await client.query(statement);
    return null;
  } catch (error) {
    return (error as Error).message;
  } finally {
    await client.end();
  }
}

describe('audit log', () => {
  it('2. audit rows cannot be updated, deleted or truncated, by hub_app or hub_owner', async () => {
    const id = await withActor(h.db, member, (tx) =>
      recordAudit(tx, {
        actor: member,
        action: 'org.update',
        resourceKind: 'org',
        resourceId: orgId,
        result: 'allowed',
        details: { field: 'name' },
      }),
    );
    expect(id).toBeGreaterThan(0);

    const statements = [
      `update audit_log set action = 'org.delete'`,
      `update audit_log set result = 'denied' where id = ${id}`,
      `update audit_log set action = action where false`,
      `delete from audit_log`,
      `delete from audit_log where id = ${id}`,
      `truncate audit_log`,
    ];
    for (const statement of statements) {
      expect(await refusedAs(h.tdb.appUrl, statement), `hub_app: ${statement}`).not.toBeNull();
      const asOwner = await refusedAs(h.tdb.ownerUrl, statement);
      expect(asOwner, `hub_owner: ${statement}`).toMatch(/append-only/);
    }
    // Inside withActor, as a member of the organisation, too.
    await expect(
      withActor(h.db, member, (tx) => tx.execute(sql`update audit_log set action = action`)),
    ).rejects.toThrow();

    const rows = await h.auditRows({ actorId: member.id });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      org_id: orgId,
      actor_kind: 'user',
      action: 'org.update',
      result: 'allowed',
      details: { field: 'name' },
    });
  });

  it('the append-only guard is a trigger that survives migrating again', async () => {
    await migrate(h.tdb.ownerUrl);
    const triggers = await h.owner.query<{ tgname: string }>(
      `select tgname from pg_trigger where tgrelid = 'public.audit_log'::regclass and not tgisinternal
       order by tgname`,
    );
    expect(triggers.rows.map((r) => r.tgname)).toEqual([
      'audit_log_append_only',
      'audit_log_no_truncate',
    ]);
    expect(await refusedAs(h.tdb.ownerUrl, 'truncate audit_log')).toMatch(/append-only/);
  });

  it('records agents with the person they act for, and only in the actor’s own organisation', async () => {
    const agentId = await h.createAgent(orgId, member.id, 'editor');
    const agent: Actor = { kind: 'agent', id: agentId, orgId, onBehalfOf: member.id };
    await withActor(h.db, agent, (tx) =>
      recordAudit(tx, {
        actor: agent,
        action: 'draft.create',
        resourceKind: 'draft',
        result: 'allowed',
      }),
    );
    expect(await h.auditRows({ actorId: agentId })).toMatchObject([
      { org_id: orgId, actor_kind: 'agent', actor_id: agentId, on_behalf_of: member.id },
    ]);
    // Platform-level rows (no organisation) are for operators only.
    await expect(
      withActor(h.db, member, (tx) =>
        recordAudit(tx, {
          actor: member,
          action: 'operator.view-audit',
          resourceKind: 'platform',
          result: 'allowed',
          platform: true,
        }),
      ),
    ).rejects.toThrow();
  });
});
