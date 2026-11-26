/**
 * WP-27 browser tests: adapting a fork of a playbook to the company on screen. People sign up
 * through the screens; the expert's playbook, the company's dataset, its Company Brain fact and its
 * forks are made through the @hub/core services as those people (and, for test 3, the AI proposal,
 * with a provider for the tests behind a gateway registered in this process). Every link, setting
 * and decision the tests are about is made on screen. The server itself has no AI key.
 */
import { createRequire } from 'node:module';
import { randomBytes } from 'node:crypto';
import { test, type BrowserContext, type Page } from '@playwright/test';
import type { Actor } from '@hub/contracts';
import {
  createAiGateway,
  type AiProvider,
  type ProviderRequest,
  type ProviderResult,
} from '@hub/ai';
import {
  appDatabase,
  createDataset,
  createDraft,
  createRelease,
  createRepository,
  deleteDraft,
  forkRepository,
  listEntries,
  listReleases,
  proposeCustomisations,
  publishDraft,
  putBrainEntry,
  putDraftEntry,
  saveVersion,
  setAiGateway,
} from '@hub/core';
import { actorOf, expect, signUpWithOrganisation, visit } from './history-fixtures.js';

const run = randomBytes(4).toString('hex');

/** A unique address: Mailpit and the database are shared with other runs and other agents. */
function address(label: string): string {
  return `wp27-e2e-${label}-${run}@example.test`;
}

const NAMES = {
  playbook: `Debtor days playbook ${run}`,
  dataset: `Sales ledger ${run}`,
  fact: 'Payment terms are 30 days',
  sales: 'Monthly sales by customer',
  terms: 'Payment terms',
  parameter: 'Target debtor days',
  condition: 'Customers buy on credit',
  recipe: 'Chase overdue invoices',
  rule: 'Escalate late payers',
};

