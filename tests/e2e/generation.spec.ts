/**
 * Generating an automation on screen (WP-33's service, its screens built after the review of
 * Wave 9). People sign up through the screens; the expert's playbook, the company's Company Brain
 * fact, its fork and the data link are made through @hub/core as those people (linking on screen
 * is tested in adaptation.spec.ts). Everything about generating is done on screen. The server has
 * no AI key, so only a recipe with a workflow template can be turned into an automation; the AI
 * paths say AI is not connected and offer the way to build it by hand.
 */
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { test, type BrowserContext, type Page } from '@playwright/test';
import { findBannedTerms, type Actor, type AutomationSpec } from '@hub/contracts';
import {
  appDatabase,
  createDraft,
  createRelease,
  createRepository,
  deleteDraft,
  forkRepository,
  linkRequirement,
  listEntries,
  listReleases,
  publishDraft,
  putBrainEntry,
  putDraftEntry,
  saveVersion,
} from '@hub/core';
import { actorOf, expect, signUpWithOrganisation, visit } from './history-fixtures.js';

const run = randomBytes(4).toString('hex');
const address = (label: string) => `generation-e2e-${label}-${run}@example.test`;

const NAMES = {
  playbook: `Customer terms playbook ${run}`,
  fork: `Our customer terms ${run}`,
  terms: 'Payment terms',
  templated: 'Remind the team of our terms',
  outlined: 'Monthly terms review',
};

