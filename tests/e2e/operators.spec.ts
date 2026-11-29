/**
 * Browser tests for the operator console. People sign up through the screens. Making the first
 * operator organisation is a command-line step for the owner, not a screen, so that one row is
 * written with the owner connection, as the service tests do; set-up of a publisher's repository
 * goes through @playbook/core. Everything the operator does is done on screen. Platform data this file
 * adds to the shared development database (an app, a unit, an industry) is removed at the end, and
 * its entry type is retired on screen, so other test files never see them.
 */
import { createRequire } from 'node:module';
import { test, type Browser, type Page } from '@playwright/test';
import { sql } from 'drizzle-orm';
import { findBannedTerms } from '@playbook/contracts';
import { createDatabase } from '@playbook/db';
import {
  appDatabase,
  createDraft,
  createRelease,
  createRepository,
  publishDraft,
  putDraftEntry,
  saveVersion,
} from '@playbook/core';
import { actorOf, expect, run, signUpWithOrganisation, visit } from './history-fixtures.js';

function address(label: string): string {
  return `wp35-e2e-${label}-${run}@example.test`;
}

async function asOwner<T>(fn: (db: ReturnType<typeof createDatabase>['db']) => Promise<T>) {
  const owner = createDatabase(process.env.DATABASE_MIGRATION_URL!, { max: 1 });
  try {
    return await fn(owner.db);
  } finally {
    await owner.close();
  }
}

/** Makes an organisation a Playbook operator: the owner's command-line step, done here directly. */
async function makeOperator(orgId: string) {
  await asOwner((db) =>
    db.execute(sql`
      insert into organization_platform (org_id, is_operator) values (${orgId}, true)
      on conflict (org_id) do update set is_operator = true`),
  );
}

/** The text a person reads on the page, without what people wrote. */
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
    for (const n of clone.querySelectorAll(
      '[data-user-content], script, style, template, textarea',
    ))
      n.remove();
    const attributes: string[] = [];
    for (const n of clone.querySelectorAll('[aria-label], [title], [alt]'))
      for (const name of ['aria-label', 'title', 'alt']) {
        const value = n.getAttribute(name);
        if (value) attributes.push(value);
      }
    return `${clone.textContent ?? ''}\n${attributes.join('\n')}`;
  });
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

/** A person in a new operator organisation, signed in in their own browser context. */
async function operatorPage(browser: Browser, label: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signUpWithOrganisation(
    page,
    'Omar Operator',
    address(label),
    `Playbook staff ${label} ${run}`,
  );
  const actor = await actorOf(context);
  await makeOperator(actor.orgId);
  return { context, page, actor };
}

const TYPE_ID = `acme.console-tier-${run}`;
const TYPE_LABEL = `Console tier ${run}`;
const UNIT = `SEAT${run.toUpperCase()}`;
const INDUSTRY = `retail.console-${run}`;
const APP = `console-ledger-${run}`;

test('the operator console is not found for anyone outside an operator organisation', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signUpWithOrganisation(page, 'Nadia Nobody', address('outsider'), `Plain Co ${run}`);
  // No Operators link in the navigation either.
  await visit(page, '/');
  const navigation = page.getByRole('navigation', { name: 'Main' });
  await expect(navigation.getByRole('link', { name: 'Home' })).toBeVisible();
  await expect(navigation.getByRole('link', { name: 'Operator console' })).toHaveCount(0);
  await expect(navigation.getByText('Operators', { exact: true })).toHaveCount(0);
  await visit(page, '/operators');
  await expect(page.getByText('We could not find that.')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Operator console' })).toHaveCount(0);
  await visit(page, '/operators?section=usage');
  await expect(page.getByText('We could not find that.')).toBeVisible();
});

