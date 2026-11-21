import { createRequire } from 'node:module';
import { test, type Page } from '@playwright/test';
import { findBannedTerms } from '@hub/contracts';
import { appDatabase, compareRepositoryVersions } from '@hub/core';
import {
  TEXT,
  actorOf,
  address,
  expect,
  repositoryWithFiveVersions,
  run,
  signUpWithOrganisation,
  visit,
  type RepositoryWithHistory,
} from './history-fixtures.js';

/** Product text on the page: everything except what people wrote, plus labels for assistive technology. */
async function productText(page: Page): Promise<string> {
  return page.evaluate(() => {
    // Runs in the browser; the test project has no DOM types, so reach the page through globalThis.
    type Node = {
      querySelectorAll(selector: string): Iterable<Node>;
      remove(): void;
      cloneNode(deep: boolean): Node;
      getAttribute(name: string): string | null;
      textContent: string | null;
    };
    const document = (globalThis as unknown as { document: { body: Node } }).document;
    const clone = document.body.cloneNode(true);
    for (const n of clone.querySelectorAll('[data-user-content], script, style, template'))
      n.remove();
    const attributes: string[] = [];
    for (const n of clone.querySelectorAll('[aria-label], [title], [placeholder], [alt]'))
      for (const name of ['aria-label', 'title', 'placeholder', 'alt']) {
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
      violations: { id: string; help: string; nodes: { target: string[] }[] }[];
    };
    return result.violations.map((v) => ({
      id: v.id,
      help: v.help,
      targets: v.nodes.map((n) => n.target.join(' ')),
    }));
  });
}

const historyPath = (r: RepositoryWithHistory) => `/repositories/${r.repositoryId}/history`;