async function axeViolations(page: Page) {
  await page.mouse.move(0, 0);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(400);
  const require = createRequire(import.meta.url);
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    const browser = globalThis as unknown as {
      axe: { run: (context: unknown) => Promise<unknown> };
      document: unknown;
    };
    const result = (await browser.axe.run(browser.document)) as {
      violations: { id: string; nodes: { target: string[] }[] }[];
    };
    return result.violations.map(
      (v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`,
    );
  });
}

/** The screen's own words, leaving out what people wrote (as automations.spec.ts reads them). */
async function productText(page: Page): Promise<string> {
  return page.evaluate(() => {
    type Node = {
      querySelectorAll(selector: string): Iterable<Node>;
      remove(): void;
      cloneNode(deep: boolean): Node;
      getAttribute(name: string): string | null;
      textContent: string | null;
    };
    const document = (globalThis as unknown as { document: { body: Node } }).document;
    const clone = document.body.cloneNode(true);
    for (const n of clone.querySelectorAll('[data-user-content], script, style, template'))
      n.remove();
    const attributes: string[] = [];
    for (const n of clone.querySelectorAll('[aria-label], [title], [placeholder], [alt]'))
      for (const name of ['aria-label', 'title', 'placeholder', 'alt']) {
        const value = n.getAttribute(name);
        if (value) attributes.push(value);
      }
    return `${clone.textContent ?? ''}\n${attributes.join('\n')}`;
  });
}

/** Changes a repository's main version through a draft of its own. */
async function write(
  actor: Actor,
  repositoryId: string,
  entries: { typeId: string; data: Record<string, unknown> }[],
): Promise<string[]> {
  const db = appDatabase();
  const draft = await createDraft(db, actor, { repositoryId, title: 'The playbook' });
  const ids: string[] = [];
  for (const entry of entries)
    ids.push((await putDraftEntry(db, actor, { repositoryId, draftId: draft.id, entry })).entryId);
  await saveVersion(db, actor, { repositoryId, draftId: draft.id, message: 'The playbook' });
  await publishDraft(db, actor, { repositoryId, draftId: draft.id });
  await deleteDraft(db, actor, { repositoryId, draftId: draft.id });
  return ids;
}

/** A workflow template: tell the editors the company's payment terms. */
function remindTemplate(termsId: string): AutomationSpec {
  return {
    specVersion: 1,
    name: NAMES.templated,
    trigger: { kind: 'manual' },
    inputs: [
      {
        key: 'terms',
        label: 'Our payment terms',
        kind: 'text',
        binding: { kind: 'requirement', entryId: termsId },
      },
    ],
    steps: [
      {
        id: 'remind',
        kind: 'notify',
        label: 'Remind the team',
        config: { recipients: { roles: ['editor'] }, message: 'Check the payment terms.' },
      },
    ],
  } as AutomationSpec;
}

/**
 * The expert's playbook: one data requirement and two recipes needing it, one with a workflow
 * template (built without AI) and one with only an outline (AI proposes it). Released 1.0.
 */
async function publishPlaybook(expert: Actor): Promise<string> {
  const db = appDatabase();
  const repository = await createRepository(db, expert, {
    name: NAMES.playbook,
    summary: 'Keep everyone to the terms.',
    visibility: 'public',
  });
  const [terms] = await write(expert, repository.id, [
    {
      typeId: 'hub.data-requirement',
      data: { name: NAMES.terms, description: 'The terms customers pay on.', dataKind: 'text' },
    },
  ]);
  await write(expert, repository.id, [
    {
      typeId: 'hub.automation-recipe',
      data: {
        name: NAMES.templated,
        purpose: 'Remind the team what our payment terms are.',
        requires: [{ entryId: terms }],
        specTemplate: remindTemplate(terms!),
      },
    },
    {
      typeId: 'hub.automation-recipe',
      data: {
        name: NAMES.outlined,
        purpose: 'Each month, check the terms still hold.',
        outline: 'Read the terms and tell the owners whether they changed.',
        requires: [{ entryId: terms }],
      },
    },
  ]);
  await createRelease(db, expert, { repositoryId: repository.id, version: '1.0' });
  return repository.id;
}

/** The company's fork with its payment terms fact linked to the playbook's requirement. */
async function adaptedFork(company: Actor, playbookId: string): Promise<string> {
  const db = appDatabase();
  const put = await putBrainEntry(db, company, {
    entry: {
      typeId: 'hub.company.fact',
      data: { name: 'Payment terms are 30 days', statement: 'Customers pay within 30 days.' },
    },
    provenance: {
      basis: 'verified-fact',
      sources: [{ kind: 'person', userId: company.id, statedAt: new Date().toISOString() }],
    },
  } as Parameters<typeof putBrainEntry>[2]);
  await saveVersion(db, company, {
    repositoryId: put.repositoryId,
    draftId: put.draftId,
    message: 'Payment terms',
  });
  await publishDraft(db, company, { repositoryId: put.repositoryId, draftId: put.draftId });
  await deleteDraft(db, company, { repositoryId: put.repositoryId, draftId: put.draftId });

  const [release] = await listReleases(db, company, { repositoryId: playbookId });
  const fork = await forkRepository(db, company, {
    repositoryId: playbookId,
    releaseId: release!.id,
    name: NAMES.fork,
    acceptLicence: true,
  });
  const requirements = (await listEntries(db, company, { repositoryId: fork.id })).entries.filter(
    (e) => e.typeId === 'hub.data-requirement',
  );
  await linkRequirement(db, company, {
    repositoryId: fork.id,
    requirementId: requirements[0]!.id,
    source: { kind: 'brain-entry', entryId: put.entryId },
  });
  return fork.id;
}

let companyContext: BrowserContext;
let forkId: string;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(600_000);
  const expertContext = await browser.newContext();
  const expertPage = await expertContext.newPage();
  await signUpWithOrganisation(
    expertPage,
    'Gwen Expert',
    address('expert'),
    `Terms Experts ${run}`,
  );
  const playbookId = await publishPlaybook(await actorOf(expertContext));
  await expertContext.close();

  companyContext = await browser.newContext();
  const companyPage = await companyContext.newPage();
  await signUpWithOrganisation(
    companyPage,
    'Gus Generator',
    address('company'),
    `Harbourside Supplies ${run}`,
  );
  forkId = await adaptedFork(await actorOf(companyContext), playbookId);
  await companyPage.close();
});

test.afterAll(async () => {
  await companyContext?.close();
});

test('1. A ready recipe becomes a draft automation from the Adapt page, to be checked and approved', async () => {
  test.setTimeout(300_000);
  const page = await companyContext.newPage();
  await visit(page, `/repositories/${forkId}/adapt`);
  const recipe = page
    .getByRole('list', { name: 'Automation opportunities' })
    .getByRole('listitem', { name: NAMES.templated });
  await expect(recipe.getByText('Ready: your data is linked')).toBeVisible();
  await expect(recipe.getByText('Built from the recipe and your linked data.')).toBeVisible();
  await recipe.getByRole('button', { name: 'Create a draft automation' }).click();

  const proposal = recipe.getByRole('region', { name: `Proposed automation: ${NAMES.templated}` });
  await expect(proposal.getByText(`Draft saved: ${NAMES.templated}`)).toBeVisible();
  await expect(
    proposal.getByText(
      'It cannot run until it has had a test run and someone else has approved it.',
      {
        exact: false,
      },
    ),
  ).toBeVisible();
  await expect(proposal.getByText('What it does')).toBeVisible();
  expect(findBannedTerms(await productText(page))).toEqual([]);
  expect(await axeViolations(page)).toEqual([]);

  // The draft: marked as proposed, a draft, and nothing can run it yet.
  await proposal.getByRole('link', { name: 'Open the draft' }).click();
  await expect(page).toHaveURL(/\/automations\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1, name: NAMES.templated })).toBeVisible();
  await expect(page.getByText('Proposed for you')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Run now' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Run a test' })).toBeVisible();
  expect(findBannedTerms(await productText(page))).toEqual([]);
  expect(await axeViolations(page)).toEqual([]);
  await page.close();
});

test('2. The automations screen lists the recipes; without AI, the AI paths offer building by hand', async () => {
  test.setTimeout(300_000);
  const page = await companyContext.newPage();
  await visit(page, '/automations');
  const section = page.locator('section', {
    has: page.getByRole('heading', { level: 2, name: 'Generate an automation' }),
  });
  const recipes = section.getByRole('list', { name: 'Automation recipes' });
  await expect(recipes.getByRole('listitem', { name: NAMES.templated })).toBeVisible();
  // The automation made in test 1 is listed with the others.
  await expect(page.getByRole('link', { name: NAMES.templated }).first()).toBeVisible();

  // A recipe with only an outline is proposed by AI, which is not connected here.
  const outlined = recipes.getByRole('listitem', { name: NAMES.outlined });
  await expect(
    outlined.getByText('AI proposes the steps from the recipe and your data.'),
  ).toBeVisible();
  await outlined.getByRole('button', { name: 'Create a draft automation' }).click();
  await expect(outlined.getByText('AI is not connected yet.', { exact: false })).toBeVisible();
  await expect(outlined.getByRole('link', { name: 'Build it by hand' })).toHaveAttribute(
    'href',
    '/automations?new=1',
  );

  // A description: one is needed, and without AI it cannot be turned into steps.
  const describe = section.getByRole('form', { name: 'Describe an automation' });
  await expect(
    describe.getByText('AI is not connected yet, so a description', { exact: false }),
  ).toBeVisible();
  await describe.getByRole('button', { name: 'Propose an automation' }).click();
  await expect(describe.getByText('Say what the automation should do.')).toBeVisible();
  await describe
    .getByLabel('What should it do?')
    .fill('Every Monday, tell the owners which customers are more than 30 days late.');
  await describe.getByRole('button', { name: 'Propose an automation' }).click();
  await expect(describe.getByText('AI is not connected yet.', { exact: false })).toBeVisible();
  await expect(describe.getByRole('link', { name: 'Build it by hand' })).toBeVisible();

  expect(findBannedTerms(await productText(page))).toEqual([]);
  expect(await axeViolations(page)).toEqual([]);
  await page.close();
});
