/**
 * To 5, and the step services, against real PostgreSQL, the connector runtime with the built-in
 * test app, the AI gateway (scripted provider, or no key) and Mailpit. Each step's valid and
 * invalid input is tested in steps-executors.test.ts.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { PlaybookError, type Step, type StepResult } from '@playbook/contracts';
import { ScriptedProvider, createAiGateway } from '@playbook/ai';
import { playbookTestApp } from '@playbook/connectors';
import {
  createDataset,
  createDraft,
  createRepository,
  getReport,
  listReports,
  publishDraft,
  putDraftEntry,
  saveReport,
  saveVersion,
  sendRunEmail,
  sendRunMessage,
  setAiGateway,
} from '@playbook/core';
import {
  AI_GENERATED_KEY,
  AI_INPUTS_LABEL,
  AI_TASK_PURPOSE,
  createStepServices,
  type StepRun,
} from '../src/index.js';
import {
  createStepsHarness,
  emailCount,
  outsideAddress,
  type Person,
  type StepsHarness,
} from './steps-fixtures.js';
import { runSequence, runStep, step } from './steps-helpers.js';

type Failed = Extract<StepResult, { status: 'failed' }>;
type Succeeded = Extract<StepResult, { status: 'succeeded' }>;
type Simulated = Extract<StepResult, { status: 'simulated' }>;

let h: StepsHarness;

beforeAll(async () => {
  h = await createStepsHarness();
});

afterAll(async () => {
  await h?.close();
});

afterEach(() => setAiGateway(undefined));

async function runFor(mode: 'live' | 'test', by: Person = h.bakery.owner) {
  const id = await h.createRun(mode, by);
  const run: StepRun = { id, automationId: h.automationId, orgId: h.bakery.id, mode };
  return { run, services: createStepServices(h.db, by, run) };
}

async function countFor(table: 'reports' | 'notifications', orgId: string): Promise<number> {
  const [row] = await h.rows<{ n: string }>(
    `select count(*) as n from ${table} where org_id = $1`,
    [orgId],
  );
  return Number(row?.n ?? 0);
}

const SUMMARY_FIELDS = [{ key: 'summary', label: 'Summary', kind: 'text', required: true }];

describe('built-in steps with the real services', () => {
  it('A test run performs no side effect', async () => {
    const { run, services } = await runFor('test');
    const outside = outsideAddress('test-run');
    const before = {
      reports: await countFor('reports', h.bakery.id),
      notifications: await countFor('notifications', h.bakery.id),
      records: playbookTestApp.records(h.connectionId).length,
    };
    const steps: Step[] = [
      step('sales', 'read-data', { source: { kind: 'dataset', datasetId: h.datasetId } }),
      step('records', 'read-data', {
        source: {
          kind: 'connector-tool',
          connectionId: h.connectionId,
          toolId: 'list-records',
          input: { limit: 10 },
        },
      }),
      step(
        'record',
        'connector-tool',
        {
          connectionId: h.connectionId,
          toolId: 'create-record',
          input: { title: 'March sales', amount: { value: 1500, unit: 'GBP' } },
        },
        { label: 'Record the sales' },
      ),
      step('report', 'report', {
        title: 'Monthly margin review',
        sections: [{ heading: 'Sales', body: { expr: 'steps.sales.output' } }],
        shareWith: { roles: ['admin'] },
      }),
      step('tell', 'notify', {
        recipients: { roles: ['owner', 'admin'] },
        message: 'Review ready',
      }),
      step('mail', 'email', {
        to: { userIds: [h.bakery.admin.id], addresses: [outside] },
        subject: 'Monthly margin review',
        body: 'The review is ready.',
      }),
    ];
    const { ran, status } = await runSequence(steps, services, { mode: 'test', runId: run.id });
    expect(status).toBe('succeeded');
    expect(ran.map((r) => [r.stepId, r.result.status])).toEqual([
      ['sales', 'succeeded'],
      ['records', 'succeeded'],
      ['record', 'simulated'],
      ['report', 'simulated'],
      ['tell', 'simulated'],
      ['mail', 'simulated'],
    ]);
    // Reads ran for real; everything that would change something says what it would have done.
    expect((ran[0]!.result as Succeeded).output).toHaveLength(3);
    for (const r of ran.slice(2))
      expect((r.result as Simulated).description).toMatch(/^Test run: would /);
    expect((ran[2]!.result as Simulated).output).toMatchObject({
      simulated: true,
      input: { title: 'March sales' },
    });

    // Nothing was saved, told, sent or written to the app.
    expect(await countFor('reports', h.bakery.id)).toBe(before.reports);
    expect(await countFor('notifications', h.bakery.id)).toBe(before.notifications);
    expect(playbookTestApp.records(h.connectionId)).toHaveLength(before.records);
    expect(await emailCount(outside)).toBe(0);
    expect(await emailCount(h.bakery.admin.email)).toBe(0);

    // The second lock: in a test run the services and core refuse to act even when asked.
    for (const result of await Promise.allSettled([
      services.saveReport({ title: 'X', sections: [], sources: [] }),
      services.notify({ roles: ['owner'] }, 'X'),
      services.sendEmail({ userIds: [], addresses: [outside] }, 'X', 'X'),
      saveReport(h.db, h.bakery.owner, { runId: run.id, title: 'X', sections: [] }),
      sendRunMessage(h.db, h.bakery.owner, {
        runId: run.id,
        recipients: { roles: ['owner'] },
        message: 'X',
      }),
      sendRunEmail(h.db, h.bakery.owner, {
        runId: run.id,
        addresses: [outside],
        subject: 'X',
        body: 'X',
      }),
    ]))
      expect(result).toMatchObject({ status: 'rejected', reason: { code: 'FORBIDDEN' } });
    expect(await countFor('reports', h.bakery.id)).toBe(before.reports);
    expect(await countFor('notifications', h.bakery.id)).toBe(before.notifications);
    expect(await emailCount(outside)).toBe(0);
  });

  it('An AI task with no key fails clearly and the run takes its error path', async () => {
    // The gateway the app and worker register, with no ANTHROPIC_API_KEY.
    expect(process.env.ANTHROPIC_API_KEY ?? '').toBe('');
    setAiGateway(createAiGateway());
    const { run, services } = await runFor('live');
    const steps: Step[] = [
      step(
        'summarise',
        'ai-task',
        {
          purpose: 'Summarise the month',
          instructions: 'Say in one sentence how the month went.',
          inputs: { margin: 0.31 },
          output: { fields: SUMMARY_FIELDS },
        },
        { onError: { then: { goto: 'tell' } } },
      ),
      step('report', 'report', {
        title: 'AI summary',
        sections: [{ heading: 'Summary', body: { expr: 'steps.summarise.output.summary' } }],
      }),
      step('tell', 'notify', {
        recipients: { roles: ['owner'] },
        message: 'The AI summary is not available this month. Please write it by hand.',
      }),
    ];
    const { ran, status } = await runSequence(steps, services, { runId: run.id });

    const ai = ran[0]!.result as Failed;
    expect(ai).toEqual({
      status: 'failed',
      error: {
        code: 'AI_NOT_CONNECTED',
        message: 'AI is not connected yet. You can continue without it.',
      },
      retryable: false,
    });
    // The run went to the error path: the report was skipped and the people were told.
    expect(ran.map((r) => [r.stepId, r.result.status])).toEqual([
      ['summarise', 'failed'],
      ['tell', 'succeeded'],
    ]);
    expect(status).toBe('succeeded');
    expect(await h.rows(`select id from reports where run_id = $1`, [run.id])).toEqual([]);
    const told = await h.rows<{
      user_id: string;
      event: string;
      title: string;
      subject_id: string;
    }>(`select user_id, event, title, subject_id from notifications where subject_id = $1`, [
      run.id,
    ]);
    expect(told).toEqual([
      {
        user_id: h.bakery.owner.id,
        event: 'automation.message',
        title:
          'Monthly margin review: The AI summary is not available this month. Please write it by hand.',
        subject_id: run.id,
      },
    ]);
    // The refused call is logged, and no model was asked.
    const calls = await h.rows<{ status: string; error_code: string }>(
      `select status, error_code from ai_calls where org_id = $1 and purpose = $2`,
      [h.bakery.id, AI_TASK_PURPOSE],
    );
    expect(calls).toContainEqual({ status: 'not-connected', error_code: 'AI_NOT_CONNECTED' });
  });

  it('A connector call with invalid input is rejected', async () => {
    const { run, services } = await runFor('live');
    const before = playbookTestApp.records(h.connectionId).length;
    const bad = (await runStep(
      step('record', 'connector-tool', {
        connectionId: h.connectionId,
        toolId: 'create-record',
        input: { title: { expr: '42' }, colour: 'red', amount: { value: 10, unit: 'kg' } },
      }),
      services,
      { runId: run.id },
    )) as Failed;
    expect(bad).toMatchObject({ status: 'failed', retryable: false });
    expect(bad.error.code).toBe('VALIDATION_FAILED');
    // Every problem is named, and nothing reached the app.
    expect(bad.error.message).toMatch(/Title/);
    expect(bad.error.message).toMatch(/not part of/);
    expect(bad.error.message).toMatch(/unit/i);
    expect(playbookTestApp.records(h.connectionId)).toHaveLength(before);

    // A tool the connection was not allowed to use is refused too.
    const ungranted = (await runStep(
      step('record', 'connector-tool', {
        connectionId: h.ungrantedConnectionId,
        toolId: 'create-record',
        input: { title: 'Rent' },
      }),
      services,
      { runId: run.id },
    )) as Failed;
    expect(ungranted.error.code).toBe('TOOL_NOT_PERMITTED');
    expect(playbookTestApp.records(h.ungrantedConnectionId)).toHaveLength(0);

    // Valid input is sent, and the step records where its data came from.
    const good = (await runStep(
      step('record', 'connector-tool', {
        connectionId: h.connectionId,
        toolId: 'create-record',
        input: { title: 'Rent for March', amount: { value: 900, unit: 'GBP' } },
      }),
      services,
      { runId: run.id },
    )) as Succeeded;
    expect(good.status).toBe('succeeded');
    expect(playbookTestApp.records(h.connectionId).map((r) => r.title)).toContain('Rent for March');
    expect(good.sources).toEqual([
      expect.objectContaining({
        kind: 'connector',
        connectionId: h.connectionId,
        toolId: 'create-record',
      }),
    ]);
  });

  it('A report lists the sources it used', async () => {
    const provider = new ScriptedProvider().queue(AI_TASK_PURPOSE, {
      output: { result: { summary: 'Sales rose to 1,500 in March.' }, sources: ['source-3'] },
    });
    setAiGateway(createAiGateway({ provider }));
    const { run, services } = await runFor('live');
    // A step the runner recorded before this one, resting on what a person said.
    const statedAt = new Date().toISOString();
    await h.recordStep(run.id, 'earlier', [
      { kind: 'person', userId: h.bakery.editor.id, statedAt },
    ]);

    const steps: Step[] = [
      step('margin', 'read-data', {
        source: { kind: 'brain-entry', entryId: h.marginFactId, field: 'quantity' },
        as: 'quantity',
      }),
      step('sales', 'read-data', {
        source: { kind: 'dataset', datasetId: h.datasetId, columns: ['month', 'revenue'] },
        as: 'table',
      }),
      step('total', 'calculate', { expression: '$sum(steps.sales.output.revenue)' }),
      step('summarise', 'ai-task', {
        purpose: 'Summarise the quarter',
        instructions: 'Say in one sentence how sales went.',
        inputs: { total: { expr: 'steps.total.output' }, sales: { expr: 'steps.sales.output' } },
        output: { fields: SUMMARY_FIELDS },
        requireCitations: true,
      }),
      step('report', 'report', {
        title: 'Quarterly sales',
        sections: [
          { heading: 'Gross margin', body: { expr: 'steps.margin.output' } },
          { heading: 'Total sales', body: { expr: 'steps.total.output' } },
          { heading: 'Summary', body: { expr: 'steps.summarise.output.summary' } },
        ],
      }),
    ];
    const { ran, status } = await runSequence(steps, services, { runId: run.id });
    expect(ran.map((r) => [r.stepId, r.result.status])).toEqual([
      ['margin', 'succeeded'],
      ['sales', 'succeeded'],
      ['total', 'succeeded'],
      ['summarise', 'succeeded'],
      ['report', 'succeeded'],
    ]);
    expect(status).toBe('succeeded');
    expect((ran[2]!.result as Succeeded).output).toBe(3600);

    // The AI was given the step's values as data in their own source, not in its instructions.
    const [request] = provider.requestsFor(AI_TASK_PURPOSE);
    expect(request!.context).toContain(AI_INPUTS_LABEL);
    expect(request!.context).toContain('3600');
    expect(request!.task).not.toContain('3600');
    expect(request!.modelTier).toBe('standard');
    const ai = ran[3]!.result as Succeeded;
    expect(ai.aiCallId).toEqual(expect.any(String));
    // source-3 is the third source the model saw: the dataset, read after the brain fact.
    expect(ai.sources).toEqual([
      { kind: 'dataset', datasetId: h.datasetId, version: 1, rows: { from: 1, to: 3 } },
    ]);

    const { reportId } = (ran[4]!.result as Succeeded).output as { reportId: string };
    const report = await getReport(h.db, h.bakery.viewer, { reportId });
    const brainSource = {
      kind: 'entry',
      repositoryId: h.brainId,
      entryId: h.marginFactId,
      fieldPath: '/quantity',
    };
    expect(report.sources).toEqual(
      expect.arrayContaining([
        { kind: 'run', runId: run.id, stepId: 'summarise' },
        expect.objectContaining(brainSource),
        { kind: 'dataset', datasetId: h.datasetId, version: 1, rows: { from: 1, to: 3 } },
        { kind: 'person', userId: h.bakery.editor.id, statedAt },
      ]),
    );
    expect(report.sources).toHaveLength(4);
    // Every source opens for someone in the organisation.
    expect(report.resolvedSources.map((s) => s.accessible)).toEqual([true, true, true, true]);
    expect(report.resolvedSources.find((s) => s.source.kind === 'dataset')?.label).toContain(
      'Monthly sales',
    );
    expect(report.automationId).toBe(h.automationId);
    // What AI wrote is marked.
    expect(report.sections.map((s) => [s.heading, s.aiGenerated])).toEqual([
      ['Gross margin', false],
      ['Total sales', false],
      ['Summary', true],
    ]);
    expect(report.sections[0]!.body).toEqual({ value: 31, unit: 'percent' });
    expect(report.sections[2]!.body).toMatchObject({
      value: 'Sales rose to 1,500 in March.',
      [AI_GENERATED_KEY]: { stepId: 'summarise', aiCallId: ai.aiCallId },
    });
    const listed = await listReports(h.db, h.bakery.viewer, { runId: run.id });
    expect(listed.items).toEqual([
      expect.objectContaining({
        id: reportId,
        title: 'Quarterly sales',
        sectionCount: 3,
        sourceCount: 4,
      }),
    ]);
  });

  it('an AI task with citations required fails when the AI cites nothing it was given', async () => {
    const provider = new ScriptedProvider().queue(AI_TASK_PURPOSE, {
      output: { result: { summary: 'Fine.' }, sources: ['source-9'] },
    });
    setAiGateway(createAiGateway({ provider }));
    const { run, services } = await runFor('live');
    const r = (await runStep(
      step('summarise', 'ai-task', {
        purpose: 'Summarise',
        instructions: 'Summarise.',
        inputs: { margin: 0.31 },
        output: { fields: SUMMARY_FIELDS },
        requireCitations: true,
        modelTier: 'fast',
      }),
      services,
      { runId: run.id },
    )) as Failed;
    expect(r.error.code).toBe('AI_OUTPUT_INVALID');
    expect(r.error.message).toContain('did not cite any of the sources');
    // "fast" asks the gateway for its routine tier.
    expect(provider.requestsFor(AI_TASK_PURPOSE)[0]!.modelTier).toBe('routine');
  });

  it('notify and email reach the right people in a live run', async () => {
    const { run, services } = await runFor('live');
    const outside = outsideAddress('live');
    const told = (await runStep(
      step('tell', 'notify', {
        recipients: { roles: ['approver'], userIds: [h.bakery.viewer.id] },
        message: 'Margins are below target.',
      }),
      services,
      { runId: run.id },
    )) as Succeeded;
    expect(told.status).toBe('succeeded');
    const rows = await h.rows<{ user_id: string }>(
      `select user_id from notifications where subject_id = $1 order by user_id`,
      [run.id],
    );
    expect(rows.map((r) => r.user_id).sort()).toEqual(
      [h.bakery.approver.id, h.bakery.viewer.id].sort(),
    );

    const mailed = (await runStep(
      step('mail', 'email', {
        to: { roles: ['admin'], addresses: [outside] },
        subject: 'Margin review',
        body: 'Margins are below target.\n\nSee the report in Playbook.',
      }),
      services,
      { runId: run.id },
    )) as Succeeded;
    // The step hands the roles to sendEmail, and core finds who holds them.
    expect(mailed.output).toEqual({
      to: { roles: ['admin'], addresses: [outside] },
      subject: 'Margin review',
    });
    expect(await emailCount(outside)).toBe(1);
    expect(await emailCount(h.bakery.admin.email)).toBe(1);
    expect(await emailCount(h.bakery.owner.email)).toBe(0);

    // Someone who is not a member is never told.
    const stranger = (await runStep(
      step('tell', 'notify', {
        recipients: { userIds: [h.foundry.owner.id] },
        message: 'Hello',
      }),
      services,
      { runId: run.id },
    )) as Failed;
    expect(stranger.error.code).toBe('VALIDATION_FAILED');
    expect(stranger.error.message).toContain('not a member of the organisation');
  });

  it("reads only the run's own organisation's data", async () => {
    const { run } = await runFor('live');
    // Services for a run of another organisation cannot be made.
    expect(() => createStepServices(h.db, h.foundry.owner, run)).toThrow(PlaybookError);
    const { dataset } = await createDataset(h.db, h.foundry.owner, {
      name: 'Foundry sales',
      fileName: 'foundry.csv',
      bytes: Buffer.from('Month,Revenue\nJanuary,5\n'),
    });
    const services = createStepServices(h.db, h.bakery.owner, run);
    for (const source of [
      { kind: 'dataset', datasetId: dataset.id },
      // An id no entry has: the real one with its last character changed. (Changing it to a
      // fixed "0" left the id as it was one time in sixteen, and the test then failed.)
      {
        kind: 'brain-entry',
        entryId: h.marginFactId.replace(/.$/, (last) => (last === '0' ? '1' : '0')),
      },
    ]) {
      const r = (await runStep(step('read', 'read-data', { source }), services, {
        runId: run.id,
      })) as Failed;
      expect(r.error.code).toBe('NOT_FOUND');
    }
    // And the other organisation's brain entry is not found from its own services either.
    const { run: foundryRun } = { run: { ...run, orgId: h.foundry.id } };
    const foundryServices = createStepServices(h.db, h.foundry.owner, foundryRun);
    await expect(
      foundryServices.readBinding({ kind: 'brain-entry', entryId: h.marginFactId }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('reads datasets, playbook entries and settings, and refuses what it cannot read', async () => {
    const { run, services } = await runFor('test');
    const sales = await services.readBinding({
      kind: 'dataset',
      datasetId: h.datasetId,
      version: 1,
      columns: ['revenue'],
    });
    expect(sales.value).toEqual([{ revenue: 1200 }, { revenue: 900 }, { revenue: 1500 }]);
    expect(sales.sources).toEqual([
      {
        kind: 'dataset',
        datasetId: h.datasetId,
        version: 1,
        column: 'revenue',
        rows: { from: 1, to: 3 },
      },
    ]);
    await expect(
      services.readBinding({ kind: 'dataset', datasetId: h.datasetId, columns: ['profit'] }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      services.readBinding({ kind: 'brain-entry', entryId: h.marginFactId, field: 'colour' }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await expect(
      services.readBinding({ kind: 'requirement', entryId: h.marginFactId }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    // A source cannot be an app action that changes data.
    await expect(
      services.readBinding({
        kind: 'connector-tool',
        connectionId: h.connectionId,
        toolId: 'create-record',
        input: { title: 'Sneaky' },
      }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    expect((await services.readBinding({ kind: 'constant', value: 7 })).value).toBe(7);

    // A playbook with a setting, and the company's own value for it.
    const owner = h.bakery.owner;
    const repository = await createRepository(h.db, owner, {
      name: 'Steps pricing playbook',
    });
    const draft = await createDraft(h.db, owner, { repositoryId: repository.id });
    const setting = await putDraftEntry(h.db, owner, {
      repositoryId: repository.id,
      draftId: draft.id,
      entry: {
        typeId: 'hub.parameter',
        data: {
          name: 'Target margin',
          description: 'The gross margin to aim for.',
          valueKind: 'number',
          defaultNumber: 30,
        },
      },
    });
    const saved = await saveVersion(h.db, owner, {
      repositoryId: repository.id,
      draftId: draft.id,
      message: 'Target margin',
    });
    await publishDraft(h.db, owner, { repositoryId: repository.id, draftId: draft.id });
    const playbookRun: StepRun = {
      ...run,
      repositoryId: repository.id,
      basedOn: [
        { repositoryId: repository.id, entryId: setting.entryId, commitId: saved.version.id },
      ],
    };
    const playbook = createStepServices(h.db, owner, playbookRun);
    expect(
      (await playbook.readBinding({ kind: 'parameter', entryId: setting.entryId })).value,
    ).toBe(30);
    const entry = await playbook.readBinding({
      kind: 'entry',
      entryId: setting.entryId,
    });
    expect(entry.value).toMatchObject({ name: 'Target margin' });
    expect(entry.sources).toEqual([
      {
        kind: 'entry',
        repositoryId: repository.id,
        entryId: setting.entryId,
        commitId: saved.version.id,
      },
    ]);
    expect(playbook.entrySource(setting.entryId)).toEqual(entry.sources[0]);

    // The company sets its own value: that comes first.
    const second = await createDraft(h.db, owner, { repositoryId: repository.id });
    await putDraftEntry(h.db, owner, {
      repositoryId: repository.id,
      draftId: second.id,
      entry: {
        typeId: 'hub.parameter-value',
        data: { name: 'Our target margin', parameter: { entryId: setting.entryId }, number: 35 },
      },
    });
    await saveVersion(h.db, owner, {
      repositoryId: repository.id,
      draftId: second.id,
      message: 'Our value',
    });
    await publishDraft(h.db, owner, { repositoryId: repository.id, draftId: second.id });
    expect(
      (await playbook.readBinding({ kind: 'parameter', entryId: setting.entryId })).value,
    ).toBe(35);

    // Without knowing the playbook, a playbook entry cannot be read.
    await expect(
      services.readBinding({ kind: 'entry', entryId: setting.entryId }),
    ).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
  });
});
