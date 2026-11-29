/**
 * Browser test: the library. A publisher's repositories are made and released through
 * @playbook/core as the person signed in, as the history tests do; searching, filtering, the
 * "Shared with you" tab and the author's page are used on screen by a reader in another company.
 */
import { createRequire } from 'node:module';
import { test, type Browser, type Page } from '@playwright/test';
import type { Actor } from '@playbook/contracts';
import { findBannedTerms } from '@playbook/contracts';
import {
  addShare,
  appDatabase,
  createDraft,
  createRelease,
  createRepository,
  getOrganization,
  publishDraft,
  putDraftEntry,
  saveVersion,
  type CreateRepositoryInput,
} from '@playbook/core';
import { actorOf, expect, run, signUpWithOrganisation, visit } from './history-fixtures.js';

/** A unique address: Mailpit and the database are shared with other runs. */
function address(label: string): string {
  return `wp19-e2e-${label}-${run}@example.test`;
}

async function newPage(browser: Browser): Promise<Page> {
  return (await browser.newContext()).newPage();
}

/** A repository with one principle, saved to its main version and released as 1.0. */
async function released(actor: Actor, input: CreateRepositoryInput, principle: string) {
  const db = appDatabase();
  const repository = await createRepository(db, actor, input);
  const draft = await createDraft(db, actor, { repositoryId: repository.id, title: 'First' });
  await putDraftEntry(db, actor, {
    repositoryId: repository.id,
    draftId: draft.id,
    entry: { typeId: 'hub.principle', data: { name: principle, statement: `${principle}.` } },
  });
  await saveVersion(db, actor, {
    repositoryId: repository.id,
    draftId: draft.id,
    message: 'First',
  });
  await publishDraft(db, actor, { repositoryId: repository.id, draftId: draft.id });
  await createRelease(db, actor, { repositoryId: repository.id, version: '1.0' });
  return repository;
}

async function slugOf(actor: Actor): Promise<string> {
  return (await getOrganization(appDatabase(), actor, { organizationId: actor.orgId })).slug;
}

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

/** The names of the repositories listed in the results, in order. */
async function results(page: Page): Promise<string[]> {
  const list = page.getByRole('list', { name: 'Repositories found' });
  if ((await list.count()) === 0) return [];
  return list.locator('article h3').allInnerTexts();
}

/** Submits the search form and waits for the results to load. */
async function submitSearch(page: Page) {
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await page.waitForURL(/\/library\?/);
  await page.waitForLoadState('networkidle');
}

