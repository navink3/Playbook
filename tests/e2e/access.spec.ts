import { randomBytes } from 'node:crypto';
import { createRequire } from 'node:module';
import { expect as baseExpect, test, type APIRequestContext, type Page } from '@playwright/test';
import { confirmSignUp } from './email-confirmation.js';

/** The development server compiles each screen on first visit, which can take a while. */
const expect = baseExpect.configure({ timeout: 60_000 });

const run = randomBytes(4).toString('hex');
const PASSWORD = 'a long browser test password';

/** Accessibility problems axe finds on the page, as in the other browser tests. */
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

/** Opens a screen, trying again when the development server reloads the page meanwhile. */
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

async function signUpWithOrganisation(page: Page, organisation: string) {
  await visit(page, '/sign-up');
  await page.getByLabel('Your name').fill('Olivia Owner');
  await page.getByLabel('Work email address').fill(`wp21-e2e-owner-${run}@example.test`);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await confirmSignUp(page, `wp21-e2e-owner-${run}@example.test`, PASSWORD);
  await expect(page).toHaveURL(/\/organisations\/new$/);
  await expect(page.getByRole('heading', { level: 1, name: 'New organisation' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Organisation name').fill(organisation);
  await expect(page.getByLabel('Organisation name')).toHaveValue(organisation);
  await page.getByRole('button', { name: 'Create organisation' }).click();
  await expect(page).toHaveURL(/\/settings$/);
}

/** Calls the API as a program would, with the token and nothing else. */
async function me(request: APIRequestContext, secret: string) {
  const response = await request.get('/api/v1/me', {
    headers: { authorization: `Bearer ${secret}` },
  });
  return { status: response.status(), body: (await response.json()) as Record<string, unknown> };
}

/** Creates a token on the screen and returns its secret, read from the one-time panel. */
async function createToken(page: Page, name: string, holder: string, scopes: string[]) {
  await page.getByRole('textbox', { name: /^Name/ }).first().fill(name);
  await page.getByRole('radio', { name: holder, exact: true }).check();
  for (const scope of ['Read', 'Write', 'Automations', 'Admin']) {
    const box = page.getByRole('checkbox', { name: new RegExp(`^${scope}`) });
    if (await box.isDisabled()) continue;
    if (scopes.includes(scope)) await box.check();
    else await box.uncheck();
  }
  await page.getByRole('button', { name: 'Create token' }).click();
  await expect(page.getByText('Copy your new token now. You will not see it again.')).toBeVisible();
  const secret = await page.getByRole('textbox', { name }).inputValue();
  expect(secret).toMatch(/^hub_/);
  return secret;
}

test('browser test: AI tools and access: add an AI agent, create tokens, use them with the API, revoke and turn off', async ({
  page,
  request,
}) => {
  test.setTimeout(240_000);
  const organisation = `Northwind ${run}`;
  await signUpWithOrganisation(page, organisation);

  // The screen is a tab of the organisation's settings.
  await page
    .getByRole('navigation', { name: 'Settings' })
    .getByRole('link', { name: 'AI tools and access' })
    .click();
  await expect(page).toHaveURL(/\/settings\/access$/);
  await expect(page.getByRole('heading', { level: 1, name: 'AI tools and access' })).toBeVisible();
  await expect(page.getByText('No access tokens yet')).toBeVisible();
  expect(await axeViolations(page)).toEqual([]);

  // An owner adds an AI agent with the editor ceiling.
  await page.getByRole('textbox', { name: /^Name/ }).last().fill('Coding assistant');
  await page.getByLabel('What it is for').fill('Drafts playbook changes for review');
  await page.getByRole('button', { name: 'Add AI agent' }).click();
  await expect(page.getByText('AI agent added.')).toBeVisible();
  const agentRow = page.getByRole('row').filter({ hasText: 'Drafts playbook changes' });
  await expect(agentRow).toContainText('Editor');
  await expect(agentRow).toContainText('Active');

  // A personal token: the secret is shown once and works with the API at once.
  const personal = await createToken(page, 'Reporting script', 'You', ['Read', 'Write']);
  const asPerson = await me(request, personal);
  expect(asPerson.status).toBe(200);
  expect(asPerson.body).toMatchObject({ name: 'Olivia Owner' });
  await page.reload();
  await expect(page.getByText('Copy your new token now.')).toHaveCount(0);
  const personalRow = page.getByRole('row', { name: /Reporting script/ });
  await expect(personalRow).toContainText('Read, Write');
  await expect(personalRow).toContainText('You');
  await expect(personalRow).not.toContainText(personal);

  // A token for the AI agent cannot have the admin scope.
  await page
    .getByRole('radio', { name: 'Coding assistant, an AI agent working for you', exact: true })
    .check();
  await expect(page.getByRole('checkbox', { name: /^Admin/ })).toBeDisabled();
  const agentSecret = await createToken(
    page,
    'Coding assistant on my laptop',
    'Coding assistant, an AI agent working for you',
    ['Read', 'Write'],
  );
  const asAgent = await me(request, agentSecret);
  expect(asAgent.status).toBe(200);
  expect(asAgent.body).toHaveProperty('agentId');
  await page.reload();
  await expect(page.getByRole('row', { name: /Coding assistant on my laptop/ })).toContainText(
    'AI agent',
  );
  expect(await axeViolations(page)).toEqual([]);

  // Revoking a token stops it at once.
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Revoke Reporting script' }).click();
  await expect(page.getByRole('row', { name: /Reporting script/ })).toHaveCount(0);
  expect((await me(request, personal)).status).toBe(401);

  // Turning the agent off stops its tokens.
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Turn off Coding assistant' }).click();
  await expect(page.getByRole('row').filter({ hasText: 'Drafts playbook changes' })).toContainText(
    'Turned off',
  );
  expect((await me(request, agentSecret)).status).toBe(401);
});
