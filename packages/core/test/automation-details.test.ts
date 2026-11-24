/**
 * Changing an automation's name or description (change request 039, C9 updateAutomation), against
 * real PostgreSQL as hub_app. The workflow is not touched, so the automation keeps its state, test
 * run and approval; the change is a new version of its entry, and the person who made it counts
 * among its authors.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, AutomationSpec, Step } from '@hub/contracts';
import {
  builtInStepExecutors,
  createRunner,
  createStepServices,
  type AnyStepExecutor,
} from '@hub/automation';
import {
  activateAutomation,
  approveAutomation,
  createAutomation,
  getAutomation,
  getEntryHistory,
  retireAutomation,
  startRun,
  stopJobQueue,
  testRunAutomation,
  updateAutomation,
} from '../src/index.js';
import { withActor } from '@hub/db';
import { currentSpecOf, readAutomationRow, settleTested } from '../src/automations/load.js';
import { expectHubError } from './fixtures.js';
import { createRepositoryHarness, type RepositoryHarness } from './repositories-fixtures.js';

let h: RepositoryHarness;
let home: string;

beforeAll(async () => {
  h = await createRepositoryHarness();
  home = (await h.newRepository(h.org.owner, { name: 'Named automations' })).id;
});
afterAll(async () => {
  if (h) await stopJobQueue(h.db);
  await h?.close();
});

const workflow = (name: string): AutomationSpec => ({
  specVersion: 1,
  name,
  description: 'Adds up the week.',
  trigger: { kind: 'manual' },
  inputs: [],
  steps: [
    {
      id: 'total',
      kind: 'calculate',
      label: 'Work out the total',
      config: { expression: '1 + 2' },
    },
  ] as Step[],
});

const runner = createRunner({
  executors: builtInStepExecutors() as AnyStepExecutor[],
  createServices: (db, actor, run) => createStepServices(db, actor, run),
});

async function tested(actor: Actor, automationId: string) {
  const run = await testRunAutomation(h.db, actor, { automationId });
  expect((await runner.advance(h.db, { orgId: actor.orgId, runId: run.id })).outcome).toBe(
    'succeeded',
  );
}

describe('change request 039: an automation’s name and description', () => {
  it('renaming an active automation keeps it approved and switched on, as a new version', async () => {
    const spec = workflow('Weekly totals');
    const created = await createAutomation(h.db, h.org.editor, {
      repositoryId: home,
      name: 'Weekly totals',
      description: 'Adds up the week.',
      spec,
    });
    await tested(h.org.editor, created.id);
    await approveAutomation(h.db, h.org.approver, { automationId: created.id });
    const on = await activateAutomation(h.db, h.org.approver, { automationId: created.id });

    const renamed = await updateAutomation(h.db, h.org.editor, {
      automationId: on.id,
      name: '  Weekly sales totals ',
      description: 'Adds up the week’s sales for the board.',
    });
    expect(renamed).toMatchObject({
      name: 'Weekly sales totals',
      description: 'Adds up the week’s sales for the board.',
      state: 'active',
      approvedSpecHash: on.approvedSpecHash,
      specHash: on.specHash,
      changedSinceApproval: false,
      spec,
    });
    expect(renamed.versionId).not.toBe(on.versionId);
    expect(await getAutomation(h.db, h.org.viewer, { automationId: on.id })).toMatchObject({
      name: 'Weekly sales totals',
    });
    // Live runs still start: what runs is the approved workflow, unchanged.
    expect(await startRun(h.db, h.org.editor, { automationId: on.id, mode: 'live' })).toMatchObject(
      { status: 'queued' },
    );

    // The change is in the entry's history with its message, and in the audit log.
    const history = await getEntryHistory(h.db, h.org.editor, {
      repositoryId: home,
      entryId: on.entryId,
    });
    expect(history[0]).toMatchObject({
      change: 'changed',
      version: { message: 'Renamed "Weekly totals" to "Weekly sales totals"' },
    });
    const audit = await h.auditRows({ action: 'automation.edit' });
    expect(
      audit.some(
        (r) => r.resource_id === on.id && r.result === 'allowed' && r.details?.changed === true,
      ),
    ).toBe(true);

    // The same again changes nothing; an empty description removes it.
    const same = await updateAutomation(h.db, h.org.editor, {
      automationId: on.id,
      name: 'Weekly sales totals',
    });
    expect(same.versionId).toBe(renamed.versionId);
    const plain = await updateAutomation(h.db, h.org.editor, {
      automationId: on.id,
      description: ' ',
    });
    expect(plain.description).toBeUndefined();
    expect(plain.name).toBe('Weekly sales totals');
    expect(plain.state).toBe('active');
  });

  it('whoever changes the name or description cannot approve it', async () => {
    const created = await createAutomation(h.db, h.org.editor, {
      repositoryId: home,
      name: 'Monthly totals',
      spec: workflow('Monthly totals'),
    });
    await tested(h.org.editor, created.id);
    await updateAutomation(h.db, h.org.approver, {
      automationId: created.id,
      description: 'Adds up the month.',
    });
    await expectHubError(
      approveAutomation(h.db, h.org.approver, { automationId: created.id }),
      'SELF_APPROVAL_NOT_ALLOWED',
    );
    // Someone else still can: the test run stands, as the workflow did not change.
    expect((await approveAutomation(h.db, h.org.admin, { automationId: created.id })).state).toBe(
      'approved',
    );
  });

  it('refuses an empty name, a viewer, another organisation and a retired automation', async () => {
    const created = await createAutomation(h.db, h.org.editor, {
      repositoryId: home,
      name: 'Quarterly totals',
      spec: workflow('Quarterly totals'),
    });
    await expectHubError(
      updateAutomation(h.db, h.org.editor, { automationId: created.id, name: '   ' }),
      'VALIDATION_FAILED',
    );
    await expectHubError(
      updateAutomation(h.db, h.org.viewer, { automationId: created.id, name: 'Mine' }),
      'FORBIDDEN',
    );
    await expectHubError(
      updateAutomation(h.db, h.outside.owner, { automationId: created.id, name: 'Theirs' }),
      'NOT_FOUND',
    );
    await retireAutomation(h.db, h.org.owner, { automationId: created.id });
    await expectHubError(
      updateAutomation(h.db, h.org.editor, { automationId: created.id, name: 'Too late' }),
      'AUTOMATION_NOT_APPROVED',
    );
    expect((await getAutomation(h.db, h.org.editor, { automationId: created.id })).name).toBe(
      'Quarterly totals',
    );
  });

  it('marking a draft tested never overwrites an approval that committed after the draft was read', async () => {
    // A screen reads the automation (a draft whose test run has just succeeded), and before it
    // records that it is tested, someone approves it. Live run records read it every few seconds.
    const created = await createAutomation(h.db, h.org.editor, {
      repositoryId: home,
      name: 'Raced totals',
      spec: workflow('Raced totals'),
    });
    await tested(h.org.editor, created.id);
    const stale = await withActor(h.db, h.org.viewer, (tx) => readAutomationRow(tx, created.id));
    expect(stale!.state).toBe('draft');
    await approveAutomation(h.db, h.org.approver, { automationId: created.id });
    const settled = await withActor(h.db, h.org.viewer, async (tx) =>
      settleTested(tx, stale!, await currentSpecOf(tx, stale!)),
    );
    expect(settled.state).toBe('approved');
    expect((await getAutomation(h.db, h.org.editor, { automationId: created.id })).state).toBe(
      'approved',
    );
    expect(
      (await activateAutomation(h.db, h.org.approver, { automationId: created.id })).state,
    ).toBe('active');
  });
});