test('1. After five saved versions, each opens exactly as it was', async ({ page }) => {
  test.setTimeout(300_000);
  await signUpWithOrganisation(page, 'Hana Historian', address('one'), `Ledger ${run} one`);
  const repository = await repositoryWithFiveVersions(await actorOf(page.context()), {
    name: `Working capital ${run}`,
  });

  // The timeline lists all five, newest first, with who saved them.
  await visit(page, historyPath(repository));
  await expect(page.getByRole('heading', { level: 2, name: 'History' })).toBeVisible();
  const timeline = page.getByRole('list', { name: 'History' });
  const messages = [...repository.versions].reverse().map((v) => v.message);
  const items = timeline.getByRole('listitem');
  // Five saved versions and the version that created the repository.
  await expect(items).toHaveCount(6);
  for (const [i, message] of messages.entries()) {
    await expect(items.nth(i)).toContainText(message);
    await expect(items.nth(i)).toContainText('Hana Historian');
  }
  await expect(items.nth(0)).toContainText('Release 1.1');
  await expect(items.nth(2)).toContainText('Release 1.0');
  await expect(items.nth(5)).toContainText('Created the repository');

  for (const saved of repository.versions) {
    // Open it from the timeline.
    await visit(page, historyPath(repository));
    await page.getByRole('link', { name: saved.message, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/versions/${saved.versionId}$`));
    await expect(page.getByText(saved.message).first()).toBeVisible();

    // Exactly its entries, each with exactly the text it had then.
    const entries = page.getByRole('article');
    await expect(entries).toHaveCount(saved.entries.length);
    for (const entry of saved.entries) {
      const article = entries.filter({
        has: page.getByRole('heading', { level: 2, name: entry.title, exact: true }),
      });
      await expect(article).toHaveCount(1);
      for (const text of entry.text) await expect(article).toContainText(text);
    }
    const shown = new Set(saved.entries.map((e) => e.title));
    for (const title of repository.titles.filter((t) => !shown.has(t)))
      await expect(page.getByRole('heading', { name: title, exact: true })).toHaveCount(0);
    for (const text of Object.values(TEXT).filter(
      (t) => !saved.entries.some((e) => e.text.includes(t)),
    ))
      await expect(page.getByText(text, { exact: true })).toHaveCount(0);
  }

  // A past version says it cannot be changed; the latest is the current one.
  await visit(
    page,
    `/repositories/${repository.repositoryId}/versions/${repository.versions[0]!.versionId}`,
  );
  await expect(
    page.getByText('This is a past version, shown exactly as it was saved.'),
  ).toBeVisible();
  await visit(
    page,
    `/repositories/${repository.repositoryId}/versions/${repository.versions[4]!.versionId}`,
  );
  await expect(page.getByText('This is the current version.')).toBeVisible();
});

test('2. Comparing two versions lists every change in plain language', async ({ page }) => {
  test.setTimeout(300_000);
  await signUpWithOrganisation(page, 'Carl Comparer', address('two'), `Ledger ${run} two`);
  const actor = await actorOf(page.context());
  const repository = await repositoryWithFiveVersions(actor, { name: `Compare test ${run}` });
  const first = repository.versions[0]!.versionId;
  const fifth = repository.versions[4]!.versionId;

  // Choose the two versions on the compare screen.
  await visit(page, `/repositories/${repository.repositoryId}/compare`);
  await expect(page.getByRole('heading', { level: 2, name: 'Compare' })).toBeVisible();
  await page.getByLabel('Earlier version').selectOption(first);
  await page.getByLabel('Later version').selectOption(fifth);
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`from=${first}&to=${fifth}`));

  // Every change in plain language, in the summary.
  const summary = page.getByRole('list', { name: 'Summary of changes' });
  const expected = [
    'Added "Chase overdue invoices weekly" (Decision rule).',
    'Changed "Cash before profit" (Principle): Principle, Why it holds.',
    'Removed "Days sales outstanding" (Metric).',
  ];
  await expect(summary.getByRole('listitem')).toHaveText(expected);
  // The same lines the repository service gives.
  const comparison = await compareRepositoryVersions(appDatabase(), actor, {
    repositoryId: repository.repositoryId,
    from: first,
    to: fifth,
  });
  expect(comparison.summary).toEqual(expected);
  await expect(
    page.getByText('3 entries changed: 1 added, 1 changed and 1 removed.'),
  ).toBeVisible();

  // Then entry by entry: the added rule in full, each changed field before and after, and the
  // removed metric as it was.
  const detail = page.getByRole('list', { name: 'Changes, entry by entry' }).getByRole('listitem');
  await expect(detail).toHaveCount(3);
  await expect(detail.nth(0)).toContainText('Added');
  await expect(detail.nth(0)).toContainText('Chase overdue invoices weekly');
  await expect(detail.nth(0)).toContainText(TEXT.then2);
  const changed = detail.nth(1);
  await expect(changed).toContainText('Changed');
  const statement = changed.getByRole('row', { name: /^Principle/ });
  await expect(statement.getByRole('cell').nth(1)).toHaveText(TEXT.statement1);
  await expect(statement.getByRole('cell').nth(2)).toHaveText(TEXT.statement2);
  const rationale = changed.getByRole('row', { name: /^Why it holds/ });
  await expect(rationale.getByRole('cell').nth(1)).toHaveText('Not filled in');
  await expect(rationale.getByRole('cell').nth(2)).toHaveText(TEXT.rationale);
  await expect(detail.nth(2)).toContainText('Removed');
  await expect(detail.nth(2)).toContainText('Days sales outstanding');
  await expect(detail.nth(2)).toContainText(TEXT.definition);

  // Between two releases, from the releases list.
  await visit(page, `/repositories/${repository.repositoryId}/releases`);
  await expect(page.getByRole('heading', { level: 2, name: 'Release 1.1' })).toBeVisible();
  await expect(page.getByText('The chasing rule now runs every week.')).toBeVisible();
  await page.getByRole('link', { name: 'Compare with release 1.0' }).click();
  await expect(summary.getByRole('listitem')).toHaveText([
    'Changed "Chase overdue invoices weekly" (Decision rule): Name, Then.',
    'Removed "Days sales outstanding" (Metric).',
  ]);

  // One entry's history: every version that touched it, with the fields changed.
  await visit(
    page,
    `/repositories/${repository.repositoryId}/entries/${repository.entryIds.rule}/history`,
  );
  await expect(page.getByRole('heading', { level: 2 })).toHaveText(
    'History of Chase overdue invoices weekly',
  );
  const entryItems = page.getByRole('list', { name: /^History of/ }).getByRole('listitem');
  await expect(entryItems).toHaveCount(2);
  await expect(entryItems.nth(0)).toContainText('Changed: Name, Then');
  await expect(entryItems.nth(0)).toContainText('Made the chasing rule weekly');
  await expect(entryItems.nth(1)).toContainText('Added');
  await expect(entryItems.nth(1)).toContainText('Added the rule for chasing invoices');
});

test('3. No banned term appears', async ({ page }) => {
  test.setTimeout(300_000);
  await signUpWithOrganisation(page, 'Wendy Wordsmith', address('three'), `Ledger ${run} three`);
  const repository = await repositoryWithFiveVersions(await actorOf(page.context()), {
    name: `Plain words ${run}`,
  });
  const base = `/repositories/${repository.repositoryId}`;
  const screens = [
    `${base}/history`,
    `${base}/history?show=all`,
    ...repository.versions.map((v) => `${base}/versions/${v.versionId}`),
    `${base}/compare`,
    `${base}/compare?from=${repository.versions[0]!.versionId}&to=${repository.versions[4]!.versionId}`,
    `${base}/compare?from=1.0&to=1.1`,
    `${base}/compare?from=${repository.versions[2]!.versionId}&to=${repository.versions[2]!.versionId}`,
    `${base}/compare?from=not-a-version`,
    `${base}/releases`,
    ...Object.values(repository.entryIds).map((id) => `${base}/entries/${id}/history`),
  ];
  const found: Record<string, string[]> = {};
  for (const path of screens) {
    await visit(page, path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const text = await productText(page);
    // The scan sees the screen's own words.
    expect(text, path).toMatch(/\b(version|release)s?\b/i);
    const terms = findBannedTerms(text);
    if (terms.length > 0) found[path] = terms;
  }
  expect(found).toEqual({});
});

test('4. A viewer without access gets "not found", not "forbidden"', async ({ browser, page }) => {
  test.setTimeout(300_000);
  await signUpWithOrganisation(page, 'Paula Private', address('four-owner'), `Ledger ${run} four`);
  const repository = await repositoryWithFiveVersions(await actorOf(page.context()), {
    name: `Private playbook ${run}`,
  });

  // Someone in another organisation, signed in, with no access to this private repository.
  const outsider = await browser.newContext();
  const outsiderPage = await outsider.newPage();
  await signUpWithOrganisation(
    outsiderPage,
    'Oscar Outsider',
    address('four-outsider'),
    `Elsewhere ${run}`,
  );
  const base = `/repositories/${repository.repositoryId}`;
  for (const path of [
    `${base}/history`,
    `${base}/versions/${repository.versions[0]!.versionId}`,
    `${base}/versions/1.0`,
    `${base}/compare`,
    `${base}/compare?from=1.0&to=1.1`,
    `${base}/releases`,
    `${base}/entries/${repository.entryIds.principle}/history`,
  ]) {
    const response = await outsiderPage.goto(path);
    expect(response?.status(), path).toBe(404);
    // The repositories area's own not-found screen (WP-12).
    await expect(outsiderPage.getByText('We could not find that.')).toBeVisible();
    const text = (await outsiderPage.locator('body').innerText()).toLowerCase();
    expect(text, path).not.toContain('forbidden');
    expect(text, path).not.toContain('permission');
    expect(text, path).not.toContain(repository.name.toLowerCase());
  }
  await outsider.close();
});

test('outside the organisation, history is the list of releases and compare is between releases', async ({
  browser,
  page,
}) => {
  test.setTimeout(300_000);
  await signUpWithOrganisation(
    page,
    'Petra Publisher',
    address('five-owner'),
    `Ledger ${run} five`,
  );
  const repository = await repositoryWithFiveVersions(await actorOf(page.context()), {
    name: `Public playbook ${run}`,
    visibility: 'public',
  });

  const reader = await browser.newContext();
  const readerPage = await reader.newPage();
  await signUpWithOrganisation(readerPage, 'Rita Reader', address('five-reader'), `Reader ${run}`);
  const base = `/repositories/${repository.repositoryId}`;

  // History lists the two releases only, and names no colleague of the publisher.
  await visit(readerPage, `${base}/history`);
  const items = readerPage.getByRole('list', { name: 'History' }).getByRole('listitem');
  await expect(items).toHaveCount(2);
  await expect(items.nth(0)).toContainText('Release 1.1');
  await expect(items.nth(1)).toContainText('Release 1.0');
  await expect(readerPage.getByText('Petra Publisher')).toHaveCount(0);

  // A release opens as it was published; an unreleased version is not found.
  await items.nth(1).getByRole('link', { name: 'Open this version' }).click();
  await expect(readerPage.getByRole('heading', { level: 2, name: 'Release 1.0' })).toBeVisible();
  await expect(readerPage.getByRole('article')).toHaveCount(3);
  const unreleased = await readerPage.goto(`${base}/versions/${repository.versions[3]!.versionId}`);
  expect(unreleased?.status()).toBe(404);

  // Compare offers the releases and works between them; not with an unreleased version.
  await visit(readerPage, `${base}/compare`);
  await expect(readerPage.getByLabel('Earlier version').locator('option')).toHaveCount(2);
  await expect(
    readerPage.getByRole('list', { name: 'Summary of changes' }).getByRole('listitem'),
  ).toHaveText([
    'Changed "Chase overdue invoices weekly" (Decision rule): Name, Then.',
    'Removed "Days sales outstanding" (Metric).',
  ]);
  const notReleased = await readerPage.goto(
    `${base}/compare?from=${repository.versions[0]!.versionId}&to=1.1`,
  );
  expect(notReleased?.status()).toBe(404);
  await reader.close();
});

test('the history screens have no accessibility problems in a real browser', async ({ page }) => {
  test.setTimeout(300_000);
  await signUpWithOrganisation(page, 'Alex Access', address('six'), `Ledger ${run} six`);
  const repository = await repositoryWithFiveVersions(await actorOf(page.context()), {
    name: `Accessible ${run}`,
  });
  const base = `/repositories/${repository.repositoryId}`;
  const found: Record<string, unknown> = {};
  for (const path of [
    `${base}/history`,
    `${base}/versions/${repository.versions[1]!.versionId}`,
    `${base}/compare?from=${repository.versions[0]!.versionId}&to=${repository.versions[4]!.versionId}`,
    `${base}/releases`,
    `${base}/entries/${repository.entryIds.principle}/history`,
  ]) {
    await visit(page, path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    const violations = await axeViolations(page);
    if (violations.length > 0) found[path] = violations;
  }
  expect(found).toEqual({});
});
