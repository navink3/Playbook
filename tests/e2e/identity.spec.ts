import { randomBytes } from 'node:crypto';
import { expect as baseExpect, test, type APIRequestContext, type Page } from '@playwright/test';

/** The development server compiles each screen on first visit, which can take a while. */
const expect = baseExpect.configure({ timeout: 60_000 });

/** Mailpit is shared with other runs, so every address is unique and mail is found by recipient. */
const MAILPIT = 'http://localhost:8025';
const run = randomBytes(4).toString('hex');
const PASSWORD = 'a long browser test password';

function address(label: string): string {
  return `wp07-e2e-${label}-${run}@example.test`;
}

async function invitationPath(request: APIRequestContext, to: string): Promise<string> {
  let link: string | undefined;
  await expect
    .poll(
      async () => {
        const search = await request.get(
          `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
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

async function signUp(page: Page, name: string, email: string, path = '/sign-up') {
  await page.goto(path);
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Work email address').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
}

async function createOrganisation(page: Page, name: string) {
  await expect(page).toHaveURL(/\/organisations\/new$/);
  await page.getByLabel('Organisation name').fill(name);
  await page.getByRole('button', { name: 'Create organisation' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByLabel('Organisation name')).toHaveValue(name);
}

test('browser test: sign up, create organisation, invite, accept from the email, switch organisation; a signed-out visit to /settings goes to /sign-in', async ({
  browser,
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const ownerOrg = `Northwind ${run}`;
  const inviteeOrg = `Harbour ${run}`;
  const inviteeEmail = address('invitee');

  // A signed-out visit to /settings goes to /sign-in, and comes back after signing in.
  await page.goto('/settings');
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fsettings$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to The Hub' })).toBeVisible();

  // Sign up, then create an organisation.
  await page.getByRole('link', { name: 'Create an account' }).click();
  await expect(page).toHaveURL(/\/sign-up/);
  await signUp(page, 'Olivia Owner', address('owner'), page.url());
  // With no organisation yet, /settings sends them on to create one.
  await createOrganisation(page, ownerOrg);

  // Invite someone as an editor.
  await page.getByRole('link', { name: 'People' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'People' })).toBeVisible();
  await page.getByLabel('Email address').fill(inviteeEmail);
  await page.getByRole('combobox', { name: 'Role', exact: true }).selectOption('editor');
  await page.getByRole('button', { name: 'Send invitation' }).click();
  await expect(page.getByText(`Invitation sent to ${inviteeEmail}.`)).toBeVisible();
  await expect(page.getByRole('cell', { name: inviteeEmail })).toBeVisible();

  // The invitee, in their own browser, has an account and an organisation of their own.
  const invitee = await browser.newContext();
  const inviteePage = await invitee.newPage();
  await signUp(inviteePage, 'Ivan Invitee', inviteeEmail);
  await createOrganisation(inviteePage, inviteeOrg);

  // They accept from the link in the email.
  const path = await invitationPath(request, inviteeEmail);
  await inviteePage.goto(path);
  await expect(
    inviteePage.getByRole('heading', { level: 1, name: `Join ${ownerOrg}` }),
  ).toBeVisible();
  await expect(inviteePage.getByText('Olivia Owner invited you to join')).toBeVisible();
  await inviteePage.getByRole('button', { name: 'Accept and join' }).click();
  await expect(inviteePage).toHaveURL(/\/$/);
  const switcher = inviteePage.getByRole('button', { name: /Switch organisation/ });
  await expect(switcher).toContainText(ownerOrg);

  // They joined with the invited role.
  await inviteePage.goto('/settings/members');
  const own = inviteePage.getByRole('row', { name: /Ivan Invitee/ });
  await expect(own).toContainText('Editor');
  await expect(own).toContainText('(you)');

  // Switch organisation.
  await switcher.click();
  await inviteePage.getByRole('menuitem', { name: inviteeOrg }).click();
  await expect(switcher).toContainText(inviteeOrg);
  await expect(inviteePage.getByRole('row', { name: /Ivan Invitee/ })).toContainText('Owner');
  await inviteePage.goto('/settings');
  await expect(inviteePage.getByLabel('Organisation name')).toHaveValue(inviteeOrg);

  // The owner sees the new member; the invitation is no longer waiting.
  await page.reload();
  await expect(page.getByRole('row', { name: /Ivan Invitee/ })).toBeVisible();
  await expect(page.getByText('No invitations waiting')).toBeVisible();

  // Signing out ends access to /settings.
  await inviteePage.getByRole('button', { name: 'Sign out' }).click();
  await expect(inviteePage).toHaveURL(/\/sign-in$/);
  await inviteePage.goto('/settings');
  await expect(inviteePage).toHaveURL(/\/sign-in\?next=%2Fsettings$/);
  await invitee.close();
});
