/**
 * The automation life cycle (lifecycle, automation.*), against real PostgreSQL as hub_app.
 * Automations are built in a playbook fork by h.outside (a company) and in the Company Brain,
 * through core services only. Test runs are taken to the end by the real runner (@playbook/automation
 * createRunner with the built-in steps), as the worker would.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, AutomationSpec, Step } from '@playbook/contracts';
import { withActor } from '@playbook/db';
import {
  builtInStepExecutors,
  createRunner,
  createStepServices,
  type AnyStepExecutor,
} from '@playbook/automation';
import {
  activateAutomation,
  applyUpdate,
  approveAutomation,
  createAutomation,
  getAutomation,
  getEntryHistory,
  listAutomationVersions,
  pauseAutomation,
  previewUpdate,
  readSpecAt,
  scheduleOf,
  specHash,
  startRun,
  stopJobQueue,
  testRunAutomation,
  updateAutomationSpec,
  type AutomationView,
} from '../src/index.js';
import { expectPlaybookError } from './fixtures.js';
import { edit, fork, principle, publishSource, release, step } from './forks-fixtures.js';
import {
  createRepositoryHarness,
  type Organisation,
  type RepositoryHarness,
} from './repositories-fixtures.js';

let h: RepositoryHarness;
/** A private repository of h.org's to hold its automations. */
let home: string;

beforeAll(async () => {
  h = await createRepositoryHarness();
  home = (await h.newRepository(h.org.owner, { name: 'Finance automations' })).id;
});
afterAll(async () => {
  if (h) await stopJobQueue(h.db);
  await h?.close();
});

// ------------------------------------------------------------ helpers

const calc = (id: string, expression: string): Step =>
  ({ id, kind: 'calculate', label: `Work out ${id}`, config: { expression } }) as Step;
const tell = (id: string, message: string): Step =>
  ({
    id,
    kind: 'notify',
    label: `Tell the team (${id})`,
    config: { recipients: { roles: ['owner'] }, message },
  }) as Step;

function workflow(name: string, extra: Partial<AutomationSpec> = {}): AutomationSpec {
  return {
    specVersion: 1,
    name,
    trigger: { kind: 'manual' },
    inputs: [],
    steps: [calc('total', '1200 + 300'), tell('tell', 'The totals are ready.')],
    ...extra,
  };
}

const runner = createRunner({
  executors: builtInStepExecutors() as AnyStepExecutor[],
  createServices: (db, actor, run) => createStepServices(db, actor, run),
});

/** Takes a run as far as it goes, as the worker would. */
async function finish(orgId: string, runId: string): Promise<string> {
  const result = await runner.advance(h.db, { orgId, runId });
  return result.outcome;
}

/** A test run of the automation as it stands, taken to the end. */
async function tested(actor: Actor, automationId: string): Promise<string> {
  const run = await testRunAutomation(h.db, actor, { automationId });
  expect(run).toMatchObject({ mode: 'test', status: 'queued' });
  expect(await finish(actor.orgId, run.id)).toBe('succeeded');
  return run.id;
}

/** Built by the organisation's editor, tested, approved by its approver and switched on. */
async function active(
  org: Organisation,
  repositoryId: string,
  spec: AutomationSpec,
): Promise<AutomationView> {
  const created = await createAutomation(h.db, org.editor, {
    repositoryId,
    name: spec.name,
    spec,
  });
  await tested(org.editor, created.id);
  await approveAutomation(h.db, org.approver, { automationId: created.id });
  return activateAutomation(h.db, org.approver, { automationId: created.id });
}

const state = async (actor: Actor, automationId: string) =>
  (await getAutomation(h.db, actor, { automationId })).state;

// ------------------------------------------------------------ acceptance