async function axeViolations(page: Page) {
  // Check the screen at rest: no pointer over a button, and colour changes finished, so the check
  // does not catch a button half-way between two colours.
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

interface Playbook {
  repositoryId: string;
  ids: { sales: string; terms: string; parameter: string; rule: string };
}

/**
 * The expert's playbook: two data requirements (one essential), a setting to choose, a condition
 * checked with payment terms, a recipe needing both requirements, and a decision rule. Released.
 */
async function publishPlaybook(expert: Actor): Promise<Playbook> {
  const db = appDatabase();
  const repository = await createRepository(db, expert, {
    name: NAMES.playbook,
    summary: 'Get paid sooner.',
    visibility: 'public',
  });
  const [sales, terms, parameter] = await write(expert, repository.id, [
    {
      typeId: 'hub.data-requirement',
      data: {
        name: NAMES.sales,
        description: 'What each customer bought, each month.',
        dataKind: 'table',
        essential: true,
      },
    },
    {
      typeId: 'hub.data-requirement',
      data: { name: NAMES.terms, description: 'The terms customers pay on.', dataKind: 'text' },
    },
    {
      typeId: 'hub.parameter',
      data: {
        name: NAMES.parameter,
        description: 'How quickly customers should pay.',
        valueKind: 'number',
        defaultNumber: 45,
      },
    },
  ]);
  const [, , rule] = await write(expert, repository.id, [
    {
      typeId: 'hub.applicability-condition',
      data: {
        name: NAMES.condition,
        effect: 'applies-when',
        description: 'Most customers pay after delivery.',
        inputs: [{ entryId: terms }],
      },
    },
    {
      typeId: 'hub.automation-recipe',
      data: {
        name: NAMES.recipe,
        purpose: 'Remind customers whose invoices are late.',
        requires: [{ entryId: sales }, { entryId: terms }],
        parameters: [{ entryId: parameter }],
      },
    },
    {
      typeId: 'hub.decision-rule',
      data: {
        name: NAMES.rule,
        when: 'An invoice is 30 days late.',
        then: 'Call the customer.',
      },
    },
  ]);
  await createRelease(db, expert, { repositoryId: repository.id, version: '1.0' });
  return {
    repositoryId: repository.id,
    ids: { sales: sales!, terms: terms!, parameter: parameter!, rule: rule! },
  };
}

/** The company's own data: a sales dataset and a verified Company Brain fact. */
async function companyData(company: Actor): Promise<{ factId: string }> {
  const db = appDatabase();
  await createDataset(db, company, {
    name: NAMES.dataset,
    fileName: 'sales.csv',
    bytes: new Uint8Array(Buffer.from('Customer,Amount\nAcme,1200\nBolt,800\n', 'utf8')),
  });
  const put = await putBrainEntry(db, company, {
    entry: {
      typeId: 'hub.company.fact',
      data: { name: NAMES.fact, statement: 'Our customers pay within 30 days of the invoice.' },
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
  return { factId: put.entryId };
}

/** A new fork of release 1.0 in the company. */
async function newFork(company: Actor, playbook: Playbook, label: string): Promise<string> {
  const db = appDatabase();
  const [release] = await listReleases(db, company, { repositoryId: playbook.repositoryId });
  const fork = await forkRepository(db, company, {
    repositoryId: playbook.repositoryId,
    releaseId: release!.id,
    name: `Our debtor days ${label} ${run}`,
    acceptLicence: true,
  });
  return fork.id;
}

let expertContext: BrowserContext;
let companyContext: BrowserContext;
let company: Actor;
let playbook: Playbook;
let factId: string;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  test.setTimeout(600_000);
  expertContext = await browser.newContext();
  const expertPage = await expertContext.newPage();
  await signUpWithOrganisation(
    expertPage,
    'Esme Expert',
    address('expert'),
    `Ledger Experts ${run}`,
  );
  playbook = await publishPlaybook(await actorOf(expertContext));
  companyContext = await browser.newContext();
  const companyPage = await companyContext.newPage();
  await signUpWithOrganisation(
    companyPage,
    'Ada Adapter',
    address('company'),
    `Quayside Traders ${run}`,
  );
  company = await actorOf(companyContext);
  ({ factId } = await companyData(company));
  await companyPage.close();
});

test.afterAll(async () => {
  setAiGateway(undefined);
  await expertContext?.close();
  await companyContext?.close();
});

/** The panel of one requirement, setting or customisation, by its title. */
function item(page: Page, list: string, title: string) {
  return page.getByRole('list', { name: list, exact: true }).getByRole('article', { name: title });
}

/** Links a requirement on screen to the company data with this label. */
async function link(page: Page, requirement: string, dataLabel: string) {
  const panel = item(page, 'Data requirements', requirement);
  await panel.getByLabel(`Company data for ${requirement}`).selectOption({ label: dataLabel });
  await panel.getByRole('button', { name: /^(Link|Change the link)$/ }).click();
  await expect(panel.getByText('Linked to your data.')).toBeVisible();
  await expect(panel.getByText('Linked', { exact: true })).toBeVisible();
}

const SALES_COLUMN = `${NAMES.dataset}, version 1: Amount`;

test('1. Adapt a fork by hand from requirements to applied customisations', async () => {
  test.setTimeout(600_000);
  const forkId = await newFork(company, playbook, 'one');
  const page = await companyContext.newPage();
  await visit(page, `/repositories/${forkId}`);
  await page.getByRole('link', { name: 'Adapt to your company' }).click();
  await expect(page).toHaveURL(new RegExp(`/repositories/${forkId}/adapt$`));
  await expect(
    page.getByRole('heading', { level: 2, name: 'Adapt to your company' }),
  ).toBeVisible();
  await expect(page.getByText('In progress', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Progress')).toHaveText(
    '0 of 2 requirements linked to your data, 0 of 1 setting chosen.',
  );

  // What the playbook needs, nothing linked yet; the recipe needs data; the condition cannot be checked.
  const sales = item(page, 'Data requirements', NAMES.sales);
  await expect(sales.getByText('Essential')).toBeVisible();
  await expect(sales.getByText('Not linked')).toBeVisible();
  const recipe = page
    .getByRole('list', { name: 'Automation opportunities' })
    .getByRole('listitem', { name: NAMES.recipe });
  await expect(recipe.getByText('Needs more data')).toBeVisible();
  const warnings = page.getByRole('list', { name: 'Applicability warnings' });
  await expect(warnings).toContainText(NAMES.condition);
  await expect(warnings).toContainText('Cannot be checked yet');
  expect(await axeViolations(page)).toEqual([]);

  // Link both requirements: a dataset column and a Company Brain fact.
  await link(page, NAMES.sales, SALES_COLUMN);
  await expect(sales.getByRole('link', { name: SALES_COLUMN })).toHaveAttribute(
    'href',
    /^\/data\//,
  );
  await expect(sales.getByText('Verified')).toBeVisible();
  await link(page, NAMES.terms, NAMES.fact);

  // Choose the setting, with a reason.
  const setting = item(page, 'Settings', NAMES.parameter);
  await expect(setting.getByText('Not chosen yet').first()).toBeVisible();
  await setting.getByLabel(`Your value for ${NAMES.parameter}`).fill('40');
  await setting.getByLabel('Why this value').fill('Our board wants cash in sooner.');
  await setting.getByRole('button', { name: 'Save the setting' }).click();
  await expect(setting.getByText('Setting saved.')).toBeVisible();
  await expect(setting.getByText('Chosen', { exact: true })).toBeVisible();

  // The adaptation is complete, nothing is missing and the automation is possible.
  await expect(page.getByText('Complete', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Progress')).toHaveText(
    '2 of 2 requirements linked to your data, 1 of 1 setting chosen.',
  );
  await expect(
    page.getByText('Nothing is missing: every requirement is linked to your data.'),
  ).toBeVisible();
  await expect(recipe.getByText('Ready: your data is linked')).toBeVisible();
  // The condition is now checked with verified data, so nothing is flagged.
  await expect(warnings).toHaveCount(0);
  await expect(page.getByText('Your linked data shows that every condition is met.')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  // Applied: the fork's main version holds the two links and the setting, as company information.
  const main = await listEntries(appDatabase(), company, { repositoryId: forkId });
  const links = main.entries.filter((e) => e.typeId === 'hub.data-link');
  expect(links.map((l) => (l.data.requirement as { entryId: string }).entryId).sort()).toEqual(
    [playbook.ids.sales, playbook.ids.terms].sort(),
  );
  expect(links.every((l) => l.companyPrivate)).toBe(true);
  const settings = main.entries.filter((e) => e.typeId === 'hub.parameter-value');
  expect(settings).toHaveLength(1);
  expect(settings[0]!.data).toMatchObject({
    parameter: { entryId: playbook.ids.parameter },
    number: 40,
    rationale: 'Our board wants cash in sooner.',
  });
  // After a reload the screen shows the same.
  await page.reload();
  await expect(
    item(page, 'Settings', NAMES.parameter).getByText('Chosen', { exact: true }),
  ).toBeVisible();
  await page.close();
});

test('2. A gap is visible until its data is linked', async () => {
  test.setTimeout(600_000);
  const forkId = await newFork(company, playbook, 'two');
  const page = await companyContext.newPage();
  await visit(page, `/repositories/${forkId}/adapt`);
  const missing = page.getByRole('list', { name: 'Missing data' });
  await expect(missing.getByRole('listitem')).toHaveCount(2);
  // Essential first.
  await expect(missing.getByRole('listitem').first()).toContainText(NAMES.sales);
  await expect(missing.getByRole('listitem').first()).toContainText('Essential');
  await expect(missing).toContainText(NAMES.terms);

  await link(page, NAMES.terms, NAMES.fact);
  await expect(missing.getByRole('listitem')).toHaveCount(1);
  await expect(missing).not.toContainText(NAMES.terms);
  await expect(missing).toContainText(NAMES.sales);
  await page.reload();
  await expect(page.getByRole('list', { name: 'Missing data' })).not.toContainText(NAMES.terms);

  // Removing the link makes it a gap again.
  const terms = item(page, 'Data requirements', NAMES.terms);
  await terms.getByRole('button', { name: `Remove the link for ${NAMES.terms}` }).click();
  await expect(terms.getByText('Not linked')).toBeVisible();
  await expect(page.getByRole('list', { name: 'Missing data' })).toContainText(NAMES.terms);

  // Linked, both are gone.
  await link(page, NAMES.sales, SALES_COLUMN);
  await link(page, NAMES.terms, NAMES.fact);
  await expect(page.getByRole('list', { name: 'Missing data' })).toHaveCount(0);
  await expect(
    page.getByText('Nothing is missing: every requirement is linked to your data.'),
  ).toBeVisible();
  await page.close();
});

/** A provider for the tests that answers from the prompt, finding source ids by title. */
class AnsweringProvider implements AiProvider {
  readonly name = 'scripted';
  readonly connected = true;
  constructor(private readonly answer: (find: (title: string) => string) => unknown) {}
  async generateStructured(request: ProviderRequest): Promise<ProviderResult> {
    const find = (title: string) => {
      const match = new RegExp(`<source id="(source-\\d+)"[^>]*>\\nTitle: ${title} \\(`).exec(
        request.context,
      );
      if (!match) throw new Error(`No source titled "${title}" in the prompt.`);
      return match[1]!;
    };
    return {
      text: JSON.stringify(this.answer(find)),
      model: 'scripted',
      usage: { inputTokens: 0, outputTokens: 0 },
      costUsd: 0,
      refused: false,
    };
  }
}

test('3. Each proposed customisation shows its basis badge and source link', async () => {
  test.setTimeout(600_000);
  const forkId = await newFork(company, playbook, 'three');
  // Core reaches AI through its gateway: register one in this process for the proposal only.
  setAiGateway(
    createAiGateway({
      provider: new AnsweringProvider((find) => ({
        customisations: [
          {
            entryId: playbook.ids.parameter,
            data: { number: 35 },
            reason: 'Your customers pay within 30 days.',
            citations: [find(NAMES.fact)],
          },
          {
            entryId: playbook.ids.rule,
            data: { then: 'Call the customer and copy the account manager.' },
            reason: 'The playbook leaves out who else should know.',
            citations: [find(NAMES.rule)],
          },
        ],
      })),
    }),
  );
  const proposed = await proposeCustomisations(appDatabase(), company, {
    repositoryId: forkId,
  }).finally(() => setAiGateway(undefined));
  expect(proposed.customisations).toHaveLength(2);
  const number = proposed.changeRequest.number;

  const page = await companyContext.newPage();
  await visit(page, `/repositories/${forkId}/adapt`);
  const list = page.getByRole('list', { name: 'Proposed customisations' });
  await expect(list.getByRole('article')).toHaveCount(2);

  const setting = item(page, 'Proposed customisations', NAMES.parameter);
  await expect(setting.getByText('Verified', { exact: true })).toBeVisible();
  await expect(setting.getByText('Suggested by AI', { exact: true })).toBeVisible();
  const settingSource = setting
    .getByRole('list', { name: `Sources for ${NAMES.parameter}` })
    .getByRole('link');
  await expect(settingSource).toHaveCount(1);
  await expect(settingSource).toHaveAttribute('href', new RegExp(`^/company/entries/${factId}`));

  const rule = item(page, 'Proposed customisations', NAMES.rule);
  await expect(rule.getByText('Assumption', { exact: true })).toBeVisible();
  await expect(rule.getByText('Suggested by AI', { exact: true })).toBeVisible();
  await expect(rule).toContainText('Call the customer and copy the account manager.');
  const ruleSource = rule
    .getByRole('list', { name: `Sources for ${NAMES.rule}` })
    .getByRole('link');
  await expect(ruleSource).toHaveCount(1);
  expect(await axeViolations(page)).toEqual([]);

  // Each source link opens: the Company Brain fact, and the playbook's own rule.
  await settingSource.click();
  await expect(page.getByRole('heading', { level: 1, name: NAMES.fact })).toBeVisible();
  await page.goBack();
  await item(page, 'Proposed customisations', NAMES.rule)
    .getByRole('list', { name: `Sources for ${NAMES.rule}` })
    .getByRole('link')
    .click();
  await expect(page.getByRole('main')).toContainText(NAMES.rule);
  await expect(page.getByText('We could not find that.')).toHaveCount(0);

  // Decline the rule's change: only the setting is left to review on the change request.
  await visit(page, `/repositories/${forkId}/adapt`);
  await item(page, 'Proposed customisations', NAMES.rule)
    .getByRole('button', { name: `Decline the change to ${NAMES.rule}` })
    .click();
  await expect(
    page.getByRole('list', { name: 'Proposed customisations' }).getByRole('article'),
  ).toHaveCount(1);
  await expect(item(page, 'Proposed customisations', NAMES.parameter)).toBeVisible();
  await page.getByRole('link', { name: 'Review and accept' }).click();
  await expect(page).toHaveURL(new RegExp(`/repositories/${forkId}/changes/${number}$`));
  await expect(page.getByRole('main')).toContainText(NAMES.parameter);
  await expect(page.getByRole('main')).not.toContainText('copy the account manager');
  await page.close();
});

test('4. With no AI key, the screen says AI is not connected and the manual path works', async () => {
  test.setTimeout(600_000);
  const forkId = await newFork(company, playbook, 'four');
  const page = await companyContext.newPage();
  await visit(page, `/repositories/${forkId}/adapt`);
  await expect(
    page
      .getByRole('note')
      .filter({ hasText: 'AI is not connected yet. You can continue without it.' }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Propose customisations' })).toHaveCount(0);
  await expect(page.getByText('No customisations have been proposed yet.')).toBeVisible();

  // The manual path: link, choose the setting, and the adaptation is complete.
  await link(page, NAMES.sales, SALES_COLUMN);
  await link(page, NAMES.terms, NAMES.fact);
  const setting = item(page, 'Settings', NAMES.parameter);
  await setting.getByLabel(`Your value for ${NAMES.parameter}`).fill('lots');
  await setting.getByRole('button', { name: 'Save the setting' }).click();
  await expect(setting.getByText('Enter a number.')).toBeVisible();
  await setting.getByLabel(`Your value for ${NAMES.parameter}`).fill('45');
  await setting.getByRole('button', { name: 'Save the setting' }).click();
  await expect(setting.getByText('Setting saved.')).toBeVisible();
  await expect(page.getByText('Complete', { exact: true })).toBeVisible();
  await page.close();
});

test('5. The opportunity scan ranks the playbook from the company’s data, and its suggestions link on screen', async () => {
  test.setTimeout(600_000);
  const page = await companyContext.newPage();

  // Opportunities: the playbook, with what the company has of what it needs.
  await visit(page, '/opportunities');
  await expect(page.getByRole('heading', { level: 1, name: 'Opportunities' })).toBeVisible();
  const card = page
    .getByRole('list', { name: 'Playbooks by fit' })
    .getByRole('listitem')
    .filter({ has: page.getByRole('link', { name: NAMES.playbook, exact: true }) });
  await expect(card.getByText('Partial fit')).toBeVisible();
  await expect(
    card.getByText('You have 1 of the 2 things it needs, and probably 1 more.'),
  ).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  // One playbook: each thing it needs, and what of the company's matches it.
  await card.getByRole('link', { name: NAMES.playbook, exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: NAMES.playbook })).toBeVisible();
  const needs = page.getByRole('list', { name: 'What it needs' });
  const terms = needs.getByRole('listitem').filter({ hasText: NAMES.terms }).first();
  await expect(terms.getByText('You have it')).toBeVisible();
  await expect(terms.getByText(NAMES.fact, { exact: true })).toBeVisible();
  await expect(
    page.getByText('AI is not connected yet, so there is no written reason.'),
  ).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  // A new fork: the Adapt screen suggests the company's data, linked in one click.
  const forkId = await newFork(company, playbook, 'five');
  await visit(page, `/repositories/${forkId}/adapt`);
  const suggested = page.getByRole('list', { name: 'Suggested links' });
  await expect(suggested).toBeVisible();
  await suggested.getByRole('button', { name: `Link it for ${NAMES.terms}` }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Linked to your data.' })).toBeVisible();
  await expect(
    page.getByRole('list', { name: 'Suggested links' }).getByRole('button', {
      name: `Link it for ${NAMES.terms}`,
    }),
  ).toHaveCount(0);
  await expect(
    item(page, 'Data requirements', NAMES.terms).getByText('Linked', { exact: true }),
  ).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await page.close();
});

test('6. A company that uses the playbook reviews it on screen, the publisher replies, and the Library shows the rating', async () => {
  // Change request 046. The company has forks of the playbook from the tests above.
  test.setTimeout(600_000);
  const page = await companyContext.newPage();
  await visit(page, `/repositories/${playbook.repositoryId}`);
  await page.getByRole('link', { name: 'Reviews', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Reviews' })).toBeVisible();
  await expect(page.getByText('No reviews yet').first()).toBeVisible();

  // Posting without stars says what is missing; with them it is saved, named by default.
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Post your review' }).click();
  await expect(page.getByText('Choose how many stars.')).toBeVisible();
  await page.getByLabel('4 stars').check();
  await page.getByLabel('What your company found').fill('Cut our debtor days by a week.');
  await page.getByRole('button', { name: 'Post your review' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'review is saved' })).toBeVisible();
  const reviews = page.getByRole('list', { name: 'Reviews', exact: true });
  await expect(reviews.getByText('Cut our debtor days by a week.')).toBeVisible();
  await expect(reviews.getByText(`Ada Adapter, Quayside Traders ${run}`)).toBeVisible();
  await expect(page.getByText('4 out of 5 from 1 review')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  // The publisher replies under it.
  const expert = await expertContext.newPage();
  await visit(expert, `/repositories/${playbook.repositoryId}/reviews`);
  await expect(expert.getByText('4 out of 5 from 1 review')).toBeVisible();
  await expert.waitForLoadState('networkidle');
  await expert.getByText('Reply to this review').click();
  await expert.getByLabel('Your reply').fill('Thank you. Version 1.1 adds seasonal sales.');
  await expert.getByRole('button', { name: 'Post your reply' }).click();
  await expect(expert.getByRole('status').filter({ hasText: 'reply is saved' })).toBeVisible();
  await expect(
    expert
      .getByRole('list', { name: 'Reviews', exact: true })
      .getByRole('paragraph')
      .filter({ hasText: 'Thank you. Version 1.1 adds seasonal sales.' }),
  ).toBeVisible();
  expect(await axeViolations(expert)).toEqual([]);
  await expert.close();

  // The company sees the reply; the Library shows the rating and sorts by it.
  await visit(page, `/repositories/${playbook.repositoryId}/reviews`);
  await expect(page.getByText('Reply from the publisher')).toBeVisible();
  await visit(page, '/library?sort=rating');
  await expect(page.getByRole('link', { name: 'Highest rated' })).toHaveAttribute(
    'aria-current',
    'true',
  );
  const card = page.getByRole('article', { name: NAMES.playbook });
  await expect(card.getByText('4 out of 5 from 1 review')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await page.close();
});
