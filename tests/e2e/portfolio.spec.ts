/**
 * WP-34 browser test: a fund runs a portfolio of two companies and shares a playbook with it.
 * One company forks release 1.0; the other shares a metric from its Company Brain on its
 * Portfolios settings. The fund sees, on screen, which release each company is on and the shared
 * metric, and recommends release 1.1; the forking company finds the recommendation in its inbox
 * and its portfolio screen. The sharing company stops sharing and the fund loses the metric at
 * once. Set-up the screens do not cover (the portfolio, the playbook, the fork, the Company Brain
 * entry) is made through @hub/core as the people signed in in each browser.
 */
import { createRequire } from 'node:module';
import { test, type Browser, type Page } from '@playwright/test';
import { findBannedTerms } from '@hub/contracts';
import {
  addShare,
  appDatabase,
  createDraft,
  createGroup,
  createRelease,
  createRepository,
  forkRepository,
  inviteGroupMember,
  listMyOrganizations,
  publishDraft,
  putBrainEntry,
  putDraftEntry,
  respondToGroupInvitation,
  saveVersion,
} from '@hub/core';
import type { Actor } from '@hub/contracts';
import { actorOf, expect, run, signUpWithOrganisation, visit } from './history-fixtures.js';

/** A unique address: Mailpit and the database are shared with other runs. */
function address(label: string): string {
  return `wp34-e2e-${label}-${run}@example.test`;
}