describe('automation life cycle: acceptance', () => {
  it('Activation without a test run and an approval is refused', async () => {
    const spec = workflow('Weekly totals');
    const created = await createAutomation(h.db, h.org.editor, {
      repositoryId: home,
      name: 'Weekly totals',
      description: 'Adds up the week.',
      spec,
    });
    expect(created).toMatchObject({
      state: 'draft',
      repositoryId: home,
      spec,
      specHash: specHash(spec),
      changedSinceApproval: false,
      generated: false,
      createdBy: { kind: 'user', id: h.org.editor.id },
    });
    const id = created.id;

    // A draft: no test run, no approval.
    let refused = await expectPlaybookError(
      activateAutomation(h.db, h.org.approver, { automationId: id }),
      'AUTOMATION_NOT_APPROVED',
    );
    expect(refused.message).toBe(
      'This automation needs a test run and an approval before it can be switched on.',
    );
    refused = await expectPlaybookError(
      approveAutomation(h.db, h.org.approver, { automationId: id }),
      'TEST_RUN_REQUIRED',
    );
    expect(refused.message).toBe('Run a test of this automation before asking for approval.');
    await expectPlaybookError(
      startRun(h.db, h.org.editor, { automationId: id, mode: 'live' }),
      'AUTOMATION_NOT_APPROVED',
    );

    // A test run that has not finished yet does not count.
    const run = await testRunAutomation(h.db, h.org.editor, { automationId: id });
    refused = await expectPlaybookError(
      approveAutomation(h.db, h.org.approver, { automationId: id }),
      'TEST_RUN_REQUIRED',
    );
    expect(refused.message).toMatch(/has not finished yet/);
    expect(await finish(h.org.id, run.id)).toBe('succeeded');

    // Tested: ready for approval, still not allowed to run or be switched on.
    const ready = await getAutomation(h.db, h.org.viewer, { automationId: id });
    expect(ready).toMatchObject({
      state: 'tested',
      testedVersionId: created.versionId,
      lastTestRun: { id: run.id, status: 'succeeded', specHash: specHash(spec) },
    });
    refused = await expectPlaybookError(
      activateAutomation(h.db, h.org.approver, { automationId: id }),
      'AUTOMATION_NOT_APPROVED',
    );
    expect(refused.message).toBe('This automation needs an approval before it can be switched on.');
    await expectPlaybookError(
      startRun(h.db, h.org.editor, { automationId: id, mode: 'live' }),
      'AUTOMATION_NOT_APPROVED',
    );

    // Approved by an approver who did not build it: the tested version and its hash.
    const approved = await approveAutomation(h.db, h.org.approver, { automationId: id });
    expect(approved).toMatchObject({
      state: 'approved',
      approvedVersionId: created.versionId,
      approvedSpecHash: specHash(spec),
      approvedBy: h.org.approver.id,
    });
    await expectPlaybookError(
      startRun(h.db, h.org.editor, { automationId: id, mode: 'live' }),
      'AUTOMATION_NOT_APPROVED',
    );
    // Switching on needs automation.activate: an editor cannot.
    await expectPlaybookError(
      activateAutomation(h.db, h.org.editor, { automationId: id }),
      'FORBIDDEN',
    );

    const on = await activateAutomation(h.db, h.org.approver, { automationId: id });
    expect(on).toMatchObject({ state: 'active', activatedBy: h.org.approver.id });
    // Now, and only now, a live run executes the approved version.
    const live = await startRun(h.db, h.org.editor, { automationId: id, mode: 'live' });
    expect(live).toMatchObject({
      mode: 'live',
      specCommitId: created.versionId,
      specHash: specHash(spec),
    });
    expect(await finish(h.org.id, live.id)).toBe('succeeded');

    // A failed test run never makes an automation ready for approval.
    const failing = await createAutomation(h.db, h.org.editor, {
      repositoryId: home,
      name: 'Broken figures',
      spec: workflow('Broken figures', { steps: [calc('total', '$number("not a number")')] }),
    });
    const failed = await testRunAutomation(h.db, h.org.editor, { automationId: failing.id });
    expect(await finish(h.org.id, failed.id)).toBe('failed');
    expect(await state(h.org.editor, failing.id)).toBe('draft');
    refused = await expectPlaybookError(
      approveAutomation(h.db, h.org.approver, { automationId: failing.id }),
      'TEST_RUN_REQUIRED',
    );
    expect(refused.message).toMatch(/did not complete/);

    // Every refusal is in the audit log.
    const denied = await h.auditRows({ action: 'automation.activate' });
    expect(denied.filter((r) => r.resource_id === id && r.result !== 'allowed')).toHaveLength(3);
  });

  it('Editing an active automation deactivates it', async () => {
    const spec = workflow('Hourly cash check', {
      trigger: { kind: 'schedule', cron: '0 * * * *', timezone: 'Europe/London' },
    });
    const on = await active(h.org, home, spec);
    expect(on.state).toBe('active');
    expect(await scheduleOf(h.db, on.id)).toEqual({ cron: '0 * * * *', timezone: 'Europe/London' });
    // A live run is queued before the edit.
    const queued = await startRun(h.db, h.org.editor, { automationId: on.id, mode: 'live' });

    // The same workflow again is not an edit.
    const same = await updateAutomationSpec(h.db, h.org.editor, { automationId: on.id, spec });
    expect(same).toMatchObject({ state: 'active', versionId: on.versionId });

    const changed: AutomationSpec = {
      ...spec,
      steps: [calc('total', '1200 + 400'), tell('tell', 'The totals are ready.')],
    };
    const edited = await updateAutomationSpec(h.db, h.org.editor, {
      automationId: on.id,
      spec: changed,
      message: 'Counted the extra invoice',
    });
    expect(edited).toMatchObject({
      state: 'draft',
      invalidatedReason: 'edited',
      spec: changed,
      specHash: specHash(changed),
      changedSinceApproval: false,
    });
    expect(edited.versionId).not.toBe(on.versionId);
    expect(edited.approvedVersionId).toBeUndefined();
    expect(edited.activatedBy).toBeUndefined();

    // Switched off: no schedule, no live run, and the run queued before stops.
    expect(await scheduleOf(h.db, on.id)).toBeNull();
    await expectPlaybookError(
      startRun(h.db, h.org.editor, { automationId: on.id, mode: 'live' }),
      'AUTOMATION_NOT_APPROVED',
    );
    expect(await finish(h.org.id, queued.id)).toBe('failed');
    await expectPlaybookError(
      activateAutomation(h.db, h.org.approver, { automationId: on.id }),
      'AUTOMATION_NOT_APPROVED',
    );

    // Back on only after a new test run and approval, of the new version.
    await tested(h.org.editor, on.id);
    const again = await approveAutomation(h.db, h.org.approver, { automationId: on.id });
    expect(again).toMatchObject({
      approvedVersionId: edited.versionId,
      approvedSpecHash: specHash(changed),
    });
    expect((await activateAutomation(h.db, h.org.approver, { automationId: on.id })).state).toBe(
      'active',
    );
    expect(await scheduleOf(h.db, on.id)).not.toBeNull();

    // Paused automations go back to draft on an edit too, and so does an agent's edit.
    await pauseAutomation(h.db, h.org.editor, { automationId: on.id });
    expect(await scheduleOf(h.db, on.id)).toBeNull();
    const agent = await h.agentFor(h.org.editor);
    const byAgent = await updateAutomationSpec(h.db, agent, {
      automationId: on.id,
      spec: { ...changed, description: 'Checked every hour.' },
    });
    expect(byAgent).toMatchObject({ state: 'draft', invalidatedReason: 'edited' });

    const audit = await h.auditRows({ action: 'automation.edit' });
    expect(audit.filter((r) => r.resource_id === on.id && r.result === 'allowed')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          details: expect.objectContaining({ from: 'active', to: 'draft' }),
        }),
        expect.objectContaining({
          details: expect.objectContaining({ from: 'paused', to: 'draft' }),
        }),
      ]),
    );
  });

  it('Adopting a source update that touches a dependency deactivates it', async () => {
    const source = await publishSource(h, { name: 'Pricing playbook for automations' });
    const forked = await fork(h, source);
    const company = h.outside;
    const basedOn = (entryId: string) => [
      { repositoryId: forked.id, entryId, commitId: forked.forkOf!.commitId },
    ];
    // Three automations, each based on one entry of the playbook.
    const onCash = await active(
      company,
      forked.id,
      workflow('Cash first check', { basedOn: basedOn(source.ids.p) }),
    );
    const onPrices = await active(
      company,
      forked.id,
      workflow('Price review reminder', { basedOn: basedOn(source.ids.s) }),
    );
    const onMargin = await active(
      company,
      forked.id,
      workflow('Margin watch', { basedOn: basedOn(source.ids.q) }),
    );

    // The source changes "Cash first" and "Review prices" and releases 1.1.
    await edit(h, h.org.editor, source.repository.id, {
      put: [
        { entryId: source.ids.p, ...principle('Cash first', 'Fix the cash cycle before growth.') },
        {
          entryId: source.ids.s,
          ...step('Review prices', 'Review every price each month.', 'Finance lead'),
        },
      ],
    });
    await release(h, source, '1.1');

    // The company takes the change to "Cash first" and declines the one to "Review prices".
    const preview = await previewUpdate(h.db, company.editor, { repositoryId: forked.id });
    expect(preview.incoming.map((c) => c.entryId).sort()).toEqual(
      [source.ids.p, source.ids.s].sort(),
    );
    // The preview says which automations taking each change would send back to draft (the API
    // contract UpdatePreview affectsAutomations).
    expect(
      Object.fromEntries(preview.incoming.map((c) => [c.entryId, c.affectsAutomations])),
    ).toEqual({ [source.ids.p]: [onCash.id], [source.ids.s]: [onPrices.id] });
    const applied = await applyUpdate(h.db, company.editor, {
      repositoryId: forked.id,
      updateId: preview.updateId,
      decisions: [
        { entryId: source.ids.p, decision: 'accept' },
        { entryId: source.ids.s, decision: 'decline' },
      ],
    });
    expect(applied.changedEntryIds).toEqual([source.ids.p]);

    // The automation based on what changed needs approval again; the others stay on.
    const cash = await getAutomation(h.db, company.viewer, { automationId: onCash.id });
    expect(cash).toMatchObject({ state: 'draft', invalidatedReason: 'source-updated' });
    expect(cash.approvedVersionId).toBeUndefined();
    await expectPlaybookError(
      startRun(h.db, company.editor, { automationId: onCash.id, mode: 'live' }),
      'AUTOMATION_NOT_APPROVED',
    );
    expect(await state(company.viewer, onPrices.id)).toBe('active');
    expect(await state(company.viewer, onMargin.id)).toBe('active');

    // In the same transaction as the update, and audited as part of it.
    const audit = await h.auditRows({ action: 'automation.edit', actorId: company.editor.id });
    expect(audit.filter((r) => r.resource_id === onCash.id)).toEqual([
      expect.objectContaining({
        result: 'allowed',
        details: expect.objectContaining({ from: 'active', to: 'draft', reason: 'source-updated' }),
      }),
    ]);

    // Removing an entry it is based on counts too, here an update that removes "Margin".
    await edit(h, h.org.editor, source.repository.id, { remove: [source.ids.q] });
    await release(h, source, '1.2');
    const next = await previewUpdate(h.db, company.editor, { repositoryId: forked.id });
    expect(next.incoming.find((c) => c.entryId === source.ids.q)?.affectsAutomations).toEqual([
      onMargin.id,
    ]);
    const second = await applyUpdate(h.db, company.editor, {
      repositoryId: forked.id,
      updateId: next.updateId,
      decisions: next.incoming.map((c) => ({ entryId: c.entryId, decision: 'accept' as const })),
    });
    expect(second.removedEntryIds).toContain(source.ids.q);
    expect(await getAutomation(h.db, company.viewer, { automationId: onMargin.id })).toMatchObject({
      state: 'draft',
      invalidatedReason: 'source-updated',
    });
    expect(await state(company.viewer, onPrices.id)).toBe('active');
  });

  it('An AI agent cannot approve', async () => {
    const created = await createAutomation(h.db, h.org.editor, {
      repositoryId: home,
      name: 'Invoice chase list',
      spec: workflow('Invoice chase list'),
    });
    // An agent may test it (outside AI tools may run test runs).
    const agent = await h.agentFor(h.org.approver, 'approver');
    const run = await testRunAutomation(h.db, agent, { automationId: created.id });
    expect(run.startedBy).toMatchObject({ kind: 'agent', onBehalfOf: h.org.approver.id });
    expect(await finish(h.org.id, run.id)).toBe('succeeded');
    expect(await state(h.org.editor, created.id)).toBe('tested');

    // It cannot approve, switch on or run live, whoever it acts for.
    await expectPlaybookError(
      approveAutomation(h.db, agent, { automationId: created.id }),
      'AGENT_NOT_ALLOWED',
    );
    const ownersAgent = await h.agentFor(h.org.owner, 'admin');
    await expectPlaybookError(
      approveAutomation(h.db, ownersAgent, { automationId: created.id }),
      'AGENT_NOT_ALLOWED',
    );
    await expectPlaybookError(
      activateAutomation(h.db, agent, { automationId: created.id }),
      'AGENT_NOT_ALLOWED',
    );
    expect(await state(h.org.editor, created.id)).toBe('tested');

    // Nor can the person who built it, or the person an agent built it for.
    const builtByApprover = await createAutomation(h.db, h.org.approver, {
      repositoryId: home,
      name: 'Supplier statement check',
      spec: workflow('Supplier statement check'),
    });
    await tested(h.org.approver, builtByApprover.id);
    await expectPlaybookError(
      approveAutomation(h.db, h.org.approver, { automationId: builtByApprover.id }),
      'SELF_APPROVAL_NOT_ALLOWED',
    );
    const builtByAgent = await createAutomation(h.db, ownersAgent, {
      repositoryId: home,
      name: 'Month-end reminder',
      spec: workflow('Month-end reminder'),
    });
    await tested(h.org.editor, builtByAgent.id);
    await expectPlaybookError(
      approveAutomation(h.db, h.org.owner, { automationId: builtByAgent.id }),
      'SELF_APPROVAL_NOT_ALLOWED',
    );
    // Anyone who changed it counts as building it.
    await updateAutomationSpec(h.db, h.org.admin, {
      automationId: created.id,
      spec: workflow('Invoice chase list', { description: 'Every Monday.' }),
    });
    await tested(h.org.editor, created.id);
    await expectPlaybookError(
      approveAutomation(h.db, h.org.admin, { automationId: created.id }),
      'SELF_APPROVAL_NOT_ALLOWED',
    );
    // An editor may not approve at all.
    await expectPlaybookError(
      approveAutomation(h.db, h.org.editor, { automationId: builtByAgent.id }),
      'FORBIDDEN',
    );

    // A permitted person who did not build it may.
    expect(
      (await approveAutomation(h.db, h.org.approver, { automationId: created.id })).state,
    ).toBe('approved');
    expect(
      (await approveAutomation(h.db, h.org.admin, { automationId: builtByAgent.id })).state,
    ).toBe('approved');
    expect(
      (await approveAutomation(h.db, h.org.owner, { automationId: builtByApprover.id })).state,
    ).toBe('approved');

    const denials = (await h.auditRows({ action: 'automation.approve' })).filter(
      (r) => r.result === 'denied',
    );
    expect(denials.map((r) => r.details.code)).toEqual(
      expect.arrayContaining(['AGENT_NOT_ALLOWED', 'SELF_APPROVAL_NOT_ALLOWED', 'FORBIDDEN']),
    );
  });

  it('Every version of the spec is readable in history', async () => {
    const first = workflow('Debtor days');
    const second = workflow('Debtor days', {
      steps: [calc('total', '45 + 15'), tell('tell', 'Debtor days worked out.')],
    });
    const third = workflow('Debtor days', {
      description: 'Debtor days each week.',
      steps: [calc('total', '45 + 20'), tell('tell', 'Debtor days worked out.')],
    });
    const created = await createAutomation(h.db, h.org.editor, {
      repositoryId: home,
      name: 'Debtor days',
      spec: first,
    });
    const v2 = await updateAutomationSpec(h.db, h.org.editor, {
      automationId: created.id,
      spec: second,
      message: 'Counted the late invoices',
    });
    await tested(h.org.editor, created.id);
    await approveAutomation(h.db, h.org.approver, { automationId: created.id });
    // The approved version is marked in history.
    expect(
      (await listAutomationVersions(h.db, h.org.viewer, { automationId: created.id })).map(
        (v) => v.approved,
      ),
    ).toEqual([true, false]);
    const v3 = await updateAutomationSpec(h.db, h.org.admin, {
      automationId: created.id,
      spec: third,
    });

    const versions = await listAutomationVersions(h.db, h.org.viewer, {
      automationId: created.id,
    });
    expect(versions.map((v) => v.versionId)).toEqual([
      v3.versionId,
      v2.versionId,
      created.versionId,
    ]);
    expect(versions.map((v) => v.spec)).toEqual([third, second, first]);
    expect(versions.map((v) => v.specHash)).toEqual([third, second, first].map(specHash));
    expect(versions.map((v) => v.change)).toEqual(['changed', 'changed', 'added']);
    expect(versions.map((v) => v.author.id)).toEqual([
      h.org.admin.id,
      h.org.editor.id,
      h.org.editor.id,
    ]);
    expect(versions[1]!.message).toBe('Counted the late invoices');
    // Edited after approval: back to draft, so no version is approved now.
    expect(versions.map((v) => v.approved)).toEqual([false, false, false]);

    // Each version reads back exactly, through the runner's reader and the repository's history.
    const row = { repositoryId: home, entryId: created.entryId };
    for (const v of versions)
      expect(await withActor(h.db, h.org.viewer, (tx) => readSpecAt(tx, row, v.versionId))).toEqual(
        v.spec,
      );
    const history = await getEntryHistory(h.db, h.org.viewer, {
      repositoryId: home,
      entryId: created.entryId,
    });
    expect(history.map((v) => v.version.id)).toEqual(versions.map((v) => v.versionId));
  });
});
