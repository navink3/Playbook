/**
 * Browser tests for cited answers (WP-28). People sign up through the screens, in organisations
 * named with "Quillmere", a word no other test file uses. There is no AI key, so questions asked
 * in the browser give the matching entries; an AI answer is asked in the test process through
 * @hub/core with the scripted provider, then opened in the browser.
 */
import { createRequire } from 'node:module';
import { test, type Page } from '@playwright/test';
import { ScriptedProvider, createAiGateway } from '@hub/ai';
import { findBannedTerms, type Actor } from '@hub/contracts';
import {
  ANSWER_PURPOSE,
  appDatabase,
  askQuestion,
  createDraft,
  createRelease,
  createRepository,
  ensureBrain,
  publishDraft,
  putBrainEntry,
  putDraftEntry,
  saveVersion,
  setAiGateway,
} from '@hub/core';
import { actorOf, expect, run, signUpWithOrganisation, visit } from './history-fixtures.js';

function address(label: string): string {
  return `wp28-e2e-${label}-${run}@example.test`;
}

function organisationName(word: string): string {
  return `Quillmere ${word} ${run}`;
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

/** The words the product itself shows on the page: people's own content is left out. */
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

const rule = (then: string) => ({
  typeId: 'hub.decision-rule',
  data: {
    name: 'Approve large discounts',
    when: 'A customer asks for a discount above 10%.',
    then,
  },
});
const principle = (name: string, statement: string) => ({
  typeId: 'hub.principle',
  data: { name, statement },
});

/** Puts entries into a new draft, saves it and applies it to the main version. */
async function write(
  actor: Actor,
  repositoryId: string,
  entries: { entryId?: string; typeId: string; data: Record<string, unknown> }[],
): Promise<string[]> {
  const db = appDatabase();
  const draft = await createDraft(db, actor, { repositoryId, title: 'Entries' });
  const ids: string[] = [];
  for (const { entryId, ...entry } of entries)
    ids.push(
      (
        await putDraftEntry(db, actor, {
          repositoryId,
          draftId: draft.id,
          ...(entryId ? { entryId } : {}),
          entry,
        })
      ).entryId,
    );
  await saveVersion(db, actor, { repositoryId, draftId: draft.id, message: 'Entries' });
  await publishDraft(db, actor, { repositoryId, draftId: draft.id });
  return ids;
}

/** A playbook with a discount rule and a principle. */
async function playbook(actor: Actor, name: string, visibility: 'private' | 'public' = 'private') {
  const repository = await createRepository(appDatabase(), actor, { name, visibility });
  const [ruleId] = await write(actor, repository.id, [
    rule('The sales director approves it.'),
    principle('Cash before profit', 'Fix the cash cycle before chasing profit.'),
  ]);
  return { repositoryId: repository.id, ruleId: ruleId! };
}

async function ask(page: Page, question: string) {
  const box = page.getByRole('form', { name: 'Ask a question' });
  await box.getByRole('textbox', { name: 'Your question' }).fill(question);
  await box.getByRole('button', { name: 'Ask' }).click();
  await expect(page).toHaveURL(/[?&]answer=/);
  return page.getByRole('region', { name: 'Answer' });
}

test('with no AI key, a question gives the matching entries, each opening at the version it was read at', async ({
  page,
}) => {
  test.setTimeout(600_000);
  await signUpWithOrganisation(page, 'Ada Asker', address('manual'), organisationName('manual'));
  const actor = await actorOf(page.context());
  const name = `Discount playbook ${run}`;
  const { repositoryId, ruleId } = await playbook(actor, name);

  await visit(page, `/repositories/${repositoryId}`);
  await expect(page.getByRole('heading', { level: 2, name: 'Ask a question' })).toBeVisible();
  await expect(
    page.getByText('AI is not connected yet. You can continue without it.'),
  ).toBeVisible();
  const answer = await ask(page, 'Who approves large discounts?');
  await expect(answer).toContainText('The entries that match your question');
  const matches = answer.getByRole('list', { name: 'Matching entries' });
  await expect(matches.getByRole('link')).toHaveCount(1);
  const link = matches.getByRole('link', { name: `Approve large discounts (${name})` });
  await expect(link).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Your question' })).toHaveValue(
    'Who approves large discounts?',
  );
  expect(await axeViolations(page)).toEqual([]);
  expect(findBannedTerms(await productText(page))).toEqual([]);

  // The rule changes after the question; its link still opens it as it was read.
  await write(actor, repositoryId, [
    { entryId: ruleId, ...rule('The finance director approves it.') },
  ]);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/repositories/${repositoryId}/entries/${ruleId}\\?at=`));
  await expect(page.getByRole('main')).toContainText('The sales director approves it.');
  await expect(page.getByRole('main')).not.toContainText('finance director');

  // A question nothing answers.
  await visit(page, `/repositories/${repositoryId}`);
  const none = await ask(page, 'Which warehouse is in Leeds?');
  await expect(none).toContainText('Not enough information to answer this question.');
  await expect(none.getByRole('link')).toHaveCount(0);

  // An empty question is refused beside the box.
  await page.getByRole('textbox', { name: 'Your question' }).fill('');
  await page.getByRole('button', { name: 'Ask' }).click();
  await expect(page.getByRole('form', { name: 'Ask a question' })).toContainText(
    /required|too short|not in the right format/,
  );
});

test('an AI answer lists statements with their sources, each opening the cited version; the Company Brain answers too', async ({
  page,
}) => {
  test.setTimeout(600_000);
  await signUpWithOrganisation(page, 'Bea Brain', address('ai'), organisationName('ai'));
  const actor = await actorOf(page.context());
  const db = appDatabase();
  const name = `Pricing playbook ${run}`;
  const { repositoryId, ruleId } = await playbook(actor, name);

  // Asked in the test process with the scripted model: one statement cites the rule (the only
  // entry that matches, so source-1), one cites nothing and is dropped.
  setAiGateway(
    createAiGateway({
      provider: new ScriptedProvider().queue(ANSWER_PURPOSE, {
        output: {
          statements: [
            { text: 'Discounts above 10% need the sales director.', citations: ['source-1'] },
            { text: 'Discounts always hurt margins.', citations: [] },
          ],
        },
      }),
    }),
  );
  let answerId: string;
  try {
    answerId = (
      await askQuestion(db, actor, {
        scope: { kind: 'repository', repositoryId },
        question: 'Who approves large discounts?',
      })
    ).id;
  } finally {
    setAiGateway(undefined);
  }
  await write(actor, repositoryId, [
    { entryId: ruleId, ...rule('The finance director approves it.') },
  ]);

  await visit(page, `/repositories/${repositoryId}?answer=${answerId}`);
  const answer = page.getByRole('region', { name: 'Answer' });
  await expect(answer).toContainText('Written by AI from the entries cited.');
  const statements = answer.getByRole('list', { name: 'Statements' }).getByRole('listitem');
  await expect(statements.filter({ hasText: 'Discounts above 10%' })).toHaveCount(1);
  await expect(answer).not.toContainText('always hurt margins');
  expect(await axeViolations(page)).toEqual([]);
  await answer.getByRole('link', { name: `Approve large discounts (${name})` }).click();
  await expect(page).toHaveURL(new RegExp(`/entries/${ruleId}\\?at=`));
  await expect(page.getByRole('main')).toContainText('The sales director approves it.');

  // The Company Brain: a fact, asked about on /company, opens as it was when asked.
  const brain = await ensureBrain(db, actor);
  const fact = await putBrainEntry(db, actor, {
    entry: {
      typeId: 'hub.company.fact',
      data: {
        name: 'Packaging supplier contract',
        statement: 'Our packaging supplier contract renews in March.',
      },
    },
    provenance: {
      basis: 'verified-fact',
      sources: [{ kind: 'person', userId: actor.id, statedAt: new Date().toISOString() }],
    },
  });
  await saveVersion(db, actor, {
    repositoryId: brain.id,
    draftId: fact.draftId,
    message: 'A fact',
  });
  await publishDraft(db, actor, { repositoryId: brain.id, draftId: fact.draftId });
  await visit(page, '/company');
  await expect(page.getByRole('heading', { level: 2, name: 'Ask a question' })).toBeVisible();
  const fromBrain = await ask(page, 'When does the packaging supplier contract renew?');
  await expect(page).toHaveURL(/\/company\?answer=/);
  const factLink = fromBrain.getByRole('link', {
    name: 'Packaging supplier contract (Company Brain)',
  });
  await expect(factLink).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  expect(findBannedTerms(await productText(page))).toEqual([]);
  const answerAddress = page.url();

  // The fact changes afterwards. Its link opens the fact's own screen as it was when asked
  // (change request 030 C), and leads on to the fact as it is now.
  const changed = await putBrainEntry(db, actor, {
    entryId: fact.entryId,
    entry: {
      typeId: 'hub.company.fact',
      data: {
        name: 'Packaging supplier contract',
        statement: 'Our packaging supplier contract renews in June.',
      },
    },
    provenance: {
      basis: 'verified-fact',
      sources: [{ kind: 'person', userId: actor.id, statedAt: new Date().toISOString() }],
    },
  });
  await saveVersion(db, actor, {
    repositoryId: brain.id,
    draftId: changed.draftId,
    message: 'The contract moved',
  });
  await publishDraft(db, actor, { repositoryId: brain.id, draftId: changed.draftId });
  await visit(page, answerAddress);
  await page
    .getByRole('region', { name: 'Answer' })
    .getByRole('link', { name: 'Packaging supplier contract (Company Brain)' })
    .click();
  await expect(page).toHaveURL(new RegExp(`/company/entries/${fact.entryId}\\?at=`));
  const main = page.getByRole('main');
  await expect(main).toContainText('renews in March');
  await expect(main).not.toContainText('renews in June');
  await expect(main.getByRole('note')).toContainText('as it was when it was cited');
  await expect(main.getByRole('link', { name: 'Change this fact' })).toHaveCount(0);
  expect(await axeViolations(page)).toEqual([]);
  expect(findBannedTerms(await productText(page))).toEqual([]);
  await main.getByRole('link', { name: 'See the fact as it is now' }).click();
  await expect(page).toHaveURL(new RegExp(`/company/entries/${fact.entryId}$`));
  await expect(page.getByRole('main')).toContainText('renews in June');
});

test('another company is answered from released content only, and never sees the publisher’s private material', async ({
  page,
  browser,
}) => {
  test.setTimeout(600_000);
  await signUpWithOrganisation(
    page,
    'Pat Publisher',
    address('publisher'),
    organisationName('publisher'),
  );
  const publisher = await actorOf(page.context());
  const db = appDatabase();
  const name = `Released discounts ${run}`;
  const { repositoryId, ruleId } = await playbook(publisher, name, 'public');
  await createRelease(db, publisher, { repositoryId, version: '1.0' });
  await write(publisher, repositoryId, [
    { entryId: ruleId, ...rule('The finance director approves it.') },
    principle('Zebra pricing', 'An unreleased zebra pricing secret.'),
  ]);
  const hidden = await playbook(publisher, `Private margins ${run}`);
  const secret = await askQuestion(db, publisher, {
    scope: { kind: 'repository', repositoryId: hidden.repositoryId },
    question: 'Who approves large discounts?',
  });

  const readerContext = await browser.newContext();
  const reader = await readerContext.newPage();
  await signUpWithOrganisation(
    reader,
    'Rory Reader',
    address('reader'),
    organisationName('reader'),
  );

  await visit(reader, `/repositories/${repositoryId}`);
  const answer = await ask(reader, 'Who approves large discounts?');
  await answer.getByRole('link', { name: `Approve large discounts (${name})` }).click();
  await expect(reader.getByRole('main')).toContainText('The sales director approves it.');
  await expect(reader.getByRole('main')).not.toContainText('finance director');

  await visit(reader, `/repositories/${repositoryId}`);
  const none = await ask(reader, 'zebra pricing');
  await expect(none).toContainText('Not enough information to answer this question.');
  await expect(reader.getByRole('main')).not.toContainText('Zebra pricing');

  // The private repository does not exist for the reader, nor does the publisher's answer.
  await visit(reader, `/repositories/${hidden.repositoryId}?answer=${secret.id}`);
  await expect(reader.getByText('We could not find that.')).toBeVisible();
  await visit(reader, `/company?answer=${secret.id}`);
  await expect(reader.getByRole('region', { name: 'Answer' })).toHaveCount(0);
  await visit(reader, `/repositories/${repositoryId}?answer=${secret.id}`);
  await expect(reader.getByRole('region', { name: 'Answer' })).toHaveCount(0);
  await readerContext.close();
});
