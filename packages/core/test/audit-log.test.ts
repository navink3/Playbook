/**
 * An organisation reads its own audit log (queryAuditLog, the permission matrix audit.view).
 * Against real PostgreSQL as hub_app; the rows are written with the owner connection so each test
 * knows exactly what is there.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '@playbook/contracts';
import { queryAuditLog } from '../src/index.js';
import { createHarness, expectPlaybookError, type Harness } from './fixtures.js';

let h: Harness;
let orgId: string;
let otherOrgId: string;
let owner: Actor;
let admin: Actor;

/** Writes one audit row directly, as the owner connection, and returns its id. */
async function row(
  org: string | null,
  action: string,
  actorId: string,
  at = new Date().toISOString(),
): Promise<number> {
  const result = await h.owner.query<{ id: string }>(
    `insert into audit_log (org_id, actor_kind, actor_id, action, resource_kind, resource_id, result, details, created_at)
     values ($1, 'user', $2, $3, 'repository', 'r-1', 'allowed', '{"note":"x"}', $4) returning id`,
    [org, actorId, action, at],
  );
  return Number(result.rows[0]!.id);
}

beforeAll(async () => {
  h = await createHarness();
  orgId = await h.createOrganisation({ name: 'Audited Ltd' });
  otherOrgId = await h.createOrganisation({ name: 'Neighbour Ltd' });
  owner = await h.createMember(orgId, 'owner');
  admin = await h.createMember(orgId, 'admin');
  await row(orgId, 'repo.create', owner.id, '2026-01-10T09:00:00.000Z');
  await row(orgId, 'automation.approve', admin.id, '2026-02-10T09:00:00.000Z');
  await row(orgId, 'automation.approve', owner.id, '2026-03-10T09:00:00.000Z');
  await row(otherOrgId, 'automation.approve', 'neighbour', '2026-03-11T09:00:00.000Z');
  await row(null, 'operator.set-limits', 'operator', '2026-03-12T09:00:00.000Z');
});
afterAll(async () => {
  await h?.close();
});

describe('an organisation reads its own audit log', () => {
  it("owners and admins read their organisation's rows only, newest first", async () => {
    for (const actor of [owner, admin]) {
      const page = await queryAuditLog(h.db, actor, { organizationId: orgId, limit: 200 });
      const mine = page.items.filter((e) => e.action !== 'audit.view');
      expect(mine.map((e) => e.action)).toEqual([
        'automation.approve',
        'automation.approve',
        'repo.create',
      ]);
      expect(page.items.every((e) => e.actor.orgId === orgId)).toBe(true);
      // Never a neighbour's row or a platform row.
      expect(JSON.stringify(page)).not.toContain('neighbour');
      expect(JSON.stringify(page)).not.toContain('operator.set-limits');
      expect(mine[0]).toMatchObject({
        actor: { kind: 'user', id: owner.id, orgId },
        resourceKind: 'repository',
        resourceId: 'r-1',
        result: 'allowed',
        details: { note: 'x' },
        at: '2026-03-10T09:00:00.000Z',
      });
    }
  });

  it('filters by action and by time, and pages with a cursor', async () => {
    const approvals = await queryAuditLog(h.db, owner, {
      organizationId: orgId,
      action: 'automation.approve',
    });
    expect(approvals.items.map((e) => e.actor.id)).toEqual([owner.id, admin.id]);
    const since = await queryAuditLog(h.db, owner, {
      organizationId: orgId,
      action: 'automation.approve',
      since: '2026-03-01T00:00:00.000Z',
    });
    expect(since.items.map((e) => e.actor.id)).toEqual([owner.id]);
    const first = await queryAuditLog(h.db, owner, {
      organizationId: orgId,
      action: 'automation.approve',
      limit: 1,
    });
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).toBeTruthy();
    const second = await queryAuditLog(h.db, owner, {
      organizationId: orgId,
      action: 'automation.approve',
      limit: 1,
      cursor: first.nextCursor!,
    });
    expect(second.items.map((e) => e.actor.id)).toEqual([admin.id]);
    expect(second.nextCursor).toBeUndefined();
    const bad = await expectPlaybookError(
      queryAuditLog(h.db, owner, { organizationId: orgId, cursor: 'not-a-cursor' }),
      'VALIDATION_FAILED',
    );
    expect(bad.details?.issues?.[0]?.field).toBe('/cursor');
  });

  it('approvers, editors, viewers, AI agents and other organisations get NOT_FOUND, and each refusal is recorded', async () => {
    for (const role of ['approver', 'editor', 'viewer'] as const) {
      const person = await h.createMember(orgId, role);
      await expectPlaybookError(
        queryAuditLog(h.db, person, { organizationId: orgId }),
        'NOT_FOUND',
      );
    }
    const agentId = await h.createAgent(orgId, owner.id, 'editor');
    await expectPlaybookError(
      queryAuditLog(
        h.db,
        { kind: 'agent', id: agentId, orgId, onBehalfOf: owner.id },
        { organizationId: orgId },
      ),
      'NOT_FOUND',
    );
    const neighbourOwner = await h.createMember(otherOrgId, 'owner');
    await expectPlaybookError(
      queryAuditLog(h.db, neighbourOwner, { organizationId: orgId }),
      'NOT_FOUND',
    );
    const denied = (await h.auditRows({ action: 'audit.view' })).filter(
      (r) => r.result === 'denied',
    );
    expect(denied.length).toBeGreaterThanOrEqual(5);
  });

  it('reading the log is itself recorded', async () => {
    await queryAuditLog(h.db, admin, { organizationId: orgId });
    const views = await h.auditRows({ action: 'audit.view', actorId: admin.id });
    expect(views.some((r) => r.result === 'allowed' && r.org_id === orgId)).toBe(true);
  });
});
