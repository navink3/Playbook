/**
 * Test report defect D-01, fixed: an organisation's owners and admins read its audit log under
 * Settings; other roles see no link and the page is not found for them.
 */
import { randomBytes } from 'node:crypto';
import { expect as baseExpect, test, type APIRequestContext, type Page } from '@playwright/test';
import { confirmSignUp } from './email-confirmation.js';

/** The development server compiles each screen on first visit, which can take a while. */
const expect = baseExpect.configure({ timeout: 60_000 });

/** Mailpit is shared with other runs, so every address is unique and mail is found by recipient. */
const MAILPIT = 'http://localhost:8025';
const run = randomBytes(4).toString('hex');
const PASSWORD = 'a long browser test password';

function address(label: string): string {
  return `d01-e2e-${label}-${run}@example.test`;
}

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
      { timeout: 30_000 },
    )
    .toBeTruthy();
  return new URL(link!).pathname;
}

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

test('browser test: D-01 owners read the audit log under Settings; an editor cannot', async ({
  browser,
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const orgName = `Audited ${run}`;
  const editorEmail = address('editor');
  await signUpWithOrganisation(page, 'Alma Auditor', address('owner'), orgName);

  // The owner finds the audit log in the navigation and in the Settings tabs.
  const main = page.getByRole('navigation', { name: 'Main' });
  await expect(main.getByRole('link', { name: 'Audit log' })).toBeVisible();
  await page
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('link', { name: 'Audit log' })
    .click();
  await expect(page).toHaveURL(/\/settings\/audit$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Audit log' })).toBeVisible();
  // Creating the organisation, and opening its settings, are already recorded.
  await expect(page.getByRole('row', { name: /Created the organisation/ })).toContainText(
    'Alma Auditor',
  );
  await expect(page.getByRole('row', { name: /Viewed the organisation/ }).first()).toBeVisible();

  // Invite an editor, then find that in the log by choosing what happened.
  await page
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('link', { name: 'People' })
    .click();
  await page.getByLabel('Email address').fill(editorEmail);
  await page.getByRole('combobox', { name: 'Role', exact: true }).selectOption('editor');
  await page.getByRole('button', { name: 'Send invitation' }).click();
  await expect(page.getByText(`Invitation sent to ${editorEmail}.`)).toBeVisible();
  await visit(page, '/settings/audit');
  await page.getByLabel('What happened').selectOption({ label: 'Invited someone' });
  await page.getByRole('button', { name: 'Show' }).click();
  await expect(page).toHaveURL(/action=member\.invite/);
  const invited = page.getByRole('row', { name: /Alma Auditor/ });
  await expect(invited).toHaveCount(1);
  await expect(invited).toContainText('Invited someone');
  await expect(invited).toContainText('Done');
  // Nothing in the table uses internal names.
  await expect(page.getByRole('table')).not.toContainText('member.invite');

  // The editor joins: no audit log link for them, and the page is not found.
  const editor = await browser.newContext();
  const editorPage = await editor.newPage();
  await signUpWithOrganisation(editorPage, 'Eli Editor', editorEmail, `Own ${run}`);
  await visit(editorPage, await invitationPath(request, editorEmail));
  await editorPage.getByRole('button', { name: 'Accept and join' }).click();
  await expect(editorPage).toHaveURL(/\/$/);
  await expect(editorPage.getByRole('button', { name: /Switch organisation/ })).toContainText(
    orgName,
  );
  await visit(editorPage, '/settings/members');
  await expect(editorPage.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
  await expect(
    editorPage.getByRole('navigation', { name: 'Main' }).getByRole('link', { name: 'Audit log' }),
  ).toHaveCount(0);
  await expect(
    editorPage
      .getByRole('navigation', { name: 'Settings' })
      .getByRole('link', { name: 'Audit log' }),
  ).toHaveCount(0);
  await visit(editorPage, '/settings/audit');
  // "Not found", in the Hub's own words (review after Wave 9, finding 8), and no audit rows.
  await expect(editorPage.getByRole('main').getByText('We could not find that.')).toBeVisible();
  await expect(editorPage.getByRole('table')).toHaveCount(0);
  await editor.close();
});