test('Search and filter the library, see what is shared with you, and open an author', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const db = appDatabase();

  // A reader in another company, and the publisher.
  const reader = await newPage(browser);
  await signUpWithOrganisation(reader, 'Rhea Reader', address('reader'), `Lighthouse Foods ${run}`);
  const readerActor = await actorOf(reader.context());
  const publisher = await newPage(browser);
  await signUpWithOrganisation(
    publisher,
    'Pip Publisher',
    address('publisher'),
    `Lantern Advisory ${run}`,
  );
  const owner = await actorOf(publisher.context());
  const publisherSlug = await slugOf(owner);

  const procurement = `Procurement in ninety days ${run}`;
  const pricing = `Pricing with confidence ${run}`;
  const sharedName = `Cash for partners ${run}`;
  const privateName = `Private margins ${run}`;
  await released(
    owner,
    {
      name: procurement,
      visibility: 'public',
      summary: 'How a retired chief executive cut supplier costs.',
      objective: 'Cut procurement costs by a tenth within a year',
      industryCodes: ['manufacturing.automotive'],
      functions: ['Procurement'],
      useCases: ['Supplier consolidation'],
    },
    'Consolidate suppliers first',
  );
  await released(
    owner,
    {
      name: pricing,
      visibility: 'public',
      objective: 'Raise margins without losing customers',
      industryCodes: ['retail'],
      functions: ['Sales'],
      useCases: ['Price increase'],
    },
    'Price on value',
  );
  const shared = await released(
    owner,
    { name: sharedName, visibility: 'shared', functions: ['Finance'] },
    'Release cash from stock',
  );
  await addShare(db, owner, {
    repositoryId: shared.id,
    granteeKind: 'organisation',
    granteeId: readerActor.orgId,
  });
  await released(owner, { name: privateName, functions: ['Procurement'] }, 'Keep this inside');

  // Everything the reader can see from this author: never the private repository.
  await visit(reader, `/library?creator=${publisherSlug}`);
  await expect(reader.getByRole('heading', { level: 1, name: 'Library' })).toBeVisible();
  await expect(reader.getByRole('status')).toHaveText('3 repositories');
  expect(await results(reader)).toEqual([sharedName, pricing, procurement]);
  expect(await productText(reader)).not.toContain(privateName);
  expect(findBannedTerms(await productText(reader))).toEqual([]);
  expect(await axeViolations(reader)).toEqual([]);

  // Words, then each filter on screen, always with this author chosen.
  await reader.getByLabel('Search', { exact: true }).fill('supplier costs');
  await submitSearch(reader);
  expect(await results(reader)).toEqual([procurement]);
  await expect(reader.getByText('Matches its summary')).toBeVisible();

  await reader.getByLabel('Search', { exact: true }).fill('');
  await reader.getByLabel('Business objective', { exact: true }).fill('margins');
  await submitSearch(reader);
  expect(await results(reader)).toEqual([pricing]);

  await reader.getByLabel('Business objective', { exact: true }).fill('');
  await reader.getByLabel('Industry', { exact: true }).selectOption('manufacturing.automotive');
  await submitSearch(reader);
  expect(await results(reader)).toEqual([procurement]);

  await reader.getByLabel('Industry', { exact: true }).selectOption('');
  await reader.getByLabel('Business function', { exact: true }).selectOption('Sales');
  await submitSearch(reader);
  expect(await results(reader)).toEqual([pricing]);

  await reader.getByLabel('Business function', { exact: true }).selectOption('');
  await reader.getByLabel('Use case', { exact: true }).selectOption('Supplier consolidation');
  await submitSearch(reader);
  expect(await results(reader)).toEqual([procurement]);
  await expect(reader).toHaveURL(new RegExp(`creator=${publisherSlug}`));

  // Clearing the filters keeps the tab; the author filter goes with them.
  await reader.getByRole('link', { name: 'Clear filters' }).first().click();
  await expect(reader).toHaveURL(/\/library$/);

  // Shared with you: only what another organisation shares with the reader's.
  await reader.getByRole('link', { name: 'Shared with you' }).click();
  await expect(reader.getByRole('link', { name: 'Shared with you' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await expect(reader.getByRole('status')).toHaveText(/shared with you$/);
  expect(await results(reader)).toContain(sharedName);
  expect(await results(reader)).not.toContain(pricing);
  expect(await axeViolations(reader)).toEqual([]);

  // The card's author link opens the author's page, with the three repositories the reader sees.
  await reader
    .getByRole('article', { name: sharedName })
    .getByRole('link', { name: `Lantern Advisory ${run}` })
    .click();
  await expect(reader).toHaveURL(new RegExp(`/creators/${publisherSlug}$`));
  await expect(
    reader.getByRole('heading', { level: 1, name: `Lantern Advisory ${run}` }),
  ).toBeVisible();
  const authored = reader.getByRole('list', { name: 'Released repositories' });
  expect((await authored.locator('article h3').allInnerTexts()).sort()).toEqual(
    [procurement, pricing, sharedName].sort(),
  );
  expect(await productText(reader)).not.toContain(privateName);
  expect(findBannedTerms(await productText(reader))).toEqual([]);
  expect(await axeViolations(reader)).toEqual([]);

  // A card opens its repository.
  await reader.getByRole('link', { name: procurement }).click();
  await expect(reader).toHaveURL(/\/repositories\/[0-9a-f-]+$/);
  await expect(reader.getByRole('heading', { level: 1, name: procurement })).toBeVisible();

  // The publisher's own library includes its private repository.
  await visit(publisher, `/library?creator=${publisherSlug}`);
  await expect(publisher.getByRole('status')).toHaveText('4 repositories');
  expect(await results(publisher)).toContain(privateName);

  // An organisation with nothing the publisher can see has no author page.
  await visit(publisher, `/creators/${await slugOf(readerActor)}`);
  await expect(publisher.getByText('We could not find that.')).toBeVisible();
  await expect(
    publisher.getByRole('heading', { level: 1, name: `Lighthouse Foods ${run}` }),
  ).toHaveCount(0);
});
