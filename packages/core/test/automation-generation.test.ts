/**
 * WP-33 acceptance tests: automation generation, against real PostgreSQL as hub_app. Companies
 * fork an expert's playbook and link their data through core/adaptation; proposals from AI come
 * through the AI gateway backed by the scripted provider; test runs are taken to the end by the
 * real runner, as the worker would.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, AutomationSpec } from '@hub/contracts';
import { ScriptedProvider, createAiGateway } from '@hub/ai';
import {
  builtInStepExecutors,
  createRunner,
  createStepServices,
  type AnyStepExecutor,
} from '@hub/automation';
import {
  GENERATION_PURPOSE,
  activateAutomation,
  approveAutomation,
  generateAutomation,
  getAutomation,
  getEntry,
  getRun,
  listAutomationRecommendations,
  listAutomations,
  setAiGateway,
  startRun,
  stopJobQueue,
  testRunAutomation,
  validateAutomation,
  type GeneratedAutomation,
} from '../src/index.js';
import { expectHubError } from './fixtures.js';
import {
  generationCompany,
  publishGenerationPlaybook,
  type GenerationCompany,
  type GenerationPlaybook,
} from './automation-generation-fixtures.js';
import { createRepositoryHarness, type RepositoryHarness } from './repositories-fixtures.js';

let h: RepositoryHarness;
let playbook: GenerationPlaybook;
/** A company with sales and payment terms linked. */
let linked: GenerationCompany;

beforeAll(async () => {
  h = await createRepositoryHarness();
  playbook = await publishGenerationPlaybook(h);
  linked = await generationCompany(h, playbook, { linked: true });
});
afterEach(() => setAiGateway(undefined));
afterAll(async () => {
  setAiGateway(undefined);
  if (h) await stopJobQueue(h.db);
  await h?.close();
});

// ------------------------------------------------------------ helpers

const runner = createRunner({
  executors: builtInStepExecutors() as AnyStepExecutor[],
  createServices: (db, actor, run) => createStepServices(db, actor, run),
});

/** A scripted model that answers generation calls with these outputs, in order. */
function model(...outputs: unknown[]): ScriptedProvider {
  const provider = new ScriptedProvider();
  for (const output of outputs) provider.queue(GENERATION_PURPOSE, { output });
  setAiGateway(createAiGateway({ provider }));
  return provider;
}

/** A weekly summary of the company's sales: valid for that company. */
function salesSummary(datasetId: string): AutomationSpec {
  return {
    specVersion: 1,
    name: 'Weekly sales summary',
    trigger: { kind: 'schedule', cron: '0 8 * * 1', timezone: 'Europe/London' },
    inputs: [
      {
        key: 'sales',
        label: 'Monthly sales',
        kind: 'table',
        binding: { kind: 'dataset', datasetId, version: 'latest' },
      },
    ],
    steps: [
      {
        id: 'total',
        kind: 'calculate',
        label: 'Add up the sales',
        config: { expression: '$sum(inputs.sales.amount)' },
      },
      {
        id: 'report',
        kind: 'report',
        label: 'Save the summary',
        config: {
          title: 'Weekly sales',
          sections: [{ heading: 'Total', body: { expr: 'steps.total.output' } }],
        },
      },
    ],
  };
}

const proposal = (spec: unknown, assumptions = ['The summary goes to the owners.']) => ({
  name: 'Weekly sales summary',
  description: 'Adds up the week’s sales and saves a report.',
  spec,
  assumptions,
});

/** Every binding kind used anywhere in a spec. */
function bindingKinds(spec: AutomationSpec): string[] {
  const kinds: string[] = [];
  JSON.stringify(spec, (key, value: unknown) => {
    if ((key === 'binding' || key === 'source') && value && typeof value === 'object')
      kinds.push((value as { kind: string }).kind);
    return value;
  });
  return kinds;
}

const countAutomations = async (actor: Actor) => (await listAutomations(h.db, actor, {})).length;

