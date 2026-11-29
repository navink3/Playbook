/**
 * The rules around automation generation. Who may generate, what happens without AI, recipes with
 * no workflow template, recommendations, isolation and input problems. Real PostgreSQL as hub_app;
 * AI through the gateway with the scripted provider.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, AutomationSpec } from '@playbook/contracts';
import { ScriptedProvider, createAiGateway } from '@playbook/ai';
import {
  GENERATION_PURPOSE,
  generateAutomation,
  listAutomationRecommendations,
  listAutomations,
  setAiGateway,
  stopJobQueue,
} from '../src/index.js';
import { expectPlaybookError } from './fixtures.js';
import {
  generationCompany,
  publishGenerationPlaybook,
  type GenerationCompany,
  type GenerationPlaybook,
} from './automation-generation-fixtures.js';
import { createRepositoryHarness, type RepositoryHarness } from './repositories-fixtures.js';

let h: RepositoryHarness;
let playbook: GenerationPlaybook;
let linked: GenerationCompany;
let unlinked: GenerationCompany;

beforeAll(async () => {
  h = await createRepositoryHarness();
  playbook = await publishGenerationPlaybook(h);
  linked = await generationCompany(h, playbook, { linked: true });
  unlinked = await generationCompany(h, playbook);
});
afterEach(() => setAiGateway(undefined));
afterAll(async () => {
  setAiGateway(undefined);
  if (h) await stopJobQueue(h.db);
  await h?.close();
});

function model(...outputs: unknown[]): ScriptedProvider {
  const provider = new ScriptedProvider();
  for (const output of outputs) provider.queue(GENERATION_PURPOSE, { output });
  setAiGateway(createAiGateway({ provider }));
  return provider;
}

/** A monthly report of what each customer owes, from the company's sales dataset. */
function debtorReport(datasetId: string): AutomationSpec {
  return {
    specVersion: 1,
    name: 'Monthly debtor review',
    trigger: { kind: 'schedule', cron: '0 9 1 * *', timezone: 'Europe/London' },
    inputs: [
      {
        key: 'sales',
        label: 'Monthly sales by customer',
        kind: 'table',
        binding: { kind: 'dataset', datasetId, version: 'latest' },
      },
    ],
    steps: [
      {
        id: 'owed',
        kind: 'calculate',
        label: 'Add up what customers owe',
        config: { expression: '$sum(inputs.sales.amount)' },
      },
      {
        id: 'report',
        kind: 'report',
        label: 'Save the review',
        config: {
          title: 'Debtor review',
          sections: [{ heading: 'Owed', body: { expr: 'steps.owed.output' } }],
        },
      },
    ],
  };
}

const answer = (spec: AutomationSpec) => ({
  name: spec.name,
  spec,
  assumptions: ['The review is saved on the first of each month.'],
});

const count = async (actor: Actor) => (await listAutomations(h.db, actor, {})).length;