test('an entry type, unit, industry and app published in the console are usable at once, with no deploy', async ({
  browser,
  page,
}) => {
  test.setTimeout(600_000);
  // A company author with a draft, before the type exists.
  await signUpWithOrganisation(page, 'Tess Types', address('author'), `Tierworks ${run}`);
  const author = await actorOf(page.context());
  const db = appDatabase();
  const repository = await createRepository(db, author, { name: `Tiers ${run}` });
  const draft = await createDraft(db, author, { repositoryId: repository.id, title: 'Tiers' });
  const draftPath = `/repositories/${repository.id}/drafts/${draft.id}`;
  await visit(page, draftPath);
  const kind = page.getByLabel('Kind of entry');
  await expect(kind.locator('option', { hasText: TYPE_LABEL })).toHaveCount(0);

  const { context, page: ops } = await operatorPage(browser, 'types');
  try {
    // Entry types: publish one written as structured text.
    await visit(ops, '/operators?section=types');
    await expect(ops.getByRole('heading', { level: 1, name: 'Operator console' })).toBeVisible();
    // An operator has the Operators link in the navigation.
    await expect(
      ops.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Operator console' }),
    ).toHaveAttribute('href', '/operators');
    await expect(ops.getByRole('link', { name: 'Entry types' })).toHaveAttribute(
      'aria-current',
      'page',
    );
    await ops.waitForLoadState('networkidle');
    // The form builder comes first; structured text is one step away.
    await expect(ops.getByRole('form', { name: 'Build an entry type' })).toBeVisible();
    await ops.getByText('Write the definition as structured text instead').click();
    const asText = ops.getByRole('form', { name: 'Write an entry type as structured text' });
    const definition = asText.getByLabel('Entry type definition');
    await definition.fill('id: [not closed');
    await asText.getByRole('button', { name: 'Publish entry type' }).click();
    await expect(ops.getByText(/could not be read/)).toBeVisible();
    await definition.fill(
      [
        `id: ${TYPE_ID}`,
        'version: 1',
        `label: ${TYPE_LABEL}`,
        `pluralLabel: ${TYPE_LABEL}s`,
        'description: A level of service and what it costs.',
        'category: knowledge',
        'sharingClass: knowledge',
        'allowedIn: [knowledge]',
        'titleField: name',
        'fields:',
        '  - { key: name, label: Tier name, kind: text, required: true }',
        `  - { key: seats, label: Seats included, kind: quantity, dimension: count }`,
      ].join('\n'),
    );
    await asText.getByRole('button', { name: 'Publish entry type' }).click();
    await expect(
      ops.getByText(`${TYPE_LABEL} version 1 is published and can be used now.`),
    ).toBeVisible();
    const typeRow = ops.getByRole('row').filter({ hasText: TYPE_ID });
    await expect(typeRow).toContainText('Active');
    expect(findBannedTerms(await productText(ops))).toEqual([]);
    expect(await axeViolations(ops)).toEqual([]);

    // Units.
    await visit(ops, '/operators?section=units');
    await ops.waitForLoadState('networkidle');
    await ops.getByRole('textbox', { name: 'Code', exact: true }).fill(UNIT);
    await ops.getByRole('combobox', { name: 'Measures', exact: true }).selectOption('count');
    await ops.getByRole('textbox', { name: 'Name', exact: true }).fill('Seats');
    await ops.getByRole('button', { name: 'Add unit' }).click();
    await expect(ops.getByText(`Seats (${UNIT}) added.`)).toBeVisible();
    await expect(ops.getByRole('row').filter({ hasText: UNIT })).toHaveCount(1);
    await ops.getByRole('textbox', { name: 'Code', exact: true }).fill('GBP');
    await ops.getByRole('textbox', { name: 'Name', exact: true }).fill('Pounds again');
    await ops.getByRole('button', { name: 'Add unit' }).click();
    await expect(ops.getByText(/already exists/)).toBeVisible();
    expect(findBannedTerms(await productText(ops))).toEqual([]);
    expect(await axeViolations(ops)).toEqual([]);

    // The author, on the same running server, can use both at once.
    await visit(page, draftPath);
    await expect(kind.locator('option', { hasText: TYPE_LABEL })).toHaveCount(1);
    await kind.selectOption(TYPE_ID);
    await page.getByRole('button', { name: 'Add entry' }).click();
    await expect(
      page.getByRole('heading', { name: `New ${TYPE_LABEL.toLowerCase()}` }),
    ).toBeVisible();
    await page.waitForLoadState('networkidle');
    const form = page.getByRole('main').locator('form').last();
    await form.getByRole('textbox', { name: 'Tier name', exact: true }).fill('Team');
    const seats = form.getByRole('group', { name: 'Seats included' });
    await seats.getByLabel('Amount').fill('10');
    await seats.getByLabel('Unit').selectOption(UNIT);
    await page.getByRole('button', { name: 'Add to the draft' }).click();
    await expect(page.getByText('Team').first()).toBeVisible();

    // Industries.
    await visit(ops, '/operators?section=industries');
    await ops.waitForLoadState('networkidle');
    await ops.getByRole('textbox', { name: 'Code', exact: true }).fill(INDUSTRY);
    await ops.getByRole('textbox', { name: 'Name', exact: true }).fill(`Console retail ${run}`);
    await ops.getByRole('combobox', { name: 'Sector', exact: true }).selectOption('retail');
    await ops.getByRole('button', { name: 'Add industry' }).click();
    await expect(ops.getByText(`Console retail ${run} saved.`)).toBeVisible();
    await expect(ops.getByRole('row').filter({ hasText: INDUSTRY })).toContainText('Active');
    expect(findBannedTerms(await productText(ops))).toEqual([]);
    expect(await axeViolations(ops)).toEqual([]);

    // Apps, with the form builder.
    await visit(ops, '/operators?section=apps');
    await ops.waitForLoadState('networkidle');
    const appForm = ops.getByRole('form', { name: 'Build an app' });
    await appForm.getByRole('textbox', { name: 'Name', exact: true }).fill(`Console Ledger ${run}`);
    await appForm.getByLabel('Category').selectOption('accounting');
    await appForm.getByLabel('Identifier').fill(APP);
    await appForm.getByLabel('Description').fill('Invoices and payments.');
    await expect(appForm.getByLabel('In the catalogue as')).toHaveValue('not-yet-available');
    await appForm.getByLabel('Sign-in', { exact: true }).selectOption('api-key');
    await expect(appForm.getByLabel('Detail 1', { exact: true })).toHaveValue('API key');
    await appForm.getByRole('button', { name: 'Publish app' }).click();
    await expect(ops.getByText(`Console Ledger ${run} version 1 is published.`)).toBeVisible();
    await expect(ops.getByRole('row').filter({ hasText: APP })).toContainText('Not yet available');
    expect(findBannedTerms(await productText(ops))).toEqual([]);
    expect(await axeViolations(ops)).toEqual([]);

    // Retiring the type: it is no longer offered for new entries.
    await visit(ops, '/operators?section=types');
    await ops.waitForLoadState('networkidle');
    await ops.getByRole('button', { name: `Retire ${TYPE_LABEL} version 1`, exact: true }).click();
    await expect(ops.getByText(`${TYPE_LABEL} version 1 is retired.`)).toBeVisible();
    await expect(
      ops.getByRole('button', { name: `Restore ${TYPE_LABEL} version 1`, exact: true }),
    ).toBeVisible();
    // A new draft no longer offers it (the first draft still shows the entry it holds).
    const later = await createRepository(db, author, { name: `Later tiers ${run}` });
    const laterDraft = await createDraft(db, author, { repositoryId: later.id, title: 'Later' });
    await visit(page, `/repositories/${later.id}/drafts/${laterDraft.id}`);
    await expect(kind.locator('option', { hasText: 'Principle' })).toHaveCount(1);
    await expect(kind.locator('option', { hasText: TYPE_LABEL })).toHaveCount(0);

    // Its next version, built with the form from the one published: a new choice field.
    await visit(ops, '/operators?section=types');
    await ops.waitForLoadState('networkidle');
    const builder = ops.getByRole('form', { name: 'Build an entry type' });
    await builder.getByLabel('Start from').selectOption(TYPE_ID);
    await expect(builder.getByRole('textbox', { name: 'Name', exact: true })).toHaveValue(
      TYPE_LABEL,
    );
    await expect(builder.getByLabel('Version')).toHaveValue('2');
    await expect(builder.getByLabel('Identifier')).toBeDisabled();
    await builder.getByRole('button', { name: 'Add a field' }).click();
    const billing = builder.getByRole('group', { name: 'Field 3' });
    await billing.getByRole('textbox', { name: 'Label', exact: true }).fill('Billing');
    await billing.getByRole('textbox', { name: 'Key', exact: true }).fill('billing');
    await billing.getByLabel('Kind').selectOption('choice');
    await billing.getByLabel('Choice 1', { exact: true }).fill('Monthly');
    await billing.getByLabel('Code for choice 1').fill('monthly');
    await billing.getByRole('button', { name: 'Add a choice' }).click();
    await billing.getByLabel('Choice 2', { exact: true }).fill('Yearly');
    await billing.getByLabel('Code for choice 2').fill('yearly');
    expect(await axeViolations(ops)).toEqual([]);
    await builder.getByRole('button', { name: 'Publish entry type' }).click();
    await expect(
      ops.getByText(`${TYPE_LABEL} version 2 is published and can be used now.`),
    ).toBeVisible();
    await expect(builder.getByLabel('Start from')).toHaveValue('');
    expect(findBannedTerms(await productText(ops))).toEqual([]);
    // Usable at once, with its new field.
    await visit(page, `/repositories/${later.id}/drafts/${laterDraft.id}`);
    await kind.selectOption(TYPE_ID);
    await page.getByRole('button', { name: 'Add entry' }).click();
    await page.waitForLoadState('networkidle');
    await expect(page.getByRole('combobox', { name: 'Billing' })).toBeVisible();
  } finally {
    await context.close();
    await asOwner(async (owner) => {
      await owner.execute(sql`delete from connector_definitions where id = ${APP}`);
      await owner.execute(sql`delete from industries where code = ${INDUSTRY}`);
      await owner.execute(sql`delete from units where code = ${UNIT}`);
      // Normally retired on screen above; this covers a run that stopped before it got there.
      await owner.execute(sql`
        update entry_types set status = 'deprecated',
          definition = definition || '{"status":"deprecated"}'::jsonb
        where id = ${TYPE_ID}`);
    });
  }
});

