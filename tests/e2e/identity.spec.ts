import { randomBytes } from 'node:crypto';
import { expect as baseExpect, test, type APIRequestContext, type Page } from '@playwright/test';
import { confirmSignUp, confirmationPath } from './email-confirmation.js';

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

/**
 * Opens a screen. The development server compiles screens on first visit and can reload the page
 * while it does (other browser tests run alongside), which aborts a navigation; try again then.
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

async function signUp(page: Page, name: string, email: string, path = '/sign-up', confirm = true) {
  await visit(page, path);
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Work email address').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  if (confirm) await confirmSignUp(page, email, PASSWORD);
}

async function createOrganisation(page: Page, name: string) {
  await expect(page).toHaveURL(/\/organisations\/new$/);
  // Sign-up goes on through /settings, so wait until the screen has settled before typing.
  await expect(page.getByRole('heading', { level: 1, name: 'New organisation' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Organisation name').fill(name);
  await expect(page.getByLabel('Organisation name')).toHaveValue(name);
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
  await visit(page, '/settings');
  await expect(page).toHaveURL(/\/sign-in\?next=%2Fsettings$/);
  await expect(page.getByRole('heading', { level: 1, name: 'Sign in to Playbook' })).toBeVisible();

  // Sign up, then create an organisation.
  await page.getByRole('link', { name: 'Create an account' }).click();
  await expect(page).toHaveURL(/\/sign-up/);
  await signUp(page, 'Olivia Owner', address('owner'), page.url());
  // With no organisation yet, /settings sends them on to create one.
  await createOrganisation(page, ownerOrg);

  // Invite someone as an editor.
  await page
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('link', { name: 'People' })
    .click();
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
  await visit(inviteePage, path);
  await expect(
    inviteePage.getByRole('heading', { level: 1, name: `Join ${ownerOrg}` }),
  ).toBeVisible();
  await expect(inviteePage.getByText('Olivia Owner invited you to join')).toBeVisible();
  await inviteePage.getByRole('button', { name: 'Accept and join' }).click();
  await expect(inviteePage).toHaveURL(/\/$/);
  const switcher = inviteePage.getByRole('button', { name: /Switch organisation/ });
  await expect(switcher).toContainText(ownerOrg);

  // They joined with the invited role.
  await visit(inviteePage, '/settings/members');
  const own = inviteePage.getByRole('row', { name: /Ivan Invitee/ });
  await expect(own).toContainText('Editor');
  await expect(own).toContainText('(you)');

  // Switch organisation.
  await switcher.click();
  await inviteePage.getByRole('menuitem', { name: inviteeOrg }).click();
  await expect(switcher).toContainText(inviteeOrg);
  await expect(inviteePage.getByRole('row', { name: /Ivan Invitee/ })).toContainText('Owner');
  await visit(inviteePage, '/settings');
  await expect(inviteePage.getByLabel('Organisation name')).toHaveValue(inviteeOrg);

  // The owner sees the new member; the invitation is no longer waiting.
  await page.reload();
  await expect(page.getByRole('row', { name: /Ivan Invitee/ })).toBeVisible();
  await expect(page.getByText('No invitations waiting')).toBeVisible();

  // Signing out ends access to /settings.
  await inviteePage.getByRole('button', { name: 'Sign out' }).click();
  await expect(inviteePage).toHaveURL(/\/sign-in$/);
  await visit(inviteePage, '/settings');
  await expect(inviteePage).toHaveURL(/\/sign-in\?next=%2Fsettings$/);
  await invitee.close();
});

test('browser test: sign-in limits, safe redirects, security headers and sign-up on the running app', async ({
  browser,
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(180_000);

  // Every page says it must not be framed, nor its type guessed, and does not name Next.js.
  const headers = (await request.get('/sign-in')).headers();
  expect(headers['x-frame-options']).toBe('DENY');
  expect(headers['content-security-policy']).toContain("frame-ancestors 'none'");
  expect(headers['x-content-type-options']).toBe('nosniff');
  expect(headers['referrer-policy']).toBe('strict-origin-when-cross-origin');
  expect(headers['x-powered-by']).toBeUndefined();

  // The content security policy: each screen has a policy whose nonce is new every time; Next.js's
  // own scripts carry it and the page works, nothing is refused, and an injected script (here an
  // inline event handler, as a cross-site scripting attack would add) does not run.
  const policy = headers['content-security-policy']!;
  expect(policy).toMatch(/script-src 'self' 'nonce-[A-Za-z0-9+/=]+' 'strict-dynamic'/);
  expect(policy).toContain("object-src 'none'");
  expect(policy).not.toContain('unsafe-eval');
  const again = (await request.get('/sign-in')).headers()['content-security-policy'];
  expect(again).not.toBe(policy);
  const refused: string[] = [];
  page.on('console', (message) => {
    if (/Content Security Policy/i.test(message.text())) refused.push(message.text());
  });
  await page.goto('/sign-in');
  await page.waitForLoadState('networkidle');
  const nonce = await page.evaluate(() => {
    const { document } = globalThis as unknown as {
      document: { querySelectorAll(selector: string): Iterable<{ nonce: string }> };
    };
    const scripts = [...document.querySelectorAll('script')];
    return { count: scripts.length, withNonce: scripts.filter((s) => s.nonce).length };
  });
  expect(nonce.count).toBeGreaterThan(0);
  expect(nonce.withNonce).toBe(nonce.count);
  expect(refused).toEqual([]);
  const injected = await page.evaluate(async () => {
    type Element = { innerHTML: string; remove(): void };
    const holder = globalThis as unknown as {
      injected?: boolean;
      document: { createElement(tag: string): Element; body: { append(e: Element): void } };
    };
    const { document } = holder;
    const div = document.createElement('div');
    div.innerHTML = '<img src="/missing.png" onerror="globalThis.injected = true">';
    document.body.append(div);
    await new Promise((done) => setTimeout(done, 500));
    div.remove();
    return holder.injected ?? false;
  });
  expect(injected).toBe(false);
  expect(refused.length).toBeGreaterThan(0);

  // The sign-in library's own sign-up, sign-in and password endpoints are switched off.
  const email = address('guarded');
  for (const [path, data] of [
    ['/api/auth/sign-up/email', { name: 'Direct', email, password: PASSWORD }],
    ['/api/auth/sign-in/email', { email, password: PASSWORD }],
    ['/api/auth/request-password-reset', { email, redirectTo: '/reset-password' }],
    ['/api/auth/change-password', { currentPassword: PASSWORD, newPassword: `${PASSWORD} 2` }],
  ] as const) {
    const response = await request.post(path, { data, headers: { origin: baseURL! } });
    expect(response.status(), path).toBe(404);
  }
  expect((await request.get('/api/auth/get-session')).status()).toBe(200);

  // The screens still sign up and in, through core.
  await signUp(page, 'Grace Guarded', email);
  await createOrganisation(page, `Guarded ${run}`);

  // A crafted "next" address keeps a signed-in person on Playbook.
  for (const crafted of ['/.//evil.example', '/%2e//evil.example/x']) {
    await visit(page, `/sign-in?next=${encodeURIComponent(crafted)}`);
    await expect(page).toHaveURL(`${baseURL}/`);
  }

  // Signing up again with the address does not say outright that it has an account.
  const stranger = await browser.newContext();
  const strangerPage = await stranger.newPage();
  await signUp(strangerPage, 'Someone Else', email, '/sign-up', false);
  // The same answer as for a new address (email verification): check your email.
  await expect(
    strangerPage.getByRole('heading', { level: 1, name: 'Check your email' }),
  ).toBeVisible();
  await expect(strangerPage.getByText(/already exists|could not create/)).toHaveCount(0);
  await expect(strangerPage).toHaveURL(/\/sign-up/);
  // The owner hears about it; nobody is signed in.
  await expect
    .poll(async () => {
      const search = await request.get(
        `${MAILPIT}/api/v1/search?query=${encodeURIComponent(`to:"${email}" subject:"You already have an account"`)}`,
      );
      return ((await search.json()) as { messages: unknown[] }).messages.length;
    })
    .toBeGreaterThan(0);
  await visit(strangerPage, '/settings');
  await expect(strangerPage).toHaveURL(/\/sign-in/);
  await stranger.close();

  // A new account cannot sign in before it is confirmed: signing in says so and sends a new
  // link, which with the account's password confirms it and signs the person in.
  const unconfirmed = address('unconfirmed');
  const later = await browser.newContext();
  const laterPage = await later.newPage();
  await signUp(laterPage, 'Ula Unconfirmed', unconfirmed, '/sign-up', false);
  await expect(
    laterPage.getByRole('heading', { level: 1, name: 'Check your email' }),
  ).toBeVisible();
  await visit(laterPage, '/sign-in');
  await laterPage.getByLabel('Email address').fill(unconfirmed);
  await laterPage.getByLabel('Password').fill(PASSWORD);
  await laterPage.getByRole('button', { name: 'Sign in' }).click();
  await expect(
    laterPage.getByText('Confirm your email address first', { exact: false }),
  ).toBeVisible();
  await visit(laterPage, '/verify-email');
  await expect(
    laterPage.getByRole('heading', { level: 1, name: 'This link is not complete' }),
  ).toBeVisible();
  // The link alone confirms nothing: it needs the password the account was created with.
  await visit(laterPage, await confirmationPath(laterPage, unconfirmed));
  await laterPage.getByLabel('Password').fill('not the password at all');
  await laterPage.getByRole('button', { name: 'Confirm my email address' }).click();
  await expect(
    laterPage.getByText('That is not the password this account was created with.', {
      exact: false,
    }),
  ).toBeVisible();
  await expect(laterPage).toHaveURL(/\/verify-email/);
  await laterPage.getByLabel('Password').fill(PASSWORD);
  await laterPage.getByRole('button', { name: 'Confirm my email address' }).click();
  await expect(laterPage).toHaveURL(/\/organisations\/new$/);
  // The same link again signs nobody in: it says the address is confirmed.
  await laterPage.context().clearCookies();
  await visit(laterPage, await confirmationPath(laterPage, unconfirmed));
  await laterPage.getByRole('button', { name: 'Confirm my email address' }).click();
  await expect(laterPage).toHaveURL(/\/sign-in\?confirmed=1$/);
  await expect(
    laterPage.getByText('Your email address is confirmed.', { exact: false }),
  ).toBeVisible();
  await later.close();
});
