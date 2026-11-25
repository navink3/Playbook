import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { SCREENS } from '@hub/contracts';
import { confirmSignUp } from './email-confirmation.js';

const root = join(import.meta.dirname, '..', '..');

/** The shipped packages, read from the app's single list so this test follows it. */
function shippedPackages(): string[] {
  const source = readFileSync(
    join(root, 'apps', 'web', 'src', 'ui', 'shell', 'shipped-packages.ts'),
    'utf8',
  );
  const list = /SHIPPED_PACKAGES[^=]*=\s*\[([^\]]*)\]/.exec(source)?.[1] ?? '';
  return [...list.matchAll(/'(WP-[^']+)'/g)].map((m) => m[1] as string);
}

async function axeViolations(page: Page) {
  const require = createRequire(import.meta.url);
  await page.addScriptTag({ path: require.resolve('axe-core/axe.min.js') });
  return page.evaluate(async () => {
    // Runs in the browser; the test project has no DOM types, so reach the page through globalThis.
    const browser = globalThis as unknown as {
      axe: { run: (context: unknown) => Promise<unknown> };
      document: unknown;
    };
    const result = (await browser.axe.run(browser.document)) as {
      violations: { id: string; help: string; nodes: { target: string[] }[] }[];
    };
    return result.violations.map((v) => ({
      id: v.id,
      help: v.help,
      targets: v.nodes.map((n) => n.target.join(' ')),
    }));
  });
}

/** Signs up a fresh person with an organisation, so the signed-in shell can be checked. */
async function signedIn(page: Page) {
  const id = randomBytes(4).toString('hex');
  await page.goto('/sign-up');
  await page.getByLabel('Your name').fill('Shell Test');
  await page.getByLabel('Work email address').fill(`shell-${id}@example.test`);
  await page.getByLabel('Password').fill('a long browser test password');
  await page.getByRole('button', { name: 'Create account' }).click();
  await confirmSignUp(page, `shell-${id}@example.test`, 'a long browser test password');
  // Sign-up goes on through /settings to /organisations/new: wait until it settles before typing.
  await expect(page).toHaveURL(/\/organisations\/new$/);
  await expect(page.getByRole('heading', { level: 1, name: 'New organisation' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  const name = `Your organisation ${id}`;
  await page.getByLabel('Organisation name').fill(name);
  await expect(page.getByLabel('Organisation name')).toHaveValue(name);
  await page.getByRole('button', { name: 'Create organisation' }).click();
  await expect(page).toHaveURL(/\/settings$/);
}

test('browser test: the shell renders and navigation shows only shipped areas', async ({
  page,
}) => {
  await signedIn(page);
  await page.goto('/');

  // The shell renders.
  const navigation = page.getByRole('navigation', { name: 'Main' });
  await expect(navigation).toBeVisible();
  await expect(page.getByRole('link', { name: 'The Hub' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Switch organisation/ })).toBeVisible();
  await expect(page.getByRole('main')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Welcome to The Hub');

  // Navigation shows exactly the shipped areas, leaving out Operators: this person is not in a Hub
  // operator organisation (change request 035; operators.spec.ts checks an operator sees it).
  const shipped = shippedPackages();
  const hiddenSections = ['operators'];
  const shown = (s: (typeof SCREENS)[number]) =>
    'nav' in s && shipped.includes(s.owner) && !hiddenSections.includes(s.nav);
  const expected = SCREENS.filter((s) => shown(s)).map((s) => s.title);
  const hidden = SCREENS.filter((s) => 'nav' in s && !shown(s)).map((s) => s.title);
  expect(hidden).toContain('Operator console');
  expect(expected.length).toBeGreaterThan(0);
  // Which areas appear is the requirement; the navigation orders them by group.
  await expect(navigation.getByRole('link')).toHaveCount(expected.length);
  expect((await navigation.getByRole('link').allTextContents()).sort()).toEqual(
    [...expected].sort(),
  );
  for (const title of hidden)
    await expect(navigation.getByRole('link', { name: title, exact: true })).toHaveCount(0);
  await expect(navigation.getByRole('link', { name: 'Home' })).toHaveAttribute(
    'aria-current',
    'page',
  );

  // The organisation switcher opens.
  await page.getByRole('button', { name: /Switch organisation/ }).click();
  await expect(page.getByRole('menuitem', { name: /Your organisation/ })).toBeVisible();
  await page.keyboard.press('Escape');

  // An address the Hub does not have is answered in its own words, inside the shell, with the
  // way back (review after Wave 9, finding 8), in an area with no "not found" page of its own.
  for (const path of ['/this-page-does-not-exist', '/settings/nothing-here']) {
    const response = await page.goto(path);
    expect(response?.status()).toBe(404);
    const main = page.getByRole('main');
    await expect(main.getByText('We could not find that.')).toBeVisible();
    await expect(main.getByText('This page could not be found')).toHaveCount(0);
    await expect(main.getByRole('link', { name: 'Go to Home' })).toHaveAttribute('href', '/');
    await expect(page.getByRole('navigation', { name: 'Main' })).toBeVisible();
  }
});

test('the shell has no accessibility problems in a real browser', async ({ page }) => {
  await page.goto('/sign-in');
  expect(await axeViolations(page)).toEqual([]);
  await signedIn(page);
  await page.goto('/');
  expect(await axeViolations(page)).toEqual([]);
});

test.describe('component gallery', () => {
  // The gallery is a development-only page: the production build answers "not found".
  test.skip(process.env.E2E_SERVER !== 'dev', 'Run with E2E_SERVER=dev to check the gallery.');

  test('the gallery loads, with its components working', async ({ page }) => {
    // The gallery loads, with its components working.
    await page.goto('/dev/components');
    await expect(page.getByRole('heading', { level: 1, name: 'Components' })).toBeVisible();
    for (const section of [
      'Badges',
      'Form controls',
      'Table',
      'Timeline',
      'Form for every field kind',
      'Entry with its author and sources',
    ])
      await expect(page.getByRole('heading', { level: 2, name: section })).toBeVisible();
    await page.getByRole('button', { name: 'Open dialog' }).click();
    await expect(page.getByRole('dialog', { name: 'Publish a release' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: 'Show notification' }).click();
    // The words also appear in the announcement for screen readers; check the visible notification.
    await expect(page.getByText('Draft saved', { exact: true })).toBeVisible();
  });

  test('the gallery has no accessibility problems in a real browser', async ({ page }) => {
    await page.goto('/dev/components');
    await page.getByLabel('Show problems from a failed save').check();
    expect(await axeViolations(page)).toEqual([]);
    await page.getByRole('button', { name: 'Open side panel' }).click();
    await expect(page.getByRole('dialog', { name: 'Sources' })).toBeVisible();
    expect(await axeViolations(page)).toEqual([]);
  });
});