describe('automation generation: rules', () => {
  it('only the organisation itself generates: outsiders get NOT_FOUND, viewers FORBIDDEN', async () => {
    const recipe = {
      from: 'recipe',
      forkRepositoryId: linked.forkId,
      recipeEntryId: playbook.ids.chase,
    };
    await expectPlaybookError(generateAutomation(h.db, unlinked.org.editor, recipe), 'NOT_FOUND');
    await expectPlaybookError(generateAutomation(h.db, h.org.owner, recipe), 'NOT_FOUND');
    await expectPlaybookError(generateAutomation(h.db, linked.org.viewer, recipe), 'FORBIDDEN');
    // A description into another organisation's repository is NOT_FOUND before any AI is asked.
    const provider = model(answer(debtorReport(linked.datasetId)));
    await expectPlaybookError(
      generateAutomation(h.db, unlinked.org.editor, {
        from: 'description',
        forkRepositoryId: linked.forkId,
        description: 'A monthly debtor review.',
      }),
      'NOT_FOUND',
    );
    expect(provider.requests).toHaveLength(0);
    // A recipe is read only from a fork: the expert's own playbook is not adapted.
    await expectPlaybookError(
      generateAutomation(h.db, h.org.editor, {
        from: 'recipe',
        forkRepositoryId: playbook.repositoryId,
        recipeEntryId: playbook.ids.chase,
      }),
      'NOT_FOUND',
    );
    // Recommendations: only one's own organisation.
    await expectPlaybookError(
      listAutomationRecommendations(h.db, unlinked.org.editor, { orgId: linked.org.id }),
      'NOT_FOUND',
    );
    const theirs = await listAutomationRecommendations(h.db, unlinked.org.viewer, {});
    expect(theirs.every((r) => r.forkRepositoryId === unlinked.forkId)).toBe(true);
  });

  it('without AI a description is AI_NOT_CONNECTED and nothing is saved; a complete recipe still works', async () => {
    const company = await generationCompany(h, playbook, { linked: true });
    const before = await count(company.org.editor);
    await expectPlaybookError(
      generateAutomation(h.db, company.org.editor, {
        from: 'description',
        description: 'A monthly debtor review.',
      }),
      'AI_NOT_CONNECTED',
    );
    // A recipe with no workflow template needs AI too.
    await expectPlaybookError(
      generateAutomation(h.db, company.org.editor, {
        from: 'recipe',
        forkRepositoryId: company.forkId,
        recipeEntryId: playbook.ids.review,
      }),
      'AI_NOT_CONNECTED',
    );
    expect(await count(company.org.editor)).toBe(before);
    const built = await generateAutomation(h.db, company.org.editor, {
      from: 'recipe',
      forkRepositoryId: company.forkId,
      recipeEntryId: playbook.ids.chase,
      description: 'Also tell the sales team.',
    });
    expect(built.aiUsed).toBe(false);
    // The description could not change a recipe built as written, and the proposal says so.
    expect(built.assumptions).toContainEqual(
      expect.stringMatching(/your description did not change it/),
    );
    expect(await count(company.org.editor)).toBe(before + 1);
  });

  it('a recipe with no workflow template is proposed by AI from the recipe and the data links', async () => {
    const provider = model(answer(debtorReport(linked.datasetId)));
    const out = await generateAutomation(h.db, linked.org.editor, {
      from: 'recipe',
      forkRepositoryId: linked.forkId,
      recipeEntryId: playbook.ids.review,
    });
    expect(out).toMatchObject({
      aiUsed: true,
      automation: {
        state: 'draft',
        generated: true,
        repositoryId: linked.forkId,
        recipeEntryId: playbook.ids.review,
      },
    });
    // Based on the recipe and what it needs, worked out by the service, at the version read.
    expect((out.automation.spec!.basedOn ?? []).map((b) => b.entryId).sort()).toEqual(
      [playbook.ids.review, playbook.ids.sales].sort(),
    );
    const [request] = provider.requestsFor(GENERATION_PURPOSE);
    // The recipe first, then what it needs; the company's data link, dataset and brain fact.
    expect(request!.task).toContain('"Monthly debtor review"');
    const context = request!.context;
    expect(context.indexOf('Monthly debtor review')).toBeLessThan(
      context.indexOf('Monthly sales by customer'),
    );
    expect(context).toContain('"kind": "dataset-column"');
    expect(context).toContain(linked.datasetId);
    expect(context).toContain(linked.termsFact);
    // Nothing of another company is in the prompt or its log.
    expect(context).not.toContain(unlinked.datasetId);
    expect(context).not.toContain(unlinked.termsFact);
    const { rows } = await h.owner.query<{ sources: unknown[] }>(
      `select sources from ai_calls where id = $1`,
      [out.aiCallId],
    );
    expect(JSON.stringify(rows[0]!.sources)).not.toContain(unlinked.datasetId);
    expect(JSON.stringify(rows[0]!.sources)).not.toContain(unlinked.brainId);
  });

  it('an AI agent generates drafts too, and its proposals are accepted for review by its person', async () => {
    const agent = await h.agentFor(linked.org.editor);
    model(answer(debtorReport(linked.datasetId)));
    const out = await generateAutomation(h.db, agent, {
      from: 'description',
      forkRepositoryId: linked.forkId,
      description: 'A monthly debtor review.',
    });
    expect(out.automation).toMatchObject({
      state: 'draft',
      createdBy: { kind: 'agent', id: agent.id },
    });
  });

  it('recommendations: every recipe of the forks, ready ones first, with what is missing', async () => {
    const mine = await listAutomationRecommendations(h.db, linked.org.viewer, {});
    expect(
      mine.map((r) => ({
        title: r.title,
        ready: r.ready,
        missing: r.missing,
        hasTemplate: r.hasTemplate,
      })),
    ).toEqual([
      { title: 'Chase overdue invoices', ready: true, missing: [], hasTemplate: true },
      { title: 'Monthly debtor review', ready: true, missing: [], hasTemplate: false },
      { title: 'Stock alert', ready: false, missing: ['Stock on hand'], hasTemplate: true },
    ]);
    const chase = mine.find((r) => r.recipeEntryId === playbook.ids.chase)!;
    expect(chase).toMatchObject({
      forkRepositoryId: linked.forkId,
      parametersNotSet: [playbook.ids.debtorDays],
      missingRequirementIds: [],
    });
    const theirs = await listAutomationRecommendations(h.db, unlinked.org.viewer, {
      forkRepositoryId: unlinked.forkId,
    });
    expect(theirs.map((r) => [r.title, r.ready, r.missing])).toEqual([
      ['Chase overdue invoices', false, ['Monthly sales by customer', 'Payment terms']],
      ['Monthly debtor review', false, ['Monthly sales by customer']],
      ['Stock alert', false, ['Stock on hand']],
    ]);
  });

  it('names every problem with a request at its field', async () => {
    const refused = await expectPlaybookError(
      generateAutomation(h.db, linked.org.editor, { from: 'recipe' }),
      'VALIDATION_FAILED',
    );
    expect(refused.details!.issues!.map((i) => i.field)).toEqual([
      '/forkRepositoryId',
      '/recipeEntryId',
    ]);
    const described = await expectPlaybookError(
      generateAutomation(h.db, linked.org.editor, {
        from: 'description',
        description: '   ',
        recipeEntryId: playbook.ids.review,
      }),
      'VALIDATION_FAILED',
    );
    expect(described.details!.issues!.map((i) => i.field)).toEqual([
      '/description',
      '/forkRepositoryId',
    ]);
    const unknown = await expectPlaybookError(
      generateAutomation(h.db, linked.org.editor, { from: 'anything' }),
      'VALIDATION_FAILED',
    );
    expect(unknown.details!.issues!.map((i) => i.field)).toEqual(['/from']);
    const notRecipe = await expectPlaybookError(
      generateAutomation(h.db, linked.org.editor, {
        from: 'recipe',
        forkRepositoryId: linked.forkId,
        recipeEntryId: playbook.ids.sales,
      }),
      'VALIDATION_FAILED',
    );
    expect(notRecipe.details!.issues).toEqual([
      expect.objectContaining({ field: '/recipeEntryId', code: 'invalid-reference' }),
    ]);
  });
});
