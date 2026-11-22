/**
 * Browser tests for change request 008: entry types read as stored (a type published as data is
 * offered at once, checkpoint 2 check 3), the rich-text editor in the entry editor, and sources
 * resolved for the reader on the entry screen. People sign up through the screens; set-up beyond
 * that goes through @hub/core (and @hub/ontology's registerType for the operator), as the other
 * browser tests do.
 */
import { createRequire } from 'node:module';
import { test, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { loadBaseTypes } from '@hub/contracts/data';
import { createDatabase } from '@hub/db';
import { registerType } from '@hub/ontology';
import {
  appDatabase,
  createDraft,
  createRelease,
  createRepository,
  getDraft,
  publishDraft,
  putDraftEntry,
  saveVersion,
  uploadFile,
} from '@hub/core';
import { actorOf, expect, run, signUpWithOrganisation, visit } from './history-fixtures.js';

function address(label: string): string {
  return `cr008-e2e-${label}-${run}@example.test`;
}

/** Accessibility problems axe finds on the page, colour contrast included. */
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

/**
 * Makes a person's organisation a Hub operator. Being an operator is platform data that no screen
 * sets yet (WP-35), so this one row is written with the owner connection, as the service tests do.
 */
async function makeOperator(orgId: string) {
  const owner = createDatabase(process.env.DATABASE_MIGRATION_URL!, { max: 1 });
  try {
    await owner.db.execute(sql`
      insert into organization_platform (org_id, is_operator) values (${orgId}, true)
      on conflict (org_id) do update set is_operator = true`);
  } finally {
    await owner.close();
  }
}

const PRINCIPLE = loadBaseTypes().find((t) => t.id === 'hub.principle')!;
/** The label of the principle's statement field (rich text). */
const STATEMENT = PRINCIPLE.fields.find((f) => f.key === 'statement')!.label;

const TYPE_ID = `acme.service-tier-${run}`;
const TYPE_LABEL = `Service tier ${run}`;

function serviceTier(version: number, status?: 'deprecated') {
  return {
    id: TYPE_ID,
    version,
    label: TYPE_LABEL,
    pluralLabel: `Service tiers ${run}`,
    description: 'A level of service, what it promises and what it costs.',
    category: 'knowledge',
    sharingClass: 'knowledge',
    allowedIn: ['knowledge'],
    titleField: 'name',
    ...(status ? { status } : {}),
    fields: [
      { key: 'name', label: 'Tier name', kind: 'text', required: true },
      { key: 'promise', label: 'What the customer gets', kind: 'richText', required: true },
      { key: 'price', label: 'Monthly price', kind: 'quantity', dimension: 'currency' },
    ],
  };
}

test('a new entry type published as data is offered in the entry editor at once, with no restart', async ({
  browser,
  page,
}) => {
  test.setTimeout(600_000);
  await signUpWithOrganisation(page, 'Tess Types', address('author'), `Typeset ${run}`);
  const author = await actorOf(page.context());
  const db = appDatabase();
  const repository = await createRepository(db, author, { name: `Tiers ${run}` });
  const draft = await createDraft(db, author, { repositoryId: repository.id, title: 'Tiers' });
  const draftPath = `/repositories/${repository.id}/drafts/${draft.id}`;

  await visit(page, draftPath);
  const kind = page.getByLabel('Kind of entry');
  await expect(kind.locator('option', { hasText: 'Principle' })).toHaveCount(1);
  await expect(kind.locator('option', { hasText: TYPE_LABEL })).toHaveCount(0);

  // An operator publishes the type as data.
  const operatorContext = await browser.newContext();
  const operatorPage = await operatorContext.newPage();
  await signUpWithOrganisation(
    operatorPage,
    'Omar Operator',
    address('operator'),
    `Hub operations ${run}`,
  );
  const operator = await actorOf(operatorContext);
  await operatorContext.close();
  await makeOperator(operator.orgId);
  try {
    await registerType(db, operator, serviceTier(1));

    // The same running server offers it straight away.
    await visit(page, draftPath);
    await expect(kind.locator('option', { hasText: TYPE_LABEL })).toHaveCount(1);
    await kind.selectOption(TYPE_ID);
    await page.getByRole('button', { name: 'Add entry' }).click();
    await expect(
      page.getByRole('heading', { name: `New ${TYPE_LABEL.toLowerCase()}` }),
    ).toBeVisible();
    await page.waitForLoadState('networkidle');
    const form = page.getByRole('main').locator('form').last();
    await form.getByRole('textbox', { name: 'Tier name', exact: true }).fill('Premium');
    await form
      .getByRole('textbox', { name: 'What the customer gets', exact: true })
      .fill('A named adviser and answers within a day.');
    const price = form.getByRole('group', { name: 'Monthly price' });
    await price.getByLabel('Amount').fill('49');
    await price.getByLabel('Unit').selectOption('GBP');
    await page.getByRole('button', { name: 'Add to the draft' }).click();
    await expect(page.getByText('Entry added to your draft.')).toBeVisible();
    await expect(page.getByRole('heading', { name: `Service tiers ${run}` })).toBeVisible();
    await expect(page.getByText('Premium', { exact: true })).toBeVisible();

    const [entry] = (await getDraft(db, author, { repositoryId: repository.id, draftId: draft.id }))
      .entries;
    expect(entry).toMatchObject({
      typeId: TYPE_ID,
      typeVersion: 1,
      data: {
        name: 'Premium',
        promise: 'A named adviser and answers within a day.',
        price: { value: 49, unit: 'GBP' },
      },
    });
    await saveVersion(db, author, {
      repositoryId: repository.id,
      draftId: draft.id,
      message: 'Added a tier',
    });
    await publishDraft(db, author, { repositoryId: repository.id, draftId: draft.id });

    // The repository and the entry show it with its own labels.
    await visit(page, `/repositories/${repository.id}`);
    await expect(page.getByRole('heading', { name: `Service tiers ${run}` })).toBeVisible();
    await expect(page.getByRole('main')).toContainText('Written by Tess Types');
    await visit(page, `/repositories/${repository.id}/entries/${entry!.id}`);
    await expect(page.getByText('What the customer gets')).toBeVisible();
    await expect(page.getByText('Monthly price')).toBeVisible();
  } finally {
    // Retire it, so other runs against this database are not offered it.
    await registerType(db, operator, serviceTier(2, 'deprecated'));
  }

  // Once its latest version is deprecated it is no longer offered, and its entries still read.
  await visit(page, draftPath);
  await expect(kind.locator('option', { hasText: 'Principle' })).toHaveCount(1);
  await expect(kind.locator('option', { hasText: TYPE_LABEL })).toHaveCount(0);
  await visit(page, `/repositories/${repository.id}`);
  await expect(page.getByRole('heading', { name: `Service tiers ${run}` })).toBeVisible();
});

test('rich-text fields are edited with the rich-text editor, by keyboard, and stored as Markdown', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signUpWithOrganisation(page, 'Rita Writer', address('writer'), `Inkwell ${run}`);
  const author = await actorOf(page.context());
  const db = appDatabase();
  const repository = await createRepository(db, author, { name: `Rich text ${run}` });
  const draft = await createDraft(db, author, { repositoryId: repository.id, title: 'Words' });
  const draftPath = `/repositories/${repository.id}/drafts/${draft.id}`;

  await visit(page, `${draftPath}?add=hub.principle`);
  await expect(page.getByRole('heading', { name: 'New principle' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  const form = page.getByRole('main').locator('form').last();
  await form.getByRole('textbox', { name: 'Name', exact: true }).fill('Cash before profit');

  // Typed with the keyboard only: Tab into the field's toolbar, Tab again into the text.
  const statement = form.getByRole('textbox', { name: STATEMENT, exact: true });
  await expect(statement).toHaveAttribute('contenteditable', 'true');
  await form.getByRole('textbox', { name: 'Name', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(page.locator(':focus')).toHaveAttribute('aria-label', 'Bold');
  await page.keyboard.press('ArrowRight');
  await expect(page.locator(':focus')).toHaveAttribute('aria-label', 'Italic');
  await page.keyboard.press('Tab');
  await expect(statement).toBeFocused();
  await page.keyboard.type('Fix the ');
  await page.keyboard.press('ControlOrMeta+b');
  await page.keyboard.type('cash');
  await page.keyboard.press('ControlOrMeta+b');
  await page.keyboard.type(' cycle first.');
  await page.keyboard.press('Enter');
  await page.keyboard.type('- Collect sooner');
  await page.keyboard.press('Enter');
  await page.keyboard.type('Pay on time');
  await expect(statement.locator('strong')).toHaveText('cash');
  await expect(statement.getByRole('listitem')).toHaveCount(2);

  // Tab leaves the text, even inside a list.
  await page.keyboard.press('Tab');
  await expect(statement).not.toBeFocused();
  const rationaleToolbar = form.getByRole('toolbar').nth(1);
  await expect(rationaleToolbar.locator(':focus')).toHaveCount(1);

  expect(await axeViolations(page)).toEqual([]);

  await page.getByRole('button', { name: 'Add to the draft' }).click();
  await expect(page.getByText('Entry added to your draft.')).toBeVisible();
  const [entry] = (await getDraft(db, author, { repositoryId: repository.id, draftId: draft.id }))
    .entries;
  expect(entry?.data).toEqual({
    name: 'Cash before profit',
    statement: 'Fix the **cash** cycle first.\n\n- Collect sooner\n- Pay on time',
  });

  // Opened and saved without a change, the stored Markdown is untouched.
  await saveVersion(db, author, {
    repositoryId: repository.id,
    draftId: draft.id,
    message: 'A principle',
  });
  await visit(page, `${draftPath}?entry=${entry!.id}`);
  await expect(form.getByRole('textbox', { name: STATEMENT, exact: true })).toContainText(
    'Collect sooner',
  );
  await page.getByRole('button', { name: 'Save changes to the draft' }).click();
  await expect(
    page.getByText('No changes: the entry is the same as in the last saved version.'),
  ).toBeVisible();

  // "Edit as text" shows the Markdown itself.
  await visit(page, `${draftPath}?entry=${entry!.id}`);
  const statementToolbar = form.getByRole('toolbar').first();
  await statementToolbar.getByRole('button', { name: 'Edit as text' }).click();
  await expect(form.getByRole('textbox', { name: STATEMENT, exact: true })).toHaveValue(
    'Fix the **cash** cycle first.\n\n- Collect sooner\n- Pay on time',
  );
  expect(await axeViolations(page)).toEqual([]);
});

test('an entry shows its sources as the reader may see them', async ({ browser, page }) => {
  test.setTimeout(300_000);
  await signUpWithOrganisation(page, 'Sam Sources', address('sources'), `Citations ${run}`);
  const author = await actorOf(page.context());
  const db = appDatabase();
  const repository = await createRepository(db, author, {
    name: `Sourced ${run}`,
    visibility: 'public',
  });
  const file = await uploadFile(db, author, {
    repositoryId: repository.id,
    fileName: `Margin workings ${run}.txt`,
    bytes: new TextEncoder().encode('Our margins by product line, worked out by hand.'),
  });
  const draft = await createDraft(db, author, { repositoryId: repository.id });
  const { entryId } = await putDraftEntry(db, author, {
    repositoryId: repository.id,
    draftId: draft.id,
    entry: {
      typeId: 'hub.principle',
      data: { name: 'Know your margins', statement: 'Price each line on its own margin.' },
    },
    provenance: {
      basis: 'expert-knowledge',
      sources: [
        { kind: 'external', title: 'Pricing survey 2026', url: 'https://example.test/survey' },
        { kind: 'file', fileId: file.id },
      ],
    },
  });
  await saveVersion(db, author, {
    repositoryId: repository.id,
    draftId: draft.id,
    message: 'A sourced principle',
  });
  await publishDraft(db, author, { repositoryId: repository.id, draftId: draft.id });
  await createRelease(db, author, { repositoryId: repository.id, version: '1.0' });
  const entryPath = `/repositories/${repository.id}/entries/${entryId}`;

  // Inside the organisation both sources open.
  await visit(page, entryPath);
  const sources = page.getByRole('region', { name: 'Sources' });
  await expect(sources.getByRole('link', { name: 'Pricing survey 2026' })).toBeVisible();
  await expect(sources.getByRole('link', { name: `Margin workings ${run}.txt` })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  // Outside it, the company's own file is only "The author's own material".
  const other = await browser.newContext();
  const outsider = await other.newPage();
  await signUpWithOrganisation(
    outsider,
    'Otto Outside',
    address('outsider'),
    `Outside readers ${run}`,
  );
  await visit(outsider, entryPath);
  const seen = outsider.getByRole('region', { name: 'Sources' });
  await expect(seen.getByRole('link', { name: 'Pricing survey 2026' })).toBeVisible();
  await expect(seen.getByText("The author's own material")).toBeVisible();
  await expect(outsider.getByText(`Margin workings ${run}.txt`)).toHaveCount(0);
  await expect(outsider.getByRole('main')).toContainText(
    'Written by An author at the publishing organisation',
  );
  await other.close();
});