test('suspending a publisher in the console hides its public repositories; limits and the audit log', async ({
  browser,
  page,
}) => {
  test.setTimeout(600_000);
  // A publisher with a released public repository.
  const publisherName = `Openhouse Advisory ${run}`;
  const publisherContext = await browser.newContext();
  const publisherPage = await publisherContext.newPage();
  await signUpWithOrganisation(publisherPage, 'Pia Publisher', address('publisher'), publisherName);
  const publisher = await actorOf(publisherContext);
  await publisherContext.close();
  const db = appDatabase();
  const name = `Open pricing ${run}`;
  const repository = await createRepository(db, publisher, {
    name,
    summary: 'How to price a service.',
    visibility: 'public',
  });
  const draft = await createDraft(db, publisher, { repositoryId: repository.id, title: 'First' });
  await putDraftEntry(db, publisher, {
    repositoryId: repository.id,
    draftId: draft.id,
    entry: {
      typeId: 'hub.principle',
      data: { name: 'Price on value', statement: 'Charge for the outcome.' },
    },
  });
  await saveVersion(db, publisher, {
    repositoryId: repository.id,
    draftId: draft.id,
    message: 'First',
  });
  await publishDraft(db, publisher, { repositoryId: repository.id, draftId: draft.id });
  await createRelease(db, publisher, { repositoryId: repository.id, version: '1.0' });
  const repositoryPath = `/repositories/${repository.id}`;

  // A reader in another company sees it.
  await signUpWithOrganisation(page, 'Rita Reader', address('reader'), `Readwell ${run}`);
  await visit(page, repositoryPath);
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  await visit(page, `/library?q=${encodeURIComponent(name)}`);
  await expect(page.getByRole('link', { name, exact: true })).toBeVisible();

  const { context, page: ops } = await operatorPage(browser, 'curation');
  try {
    // Find the publisher and suspend it, with a reason.
    await visit(ops, '/operators');
    await ops.getByLabel('Find an organisation').fill(publisherName);
    await ops.getByRole('button', { name: 'Search' }).click();
    const row = ops.getByRole('row').filter({ hasText: publisherName });
    await expect(row).toContainText('1 public repository');
    expect(findBannedTerms(await productText(ops))).toEqual([]);
    expect(await axeViolations(ops)).toEqual([]);
    await row.getByRole('link', { name: `Change status of ${publisherName}` }).click();
    await expect(ops.getByRole('heading', { level: 2, name: publisherName })).toBeVisible();
    await ops.waitForLoadState('networkidle');
    await ops.getByLabel(`Status of ${publisherName}`).selectOption('suspended');
    await ops
      .getByRole('textbox', { name: 'Reason', exact: true })
      .fill('Material copied from another publisher.');
    await ops.getByRole('button', { name: 'Save status' }).click();
    await expect(
      ops.getByText(`${publisherName} is suspended. Its repositories are hidden outside it.`),
    ).toBeVisible();
    expect(await axeViolations(ops)).toEqual([]);

    // The reader no longer finds it anywhere.
    await visit(page, repositoryPath);
    await expect(page.getByText('We could not find that.')).toBeVisible();
    await visit(page, `/library?q=${encodeURIComponent(name)}`);
    await expect(page.getByRole('link', { name, exact: true })).toHaveCount(0);

    // Reinstated as verified: visible again.
    await visit(ops, '/operators?status=suspended');
    await ops
      .getByRole('row')
      .filter({ hasText: publisherName })
      .getByRole('link', { name: `Change status of ${publisherName}` })
      .click();
    await ops.waitForLoadState('networkidle');
    await ops.getByLabel(`Status of ${publisherName}`).selectOption('verified');
    await ops.getByRole('button', { name: 'Save status' }).click();
    await expect(ops.getByText(`${publisherName} saved.`)).toBeVisible();
    await visit(page, repositoryPath);
    await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();

    // Limits for the publisher, from its row.
    await visit(ops, `/operators?q=${encodeURIComponent(publisherName)}`);
    await ops
      .getByRole('row')
      .filter({ hasText: publisherName })
      .getByRole('link', { name: `Limits for ${publisherName}` })
      .click();
    await expect(
      ops.getByRole('heading', { level: 2, name: `Limits for ${publisherName}` }),
    ).toBeVisible();
    await ops.waitForLoadState('networkidle');
    await ops.getByLabel(/AI spending a month/).fill('lots');
    await ops.getByRole('button', { name: 'Save limits' }).click();
    await expect(ops.getByRole('main').locator('[id$="-issues"]').first()).toBeVisible();
    await ops.getByLabel(/AI spending a month/).fill('25');
    await ops.getByLabel('Automation runs a day').fill('40');
    await ops.getByRole('button', { name: 'Save limits' }).click();
    await expect(
      ops.getByText('Limits saved. They apply from the next AI call or run.'),
    ).toBeVisible();
    await visit(ops, '/operators?section=usage');
    const usageRow = ops.getByRole('row').filter({ hasText: publisherName });
    await expect(usageRow).toContainText('US$25.00');
    await expect(usageRow).toContainText('Own limits');
    expect(findBannedTerms(await productText(ops))).toEqual([]);
    expect(await axeViolations(ops)).toEqual([]);

    // The audit log shows each change, newest first, by the operator.
    await visit(ops, '/operators?section=audit');
    const mine = ops.getByRole('row').filter({ hasText: 'Omar Operator' });
    await expect(mine.first()).toContainText('Limits changed');
    await expect(mine.filter({ hasText: 'Suspended to Verified' })).toHaveCount(1);
    await expect(mine.filter({ hasText: 'No status to Suspended' })).toHaveCount(1);
    await ops.getByLabel('What happened').selectOption('operator.set-limits');
    await ops.getByRole('button', { name: 'Show' }).click();
    await expect(ops.getByRole('row').filter({ hasText: 'Publisher status changed' })).toHaveCount(
      0,
    );
    expect(findBannedTerms(await productText(ops))).toEqual([]);
    expect(await axeViolations(ops)).toEqual([]);
  } finally {
    await context.close();
    await asOwner((owner) =>
      owner.execute(sql`
        update organization_platform set publisher_status = 'none', publisher_status_reason = null
        where org_id = ${publisher.orgId}`),
    );
  }
});