async function mainVersion(repositoryId: string): Promise<string> {
  const { rows } = await h.owner.query<{ commit_id: string }>(
    `select commit_id from refs where repository_id = $1 and name = 'main'`,
    [repositoryId],
  );
  return rows[0]!.commit_id;
}

// ------------------------------------------------------------ acceptance

describe('WP-33 automation generation: acceptance', () => {
  it('1. A generated spec validates', async () => {
    const company = linked;
    const provider = model(proposal(salesSummary(company.datasetId)));
    const out = await generateAutomation(h.db, company.org.editor, {
      from: 'description',
      description: 'Every Monday, add up our sales and save a summary.',
    });

    expect(out.aiUsed).toBe(true);
    expect(out.automation).toMatchObject({
      name: 'Weekly sales summary',
      state: 'draft',
      generated: true,
      repositoryId: company.brainId,
    });
    // Stored as checked: the C5 validator passes it against the connections now, as the actor.
    expect(
      await validateAutomation(h.db, company.org.editor, { automationId: out.automation.id }),
    ).toEqual({ valid: true, issues: [] });
    expect(out.automation.spec).toEqual(salesSummary(company.datasetId));
    // The explanation comes from the validated workflow, step by step.
    expect(out.explanation[0]).toMatch(/^Runs every Monday/);
    expect(out.explanation).toContainEqual(expect.stringMatching(/^Step 1 \("Add up the sales"\)/));
    expect(out.explanation).toContainEqual(expect.stringMatching(/^Step 2 \("Save the summary"\)/));
    expect(out.assumptions).toEqual(['The summary goes to the owners.']);

    // Proposed by AI, accepted for review by the person who asked, with what it rests on.
    const entry = await getEntry(h.db, company.org.editor, {
      repositoryId: company.brainId,
      entryId: out.automation.entryId,
    });
    expect(entry.provenance).toMatchObject({
      basis: 'assumption',
      ai: 'ai-proposed',
      aiCallId: out.aiCallId,
      acceptedBy: company.org.editor.id,
      sources: [
        { kind: 'person', userId: company.org.editor.id },
        { kind: 'dataset', datasetId: company.datasetId, version: 1 },
      ],
    });

    // The model saw the company's own dataset, with its id and columns, and the prompt is logged.
    const [request] = provider.requestsFor(GENERATION_PURPOSE);
    expect(request!.context).toContain(company.datasetId);
    expect(request!.context).toContain('"key": "amount"');
    const { rows } = await h.owner.query<{ sources: { kind: string; datasetId?: string }[] }>(
      `select sources from ai_calls where id = $1`,
      [out.aiCallId],
    );
    expect(rows[0]!.sources).toContainEqual(
      expect.objectContaining({ kind: 'dataset', datasetId: company.datasetId }),
    );

    // And it runs: a test run succeeds, adding up the company's (empty) sales.
    const run = await testRunAutomation(h.db, company.org.editor, {
      automationId: out.automation.id,
    });
    expect((await runner.advance(h.db, { orgId: company.org.id, runId: run.id })).outcome).toBe(
      'succeeded',
    );
  });

  it('2. Invalid AI output is rejected and reported, never stored', async () => {
    const company = await generationCompany(h, playbook, { linked: true });
    const before = await countAutomations(company.org.editor);
    const brainVersion = await mainVersion(company.brainId);
    const forkVersion = await mainVersion(company.forkId);

    // An email to an outside address with no approval before it; a dataset the model was never
    // given; and the playbook's requirement left as a placeholder.
    const unapproved = {
      ...salesSummary(company.datasetId),
      steps: [
        ...salesSummary(company.datasetId).steps,
        {
          id: 'mail',
          kind: 'email',
          label: 'Email the bank',
          config: {
            to: { addresses: ['manager@bank.example'] },
            subject: 'Our sales',
            body: { expr: '$string(steps.total.output)' },
          },
        },
      ],
    };
    const unknownDataset = salesSummary(randomUUID());
    const placeholder = {
      ...salesSummary(company.datasetId),
      inputs: [
        {
          key: 'sales',
          label: 'Monthly sales',
          kind: 'table',
          binding: { kind: 'requirement', entryId: playbook.ids.sales },
        },
      ],
    };
    const cases: [unknown, string, string, string | undefined][] = [
      [unapproved, 'consequential-covered', 'description', undefined],
      [unknownDataset, 'references-exist', 'description', undefined],
      [placeholder, 'no-requirement-in-concrete', 'description', company.forkId],
    ];
    for (const [spec, rule, from, forkRepositoryId] of cases) {
      model(proposal(spec));
      const refused = await expectHubError(
        generateAutomation(h.db, company.org.editor, {
          from,
          description: 'Every Monday, add up our sales.',
          ...(forkRepositoryId ? { forkRepositoryId } : {}),
        }),
        'AI_OUTPUT_INVALID',
      );
      // Reported: every problem, with the rule it breaks and the AI call that proposed it.
      const issues = refused.details!.issues as unknown as { rule: string; message: string }[];
      expect(issues.map((i) => i.rule)).toEqual([rule]);
      expect(issues[0]!.message).toMatch(/\S/);
      expect(refused.details!.aiCallId).toEqual(expect.any(String));
      expect(refused.message).toMatch(/does not pass the safety checks, so nothing was saved/);
      // The refusal is in the audit log.
      const { rows } = await h.owner.query<{ details: { code: string } }>(
        `select details from audit_log
          where actor_id = $1 and action = 'automation.edit' and result = 'failed'
          order by id desc limit 1`,
        [company.org.editor.id],
      );
      expect(rows[0]!.details.code).toBe('AI_OUTPUT_INVALID');
    }

    // An answer that is not in the format at all, twice: refused by the gateway.
    model({ name: 'Broken' }, { spec: 'not a workflow' });
    await expectHubError(
      generateAutomation(h.db, company.org.editor, {
        from: 'description',
        description: 'Every Monday, add up our sales.',
      }),
      'AI_OUTPUT_INVALID',
    );

    // Never stored: no automation, and neither repository has a new version.
    expect(await countAutomations(company.org.editor)).toBe(before);
    expect(await mainVersion(company.brainId)).toBe(brainVersion);
    expect(await mainVersion(company.forkId)).toBe(forkVersion);
  });

  it('3. A generated automation is a draft, never active', async () => {
    const company = await generationCompany(h, playbook, { linked: true });
    const fromRecipe = await generateAutomation(h.db, company.org.editor, {
      from: 'recipe',
      forkRepositoryId: company.forkId,
      recipeEntryId: playbook.ids.chase,
    });
    model(proposal(salesSummary(company.datasetId)));
    const agent = await h.agentFor(company.org.editor);
    const fromDescription = await generateAutomation(h.db, agent, {
      from: 'description',
      forkRepositoryId: company.forkId,
      description: 'Every Monday, add up our sales and save a summary.',
    });

    for (const generated of [fromRecipe, fromDescription]) {
      const id = generated.automation.id;
      expect(generated.automation).toMatchObject({ state: 'draft', generated: true });
      expect(generated.automation.approvedVersionId).toBeUndefined();
      expect(generated.automation.activatedBy).toBeUndefined();
      // It cannot be switched on, approved without a test run, or run live.
      await expectHubError(
        activateAutomation(h.db, company.org.approver, { automationId: id }),
        'AUTOMATION_NOT_APPROVED',
      );
      await expectHubError(
        approveAutomation(h.db, company.org.approver, { automationId: id }),
        'TEST_RUN_REQUIRED',
      );
      await expectHubError(
        startRun(h.db, company.org.owner, { automationId: id, mode: 'live' }),
        'AUTOMATION_NOT_APPROVED',
      );
      expect((await getAutomation(h.db, company.org.viewer, { automationId: id })).state).toBe(
        'draft',
      );
    }
  });

  it('4. A spec built from a recipe uses the company’s data links, with no placeholder', async () => {
    const company = await generationCompany(h, playbook, { linked: true });
    // No model is connected: a complete recipe is built without AI.
    const out: GeneratedAutomation = await generateAutomation(h.db, company.org.editor, {
      from: 'recipe',
      forkRepositoryId: company.forkId,
      recipeEntryId: playbook.ids.chase,
    });
    expect(out.aiUsed).toBe(false);
    expect(out.aiCallId).toBeUndefined();
    const spec = out.automation.spec!;
    expect(out.automation).toMatchObject({
      name: 'Chase overdue invoices',
      state: 'draft',
      generated: true,
      repositoryId: company.forkId,
      recipeEntryId: playbook.ids.chase,
    });

    // Each requirement is now what the company linked it to; the setting is read at run time.
    expect(spec.inputs.map((i) => [i.key, i.binding])).toEqual([
      ['sales', { kind: 'dataset', datasetId: company.datasetId, version: 'latest' }],
      ['terms', { kind: 'brain-entry', entryId: company.termsFact }],
      ['target', { kind: 'parameter', entryId: playbook.ids.debtorDays }],
    ]);
    expect(bindingKinds(spec)).not.toContain('requirement');
    // The rest of the recipe's workflow is as the author wrote it.
    expect(spec.steps.map((s) => s.id)).toEqual(['late', 'tell']);
    expect(spec.trigger).toEqual({
      kind: 'schedule',
      cron: '0 8 * * 1',
      timezone: 'Europe/London',
    });
    // Based on the playbook entries it was built from, at the fork's version.
    const at = await mainVersion(company.forkId);
    const based = (spec.basedOn ?? []).map((b) => b.entryId).sort();
    expect(based).toEqual(
      [
        playbook.ids.chase,
        playbook.ids.sales,
        playbook.ids.terms,
        playbook.ids.debtorDays,
        playbook.ids.escalate,
      ].sort(),
    );
    // The automation's own version is newer than the one read; what it is based on is not.
    expect((spec.basedOn ?? []).every((b) => b.repositoryId === company.forkId)).toBe(true);
    expect(new Set((spec.basedOn ?? []).map((b) => b.commitId)).size).toBe(1);
    expect(at).not.toBe(spec.basedOn![0]!.commitId);

    // The explanation names the company's data; the assumptions say what to check.
    expect(out.explanation).toContainEqual(expect.stringMatching(/Monthly sales/));
    expect(out.assumptions).toEqual([
      '"Target debtor days" has no setting of your own yet, so the playbook’s default is used until you set one in the adaptation workspace.',
    ]);
    // Sources: the recipe and the two data links.
    const entry = await getEntry(h.db, company.org.editor, {
      repositoryId: company.forkId,
      entryId: out.automation.entryId,
    });
    expect(entry.provenance).toMatchObject({ ai: 'none' });
    expect(entry.provenance!.sources).toHaveLength(3);

    // A test run reads the company's data through the links, and succeeds.
    const run = await testRunAutomation(h.db, company.org.editor, {
      automationId: out.automation.id,
    });
    const outcome = (await runner.advance(h.db, { orgId: company.org.id, runId: run.id })).outcome;
    const record = await getRun(h.db, company.org.editor, { runId: run.id });
    expect({ outcome, error: record.error }).toEqual({ outcome: 'succeeded', error: undefined });
    // Its sales above the target debtor days (the playbook's default, 45): read from the dataset.
    expect(record.steps.find((s) => s.stepId === 'late')?.output).toEqual([
      { customer: 'Acme', amount: 1200 },
    ]);

    // A recipe whose data is not all linked is refused, naming what is missing; nothing is saved.
    const before = await countAutomations(company.org.editor);
    const refused = await expectHubError(
      generateAutomation(h.db, company.org.editor, {
        from: 'recipe',
        forkRepositoryId: company.forkId,
        recipeEntryId: playbook.ids.alert,
      }),
      'VALIDATION_FAILED',
    );
    expect(refused.details!.issues).toEqual([
      {
        field: '/recipeEntryId',
        code: 'required',
        message:
          'It needs "Stock on hand", which is not linked to your company’s data yet. Link it in the adaptation workspace first.',
      },
    ]);
    expect(await countAutomations(company.org.editor)).toBe(before);
  });
});
