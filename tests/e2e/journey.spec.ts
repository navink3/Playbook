/**
 * WP-36: the full journey, end to end, through the screens only (PLAN.md section 6, WP-36 build
 * item 1; acceptance criterion 9; checkpoint 6 item 1).
 *
 * An expert (Brackenford Consulting) writes a playbook and releases it. A company (Tolverne
 * Joinery) forks it, uploads its sales, adapts the fork to its data, builds an automation, tests
 * it, has a colleague approve it and switch it on, runs it and reads the run record. The expert
 * releases an update; the company pulls it into its fork and contributes an improvement back,
 * which the expert reviews and accepts.
 *
 * Run it from an empty database with a new E2E_DATABASE name:
 *   E2E_PORT=3191 E2E_DATABASE=hub_e2e_journey_<something> npx playwright test journey.spec.ts
 * It creates everything it needs. Runs are queued by the screens and carried out here by the
 * worker's runner, as tests/e2e/automations.spec.ts does (worker-process.spec.ts runs one in the
 * worker started as its own process). There is no AI key, so the manual path is used throughout.
 * Invitations are accepted from the email, read from Mailpit.
 */
import { test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import {
  builtInStepExecutors,
  createRunner,
  createStepServices,
  type AnyStepExecutor,
} from '@hub/automation';
import { findBannedTerms } from '@hub/contracts';
import { appDatabase, stopJobQueue } from '@hub/core';
import { actorOf, expect, run, signUpWithOrganisation, visit } from './history-fixtures.js';

const MAILPIT = 'http://localhost:8025';

/** A unique address: Mailpit is shared with other runs. */
function address(label: string): string {
  return `wp36-journey-${label}-${run}@example.test`;
}

const EXPERT_ORG = `Brackenford Consulting ${run}`;
const COMPANY_ORG = `Tolverne Joinery ${run}`;
const PLAYBOOK = `Debtor days playbook ${run}`;
const FORK = `Tolverne debtor days ${run}`;
const DATASET = `Tolverne sales ${run}`;
const AUTOMATION = 'Overdue invoice sign-off';

const TEXT = {
  principle: 'Cash before profit',
  statement: 'Fix the cash cycle before chasing margin.',
  rule: 'Chase overdue invoices',
  when: 'An invoice is 30 days overdue.',
  then: "Call the customer's finance team.",
  thenUpdated: "Call the customer's finance team every Monday until it is paid.",
  thenContributed:
    "Call the customer's finance team every Monday, and copy in the account manager.",
  requirement: 'Monthly sales by customer',
  requirementWhy: 'What each customer bought each month, to see who pays late.',
};

const runner = createRunner({
  executors: builtInStepExecutors() as AnyStepExecutor[],
  createServices: (db, actor, record) => createStepServices(db, actor, record),
});

// A step that cannot find what it is looking for fails after a minute, rather than waiting for
// the whole test's time.
test.use({ actionTimeout: 60_000, navigationTimeout: 90_000 });

test.afterAll(async () => {
  await stopJobQueue(appDatabase());
});

/** Takes a run as far as it goes, as the worker would. */
async function advance(page: Page, runId: string): Promise<string> {
  const actor = await actorOf(page.context());
  return (await runner.advance(appDatabase(), { orgId: actor.orgId, runId })).outcome;
}

function runIdOf(page: Page): string {
  const match = /\/runs\/([0-9a-f-]{36})/.exec(page.url());
  if (!match) throw new Error(`Not on a run screen: ${page.url()}`);
  return match[1]!;
}

/** No banned word in what the screen says (people's own content left out). */
async function noBannedTerms(page: Page) {
  await page.waitForLoadState('networkidle');
  const text = await page.evaluate(() => {
    const document = (
      globalThis as unknown as {
        document: {
          body: {
            cloneNode(deep: boolean): {
              querySelectorAll(s: string): Iterable<{ remove(): void }>;
              textContent: string | null;
            };
          };
        };
      }
    ).document;
    const clone = document.body.cloneNode(true);
    for (const n of clone.querySelectorAll('[data-user-content], script, style, template'))
      n.remove();
    return clone.textContent ?? '';
  });
  expect(findBannedTerms(text)).toEqual([]);
}

/** The path of the invitation link in the latest email to an address. */
async function invitationPath(request: APIRequestContext, to: string): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(
      async () => {
        const search = await request.get(
          `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}" subject:"invited you to join"`)}`,
        );
        const { messages } = (await search.json()) as { messages: { ID: string }[] };
        if (!messages[0]) return undefined;
        const message = await request.get(`${MAILPIT}/api/v1/message/${messages[0].ID}`);
        const { Text } = (await message.json()) as { Text: string };
        link = /https?:\/\/\S+\/invitations\/[0-9a-f-]{36}/.exec(Text)?.[0];
        return link;
      },
      { timeout: 60_000 },
    )
    .toBeTruthy();
  return new URL(link!).pathname;
}

/** A person with an organisation of their own, in their own browser. */
async function person(browser: Browser, name: string, label: string, organisation: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signUpWithOrganisation(page, name, address(label), organisation);
  return { context, page, email: address(label) };
}

/** Adds an entry of a kind in the open draft, filling the fields given by label. */
async function addEntry(
  page: Page,
  kind: string,
  heading: string,
  fields: Record<string, string>,
  choices: Record<string, string> = {},
  checks: string[] = [],
) {
  await page.getByLabel('Kind of entry').selectOption({ label: kind });
  await page.getByRole('button', { name: 'Add entry' }).click();
  await expect(page.getByRole('heading', { name: heading })).toBeVisible();
  await page.waitForLoadState('networkidle');
  const form = page.getByRole('main').locator('form').last();
  for (const [label, value] of Object.entries(fields))
    await form.getByRole('textbox', { name: label, exact: true }).fill(value);
  for (const [label, value] of Object.entries(choices))
    await form.getByRole('combobox', { name: label, exact: true }).selectOption({ label: value });
  // Yes-or-no fields are a group of two choices.
  for (const label of checks)
    await form.getByRole('group', { name: label }).getByRole('radio', { name: 'Yes' }).check();
  await page.getByRole('button', { name: 'Add to the draft' }).click();
  await expect(page.getByText('Entry added to your draft.')).toBeVisible();
}

/** Saves the open draft as a version and publishes it to the repository. */
async function saveAndPublish(page: Page, message: string, repositoryPath: string) {
  await page.getByLabel('What changed').fill(message);
  await page.getByRole('button', { name: 'Save version' }).click();
  await expect(page.getByText('Version saved in your draft.')).toBeVisible();
  await page.getByRole('button', { name: 'Publish draft' }).click();
  await expect(page).toHaveURL(new RegExp(`${repositoryPath}\\?published=1$`));
  await expect(page.getByText('Your draft is now part of the repository.')).toBeVisible();
}

/** Changes one entry's text field in a new draft, saves and publishes it. */
async function editEntry(
  page: Page,
  repositoryPath: string,
  title: string,
  field: string,
  value: string,
  message: string,
) {
  await visit(page, repositoryPath);
  await page.getByRole('link', { name: title, exact: true }).click();
  await expect(page.getByRole('heading', { name: title })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByRole('button', { name: 'Edit in a new draft' }).click();
  await expect(page).toHaveURL(/\/drafts\/[0-9a-f-]{36}/);
  await page.waitForLoadState('networkidle');
  const form = page.getByRole('main').locator('form').last();
  await form.getByRole('textbox', { name: field, exact: true }).fill(value);
  await page.getByRole('button', { name: 'Save changes to the draft' }).click();
  await expect(page.getByText('Entry changed in your draft.')).toBeVisible();
  await saveAndPublish(page, message, repositoryPath);
}

/** Publishes the next release from the repository screen. */
async function publishRelease(page: Page, repositoryPath: string, version: string, notes: string) {
  await visit(page, repositoryPath);
  await page.getByRole('link', { name: 'Publish a release' }).click();
  await expect(page.getByRole('heading', { name: 'Publish a release' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await expect(page.getByLabel('Release number')).toHaveValue(version);
  await page.getByLabel('Release notes').fill(notes);
  await page.getByRole('button', { name: 'Publish release' }).click();
  await expect(page).toHaveURL(
    new RegExp(`${repositoryPath}\\?released=${version.replace('.', '\\.')}$`),
  );
  await expect(page.getByText(`Release ${version} is published.`)).toBeVisible();
}

test('criterion 9: the full journey, from an empty database, through the screens', async ({
  browser,
  request,
}) => {
  test.setTimeout(1_800_000);

  // ---------------------------------------------------------------- the expert writes and releases
  const expert = await person(browser, 'Bea Brackenford', 'expert', EXPERT_ORG);
  const epage = expert.page;
  await visit(epage, '/repositories/new');
  await expect(epage.getByRole('heading', { level: 1, name: 'New repository' })).toBeVisible();
  await epage.waitForLoadState('networkidle');
  await epage.getByRole('textbox', { name: 'Name', exact: true }).fill(PLAYBOOK);
  await epage.getByRole('textbox', { name: 'Summary' }).fill('Get paid sooner by joiners.');
  await epage.getByRole('button', { name: 'Create repository' }).click();
  await expect(epage).toHaveURL(/\/repositories\/[0-9a-f-]{36}$/);
  const playbookPath = new URL(epage.url()).pathname;

  await epage.getByRole('button', { name: 'Start a draft' }).first().click();
  await expect(epage).toHaveURL(/\/drafts\/[0-9a-f-]{36}$/);
  await addEntry(epage, 'Principle', 'New principle', {
    Name: TEXT.principle,
    Principle: TEXT.statement,
  });
  await addEntry(epage, 'Decision rule', 'New decision rule', {
    Name: TEXT.rule,
    When: TEXT.when,
    Then: TEXT.then,
  });
  await addEntry(
    epage,
    'Data requirement',
    'New data requirement',
    { Name: TEXT.requirement, 'What it is and why it is needed': TEXT.requirementWhy },
    { 'Kind of data': 'A table of records' },
    ['Essential'],
  );
  await saveAndPublish(epage, 'The first version of the playbook', playbookPath);
  for (const title of [TEXT.principle, TEXT.rule, TEXT.requirement])
    await expect(epage.getByRole('link', { name: title, exact: true })).toBeVisible();

  // Public, open to contributions, then released.
  await visit(epage, `${playbookPath}/settings`);
  await epage.waitForLoadState('networkidle');
  await epage.getByLabel(/may offer improvements back/).check();
  await epage.getByRole('button', { name: 'Save settings' }).click();
  await expect(epage.getByText('Settings saved.')).toBeVisible();
  await epage.getByRole('radio', { name: 'Public' }).check();
  await epage.getByRole('button', { name: 'Change visibility' }).click();
  await expect(epage.getByText('Visibility changed.')).toBeVisible();
  await publishRelease(epage, playbookPath, '1.0', 'The first release.');
  await noBannedTerms(epage);

  // ---------------------------------------------------------------- the company forks
  const company = await person(browser, 'Tom Tolverne', 'owner', COMPANY_ORG);
  const cpage = company.page;
  await visit(cpage, '/library');
  await cpage.waitForLoadState('networkidle');
  await cpage.getByRole('searchbox', { name: 'Search' }).fill(`Debtor days ${run}`);
  await cpage
    .getByRole('search', { name: 'Search the library' })
    .getByRole('button', { name: 'Search' })
    .click();
  await expect(cpage).toHaveURL(/\/library\?/);
  await cpage.getByRole('link', { name: PLAYBOOK }).first().click();
  await expect(cpage).toHaveURL(new RegExp(`${playbookPath}$`));
  await cpage.getByRole('link', { name: 'Fork', exact: true }).click();
  await expect(cpage.getByRole('heading', { level: 2, name: /^Fork into/ })).toBeVisible();
  await cpage.waitForLoadState('networkidle');
  await cpage.getByLabel('Name of your fork').fill(FORK);
  await cpage.getByLabel(/^I accept the Hub standard licence on behalf of/).check();
  await cpage.getByRole('button', { name: 'Fork this release' }).click();
  await expect(cpage).toHaveURL(/\/repositories\/[0-9a-f-]{36}$/);
  const forkPath = new URL(cpage.url()).pathname;
  const notice = cpage.getByRole('note', { name: 'Where this fork came from' });
  await expect(notice).toContainText(`Fork of ${PLAYBOOK}, taken from release 1.0.`);

  // ---------------------------------------------------------------- uploads its data
  await visit(cpage, '/data');
  await expect(cpage.getByRole('heading', { level: 1, name: 'Data' })).toBeVisible();
  await cpage.waitForLoadState('networkidle');
  await cpage.getByLabel('Spreadsheet').setInputFiles({
    name: 'sales.csv',
    mimeType: 'text/csv',
    buffer: Buffer.from(
      'Customer,Month,Amount\nOakwright,2026-09-30,1200\nPenhallow,2026-09-30,800\nOakwright,2026-10-31,1350\n',
    ),
  });
  await cpage.getByRole('textbox', { name: 'Name', exact: true }).fill(DATASET);
  await cpage.getByRole('button', { name: 'Check the file' }).click();
  await expect(cpage.getByRole('heading', { name: 'Check the columns' })).toBeVisible();
  await cpage.getByLabel('What Amount holds').selectOption('number');
  await cpage.getByRole('button', { name: 'Upload the dataset' }).click();
  await expect(cpage).toHaveURL(/\/data\/[0-9a-f-]{36}\?version=1&uploaded=1$/);
  await expect(cpage.getByRole('heading', { level: 1, name: DATASET })).toBeVisible();

  // ---------------------------------------------------------------- adapts the fork to it
  await visit(cpage, forkPath);
  await cpage.getByRole('link', { name: 'Adapt to your company' }).click();
  await expect(cpage).toHaveURL(new RegExp(`${forkPath}/adapt$`));
  await expect(
    cpage
      .getByRole('note')
      .filter({ hasText: 'AI is not connected yet. You can continue without it.' }),
  ).toBeVisible();
  const requirement = cpage
    .getByRole('list', { name: 'Data requirements', exact: true })
    .getByRole('article', { name: TEXT.requirement });
  await expect(requirement.getByText('Not linked')).toBeVisible();
  await requirement
    .getByLabel(`Company data for ${TEXT.requirement}`)
    .selectOption({ label: `${DATASET}, version 1: Amount` });
  await requirement.getByRole('button', { name: /^(Link|Change the link)$/ }).click();
  await expect(requirement.getByText('Linked to your data.')).toBeVisible();
  await expect(cpage.getByText('Complete', { exact: true })).toBeVisible();
  await expect(
    cpage.getByText('Nothing is missing: every requirement is linked to your data.'),
  ).toBeVisible();
  await noBannedTerms(cpage);

  // ---------------------------------------------------------------- a colleague joins to approve
  await visit(cpage, '/settings/members');
  await cpage.waitForLoadState('networkidle');
  const approverEmail = address('approver');
  await cpage.getByLabel('Email address').fill(approverEmail);
  await cpage.getByRole('combobox', { name: 'Role', exact: true }).selectOption('approver');
  await cpage.getByRole('button', { name: 'Send invitation' }).click();
  await expect(cpage.getByText(`Invitation sent to ${approverEmail}.`)).toBeVisible();
  const approver = await person(browser, 'Ada Approver', 'approver', `Ada's own ${run}`);
  const apage = approver.page;
  await visit(apage, await invitationPath(request, approverEmail));
  await expect(apage.getByRole('heading', { level: 1, name: `Join ${COMPANY_ORG}` })).toBeVisible();
  await apage.getByRole('button', { name: 'Accept and join' }).click();
  await expect(apage).toHaveURL(/\/$/);
  await expect(apage.getByRole('button', { name: /Switch organisation/ })).toContainText(
    COMPANY_ORG,
  );

  // ---------------------------------------------------------------- builds an automation in the fork
  await visit(cpage, '/automations');
  await expect(cpage.getByRole('heading', { level: 1, name: 'Automations' })).toBeVisible();
  await cpage.getByRole('link', { name: 'New automation' }).click();
  await expect(cpage.getByRole('heading', { level: 1, name: 'New automation' })).toBeVisible();
  await cpage.waitForLoadState('networkidle');
  await cpage.getByLabel('Automation name').fill(AUTOMATION);
  await cpage.getByLabel('Keep it in').selectOption({ label: FORK });
  await cpage
    .getByLabel('What it is for')
    .fill('Decides who chases an overdue invoice, as the playbook says.');
  await cpage.getByRole('button', { name: 'Add an input' }).click();
  const input = cpage.getByRole('group', { name: /^Input 1/ });
  await input.getByRole('textbox', { name: 'Name', exact: true }).fill('Invoice total');
  await cpage.getByLabel('Kind of step', { exact: true }).selectOption({ label: 'Apply rules' });
  await cpage.getByRole('button', { name: 'Add the step' }).click();
  const decide = cpage.getByRole('group', { name: 'Step 1: Apply rules', exact: true });
  await decide.getByRole('textbox', { name: 'Name', exact: true }).fill('Decide who chases it');
  await decide.getByRole('textbox', { name: 'Name in formulas', exact: true }).fill('chaser');
  await decide.getByLabel('Rule 1: name').fill('Large invoice');
  await decide.getByLabel('Rule 1: condition').fill('inputs.invoiceTotal > 1000');
  await decide
    .getByRole('textbox', { name: 'Rule 1: result', exact: true })
    .fill('Finance director');
  await decide.getByLabel('Give a result when no rule holds').check();
  await decide
    .getByRole('textbox', { name: 'Result when no rule holds', exact: true })
    .fill('Account manager');
  await cpage.getByLabel('Kind of step', { exact: true }).selectOption({ label: 'Notify' });
  await cpage.getByRole('button', { name: 'Add the step' }).click();
  const tell = cpage.getByRole('group', { name: 'Step 2: Notify', exact: true });
  await tell.getByRole('textbox', { name: 'Name', exact: true }).fill('Tell the owners');
  await tell.getByLabel('Message is').selectOption({ label: 'Worked out with a formula' });
  await tell
    .getByRole('textbox', { name: 'Message', exact: true })
    .fill('"Chase it: " & steps.chaser.output');
  await cpage.getByRole('button', { name: 'Save the automation' }).click();
  await expect(cpage).toHaveURL(/\/automations\/[0-9a-f-]{36}\?created=1$/);
  const automationPath = new URL(cpage.url()).pathname;
  await expect(cpage.getByText('Draft', { exact: true }).first()).toBeVisible();
  await expect(cpage.getByRole('button', { name: 'Run now' })).toHaveCount(0);

  // ---------------------------------------------------------------- tests it
  await cpage.getByLabel('Invoice total').fill('1500');
  await cpage.getByRole('button', { name: 'Run a test' }).click();
  await expect(cpage).toHaveURL(/\/runs\/[0-9a-f-]{36}\?started=1$/);
  expect(await advance(cpage, runIdOf(cpage))).toBe('succeeded');
  await cpage.reload();
  await expect(cpage.getByText('Completed', { exact: true }).first()).toBeVisible();
  const tested = cpage.getByRole('list', { name: 'Steps as they ran' });
  await expect(tested.getByRole('listitem').nth(0)).toContainText('Finance director');
  await expect(tested.getByRole('listitem').nth(1)).toContainText('Test run: would');

  // ---------------------------------------------------------------- the colleague approves and switches it on
  await visit(apage, automationPath);
  await expect(apage.getByText('Ready for approval', { exact: true }).first()).toBeVisible();
  await apage.waitForLoadState('networkidle');
  await apage.getByRole('button', { name: 'Approve', exact: true }).click();
  await expect(apage.getByText('Approved. It can be switched on now.')).toBeVisible();
  await apage.getByRole('button', { name: 'Switch on' }).click();
  await expect(apage.getByText('Switched on. It now runs as approved.')).toBeVisible();

  // ---------------------------------------------------------------- runs it and reads the run record
  await visit(cpage, automationPath);
  await cpage.waitForLoadState('networkidle');
  const runForm = cpage
    .locator('form')
    .filter({ has: cpage.getByRole('button', { name: 'Run now' }) });
  await runForm.getByLabel('Invoice total').fill('600');
  await runForm.getByRole('button', { name: 'Run now' }).click();
  await expect(cpage).toHaveURL(/\/runs\/[0-9a-f-]{36}\?started=1$/);
  expect(await advance(cpage, runIdOf(cpage))).toBe('succeeded');
  await cpage.reload();
  await expect(
    cpage.getByRole('heading', { level: 1, name: `Live run of ${AUTOMATION}` }),
  ).toBeVisible();
  await expect(cpage.getByText('Completed', { exact: true }).first()).toBeVisible();
  const record = cpage.getByRole('complementary', { name: 'About this run' });
  await expect(record).toContainText('Started by hand');
  await expect(record).toContainText('Tom Tolverne');
  await expect(record).toContainText(/Workflow approved by\s*Ada Approver/);
  await expect(record.getByRole('link', { name: /^Version [0-9a-f]{8}$/ }).first()).toBeVisible();
  const ran = cpage.getByRole('list', { name: 'Steps as they ran' });
  await expect(ran.getByRole('listitem').nth(0)).toContainText('invoiceTotal: 600');
  await expect(ran.getByRole('listitem').nth(0)).toContainText('Account manager');
  await expect(ran.getByRole('listitem').nth(1)).toContainText('Completed');
  await noBannedTerms(cpage);

  // ---------------------------------------------------------------- the expert releases an update
  await editEntry(epage, playbookPath, TEXT.rule, 'Then', TEXT.thenUpdated, 'Chase every Monday');
  await publishRelease(epage, playbookPath, '1.1', 'Chase every Monday until paid.');

  // ---------------------------------------------------------------- the company pulls it
  await visit(cpage, `${forkPath}/updates`);
  await expect(cpage.getByText('Release 1.1 of the source is available.')).toBeVisible();
  const incoming = cpage
    .getByRole('list', { name: 'Incoming changes', exact: true })
    .locator(':scope > li');
  await expect(incoming).toHaveCount(1);
  const change = incoming.filter({
    has: cpage.getByRole('heading', { level: 3, name: TEXT.rule, exact: true }),
  });
  await expect(change).toContainText(TEXT.thenUpdated);
  await change.getByRole('radio', { name: 'Take this change' }).check();
  await expect(cpage.getByText(/1 of 1 change(s)? decided\./)).toBeVisible();
  await cpage.getByRole('button', { name: 'Apply the update' }).click();
  await expect(cpage).toHaveURL(/\/updates\?applied=1\.1/);
  await expect(cpage.getByText('Your fork is up to date')).toBeVisible();
  await expect(notice).toContainText('now on release 1.1');

  // ---------------------------------------------------------------- and contributes back
  await editEntry(
    cpage,
    forkPath,
    TEXT.rule,
    'Then',
    TEXT.thenContributed,
    'Copy in the account manager',
  );
  await visit(cpage, `${forkPath}/contribute`);
  await expect(cpage.getByRole('heading', { level: 2, name: /^Contribute to/ })).toBeVisible();
  await cpage.waitForLoadState('networkidle');
  await cpage.getByRole('checkbox', { name: new RegExp(TEXT.rule) }).check();
  await cpage.getByRole('button', { name: 'Preview what will be sent' }).click();
  const preview = cpage.getByRole('region', { name: 'What will be sent' });
  const sent = preview
    .getByRole('list', { name: 'Entries that will be sent' })
    .locator(':scope > li');
  await expect(sent).toHaveCount(1);
  await expect(sent).toContainText(TEXT.thenContributed);
  // Knowledge only: the company's data link and dataset stay behind.
  await expect(preview).not.toContainText(DATASET);
  await expect(preview).not.toContainText('Data link');
  await cpage.getByRole('button', { name: 'Send contribution' }).click();
  await expect(cpage).toHaveURL(/\/contribute\?sent=\d+$/);
  const number = new URL(cpage.url()).searchParams.get('sent');

  // The expert reviews and accepts it.
  await visit(epage, `${playbookPath}/changes/${number}`);
  await expect(epage.getByRole('list', { name: 'Changes, entry by entry' })).toContainText(
    TEXT.thenContributed,
  );
  await expect(epage.getByRole('main')).not.toContainText(DATASET);
  await epage.waitForLoadState('networkidle');
  await epage.getByRole('radio', { name: 'Approve these changes' }).check();
  await epage.getByRole('button', { name: 'Send review' }).click();
  await expect(epage.getByText('You approved these changes.')).toBeVisible();
  await epage.getByRole('button', { name: 'Accept changes' }).click();
  await expect(epage).toHaveURL(/\?accepted=1$/);
  await expect(epage.getByText('These changes are now part of the repository.')).toBeVisible();
  await visit(epage, playbookPath);
  await epage.getByRole('link', { name: TEXT.rule, exact: true }).click();
  await expect(epage.getByRole('main')).toContainText(TEXT.thenContributed);
  await noBannedTerms(epage);

  await approver.context.close();
  await company.context.close();
  await expert.context.close();
});
