/**
 * core/reports (WP-30): who may save and read reports and send a run's messages, what a report
 * keeps as its sources, and isolation between organisations. People, automations and runs are set
 * up with the owner connection; everything under test runs as hub_app through the services.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, SourceRef } from '@hub/contracts';
import {
  NOTIFICATION_EVENT_LABELS,
  getNotificationPreferences,
  getReport,
  listNotifications,
  listReports,
  listRunSources,
  saveReport,
  sendRunEmail,
  sendRunMessage,
  updateNotificationPreferences,
} from '../src/index.js';
import { createHarness, type Harness } from './fixtures.js';

let h: Harness;
let orgId: string;
let otherOrgId: string;
let owner: Actor;
let editor: Actor;
let viewer: Actor;
let agent: Actor;
let outsider: Actor;
let liveRun: string;
let testRun: string;
let otherRun: string;

async function automationIn(org: string, createdBy: string): Promise<string> {
  const repositoryId = await h.createRepository(org, createdBy, { kind: 'brain' });
  const id = randomUUID();
  await h.owner.query(
    `insert into automations (id, org_id, repository_id, entry_id, name, state, created_by_kind, created_by_id)
     values ($1, $2, $3, $4, 'WP-30 Reports weekly check', 'active', 'user', $5)`,
    [id, org, repositoryId, randomUUID(), createdBy],
  );
  return id;
}

async function runOf(org: string, automationId: string, mode: 'live' | 'test', by: string) {
  const id = randomUUID();
  await h.owner.query(
    `insert into automation_runs (id, org_id, automation_id, mode, spec_commit_id, spec_hash, spec,
                                  trigger, started_by_kind, started_by_id, status)
     values ($1, $2, $3, $4, 'c', 'h', '{}', '{"kind":"manual"}', 'user', $5, 'running')`,
    [id, org, automationId, mode, by],
  );
  return id;
}

beforeAll(async () => {
  h = await createHarness();
  orgId = await h.createOrganisation({ name: 'WP-30 Reports Dairy' });
  otherOrgId = await h.createOrganisation({ name: 'WP-30 Reports Mill' });
  owner = await h.createMember(orgId, 'owner');
  editor = await h.createMember(orgId, 'editor');
  viewer = await h.createMember(orgId, 'viewer');
  const agentId = await h.createAgent(orgId, editor.id, 'editor');
  agent = { kind: 'agent', id: agentId, orgId, onBehalfOf: editor.id };
  outsider = await h.createMember(otherOrgId, 'owner');
  const automation = await automationIn(orgId, editor.id);
  liveRun = await runOf(orgId, automation, 'live', owner.id);
  testRun = await runOf(orgId, automation, 'test', editor.id);
  otherRun = await runOf(
    otherOrgId,
    await automationIn(otherOrgId, outsider.id),
    'live',
    outsider.id,
  );
});

afterAll(async () => {
  await h?.close();
});

const report = (runId: string, sources: SourceRef[] = []) => ({
  runId,
  title: 'Weekly check',
  sections: [{ heading: 'Result', body: { total: 3 } }],
  sources,
});

describe('reports', () => {
  it('a live run saves a report with the sources it was given and those its steps recorded', async () => {
    const statedAt = new Date().toISOString();
    await h.owner.query(
      `insert into automation_run_steps (run_id, org_id, step_id, status, record)
       values ($1, $2, 'earlier', 'succeeded', $3)`,
      [
        liveRun,
        orgId,
        JSON.stringify({
          stepId: 'earlier',
          attempt: 1,
          status: 'succeeded',
          sources: [{ kind: 'person', userId: viewer.id, statedAt }],
        }),
      ],
    );
    expect(await listRunSources(h.db, viewer, { runId: liveRun })).toEqual([
      { kind: 'person', userId: viewer.id, statedAt },
    ]);
    const given: SourceRef = { kind: 'run', runId: liveRun, stepId: 'summarise' };
    const saved = await saveReport(h.db, editor, report(liveRun, [given, given]));
    expect(saved).toMatchObject({
      orgId,
      runId: liveRun,
      title: 'Weekly check',
      sections: [{ heading: 'Result', body: { total: 3 } }],
      sources: [given, { kind: 'person', userId: viewer.id, statedAt }],
    });
    const read = await getReport(h.db, viewer, { reportId: saved.id });
    expect(read.resolvedSources.map((s) => s.accessible)).toEqual([true, true]);
    expect(read.sections[0]!.aiGenerated).toBe(false);
    const audit = await h.auditRows({ action: 'automation.run-manual', actorId: editor.id });
    expect(audit.at(-1)).toMatchObject({ resource_kind: 'automation-run', result: 'allowed' });
  });

  it('a source the organisation cannot open is refused', async () => {
    const foreign: SourceRef = { kind: 'run', runId: otherRun };
    await expect(saveReport(h.db, owner, report(liveRun, [foreign]))).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: {
        issues: [expect.objectContaining({ field: '/sources/0', code: 'invalid-reference' })],
      },
    });
    await expect(
      saveReport(h.db, owner, report(liveRun, [{ kind: 'nothing' } as unknown as SourceRef])),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('only people who may run automations save, tell and send; viewers read', async () => {
    await expect(saveReport(h.db, viewer, report(liveRun))).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    await expect(saveReport(h.db, agent, report(liveRun))).rejects.toMatchObject({
      code: 'AGENT_NOT_ALLOWED',
    });
    await expect(
      sendRunMessage(h.db, viewer, {
        runId: liveRun,
        recipients: { roles: ['owner'] },
        message: 'Hi',
      }),
    ).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(
      sendRunEmail(h.db, agent, {
        runId: liveRun,
        addresses: ['wp30-reports-agent@example.test'],
        subject: 'Hi',
        body: 'Hi',
      }),
    ).rejects.toMatchObject({ code: 'AGENT_NOT_ALLOWED' });
    const page = await listReports(h.db, viewer, {});
    expect(page.items.length).toBeGreaterThan(0);
  });

  it('a test run saves, tells and sends nothing', async () => {
    for (const result of await Promise.allSettled([
      saveReport(h.db, editor, report(testRun)),
      sendRunMessage(h.db, editor, {
        runId: testRun,
        recipients: { roles: ['owner'] },
        message: 'Hi',
      }),
      sendRunEmail(h.db, editor, {
        runId: testRun,
        addresses: ['wp30-reports-test@example.test'],
        subject: 'Hi',
        body: 'Hi',
      }),
    ]))
      expect(result).toMatchObject({ status: 'rejected', reason: { code: 'FORBIDDEN' } });
    const rows = await h.owner.query(`select id from reports where run_id = $1`, [testRun]);
    expect(rows.rows).toEqual([]);
  });

  it("another organisation's runs and reports are not found", async () => {
    const mine = await saveReport(h.db, owner, report(liveRun));
    await expect(getReport(h.db, outsider, { reportId: mine.id })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    await expect(listReports(h.db, outsider, { orgId })).rejects.toMatchObject({
      code: 'NOT_FOUND',
    });
    expect((await listReports(h.db, outsider, {})).items).toEqual([]);
    for (const result of await Promise.allSettled([
      saveReport(h.db, outsider, report(liveRun)),
      saveReport(h.db, owner, report(otherRun)),
      listRunSources(h.db, outsider, { runId: liveRun }),
      sendRunMessage(h.db, outsider, {
        runId: liveRun,
        recipients: { roles: ['owner'] },
        message: 'Hi',
      }),
    ]))
      expect(result).toMatchObject({ status: 'rejected', reason: { code: 'NOT_FOUND' } });
  });

  it('messages go to members only, and to somebody', async () => {
    const sent = await sendRunMessage(h.db, owner, {
      runId: liveRun,
      recipients: { roles: ['viewer'], userIds: [editor.id] },
      message: 'Stock is low.',
    });
    expect(sent.recipients.sort()).toEqual([viewer.id, editor.id].sort());
    await expect(
      sendRunMessage(h.db, owner, {
        runId: liveRun,
        recipients: { userIds: [outsider.id] },
        message: 'Stock is low.',
      }),
    ).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
      details: { issues: [expect.objectContaining({ field: '/recipients/userIds/0' })] },
    });
    await expect(
      sendRunMessage(h.db, owner, {
        runId: liveRun,
        recipients: { roles: ['admin'] },
        message: 'Hi',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      sendRunEmail(h.db, owner, {
        runId: liveRun,
        addresses: ['not an address'],
        subject: 'Hi',
        body: 'Hi',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it("a run's message is the C9 event automation.message: settings apply and it opens the run (change request 028 A)", async () => {
    const automationId = (
      await h.owner.query<{ automation_id: string }>(
        `select automation_id from automation_runs where id = $1`,
        [liveRun],
      )
    ).rows[0]!.automation_id;
    const admin = await h.createMember(orgId, 'admin');
    // The admin turns these messages off in the inbox; the owner keeps the default.
    await updateNotificationPreferences(h.db, admin, {
      preferences: [{ event: 'automation.message', channel: 'in-app', enabled: false }],
    });
    expect(NOTIFICATION_EVENT_LABELS['automation.message'].label).toBe('Messages from automations');
    expect(
      (await getNotificationPreferences(h.db, admin, {})).preferences.filter(
        (p) => p.event === 'automation.message',
      ),
    ).toEqual([
      { event: 'automation.message', channel: 'in-app', enabled: false },
      { event: 'automation.message', channel: 'email', enabled: false },
    ]);

    // The run's own person (the owner) is named, so is told: the step names exactly who.
    const sent = await sendRunMessage(h.db, owner, {
      runId: liveRun,
      recipients: { roles: ['admin', 'owner'] },
      message: '  Order more milk.  ',
    });
    expect(sent.recipients.sort()).toEqual([admin.id, owner.id].sort());
    const rows = await h.owner.query<{ user_id: string; event: string; title: string }>(
      `select user_id, event, title from notifications
        where subject_id = $1 and event = 'automation.message' and title like '%milk%'`,
      [liveRun],
    );
    expect(rows.rows).toEqual([
      {
        user_id: owner.id,
        event: 'automation.message',
        title: 'WP-30 Reports weekly check: Order more milk.',
      },
    ]);
    const inbox = await listNotifications(h.db, owner, {});
    const item = inbox.items.find((n) => n.title.endsWith('Order more milk.'));
    expect(item).toMatchObject({
      event: 'automation.message',
      subject: { kind: 'automation-run', id: liveRun },
      link: `/automations/${automationId}/runs/${liveRun}`,
    });
    // Nothing is stored under the event that described a finished run any more.
    expect(
      (
        await h.owner.query(
          `select count(*)::int as n from notifications
            where subject_id = $1 and event = 'automation.run-succeeded'`,
          [liveRun],
        )
      ).rows[0].n,
    ).toBe(0);
  });

  it('reports are read with report.view; emails reach members holding roles (change request 028 B, C)', async () => {
    const mine = await saveReport(h.db, owner, report(liveRun));
    await getReport(h.db, viewer, { reportId: mine.id });
    const audit = await h.owner.query<{ action: string }>(
      `select action from audit_log where resource_id = $1 and actor_id = $2 order by id desc limit 1`,
      [mine.id, viewer.id],
    );
    expect(audit.rows[0]?.action).toBe('report.view');
    // Roles are accepted and found in core; nobody holding them is VALIDATION_FAILED.
    await expect(
      sendRunEmail(h.db, owner, {
        runId: liveRun,
        roles: ['approver'],
        subject: 'Hi',
        body: 'Hi',
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });

  it('lists reports newest first, a page at a time, and one run at a time', async () => {
    for (const title of ['First', 'Second', 'Third'])
      await saveReport(h.db, owner, { ...report(liveRun), title });
    const first = await listReports(h.db, viewer, { limit: 2 });
    expect(first.items).toHaveLength(2);
    expect(first.nextCursor).toEqual(expect.any(String));
    const rest = await listReports(h.db, viewer, { limit: 200, cursor: first.nextCursor });
    const all = [...first.items, ...rest.items];
    expect(new Set(all.map((r) => r.id)).size).toBe(all.length);
    const times = all.map((r) => r.createdAt);
    expect([...times].sort().reverse()).toEqual(times);
    expect(all.slice(0, 3).map((r) => r.title)).toEqual(['Third', 'Second', 'First']);
    expect((await listReports(h.db, viewer, { runId: testRun })).items).toEqual([]);
    await expect(listReports(h.db, viewer, { cursor: 'nonsense' })).rejects.toMatchObject({
      code: 'VALIDATION_FAILED',
    });
  });
});
