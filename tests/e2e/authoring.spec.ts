/**
 * Browser tests for AI-assisted authoring (WP-24). People sign up through the screens. There is
 * no AI key, so the screens show the manual path; the AI path is proposed in the test process
 * through @hub/core with the scripted provider, then reviewed in the browser.
 */
import { createRequire } from 'node:module';
import { test, type Page } from '@playwright/test';
import { ScriptedProvider, createAiGateway, listAiCalls } from '@hub/ai';
import { withActor } from '@hub/db';
import {
  EXTRACTION_PURPOSE,
  answerCaptureQuestion,
  appDatabase,
  createCaptureSession,
  createRepository,
  extractProposals,
  setAiGateway,
} from '@hub/core';
import { actorOf, expect, run, signUpWithOrganisation, visit } from './history-fixtures.js';

function address(label: string): string {
  return `wp24-e2e-${label}-${run}@example.test`;
}

async function axeViolations(page: Page) {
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

const DECISION_ANSWER =
  'When a customer asks for a discount above 10%, the sales director must approve it. Otherwise the account manager decides.';
const PROBLEM_ANSWER =
  'Distributors lose margin because nobody owns pricing. When it works, margin rises by two points.';
const DOCUMENT =
  'Pricing review guide\n\nNever cut a list price without checking the margin it leaves.';

test('with no AI key, an expert answers the interview and writes entries beside the answers into a draft', async ({
  page,
}) => {
  test.setTimeout(600_000);
  await signUpWithOrganisation(page, 'Erin Expert', address('manual'), `Capture manual ${run}`);
  const expert = await actorOf(page.context());
  const repository = await createRepository(appDatabase(), expert, {
    name: `Pricing playbook ${run}`,
  });

  await visit(page, `/repositories/${repository.id}`);
  await page.getByRole('link', { name: 'Capture your expertise' }).click();
  await expect(
    page.getByRole('heading', { level: 2, name: 'Capture your expertise' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Start an interview' }).click();
  await expect(page).toHaveURL(/\/capture\?session=/);
  await expect(page.getByRole('heading', { level: 3 })).toHaveCount(7);

  // Answer two questions; each answer is kept as written.
  const decisions = page.getByRole('region', { name: /Which decisions do you make/ });
  await decisions.getByRole('textbox', { name: /Your answer/ }).fill(DECISION_ANSWER);
  await decisions.getByRole('button', { name: 'Save answer' }).click();
  await expect(decisions.getByText(DECISION_ANSWER)).toBeVisible();
  await expect(decisions.getByRole('textbox', { name: /Add to your answer/ })).toBeVisible();
  const problem = page.getByRole('region', { name: /What business problem/ });
  await problem.getByRole('textbox', { name: /Your answer/ }).fill(PROBLEM_ANSWER);
  await problem.getByRole('button', { name: 'Save answer' }).click();
  await expect(problem.getByText(PROBLEM_ANSWER)).toBeVisible();

  // Add a document.
  await page.getByLabel('Add a document').setInputFiles({
    name: 'Pricing review guide.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from(DOCUMENT, 'utf8'),
  });
  await page.getByRole('button', { name: 'Add document' }).click();
  await expect(page.getByRole('list', { name: 'Documents added' })).toContainText(
    'Pricing review guide.txt',
  );
  await expect(page.getByRole('list', { name: 'Documents added' })).toContainText('Text read');

  // No key: the screen says so and offers the manual path only.
  await expect(
    page.getByText('AI is not connected yet. You can continue without it.'),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Organise into entries with AI' })).toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);
  await page.getByRole('link', { name: 'Write the entries yourself' }).click();

  // Answers beside empty entries.
  await expect(
    page.getByRole('heading', { level: 2, name: 'Review what was captured' }),
  ).toBeVisible();
  const beside = page.getByRole('region', { name: /Which decisions do you make/ });
  await expect(beside.getByText(DECISION_ANSWER)).toBeVisible();
  await beside.getByRole('textbox', { name: 'Name', exact: true }).fill('Approve large discounts');
  await beside
    .getByRole('textbox', { name: 'When', exact: true })
    .fill('A discount above 10% is asked for.');
  // Saving with a required field missing is refused beside the field.
  await beside.getByRole('button', { name: 'Add to the draft' }).click();
  await expect(beside.getByText('This is required.').first()).toBeVisible();
  await beside
    .getByRole('textbox', { name: 'Then', exact: true })
    .fill('The sales director approves it.');
  await beside.getByRole('button', { name: 'Add to the draft' }).click();
  await expect(beside.getByRole('status')).toContainText(
    'Added “Approve large discounts” to your draft.',
  );
  await expect(page.getByText('Entries you wrote')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  // The draft holds the entry, not yet part of the repository.
  await beside.getByRole('link', { name: 'Open the draft' }).click();
  await expect(page).toHaveURL(/\/drafts\//);
  await expect(page.getByRole('main')).toContainText('Approve large discounts');
  await expect(page.getByRole('main')).toContainText('New, not saved');
});

test('an AI proposal is reviewed item by item: cited entries show their excerpt, suggestions stay out, accepted ones go into a draft', async ({
  page,
}) => {
  test.setTimeout(600_000);
  await signUpWithOrganisation(page, 'Rafa Reviewer', address('review'), `Capture review ${run}`);
  const expert = await actorOf(page.context());
  const db = appDatabase();
  const repository = await createRepository(db, expert, { name: `Discount playbook ${run}` });
  let session = await createCaptureSession(db, expert, { repositoryId: repository.id });
  session = await answerCaptureQuestion(db, expert, {
    sessionId: session.id,
    questionKey: 'decisions',
    answer: DECISION_ANSWER,
  });
  session = await answerCaptureQuestion(db, expert, {
    sessionId: session.id,
    questionKey: 'problem',
    answer: PROBLEM_ANSWER,
  });
  const provider = new ScriptedProvider().queue(EXTRACTION_PURPOSE, {
    output: {
      items: [
        {
          typeId: 'hub.decision-rule',
          data: {
            name: 'Approve large discounts',
            when: 'A customer asks for a discount above 10%.',
            then: 'The sales director approves it.',
          },
          citations: [{ sourceId: 'source-1', quote: 'the sales director must approve it.' }],
        },
        {
          typeId: 'hub.principle',
          data: { name: 'Someone owns pricing', statement: 'Pricing needs an owner.' },
          citations: [{ sourceId: 'source-2', quote: 'nobody owns pricing' }],
        },
        {
          typeId: 'hub.overview',
          data: {
            name: 'Discounts under control',
            problem: 'Margin leaks through discounts.',
            outcome: 'Margin rises by two points.',
          },
          citations: [
            { sourceId: 'source-2', quote: 'When it works, margin rises by two points.' },
          ],
        },
        {
          typeId: 'hub.applicability-condition',
          data: {
            name: 'Fails in a price war',
            effect: 'fails-when',
            description: 'A competitor undercuts every price.',
          },
          citations: [],
        },
      ],
    },
  });
  // Core reaches AI through its gateway (change request 022 C): register one for this process.
  setAiGateway(createAiGateway({ provider }));
  const proposal = await extractProposals(db, expert, { sessionId: session.id }).finally(() =>
    setAiGateway(undefined),
  );
  expect(proposal.items.filter((i) => i.cited)).toHaveLength(3);

  await visit(page, `/repositories/${repository.id}/capture/${session.id}`);
  await expect(page.getByRole('heading', { level: 2, name: 'Proposed entries' })).toBeVisible();
  const fromMaterial = page.getByRole('list', { name: 'Entries from your material' });
  const rule = fromMaterial.getByRole('article', { name: /Approve large discounts/ });
  // Each entry shows the words it comes from, read now from the answer.
  await expect(rule.locator('blockquote')).toHaveText('the sales director must approve it.');
  await expect(rule.getByText('Waiting for your decision')).toBeVisible();

  // The suggestion is labelled and folded away; it is not accepted with the rest.
  const suggestions = page.locator('details', { hasText: 'Suggestion, not from your material' });
  await expect(suggestions).not.toHaveAttribute('open', '');
  await expect(suggestions.getByRole('article', { name: /Fails in a price war/ })).toBeHidden();
  expect(await axeViolations(page)).toEqual([]);

  await rule.getByRole('button', { name: 'Accept' }).click();
  await expect(rule.getByText('Accepted', { exact: true })).toBeVisible();
  const principle = fromMaterial.getByRole('article', { name: /Someone owns pricing/ });
  await principle.getByRole('button', { name: 'Edit' }).click();
  await principle.getByRole('textbox', { name: 'Name', exact: true }).fill('Pricing has one owner');
  await principle.getByRole('button', { name: 'Accept with my changes' }).click();
  const edited = fromMaterial.getByRole('article', { name: /Pricing has one owner/ });
  await expect(edited.getByText('Accepted with your changes')).toBeVisible();
  const overview = fromMaterial.getByRole('article', { name: /Discounts under control/ });
  await overview.getByRole('button', { name: 'Reject' }).click();
  await expect(overview.getByText('Rejected')).toBeVisible();

  await page.getByRole('button', { name: 'Put 2 accepted entries into a draft' }).click();
  await expect(page).toHaveURL(/\/drafts\//);
  const main = page.getByRole('main');
  await expect(main).toContainText('Approve large discounts');
  await expect(main).toContainText('Pricing has one owner');
  await expect(main).not.toContainText('Discounts under control');
  await expect(main).not.toContainText('Fails in a price war');
});

test('interviews are private to the organisation: another company finds neither the screens nor the action', async ({
  browser,
  page,
}) => {
  test.setTimeout(600_000);
  await signUpWithOrganisation(page, 'Petra Private', address('owner'), `Capture private ${run}`);
  const expert = await actorOf(page.context());
  const db = appDatabase();
  const repository = await createRepository(db, expert, {
    name: `Private method ${run}`,
    visibility: 'public',
  });
  const session = await createCaptureSession(db, expert, { repositoryId: repository.id });
  await answerCaptureQuestion(db, expert, {
    sessionId: session.id,
    questionKey: 'method',
    answer: 'Our secret method: always negotiate in person.',
  });

  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  await signUpWithOrganisation(
    other,
    'Oscar Outside',
    address('outside'),
    `Capture outside ${run}`,
  );
  // The public repository is readable, but offers them no capture.
  await visit(other, `/repositories/${repository.id}`);
  await expect(other.getByRole('heading', { level: 1 })).toContainText(`Private method ${run}`);
  await expect(other.getByRole('link', { name: 'Capture your expertise' })).toHaveCount(0);
  for (const path of [
    `/repositories/${repository.id}/capture`,
    `/repositories/${repository.id}/capture?session=${session.id}`,
    `/repositories/${repository.id}/capture/${session.id}`,
  ]) {
    await visit(other, path);
    await expect(other.getByText('We could not find that.')).toBeVisible();
    await expect(other.getByRole('main')).not.toContainText('secret method');
  }
  await otherContext.close();
});

test('the server registers the AI gateway at start-up: organising through the API without a key is refused and logged', async ({
  page,
}) => {
  test.setTimeout(600_000);
  await signUpWithOrganisation(page, 'Gale Gateway', address('gateway'), `Capture gateway ${run}`);
  const expert = await actorOf(page.context());
  const db = appDatabase();
  const repository = await createRepository(db, expert, { name: `Gateway playbook ${run}` });
  const session = await createCaptureSession(db, expert, { repositoryId: repository.id });
  await answerCaptureQuestion(db, expert, {
    sessionId: session.id,
    questionKey: 'decisions',
    answer: DECISION_ANSWER,
  });

  // Through the REST API (change request 022 A), with the browser's session.
  // With the Hub's own Origin, as a browser sends it: session writes without one are refused
  // (security review S-16).
  const response = await page.request.post(`/api/v1/capture-sessions/${session.id}/extract`, {
    headers: { origin: new URL(page.url()).origin },
  });
  expect(response.status()).toBe(503);
  expect(await response.json()).toMatchObject({ code: 'AI_NOT_CONNECTED' });
  // Only a registered gateway logs the call: without one, core answers without reaching @hub/ai.
  const calls = await withActor(db, expert, (tx) => listAiCalls(tx, expert.orgId));
  expect(calls.filter((c) => c.purpose === EXTRACTION_PURPOSE).map((c) => c.status)).toEqual([
    'not-connected',
  ]);
});
