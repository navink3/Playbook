/**
 * WP-18 browser tests: forking, updates from source, change requests and contributions, on
 * screen. Repositories, releases and customisations are made through the core services as the
 * signed-in people (collaboration-fixtures.ts); every choice the tests are about is made on screen.
 */
import { test, type Browser, type Page } from '@playwright/test';
import {
  acceptInvitation,
  appDatabase,
  createDraft,
  createRepository,
  getSignedInPerson,
  inviteMember,
  listEntries,
  putDraftEntry,
  saveVersion,
} from '@hub/core';
import {
  TEXT,
  address,
  changeRepository,
  customisePrinciple,
  entriesByTitle,
  forkRelease,
  publishPlaybook,
  releaseConflictingUpdate,
  run,
} from './collaboration-fixtures.js';
import { actorOf, expect, signUpWithOrganisation, visit } from './history-fixtures.js';

/** The session cookie a page's browser holds. */
async function cookieOf(page: Page): Promise<string> {
  return (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
}

/** A second person, in their own browser, with their own organisation. */
async function secondPerson(browser: Browser, name: string, email: string, organisation: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  await signUpWithOrganisation(page, name, email, organisation);
  return { context, page, actor: await actorOf(context) };
}

/**
 * Opens each collaboration screen once, for a repository that does not exist. The development
 * server compiles a screen on its first visit and may reload open pages while it does, which
 * would break a step in the middle; afterwards they open at once.
 */
async function warmUp(page: Page) {
  const nowhere = '/repositories/00000000-0000-4000-8000-000000000000';
  for (const rest of ['', '/fork', '/updates', '/changes', '/changes/1', '/contribute'])
    await visit(page, `${nowhere}${rest}`);
}

/** The panel of one incoming change on the updates screen. */
function incoming(page: Page, title: string) {
  return page
    .getByRole('list', { name: 'Incoming changes', exact: true })
    .locator(':scope > li')
    .filter({ has: page.getByRole('heading', { level: 3, name: title, exact: true }) });
}

test('1. Fork release 1.0, customise, pull a conflicting 1.1, resolve, accept one change and decline another', async ({
  page,
  browser,
}) => {
  test.setTimeout(600_000);
  await signUpWithOrganisation(page, 'Ellen Expert', address('expert-1'), `Northwind ${run} one`);
  const expert = await actorOf(page.context());
  const playbook = await publishPlaybook(expert, { name: `Cash playbook ${run} one` });

  // The company forks release 1.0 on screen, accepting the licence.
  const company = await secondPerson(
    browser,
    'Carla Company',
    address('company-1'),
    `Brightwater ${run} one`,
  );
  const cpage = company.page;
  await warmUp(cpage);
  await visit(cpage, `/repositories/${playbook.repositoryId}`);
  const forkLink = cpage.getByRole('link', { name: 'Fork', exact: true });
  await expect(forkLink).toHaveAttribute('href', `/repositories/${playbook.repositoryId}/fork`);
  await forkLink.click();
  await expect(cpage).toHaveURL(/\/fork$/);
  await expect(cpage.getByRole('heading', { level: 2, name: /^Fork into/ })).toBeVisible();
  const forkButton = cpage.getByRole('button', { name: 'Fork this release' });
  await expect(forkButton).toBeDisabled();
  await expect(cpage.getByLabel('Release to fork')).toHaveValue(/.+/);
  await cpage.getByLabel(/^I accept the Hub standard licence on behalf of/).check();
  await forkButton.click();
  await expect(cpage).toHaveURL(/\/repositories\/[0-9a-f-]{36}$/);
  const forkId = new URL(cpage.url()).pathname.split('/').pop()!;
  expect(forkId).not.toBe(playbook.repositoryId);

  // The fork shows its source and version.
  const notice = cpage.getByRole('note', { name: 'Where this fork came from' });
  await expect(notice).toContainText(`Fork of ${playbook.name}, taken from release 1.0.`);
  await expect(cpage.getByRole('link', { name: playbook.name })).toHaveAttribute(
    'href',
    `/repositories/${playbook.repositoryId}`,
  );

  // The company customises its fork; the author then releases 1.1, which changes the same thing.
  await customisePrinciple(company.actor, forkId, playbook);
  await releaseConflictingUpdate(expert, playbook);

  await visit(cpage, `/repositories/${forkId}/updates`);
  await expect(cpage.getByText('Release 1.1 of the source is available.')).toBeVisible();
  await expect(notice).toContainText('Release 1.1 is available');
  await expect(
    cpage.getByRole('list', { name: 'Incoming changes', exact: true }).locator(':scope > li'),
  ).toHaveCount(3);
  const principle = incoming(cpage, TEXT.principle);
  const rule = incoming(cpage, TEXT.rule);
  const metric = incoming(cpage, TEXT.metric);
  await expect(principle).toContainText('Overlaps your changes');
  await expect(rule).not.toContainText('Overlaps your changes');
  await expect(principle).toContainText(TEXT.statementByCompany);
  await expect(principle).toContainText(TEXT.statementByAuthor);

  // Resolve the overlap with a version of their own, take the rule's change, decline the metric.
  await principle.getByRole('radio', { name: 'Take this change' }).check();
  await principle.getByRole('radio', { name: 'Write your own version' }).check();
  const own = principle.getByLabel('Your version', { exact: true });
  await expect(own).toHaveValue(TEXT.statementByCompany);
  const resolved =
    'Fix the cash cycle first, starting with our top accounts; margin every quarter.';
  await own.fill(resolved);
  await rule.getByRole('radio', { name: 'Take this change' }).check();
  await metric.getByRole('radio', { name: 'Keep your version' }).check();
  await expect(cpage.getByText(/3 of 3 changes decided\./)).toBeVisible();
  await cpage.getByRole('button', { name: 'Apply the update' }).click();

  await expect(cpage).toHaveURL(/\/updates\?applied=1\.1/);
  await expect(
    cpage.getByText('Release 1.1 is now in your fork: you took 2 and kept your version for 1.'),
  ).toBeVisible();
  await expect(notice).toContainText('now on release 1.1');
  await expect(cpage.getByText('Your fork is up to date')).toBeVisible();
  const history = cpage.getByRole('list', { name: 'Updates taken' });
  await expect(history).toContainText('From release 1.0 to release 1.1');
  await expect(history).toContainText('Took 2 of 3 changes; kept your version for 1.');
  await expect(history).toContainText('Carla Company');

  // The fork holds exactly the choices made.
  const after = await entriesByTitle(company.actor, forkId);
  expect(after.byTitle.get(TEXT.principle)?.statement).toBe(resolved);
  expect(after.byTitle.get(TEXT.rule)?.then).toBe(TEXT.thenByAuthor);
  expect(after.byTitle.has(TEXT.metric)).toBe(false);
  await company.context.close();
});

test('2. Nothing in the fork changes without an explicit choice', async ({ page, browser }) => {
  test.setTimeout(600_000);
  await signUpWithOrganisation(page, 'Edgar Expert', address('expert-2'), `Northwind ${run} two`);
  const expert = await actorOf(page.context());
  const playbook = await publishPlaybook(expert, { name: `Cash playbook ${run} two` });
  const company = await secondPerson(
    browser,
    'Colin Company',
    address('company-2'),
    `Brightwater ${run} two`,
  );
  const forkId = await forkRelease(company.actor, playbook);
  await customisePrinciple(company.actor, forkId, playbook);
  await releaseConflictingUpdate(expert, playbook);
  const before = await entriesByTitle(company.actor, forkId);

  const cpage = company.page;
  await warmUp(cpage);
  await visit(cpage, `/repositories/${forkId}/updates`);
  const changes = cpage.getByRole('list', { name: 'Incoming changes', exact: true });
  await expect(changes.locator(':scope > li')).toHaveCount(3);
  // Nothing is chosen for the company.
  for (const radio of await changes.getByRole('radio').all()) await expect(radio).not.toBeChecked();
  await expect(cpage.getByText(/0 of 3 changes decided\./)).toBeVisible();

  // Applying with no decisions is refused, and names each change that needs one.
  const apply = cpage.getByRole('button', { name: 'Apply the update' });
  await apply.click();
  const problem = cpage.locator('form [role=alert]');
  await expect(problem).toContainText(`Choose whether to take the change to "${TEXT.principle}"`);
  await expect(problem).toContainText(`Choose whether to take the change to "${TEXT.rule}"`);
  await expect(problem).toContainText(`Choose whether to take the change to "${TEXT.metric}"`);
  expect(await entriesByTitle(company.actor, forkId)).toEqual(before);

  // Taking the overlapping change without choosing a version is refused too.
  await incoming(cpage, TEXT.principle).getByRole('radio', { name: 'Take this change' }).check();
  await incoming(cpage, TEXT.rule).getByRole('radio', { name: 'Take this change' }).check();
  await incoming(cpage, TEXT.metric).getByRole('radio', { name: 'Take this change' }).check();
  await expect(cpage.getByText(/1 overlapping change needs a choice/)).toBeVisible();
  const overlap = incoming(cpage, TEXT.principle);
  for (const name of ['Keep your version', /^Take the version in/, 'Write your own version'])
    for (const radio of await overlap.getByRole('radio', { name }).all())
      await expect(radio).not.toBeChecked();
  await apply.click();
  await expect(problem).toContainText('One change overlaps with your own.');
  expect(await entriesByTitle(company.actor, forkId)).toEqual(before);

  // Reading the preview again changes nothing either; the fork still has its own wording.
  await visit(cpage, `/repositories/${forkId}/updates`);
  await expect(cpage.getByText('Release 1.1 of the source is available.')).toBeVisible();
  const still = await entriesByTitle(company.actor, forkId);
  expect(still).toEqual(before);
  expect(still.byTitle.get(TEXT.principle)?.statement).toBe(TEXT.statementByCompany);
  expect(still.byTitle.has(TEXT.metric)).toBe(false);
  await company.context.close();
});

test('3. Contribution preview lists only knowledge entries', async ({ page, browser }) => {
  test.setTimeout(600_000);
  await signUpWithOrganisation(page, 'Erin Expert', address('expert-3'), `Northwind ${run} three`);
  const expert = await actorOf(page.context());
  const playbook = await publishPlaybook(expert, {
    name: `Cash playbook ${run} three`,
    acceptsContributions: true,
  });
  const companyName = `Brightwater ${run} three`;
  const company = await secondPerson(browser, 'Cora Company', address('company-3'), companyName);
  const forkId = await forkRelease(company.actor, playbook);

  // The company changes a rule, adds a principle, and keeps a private note on the principle.
  const note = { name: 'Margin target for the board', body: 'Our margin target is 14 per cent.' };
  const added = { name: 'Weekly cash huddle', statement: 'Review cash with the team every week.' };
  await changeRepository(company.actor, forkId, 'Our changes', async (put) => {
    await put(
      'hub.decision-rule',
      { name: TEXT.rule, when: TEXT.when, then: TEXT.thenByCompany },
      playbook.entryIds.rule,
    );
    await put('hub.principle', added);
    await put('hub.private-note', {
      name: note.name,
      about: { entryId: playbook.entryIds.principle },
      body: note.body,
    });
  });

  const cpage = company.page;
  await warmUp(cpage);
  await visit(cpage, `/repositories/${forkId}/contribute`);
  await expect(cpage.getByRole('heading', { level: 2, name: /^Contribute to/ })).toBeVisible();
  await expect(cpage.getByRole('checkbox')).toHaveCount(2);
  await expect(cpage.getByText(`Stays in ${companyName}, never sent`)).toBeVisible();
  await expect(cpage.getByRole('checkbox', { name: new RegExp(note.name) })).toHaveCount(0);
  await cpage.getByRole('checkbox', { name: new RegExp(TEXT.rule) }).check();
  await cpage.getByRole('checkbox', { name: new RegExp(added.name) }).check();
  await cpage.getByRole('button', { name: 'Preview what will be sent' }).click();

  const preview = cpage.getByRole('region', { name: 'What will be sent' });
  await expect(preview).toBeVisible();
  const sent = preview
    .getByRole('list', { name: 'Entries that will be sent' })
    .locator(':scope > li');
  await expect(sent).toHaveCount(2);
  await expect(sent.filter({ hasText: TEXT.rule })).toContainText('Decision rule');
  await expect(sent.filter({ hasText: TEXT.rule })).toContainText(TEXT.thenByCompany);
  await expect(sent.filter({ hasText: added.name })).toContainText('Principle');
  await expect(preview).not.toContainText(note.name);
  await expect(preview).not.toContainText(note.body);
  await expect(preview).not.toContainText('Private note');
  await expect(preview).not.toContainText('Our changes');

  // Send it; the author reads it, approves it and accepts it.
  await cpage.getByRole('button', { name: 'Send contribution' }).click();
  await expect(cpage).toHaveURL(/\/contribute\?sent=\d+$/);
  await expect(cpage.getByText(/Contribution #\d+ is sent to/)).toBeVisible();
  const number = new URL(cpage.url()).searchParams.get('sent');

  await visit(page, `/repositories/${playbook.repositoryId}/changes`);
  await expect(page.getByRole('list', { name: 'Open change requests' })).toContainText(
    `Contributed by ${companyName}`,
  );
  await page.getByRole('link', { name: new RegExp(`^#${number} `) }).click();
  await expect(page).toHaveURL(new RegExp(`/changes/${number}$`));
  await expect(page.getByRole('list', { name: 'Changes, entry by entry' })).toContainText(
    TEXT.thenByCompany,
  );
  await expect(page.locator('main')).not.toContainText(note.body);
  await page.getByRole('radio', { name: 'Approve these changes' }).check();
  await page.getByRole('button', { name: 'Send review' }).click();
  await expect(page.getByText('You approved these changes.')).toBeVisible();
  await page.getByRole('button', { name: 'Accept changes' }).click();
  await expect(page).toHaveURL(/\?accepted=1$/);
  await expect(page.getByText('These changes are now part of the repository.')).toBeVisible();
  const source = await entriesByTitle(expert, playbook.repositoryId);
  expect(source.byTitle.get(TEXT.rule)?.then).toBe(TEXT.thenByCompany);
  expect(source.byTitle.has(added.name)).toBe(true);
  expect(source.byTitle.has(note.name)).toBe(false);
  await company.context.close();
});

test('4. A reviewer approves and merges; the author cannot', async ({ page, browser }) => {
  test.setTimeout(600_000);
  const organisation = `Ledgerline ${run} four`;
  await signUpWithOrganisation(page, 'Ada Author', address('author-4'), organisation);
  const author = await actorOf(page.context());
  const db = appDatabase();

  // A repository whose changes need one approval, and a draft with a principle in it.
  const repository = await createRepository(db, author, {
    name: `Reviewed playbook ${run}`,
    reviewRequired: true,
  });
  const draft = await createDraft(db, author, { repositoryId: repository.id, title: 'Cash first' });
  await putDraftEntry(db, author, {
    repositoryId: repository.id,
    draftId: draft.id,
    entry: { typeId: 'hub.principle', data: { name: TEXT.principle, statement: TEXT.statement } },
  });
  await saveVersion(db, author, {
    repositoryId: repository.id,
    draftId: draft.id,
    message: 'Added the cash principle',
  });

  // An approver joins the organisation by accepting an invitation (the invitation screens are
  // WP-07's, tested there); their session then works in the author's organisation.
  const reviewerEmail = address('reviewer-4');
  const invitation = await inviteMember(db, author, {
    organizationId: author.orgId,
    email: reviewerEmail,
    role: 'approver',
  });
  const reviewer = await secondPerson(browser, 'Rhea Reviewer', reviewerEmail, `Rhea's own ${run}`);
  const signedIn = await getSignedInPerson(new Headers({ cookie: await cookieOf(reviewer.page) }));
  await acceptInvitation(
    db,
    { kind: 'user', id: signedIn!.userId, sessionToken: signedIn!.sessionToken },
    { invitationId: invitation.id },
  );
  expect((await actorOf(reviewer.context)).orgId).toBe(author.orgId);

  // The author asks for a review from the draft.
  await warmUp(page);
  await visit(page, `/repositories/${repository.id}/drafts/${draft.id}`);
  await page.getByRole('textbox', { name: 'Title', exact: true }).fill('Put cash first');
  await page.getByRole('button', { name: 'Ask for a review' }).click();
  await expect(page).toHaveURL(/\/changes\/\d+\?opened=1$/);
  const path = new URL(page.url()).pathname;
  await expect(page.getByRole('heading', { level: 2, name: /Put cash first/ })).toBeVisible();

  // The author can neither approve nor accept their own change request.
  await expect(
    page.getByText('You proposed these changes, so someone else must review them.'),
  ).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Approve these changes' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Send review' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Accept changes' })).toHaveCount(0);
  await expect(
    page.getByText(/Needs 1 approval more before it can be accepted/).first(),
  ).toBeVisible();

  // The reviewer approves, then accepts.
  const rpage = reviewer.page;
  await visit(rpage, `/repositories/${repository.id}/changes`);
  await rpage.getByRole('link', { name: /Put cash first/ }).click();
  await expect(rpage).toHaveURL(new RegExp(`${path}$`));
  await expect(rpage.getByRole('list', { name: 'Changes, entry by entry' })).toContainText(
    TEXT.principle,
  );
  await rpage.getByRole('radio', { name: 'Approve these changes' }).check();
  await rpage.getByRole('button', { name: 'Send review' }).click();
  await expect(rpage.getByText('You approved these changes.')).toBeVisible();
  await expect(rpage.getByRole('list', { name: 'Reviews' })).toContainText('Rhea Reviewer');
  await rpage.getByRole('button', { name: 'Accept changes' }).click();
  await expect(rpage).toHaveURL(/\?accepted=1$/);
  await expect(rpage.getByText('These changes are now part of the repository.')).toBeVisible();
  await expect(rpage.getByText('Accepted', { exact: true }).first()).toBeVisible();

  // The author's view now shows it accepted, and the repository holds the principle.
  await visit(page, path);
  await expect(page.getByText(/Accepted by Rhea Reviewer/)).toBeVisible();
  const main = await listEntries(db, author, { repositoryId: repository.id });
  expect(main.entries.map((e) => e.title)).toContain(TEXT.principle);
  await reviewer.context.close();
});
