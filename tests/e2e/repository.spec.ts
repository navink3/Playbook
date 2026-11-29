import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect as baseExpect, test, type Page } from '@playwright/test';
import type { EntryTypeDefinition } from '@playbook/contracts';
import { loadBaseTypes } from '@playbook/contracts/data';
import { confirmSignUp } from './email-confirmation.js';

/** The development server compiles each screen on first visit, which can take a while. */
const expect = baseExpect.configure({ timeout: 60_000 });

const run = randomBytes(4).toString('hex');
const PASSWORD = 'a long browser test password';

/** Accessibility problems axe finds on the page, as in the shell's browser test. */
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

/** The knowledge types a playbook is written with: every base type allowed in one. */
const PLAYBOOK_TYPES: EntryTypeDefinition[] = loadBaseTypes()
  .filter((t) => t.allowedIn.includes('knowledge') && t.sharingClass === 'knowledge')
  .sort((a, b) => a.label.localeCompare(b.label, 'en-GB'));

function address(label: string): string {
  return `wp12-e2e-${label}-${run}@example.test`;
}

/**
 * Opens a screen. The development server compiles screens on first visit and can reload the page
 * while it does, which aborts a navigation; try again then.
 */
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

/** Creates a repository and returns its address. */
async function createRepository(page: Page, name: string): Promise<string> {
  await visit(page, '/repositories/new');
  await expect(page.getByRole('heading', { level: 1, name: 'New repository' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill(name);
  await page
    .getByRole('textbox', { name: 'Summary' })
    .fill('Collect cash faster without upsetting customers.');
  await page.getByRole('button', { name: 'Create repository' }).click();
  await expect(page).toHaveURL(/\/repositories\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { level: 1, name })).toBeVisible();
  return new URL(page.url()).pathname;
}

async function startDraft(page: Page): Promise<string> {
  await page.getByRole('button', { name: 'Start a draft' }).first().click();
  await expect(page).toHaveURL(/\/drafts\/[0-9a-f-]{36}$/);
  await expect(page.getByRole('heading', { name: /^Draft:/ })).toBeVisible();
  return new URL(page.url()).pathname;
}

async function openNewEntry(page: Page, type: EntryTypeDefinition) {
  await page.getByLabel('Kind of entry').selectOption(type.id);
  await page.getByRole('button', { name: 'Add entry' }).click();
  await expect(
    page.getByRole('heading', { name: `New ${type.label.toLowerCase()}` }),
  ).toBeVisible();
  await page.waitForLoadState('networkidle');
}

/** Fills every required field of an entry type with something valid. */
async function fillRequired(page: Page, type: EntryTypeDefinition, title: string) {
  const form = page.getByRole('main').locator('form').last();
  for (const field of type.fields) {
    if (!field.required) continue;
    const role = field.kind === 'choice' ? 'combobox' : 'textbox';
    const control = form.getByRole(role, { name: field.label, exact: true });
    if (field.key === type.titleField) await control.fill(title);
    else if (field.kind === 'text' || field.kind === 'richText')
      await control.fill(`${field.label} of ${title}.`);
    else if (field.kind === 'choice' && 'options' in field)
      await control.selectOption(field.options[0]!.value);
    else throw new Error(`The test cannot fill ${type.id} ${field.key} (${field.kind}).`);
  }
}

/** The repository frame's header: its name, kind, visibility and latest release. */
function frameHeader(page: Page) {
  return page.locator('header').filter({ has: page.getByRole('heading', { level: 1 }) });
}

function entryTitle(type: EntryTypeDefinition): string {
  return `Our ${type.label.toLowerCase()} ${run}`;
}

test('browser test 1: create a repository, add one entry of each base type, save, release 1.0', async ({
  browser,
  page,
}) => {
  test.setTimeout(900_000);
  await signUpWithOrganisation(page, 'Olivia Owner', address('owner'), `Northwind ${run}`);
  const name = `Working capital ${run}`;
  const repository = await createRepository(page, name);
  await startDraft(page);

  expect(PLAYBOOK_TYPES.length).toBeGreaterThanOrEqual(11);
  for (const type of PLAYBOOK_TYPES) {
    await openNewEntry(page, type);
    await fillRequired(page, type, entryTitle(type));
    await page.getByRole('button', { name: 'Add to the draft' }).click();
    await expect(page.getByText('Entry added to your draft.')).toBeVisible();
    await expect(page.getByText(entryTitle(type), { exact: true })).toBeVisible();
  }

  // Save a version with a description of what changed.
  await page.getByLabel('What changed').fill('Wrote the first version of the playbook');
  await page.getByRole('button', { name: 'Save version' }).click();
  await expect(page.getByText('Version saved in your draft.')).toBeVisible();
  await expect(page.getByText('No unsaved changes.')).toBeVisible();

  // Publish the draft to the repository.
  await expect(page.getByText('Publishing will:')).toBeVisible();
  await page.getByRole('button', { name: 'Publish draft' }).click();
  await expect(page).toHaveURL(new RegExp(`${repository}\\?published=1$`));
  await expect(page.getByText('Your draft is now part of the repository.')).toBeVisible();
  for (const type of PLAYBOOK_TYPES)
    await expect(page.getByRole('link', { name: entryTitle(type), exact: true })).toBeVisible();

  // Release 1.0.
  await page.getByRole('link', { name: 'Publish a release' }).click();
  await expect(page.getByRole('heading', { name: 'Publish a release' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByLabel('Release number')).toHaveValue('1.0');
  await page.getByLabel('Release notes').fill('The first release: everything you need to start.');
  await page.getByRole('button', { name: 'Publish release' }).click();
  await expect(page).toHaveURL(new RegExp(`${repository}\\?released=1\\.0$`));
  await expect(page.getByText('Release 1.0 is published.')).toBeVisible();
  await expect(frameHeader(page).getByText('Release 1.0', { exact: true })).toBeVisible();

  // A second release needs a higher number.
  await visit(page, `${repository}/releases/new`);
  await expect(page.getByText('Everything is already released')).toBeVisible();

  // Settings: the review rule and who can see it.
  await visit(page, `${repository}/settings`);
  await expect(page.getByRole('heading', { name: 'Details and rules' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Changes need a review').check();
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Settings saved.')).toBeVisible();
  await page.getByRole('radio', { name: 'Public' }).check();
  await page.getByRole('button', { name: 'Change visibility' }).click();
  await expect(page.getByText('Visibility changed.')).toBeVisible();
  await expect(frameHeader(page).getByText('Public', { exact: true })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await visit(page, repository);
  await expect(page.getByText('Need a reviewed change request')).toBeVisible();

  // Public now: someone in another organisation reads release 1.0, with its authors, and
  // cannot change it.
  const other = await browser.newContext();
  const reader = await other.newPage();
  await signUpWithOrganisation(reader, 'Rita Reader', address('reader'), `Tailspin ${run}`);
  await visit(reader, repository);
  await expect(reader.getByRole('heading', { level: 1, name })).toBeVisible();
  await expect(reader.getByText('As released in release 1.0.')).toBeVisible();
  const principle = PLAYBOOK_TYPES.find((t) => t.id === 'hub.principle')!;
  const item = reader.getByRole('listitem').filter({ hasText: entryTitle(principle) });
  await expect(item).toContainText('Written by An author at the publishing organisation');
  await expect(reader.getByRole('link', { name: 'Settings' })).toHaveCount(0);
  await expect(reader.getByRole('button', { name: 'Start a draft' })).toHaveCount(0);
  await reader.getByRole('link', { name: entryTitle(principle), exact: true }).click();
  await expect(reader.getByRole('heading', { name: entryTitle(principle) })).toBeVisible();
  await expect(reader.getByRole('button', { name: 'Edit in a new draft' })).toHaveCount(0);
  await other.close();
});

test('browser test 2: validation errors appear beside the field and block saving', async ({
  page,
}) => {
  test.setTimeout(300_000);
  await signUpWithOrganisation(page, 'Victor Validator', address('validator'), `Harbour ${run}`);
  await createRepository(page, `Pricing ${run}`);
  const draft = await startDraft(page);
  const principle = PLAYBOOK_TYPES.find((t) => t.id === 'hub.principle')!;
  const statement = principle.fields.find((f) => f.key === 'statement')!.label;

  // A principle without its name.
  await openNewEntry(page, principle);
  const form = page.getByRole('main').locator('form').last();
  await form
    .getByRole('textbox', { name: statement, exact: true })
    .fill('Price on value, not on cost.');
  await page.getByRole('button', { name: 'Add to the draft' }).click();

  // The problem is shown beside the field, and in the summary that links to it.
  const nameField = form
    .locator('[data-field-id]')
    .filter({ has: page.getByRole('textbox', { name: 'Name', exact: true }) });
  await expect(nameField.getByText('This is required.')).toBeVisible();
  await expect(form.getByRole('textbox', { name: 'Name', exact: true })).toHaveAttribute(
    'aria-invalid',
    'true',
  );
  await expect(form.getByRole('alert')).toContainText('Some information is missing or not valid.');
  // What was typed is kept (the statement is rich text, edited in the rich-text editor).
  await expect(form.getByRole('textbox', { name: statement, exact: true })).toHaveText(
    'Price on value, not on cost.',
  );

  // Nothing was stored: the draft is still empty, and there is nothing to save.
  await visit(page, draft);
  await expect(page.getByText('This draft has no entries yet')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Save version' })).toBeDisabled();

  // Fixed, it is kept.
  await openNewEntry(page, principle);
  await fillRequired(page, principle, `Value pricing ${run}`);
  await page.getByRole('button', { name: 'Add to the draft' }).click();
  await expect(page.getByText('Entry added to your draft.')).toBeVisible();

  // A framework that points at the principle, chosen from the draft's entries.
  const framework = PLAYBOOK_TYPES.find((t) => t.id === 'hub.framework')!;
  await openNewEntry(page, framework);
  await fillRequired(page, framework, `Pricing framework ${run}`);
  const related = page.getByRole('group', { name: 'Related principles' });
  await related.getByRole('button', { name: 'Add to Related principles' }).click();
  const dialog = page.getByRole('dialog');
  await dialog
    .getByRole('listitem')
    .filter({ hasText: `Value pricing ${run}` })
    .getByRole('button', { name: 'Choose' })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(related).toContainText(`Value pricing ${run}`);
  await page.getByRole('button', { name: 'Add to the draft' }).click();
  await expect(page.getByText('Entry added to your draft.')).toBeVisible();
  await expect(page.getByText('2 unsaved changes.')).toBeVisible();

  // Saving a version needs a description of what changed.
  await page.getByRole('button', { name: 'Save version' }).click();
  const message = page.locator('[data-field-id="version-message"]');
  await expect(message.getByText(/required|at least/i)).toBeVisible();
  await expect(page.getByText('2 unsaved changes.')).toBeVisible();
});

test('browser test 3: every entry shows its author', async ({ page }) => {
  test.setTimeout(300_000);
  await signUpWithOrganisation(page, 'Ada Author', address('author'), `Contoso ${run}`);
  const repository = await createRepository(page, `Collections ${run}`);
  await startDraft(page);
  const written = PLAYBOOK_TYPES.filter((t) =>
    ['hub.principle', 'hub.process', 'hub.metric'].includes(t.id),
  );
  for (const type of written) {
    await openNewEntry(page, type);
    await fillRequired(page, type, entryTitle(type));
    await page.getByRole('button', { name: 'Add to the draft' }).click();
    await expect(page.getByText('Entry added to your draft.')).toBeVisible();
  }
  await page.getByLabel('What changed').fill('Added the basics');
  await page.getByRole('button', { name: 'Save version' }).click();
  await expect(page.getByText('Version saved in your draft.')).toBeVisible();
  await page.getByRole('button', { name: 'Publish draft' }).click();
  await expect(page).toHaveURL(new RegExp(`${repository}\\?published=1$`));

  // On the contents, each entry names its author.
  const items = page.getByRole('main').getByRole('listitem').filter({ hasText: run });
  await expect(items).toHaveCount(written.length);
  for (const type of written)
    await expect(items.filter({ hasText: entryTitle(type) })).toContainText(
      'Written by Ada Author',
    );

  // So does each entry's own screen.
  for (const type of written) {
    await visit(page, repository);
    await page.getByRole('link', { name: entryTitle(type), exact: true }).click();
    await expect(page.getByRole('heading', { name: entryTitle(type) })).toBeVisible();
    await expect(page.getByRole('main')).toContainText('Written by Ada Author');
  }

  // These screens have no accessibility problems in a real browser.
  expect(await axeViolations(page)).toEqual([]);
  await visit(page, repository);
  expect(await axeViolations(page)).toEqual([]);
  await page.getByRole('button', { name: 'Start a draft' }).first().click();
  await expect(page).toHaveURL(/\/drafts\//);
  await expect(page.getByRole('heading', { name: /^Draft:/ })).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
  await openNewEntry(
    page,
    written.find((t) => t.id === 'hub.process')!,
  );
  await page.getByRole('button', { name: 'Add to the draft' }).click();
  await expect(page.getByText('This is required.').first()).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);
});

test('browser test 4: a private repository is absent from a second organisation’s screens', async ({
  browser,
  page,
}) => {
  test.setTimeout(300_000);
  await signUpWithOrganisation(page, 'Paula Private', address('private'), `Fabrikam ${run}`);
  const name = `Secret playbook ${run}`;
  const repository = await createRepository(page, name);
  await expect(frameHeader(page).getByText('Private', { exact: true })).toBeVisible();
  await startDraft(page);
  const principle = PLAYBOOK_TYPES.find((t) => t.id === 'hub.principle')!;
  await openNewEntry(page, principle);
  await fillRequired(page, principle, entryTitle(principle));
  await page.getByRole('button', { name: 'Add to the draft' }).click();
  await expect(page.getByText('Entry added to your draft.')).toBeVisible();
  await page.getByLabel('What changed').fill('A first principle');
  await page.getByRole('button', { name: 'Save version' }).click();
  await expect(page.getByText('Version saved in your draft.')).toBeVisible();
  await page.getByRole('button', { name: 'Publish draft' }).click();
  await expect(page).toHaveURL(new RegExp(`${repository}\\?published=1$`));
  await page.getByRole('link', { name: entryTitle(principle), exact: true }).click();
  await expect(page).toHaveURL(/\/entries\//);
  const entry = new URL(page.url()).pathname;
  await page.getByRole('button', { name: 'Edit in a new draft' }).click();
  await expect(page).toHaveURL(/\/drafts\/[0-9a-f-]{36}\?entry=/);
  const draft = new URL(page.url()).pathname;

  // Someone in another organisation.
  const other = await browser.newContext();
  const outsider = await other.newPage();
  await signUpWithOrganisation(outsider, 'Otto Outsider', address('outsider'), `Litware ${run}`);

  // Their list of repositories does not show it.
  await visit(outsider, '/repositories');
  await expect(outsider.getByRole('heading', { level: 1, name: 'Repositories' })).toBeVisible();
  await expect(outsider.getByText(name)).toHaveCount(0);

  // Its screens are not found, never "forbidden".
  for (const path of [
    repository,
    entry,
    draft,
    `${repository}/settings`,
    `${repository}/releases/new`,
  ]) {
    await visit(outsider, path);
    await expect(outsider.getByText('We could not find that.')).toBeVisible();
    await expect(outsider.getByText(name)).toHaveCount(0);
    await expect(outsider.getByText(entryTitle(principle))).toHaveCount(0);
    await expect(outsider.getByText(/permission|forbidden/i)).toHaveCount(0);
  }
  await other.close();
});