async function newPage(browser: Browser): Promise<Page> {
  return (await browser.newContext()).newPage();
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

async function slugOf(actor: Actor): Promise<string> {
  const organisations = await listMyOrganizations({ kind: 'user', id: actor.id });
  return organisations.find((o) => o.id === actor.orgId)!.slug;
}

/** Saves a draft with one principle and applies it to the main version. */
async function addPrinciple(actor: Actor, repositoryId: string, name: string, statement: string) {
  const db = appDatabase();
  const draft = await createDraft(db, actor, { repositoryId, title: name });
  await putDraftEntry(db, actor, {
    repositoryId,
    draftId: draft.id,
    entry: { typeId: 'hub.principle', data: { name, statement } },
  });
  await saveVersion(db, actor, { repositoryId, draftId: draft.id, message: name });
  await publishDraft(db, actor, { repositoryId, draftId: draft.id });
}

test('A fund sees adoption and shared metrics, recommends an update, and loses a metric when it is revoked', async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const db = appDatabase();
  const fundName = `Harbour Fund ${run}`;
  const playbook = `Portfolio cash playbook ${run}`;
  const portfolioName = `Harbour Fund I ${run}`;

  // The fund, its portfolio and a playbook shared with it, released as 1.0.
  const fund = await newPage(browser);
  await signUpWithOrganisation(fund, 'Fiona Fund', address('fund'), fundName);
  const fundOwner = await actorOf(fund.context());
  const group = await createGroup(db, fundOwner, {
    organizationId: fundOwner.orgId,
    kind: 'portfolio',
    name: portfolioName,
  });
  const repository = await createRepository(db, fundOwner, {
    name: playbook,
    visibility: 'shared',
  });
  await addShare(db, fundOwner, {
    repositoryId: repository.id,
    granteeKind: 'group',
    granteeId: group.id,
  });
  await addPrinciple(fundOwner, repository.id, 'Cash first', 'Fix the cash cycle first.');
  const r10 = await createRelease(db, fundOwner, { repositoryId: repository.id, version: '1.0' });

  // Two companies join the portfolio.
  const forker = await newPage(browser);
  await signUpWithOrganisation(forker, 'Felix Forker', address('forker'), `Quayside Foods ${run}`);
  const forkerOwner = await actorOf(forker.context());
  const sharer = await newPage(browser);
  await signUpWithOrganisation(
    sharer,
    'Sasha Sharer',
    address('sharer'),
    `Lighthouse Tools ${run}`,
  );
  const sharerOwner = await actorOf(sharer.context());
  for (const member of [forkerOwner, sharerOwner]) {
    await inviteGroupMember(db, fundOwner, { groupId: group.id, orgSlug: await slugOf(member) });
    await respondToGroupInvitation(db, member, { groupId: group.id, accept: true });
  }

  // The first forks 1.0; the fund then releases 1.1.
  const fork = await forkRepository(db, forkerOwner, {
    repositoryId: repository.id,
    releaseId: r10.id,
    acceptLicence: true,
  });
  await addPrinciple(fundOwner, repository.id, 'Collect sooner', 'Shorten payment terms.');
  await createRelease(db, fundOwner, { repositoryId: repository.id, version: '1.1' });

  // The second records a metric value in its Company Brain, and shares it on screen.
  const put = await putBrainEntry(db, sharerOwner, {
    entry: {
      typeId: 'hub.company.metric',
      data: { name: 'Gross margin', value: { value: 31, unit: 'percent' }, asOf: '2026-10-31' },
    },
    provenance: {
      basis: 'verified-fact',
      sources: [{ kind: 'person', userId: sharerOwner.id, statedAt: new Date().toISOString() }],
    },
  });
  await saveVersion(db, sharerOwner, {
    repositoryId: put.repositoryId,
    draftId: put.draftId,
    message: 'Gross margin',
  });
  await publishDraft(db, sharerOwner, { repositoryId: put.repositoryId, draftId: put.draftId });

  await visit(sharer, '/settings/portfolios');
  await expect(sharer.getByRole('heading', { level: 2, name: 'Metrics you share' })).toBeVisible();
  await sharer.waitForLoadState('networkidle');
  await sharer.getByText('Share a metric', { exact: true }).click();
  await expect(sharer.getByLabel(/Metric to share with/)).toBeVisible();
  await sharer.getByLabel(/Name the owner sees/).fill('Gross margin, last month');
  await sharer.getByRole('button', { name: 'Share this metric' }).click();
  await expect(sharer.getByText('Shared with the portfolio owner.')).toBeVisible();
  await expect(
    sharer.getByRole('cell', { name: 'Gross margin, last month', exact: true }),
  ).toBeVisible();
  expect(findBannedTerms(await productText(sharer))).toEqual([]);
  expect(await axeViolations(sharer)).toEqual([]);

  // The fund's portfolio: the library, which release each company is on, and the shared metric.
  await visit(fund, '/portfolio');
  await expect(fund.getByRole('heading', { level: 1, name: 'Portfolio' })).toBeVisible();
  await fund.getByRole('link', { name: portfolioName }).click();
  await expect(fund.getByRole('heading', { level: 1, name: portfolioName })).toBeVisible();
  await expect(fund.getByRole('heading', { level: 2, name: 'Library' })).toBeVisible();
  await expect(fund.getByRole('link', { name: playbook }).first()).toBeVisible();
  const adoption = fund.getByRole('row').filter({ hasText: `Quayside Foods ${run}` });
  await expect(adoption).toContainText('Release 1.0');
  await expect(adoption).toContainText('1 release behind');
  await expect(
    fund
      .getByRole('row')
      .filter({ hasText: `Lighthouse Tools ${run}` })
      .first(),
  ).toContainText('Not forked');
  await expect(fund.getByText('1 of 2 companies forked it, 0 up to date, 1 behind.')).toBeVisible();
  const metricRow = fund.getByRole('row').filter({ hasText: 'Gross margin, last month' });
  await expect(metricRow).toContainText('31%');
  await expect(metricRow).toContainText(`Lighthouse Tools ${run}`);
  // Never the fork itself.
  await expect(fund.locator(`a[href*="${fork.id}"]`)).toHaveCount(0);
  expect(findBannedTerms(await productText(fund))).toEqual([]);
  expect(await axeViolations(fund)).toEqual([]);

  // The fund recommends 1.1.
  await fund.waitForLoadState('networkidle');
  await fund.getByText('Recommend an update', { exact: true }).click();
  await fund.getByLabel('Message to members').fill('Please take 1.1 before the quarter closes.');
  await fund.getByRole('button', { name: 'Recommend to members' }).click();
  await expect(
    fund.getByText('Recommended. Every member organisation has been told.'),
  ).toBeVisible();
  await expect(fund.getByText('Please take 1.1 before the quarter closes.')).toBeVisible();

  // The forking company hears of it in its inbox, and its portfolio screen offers the update.
  await visit(forker, '/inbox');
  const item = forker.getByRole('link', { name: `${fundName} recommends ${playbook} 1.1` });
  await expect(item).toBeVisible();
  await expect(item).toHaveAttribute('href', `/repositories/${repository.id}`);
  await visit(forker, `/portfolio/${group.id}`);
  await expect(forker.getByRole('heading', { level: 1, name: portfolioName })).toBeVisible();
  await expect(forker.getByText('Your fork is on 1.0')).toBeVisible();
  // The library: what the portfolio shares with its members (change request 034 A).
  const libraryTable = forker.getByRole('table', {
    name: 'Repositories this portfolio shares with you',
  });
  await expect(libraryTable.getByRole('link', { name: playbook })).toHaveAttribute(
    'href',
    `/repositories/${repository.id}`,
  );
  await expect(libraryTable.getByText(/^1\.1, /)).toBeVisible();
  await expect(forker.getByText('Please take 1.1 before the quarter closes.')).toBeVisible();
  await expect(forker.getByRole('link', { name: 'Update your fork' })).toHaveAttribute(
    'href',
    `/repositories/${fork.id}/updates`,
  );
  expect(findBannedTerms(await productText(forker))).toEqual([]);
  expect(await axeViolations(forker)).toEqual([]);

  // The sharing company stops sharing; the fund no longer sees the metric.
  await visit(sharer, '/settings/portfolios');
  await sharer.waitForLoadState('networkidle');
  await sharer.getByRole('button', { name: 'Stop sharing Gross margin, last month' }).click();
  await expect(sharer.getByText('Nothing shared yet.')).toBeVisible();
  await visit(fund, `/portfolio/${group.id}`);
  await expect(fund.getByRole('heading', { level: 2, name: 'Shared metrics' })).toBeVisible();
  await expect(fund.getByText('No metrics shared yet')).toBeVisible();
  await expect(fund.getByText('Gross margin, last month')).toHaveCount(0);

  // A company outside the portfolio finds nothing there.
  const outsider = await newPage(browser);
  await signUpWithOrganisation(outsider, 'Olive Outsider', address('outsider'), `Tidewater ${run}`);
  await visit(outsider, `/portfolio/${group.id}`);
  await expect(outsider.getByText('We could not find that.')).toBeVisible();
  await expect(outsider.getByText(portfolioName)).toHaveCount(0);
});
