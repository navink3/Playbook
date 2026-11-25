/**
 * WP-22 browser tests: the Company Brain, data and connected-app screens. Each test signs up a
 * person with an organisation of their own, named with the run code and "Brainfield", a word no
 * other test file uses.
 */
import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect as baseExpect, test, type Page } from '@playwright/test';
import { confirmSignUp } from './email-confirmation.js';

const expect = baseExpect.configure({ timeout: 60_000 });

const run = randomBytes(4).toString('hex');
const PASSWORD = 'a long browser test password';

function address(label: string): string {
  return `wp22-e2e-${label}-${run}@example.test`;
}

function organisationName(word: string): string {
  return `Brainfield ${word} ${run}`;
}

/** Accessibility problems axe finds on the page. */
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

/** Opens a screen, trying again if a development server reload aborts the navigation. */
async function visit(page: Page, path: string) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await page.waitForLoadState('networkidle');
      await page.goto(path);
      return;
    } catch (error) {
      if (attempt >= 3 || !String(error).includes('ERR_ABORTED')) throw error;
    }
  }
}

/** Signs up a person with an organisation of their own. */
async function signUpWithOrganisation(page: Page, name: string, email: string, org: string) {
  await visit(page, '/sign-up');
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Work email address').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await confirmSignUp(page, email, PASSWORD);
  await expect(page).toHaveURL(/\/organisations\/new$/);
  await expect(page.getByRole('heading', { level: 1, name: 'New organisation' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Organisation name').fill(org);
  await expect(page.getByLabel('Organisation name')).toHaveValue(org);
  await page.getByRole('button', { name: 'Create organisation' }).click();
  await expect(page).toHaveURL(/\/settings$/);
}

/** The screen's header: its title, badges and actions. */
function pageHeader(page: Page) {
  return page.locator('header').filter({ has: page.getByRole('heading', { level: 1 }) });
}

/** The editor's own form, below the fields: what the fact rests on and where it comes from. */
function provenanceForm(page: Page) {
  return page
    .getByRole('main')
    .locator('form')
    .filter({ has: page.getByRole('group', { name: /Where this comes from/ }) });
}

/** Completes onboarding: describes the business and chooses its industry. */
async function setUpCompany(page: Page, org: string, description: string) {
  await visit(page, '/company/setup');
  await expect(page.getByRole('heading', { level: 1, name: 'Set up your company' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('textbox', { name: 'Company name', exact: true })).toHaveValue(org);
  await page.getByRole('textbox', { name: 'What the company does', exact: true }).fill(description);
  await page.getByRole('combobox', { name: 'Main industry' }).selectOption({ label: 'Grocery' });
  await page.getByRole('radio', { name: /^Verified:/ }).check();
  await expect(provenanceForm(page).getByLabel('I am stating this myself')).toBeChecked();
  await page.getByRole('button', { name: 'Save and continue' }).click();
  await expect(page).toHaveURL(/\/company\?setup=1$/);
}

/** A spreadsheet as the browser uploads it. */
function csv(name: string, rows: string[]) {
  return { name, mimeType: 'text/csv', buffer: Buffer.from(`${rows.join('\n')}\n`) };
}

const BAD_SALES = csv('monthly-sales.csv', [
  'Month,Revenue (GBP),Orders',
  '2026-01-31,1200,10',
  '2026-02-28,lots,12',
  '2026-03-31,900 kg,abc',
]);

const GOOD_SALES = csv('monthly-sales-corrected.csv', [
  'Month,Revenue (GBP),Orders',
  '2026-01-31,1200,10',
  '2026-02-28,1350,12',
  '2026-03-31,900,9',
]);

/** Adds a dataset on the data screen, saying Revenue is an amount in pounds and Orders a number. */
async function addSalesDataset(page: Page, file: ReturnType<typeof csv>, name: string) {
  await visit(page, '/data');
  await expect(page.getByRole('heading', { level: 1, name: 'Data' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Spreadsheet').setInputFiles(file);
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
  await page.getByRole('button', { name: 'Check the file' }).click();
  await expect(page.getByRole('heading', { name: 'Check the columns' })).toBeVisible();
  await expect(page.getByLabel('What Month holds')).toHaveValue('date');
  await page.getByLabel('What Revenue (GBP) holds').selectOption('quantity');
  await page.getByLabel('Unit of Revenue (GBP)').selectOption({ label: 'Pound sterling (£)' });
  await page.getByLabel('What Orders holds').selectOption('number');
  await page.getByRole('button', { name: 'Upload the dataset' }).click();
  await expect(page).toHaveURL(/\/data\/[0-9a-f-]{36}\?version=1&uploaded=1$/);
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  return new URL(page.url()).pathname;
}

test('browser test 1: complete onboarding; the profile appears in the brain', async ({ page }) => {
  test.setTimeout(300_000);
  const org = organisationName('Grocers');
  await signUpWithOrganisation(page, 'Olive Onboarder', address('onboarding'), org);

  // A new Company Brain asks for the company first.
  await visit(page, '/company');
  await expect(page.getByRole('heading', { level: 1, name: 'Company Brain' })).toBeVisible();
  await expect(page.getByText('Describe your company')).toBeVisible();
  const missing = page.getByRole('complementary', { name: 'About the Company Brain' });
  await expect(missing.getByRole('link', { name: 'Company profile' })).toBeVisible();
  await page.getByRole('link', { name: 'Set up your company' }).first().click();
  await expect(page).toHaveURL(/\/company\/setup$/);
  expect(await axeViolations(page)).toEqual([]);

  // A problem appears beside its field and nothing is stored.
  await page.waitForLoadState('networkidle');
  await page.getByRole('combobox', { name: 'Main industry' }).selectOption({ label: 'Grocery' });
  await page.getByRole('button', { name: 'Save and continue' }).click();
  const description = page
    .locator('[data-field-id]')
    .filter({ has: page.getByRole('textbox', { name: 'What the company does', exact: true }) });
  await expect(description.getByText('This is required.')).toBeVisible();
  await expect(page).toHaveURL(/\/company\/setup$/);

  // Describe the business and choose its industry.
  await setUpCompany(page, org, 'We run twelve neighbourhood food shops in Leeds.');
  await expect(page.getByText('Your company is set up.')).toBeVisible();

  // The profile is in the Company Brain, with its basis and source.
  const profile = page.getByRole('article');
  await expect(profile.getByText('Company profile', { exact: true })).toBeVisible();
  await expect(profile.getByRole('heading', { name: org })).toBeVisible();
  await expect(profile.getByText('We run twelve neighbourhood food shops in Leeds.')).toBeVisible();
  await expect(profile.getByText('Grocery', { exact: true })).toBeVisible();
  await expect(profile.getByText('Verified', { exact: true })).toBeVisible();
  await expect(profile.getByRole('link', { name: 'Stated by Olive Onboarder' })).toBeVisible();
  await expect(profile.getByText('Written by Olive Onboarder')).toBeVisible();
  // The profile is no longer missing; other kinds of fact still are.
  await expect(missing.getByRole('link', { name: 'Company profile' })).toHaveCount(0);
  await expect(missing.getByRole('link', { name: 'Objectives' })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  // The organisation's industry was set with it.
  await visit(page, '/settings');
  await expect(page.getByLabel('Industry')).toHaveValue('retail.grocery');

  // Changing the profile keeps its source and shows the change.
  await visit(page, '/company/setup');
  await page.waitForLoadState('networkidle');
  await expect(page.getByLabel(/^Keep: Stated by Olive Onboarder/)).toBeChecked();
  await page.getByRole('spinbutton', { name: 'Employees' }).fill('140');
  await page.getByRole('button', { name: 'Save the profile' }).click();
  await expect(page).toHaveURL(/\/company\?setup=1$/);
  await expect(page.getByRole('article').getByText('140', { exact: true })).toBeVisible();
});

test('browser test 2: a bad spreadsheet shows its errors; the corrected file is accepted', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signUpWithOrganisation(
    page,
    'Dina Data',
    address('data'),
    organisationName('Spreadsheets'),
  );

  // The file is checked first; its columns are suggested and the person corrects them.
  const dataset = await addSalesDataset(page, BAD_SALES, `Monthly sales ${run}`);

  // The bad rows are shown by row and column, and the version is not used.
  await expect(page.getByRole('heading', { name: 'Version 1 was not accepted' })).toBeVisible();
  await expect(page.getByText('No accepted version')).toBeVisible();
  const problems = page.getByRole('table', { name: 'Problems by row and column' });
  const row = (n: number, column: string) =>
    problems.locator(`tr[data-problem-row="${n}"]`).filter({ hasText: column });
  await expect(problems.getByRole('row')).toHaveCount(4);
  // Row 2 of the data is row 3 of the spreadsheet, under its header.
  await expect(row(2, 'Revenue (GBP)').getByRole('cell').nth(1)).toHaveText('3');
  await expect(row(2, 'Revenue (GBP)')).toContainText('found "lots"');
  await expect(row(3, 'Revenue (GBP)')).toContainText(/unit/i);
  await expect(row(3, 'Orders')).toContainText(/number/i);
  expect(await axeViolations(page)).toEqual([]);

  // Something that is not a spreadsheet is refused beside the field, and nothing is stored.
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Spreadsheet').setInputFiles({
    name: 'notes.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4 not a spreadsheet'),
  });
  await page.getByRole('button', { name: 'Upload the corrected file' }).click();
  await expect(page.getByText('This type of file is not supported.')).toBeVisible();

  // The corrected file is accepted with the same columns and becomes the version in use.
  await page.getByLabel('Spreadsheet').setInputFiles(GOOD_SALES);
  await page.getByRole('button', { name: 'Upload the corrected file' }).click();
  await expect(page).toHaveURL(new RegExp(`${dataset}\\?version=2&uploaded=1$`));
  await expect(page.getByText('Version 2 was accepted')).toBeVisible();
  await expect(page.getByText('Version 2 in use')).toBeVisible();
  const rows = page.getByRole('table', { name: 'Rows' });
  await expect(rows.getByRole('row')).toHaveCount(4);
  await expect(rows.getByText('£1,350')).toBeVisible();
  await expect(rows.getByText('28 February 2026')).toBeVisible();

  // The first version and its problems are still there.
  await page.getByRole('link', { name: 'Version 1' }).click();
  await expect(page.getByRole('heading', { name: 'Version 1 was not accepted' })).toBeVisible();

  // The dataset is listed on the data screen with its version in use.
  await visit(page, '/data');
  const listed = page.getByRole('row').filter({ hasText: `Monthly sales ${run}` });
  await expect(listed).toContainText('Version 2');
});

test('browser test 3: every fact shows a basis and a working source link', async ({ page }) => {
  test.setTimeout(420_000);
  const org = organisationName('Sources');
  await signUpWithOrganisation(page, 'Sam Sourcer', address('sources'), org);
  await setUpCompany(page, org, 'We make and sell oat milk to cafés.');
  await addSalesDataset(page, GOOD_SALES, `Sales ${run}`);

  // An objective resting on a column of the dataset, verified.
  await visit(page, `/company?add=hub.company.objective`);
  await expect(page.getByRole('heading', { level: 1, name: 'New objective' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(`Grow revenue ${run}`);
  await page.getByRole('radio', { name: /^Verified:/ }).check();
  const sources = provenanceForm(page);
  await sources.getByLabel('I am stating this myself').uncheck();
  await sources
    .getByLabel('A dataset it comes from')
    .selectOption({ label: `Sales ${run}, version 1: Revenue (GBP)` });
  await page.getByRole('button', { name: 'Add to the Company Brain' }).click();
  await expect(page).toHaveURL(/\/company\/entries\/[0-9a-f-]{36}\?saved=changed$/);
  await expect(page.getByText('Saved in the Company Brain.')).toBeVisible();
  const objectivePage = new URL(page.url()).pathname;

  // A constraint resting on a document, left as an assumption.
  await visit(page, `/company?add=hub.company.constraint`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(`Cash is tight ${run}`);
  await page.getByRole('combobox', { name: 'Kind' }).selectOption('financial');
  await page
    .getByRole('textbox', { name: 'Description', exact: true })
    .fill('Spending waits until the spring.');
  await provenanceForm(page).getByLabel('I am stating this myself').uncheck();
  await provenanceForm(page)
    .getByLabel('A document it comes from')
    .setInputFiles({
      name: 'board-minutes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('The board agreed that cash stays tight until the spring.'),
    });
  await page.getByRole('button', { name: 'Add to the Company Brain' }).click();
  await expect(page).toHaveURL(/\/company\/entries\/[0-9a-f-]{36}\?saved=changed$/);
  await expect(page.getByRole('link', { name: 'board-minutes.txt' })).toBeVisible();
  await expect(page.getByText('The board agreed that cash stays tight')).toBeVisible();
  const constraintPage = new URL(page.url()).pathname;

  // The document is listed on the data screen and downloads from there (change request 020 D).
  await visit(page, '/data');
  const documentRow = page.getByRole('row').filter({ hasText: 'board-minutes.txt' });
  await expect(documentRow).toContainText('by Sam Sourcer');
  const documentHref = await documentRow
    .getByRole('link', { name: 'board-minutes.txt' })
    .getAttribute('href');
  expect(documentHref).toMatch(/^\/api\/v1\/files\/[0-9a-f-]{36}\/content$/);
  expect(await (await page.request.get(documentHref!)).text()).toContain('cash stays tight');
  expect(await axeViolations(page)).toEqual([]);

  // A fact with no source at all is refused beside the sources, and nothing is stored. The
  // document uploaded before can be chosen again as a source.
  await visit(page, `/company?add=hub.company.objective`);
  await page.waitForLoadState('networkidle');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(`Unsourced ${run}`);
  await expect(
    provenanceForm(page)
      .getByLabel('A document you have already uploaded')
      .getByRole('option', { name: 'board-minutes.txt' }),
  ).toHaveCount(1);
  await provenanceForm(page).getByLabel('I am stating this myself').uncheck();
  await page.getByRole('button', { name: 'Add to the Company Brain' }).click();
  await expect(
    page
      .getByRole('group', { name: /Where this comes from/ })
      .getByText('Add at least one source, so everyone can see where this comes from.'),
  ).toBeVisible();

  // On the Company Brain, every fact shows a basis and links to its sources.
  await visit(page, '/company');
  const facts = page.locator('[data-fact]');
  await expect(facts).toHaveCount(2);
  const links: string[] = [];
  for (const fact of await facts.all()) {
    await expect(fact.getByText(/^(Verified|Assumption|Industry knowledge)$/)).toBeVisible();
    const sourceLinks = fact.getByRole('link').filter({ hasNotText: /Grow revenue|Cash is tight/ });
    expect(await sourceLinks.count()).toBeGreaterThan(0);
    for (const link of await sourceLinks.all()) links.push((await link.getAttribute('href'))!);
  }
  await expect(page.getByText(`Unsourced ${run}`)).toHaveCount(0);
  const profile = page.getByRole('article');
  await expect(profile.getByText('Verified', { exact: true })).toBeVisible();
  for (const link of await profile.getByRole('link').all())
    links.push((await link.getAttribute('href'))!);
  expect(links.length).toBeGreaterThanOrEqual(3);

  // Every source link works: screens open with their content, the document downloads.
  for (const href of links) {
    if (href.startsWith('/api/')) {
      const response = await page.request.get(href);
      expect(response.status(), href).toBe(200);
      expect(await response.text()).toContain('cash stays tight');
      continue;
    }
    await visit(page, href);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await expect(page.getByText('We could not find that.')).toHaveCount(0);
  }

  // Each fact's own screen shows its basis and its sources too, and an assumption can be confirmed.
  await visit(page, constraintPage);
  await expect(pageHeader(page).getByText('Assumption', { exact: true }).first()).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Confirm as a verified fact' }).click();
  await expect(page.getByText('Confirmed. This is now a verified fact.')).toBeVisible();
  const sourceList = page.getByRole('region', { name: 'Sources' });
  await expect(sourceList.getByRole('link', { name: 'board-minutes.txt' })).toBeVisible();
  await expect(sourceList.getByRole('link', { name: 'Stated by Sam Sourcer' })).toBeVisible();
  await visit(page, '/company');
  const confirmed = page.locator('[data-fact]').filter({ hasText: 'Cash is tight' });
  await expect(confirmed.getByText('Verified', { exact: true })).toBeVisible();

  // A relationship between the two, started from the objective, shows on both sides.
  await visit(page, objectivePage);
  await page.getByRole('link', { name: 'Add a relationship' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'New relationship' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page
    .getByRole('textbox', { name: 'Description', exact: true })
    .fill('Growth waits for cash');
  await expect(page.getByRole('group', { name: 'From', exact: true })).toContainText(
    `Grow revenue ${run}`,
  );
  await page.getByRole('combobox', { name: 'Relationship' }).selectOption('depends-on');
  await page
    .getByRole('group', { name: 'To', exact: true })
    .getByRole('button', { name: 'Choose entry' })
    .click();
  await page
    .getByRole('dialog')
    .getByRole('listitem')
    .filter({ hasText: `Cash is tight ${run}` })
    .getByRole('button', { name: 'Choose' })
    .click();
  await page.getByRole('button', { name: 'Add to the Company Brain' }).click();
  await expect(page).toHaveURL(/\/company\/entries\/[0-9a-f-]{36}\?saved=changed$/);
  await visit(page, '/company');
  const connections = page
    .locator('section')
    .filter({ has: page.getByRole('heading', { name: 'How things connect' }) });
  const relationship = connections.getByRole('listitem').filter({ hasText: 'depends on' });
  await expect(relationship.getByRole('link', { name: `Grow revenue ${run}` })).toBeVisible();
  await expect(relationship.getByRole('link', { name: `Cash is tight ${run}` })).toBeVisible();
  await expect(connections.getByText('Assumption', { exact: true })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await visit(page, objectivePage);
  await expect(
    page.getByRole('complementary', { name: 'About this fact' }).getByRole('link', {
      name: `Cash is tight ${run}`,
    }),
  ).toBeVisible();
});

test('browser test 4: the test connector connects; unavailable apps cannot be connected', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signUpWithOrganisation(
    page,
    'Connie Connector',
    address('connections'),
    organisationName('Apps'),
  );
  await visit(page, '/connections');
  await expect(page.getByRole('heading', { level: 1, name: 'Connected apps' })).toBeVisible();
  await expect(page.getByText('No apps connected yet')).toBeVisible();

  // Apps not yet available are listed but offer no way to connect.
  const xero = page.locator('[data-app="xero"]');
  await expect(xero.getByText('Not yet available', { exact: true })).toBeVisible();
  await expect(xero.getByText('This app cannot be connected yet.')).toBeVisible();
  await expect(xero.getByRole('link')).toHaveCount(0);
  await expect(page.locator('[data-app]').filter({ hasText: 'Not yet available' })).toHaveCount(12);
  expect(await axeViolations(page)).toEqual([]);

  // Asking for one directly still does not offer a way to connect it.
  await visit(page, '/connections?connect=xero');
  await expect(page.getByText('Xero is not yet available')).toBeVisible();
  await expect(page.getByRole('button', { name: /Connect|Sign in/ })).toHaveCount(0);
  await expect(page.getByLabel('Access key')).toHaveCount(0);

  // The test app connects with an access key; a key that is too short is refused.
  await visit(page, '/connections');
  const testApp = page.locator('[data-app="hub-test"]');
  await expect(testApp.getByText('Available', { exact: true })).toBeVisible();
  await testApp.getByRole('link', { name: 'Connect Test app' }).click();
  await expect(page.getByRole('heading', { name: 'Connect Test app' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Access key').fill('short');
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await expect(page).toHaveURL(/\/connections\?connect=hub-test$/);
  await page.getByLabel('Name').fill(`Test app ${run}`);
  await page.getByLabel('Access key').fill('a-long-enough-access-key');
  await page.getByRole('button', { name: 'Connect' }).click();
  await expect(page).toHaveURL(/\/connections\/[0-9a-f-]{36}\?connected=1$/);
  await expect(page.getByText('Test app is connected.')).toBeVisible();
  await expect(pageHeader(page).getByText('Connected', { exact: true })).toBeVisible();

  // Its status and permissions: nothing is allowed until an owner allows it.
  await page.waitForLoadState('networkidle');
  const listRecords = page.getByRole('checkbox', { name: 'List records' });
  await expect(listRecords).not.toBeChecked();
  await expect(page.getByText('Reads information')).toBeVisible();
  await expect(page.getByText('Makes changes')).toBeVisible();
  await listRecords.check();
  await page.getByRole('button', { name: 'Save permissions' }).click();
  await expect(page.getByText('Permissions saved.')).toBeVisible();
  await page.getByRole('button', { name: 'Check the connection' }).click();
  await expect(page.getByText('The connection works.')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  // It is listed with its status and what automations may use.
  await visit(page, '/connections');
  const listed = page.getByRole('row').filter({ hasText: `Test app ${run}` });
  await expect(listed).toContainText('Connected');
  await expect(listed).toContainText('1 tool');
});
