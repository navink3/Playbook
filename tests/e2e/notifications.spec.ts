/**
 * Browser test: a release published on screen reaches the inbox of the company that forked it and,
 * by email with a working link, a colleague who watches the repository. The repository and the fork
 * are made through @playbook/core as the people signed in in each browser, as the history tests do; the
 * watching, the settings and the release are done on screen.
 */
import { createRequire } from 'node:module';
import { test, type Browser, type Page } from '@playwright/test';
import { findBannedTerms } from '@playbook/contracts';
import {
  acceptInvitation,
  appDatabase,
  createDraft,
  createRelease,
  createRepository,
  forkRepository,
  getSignedInPerson,
  inviteMember,
  publishDraft,
  putDraftEntry,
  saveVersion,
} from '@playbook/core';
import { actorOf, expect, run, signUpWithOrganisation, visit } from './history-fixtures.js';
import { confirmSignUp } from './email-confirmation.js';

const PASSWORD = 'a long browser test password';
const MAILPIT_URL = `http://${process.env.SMTP_HOST || 'localhost'}:8025`;

/** A unique address: Mailpit and the database are shared with other runs. */
function address(label: string): string {
  return `wp20-e2e-${label}-${run}@example.test`;
}

async function newPage(browser: Browser): Promise<Page> {
  return (await browser.newContext()).newPage();
}

/** Signs a new person up through the screens, without creating an organisation. */
async function signUp(page: Page, name: string, email: string) {
  await visit(page, '/sign-up');
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Work email address').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await confirmSignUp(page, email, PASSWORD);
  await expect(page).toHaveURL(/\/organisations\/new$/);
}

async function cookieOf(page: Page): Promise<string> {
  return (await page.context().cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
}

/** The newest email to the address, waiting for it to arrive. */
async function emailTo(to: string): Promise<{ subject: string; text: string }> {
  const deadline = Date.now() + 30_000;
  for (;;) {
    const search = await fetch(
      `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`,
    );
    const found = (await search.json()) as {
      messages: { ID: string; Subject: string; To: { Address: string }[] }[];
    };
    const message = found.messages.find(
      (m) =>
        m.To.some((t) => t.Address.toLowerCase() === to.toLowerCase()) &&
        !m.Subject.toLowerCase().includes('invit'),
    );
    if (message) {
      const full = (await (await fetch(`${MAILPIT_URL}/api/v1/message/${message.ID}`)).json()) as {
        Subject: string;
        Text: string;
      };
      return { subject: full.Subject, text: full.Text };
    }
    if (Date.now() > deadline) throw new Error(`No email arrived for ${to}`);
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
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

test("A release reaches the fork's inbox and, by email with a working link, a watcher", async ({
  browser,
}) => {
  test.setTimeout(600_000);
  const db = appDatabase();
  const name = `Pricing playbook ${run}`;

  // The publisher, with a public playbook released as 1.0.
  const publisher = await newPage(browser);
  await signUpWithOrganisation(publisher, 'Pat Publisher', address('publisher'), `Source ${run}`);
  const owner = await actorOf(publisher.context());
  const repository = await createRepository(db, owner, { name, visibility: 'public' });
  const draft = await createDraft(db, owner, { repositoryId: repository.id, title: 'First' });
  await putDraftEntry(db, owner, {
    repositoryId: repository.id,
    draftId: draft.id,
    entry: {
      typeId: 'hub.principle',
      data: { name: 'Price on value', statement: 'Charge for outcomes.' },
    },
  });
  await saveVersion(db, owner, {
    repositoryId: repository.id,
    draftId: draft.id,
    message: 'First',
  });
  await publishDraft(db, owner, { repositoryId: repository.id, draftId: draft.id });
  const r10 = await createRelease(db, owner, { repositoryId: repository.id, version: '1.0' });
  // A change since 1.0, for release 1.1 to carry.
  const second = await createDraft(db, owner, { repositoryId: repository.id, title: 'Second' });
  await putDraftEntry(db, owner, {
    repositoryId: repository.id,
    draftId: second.id,
    entry: {
      typeId: 'hub.principle',
      data: { name: 'Review prices quarterly', statement: 'Look at every price each quarter.' },
    },
  });
  await saveVersion(db, owner, {
    repositoryId: repository.id,
    draftId: second.id,
    message: 'Second',
  });
  await publishDraft(db, owner, { repositoryId: repository.id, draftId: second.id });

  // A colleague of the publisher joins as a viewer.
  const watcherEmail = address('watcher');
  const watcher = await newPage(browser);
  await signUp(watcher, 'Wren Watcher', watcherEmail);
  const invitation = await inviteMember(db, owner, {
    organizationId: owner.orgId,
    email: watcherEmail,
    role: 'viewer',
  });
  const person = await getSignedInPerson(new Headers({ cookie: await cookieOf(watcher) }));
  await acceptInvitation(db, { kind: 'user', id: person!.userId }, { invitationId: invitation.id });

  // Another company forks release 1.0.
  const forker = await newPage(browser);
  await signUpWithOrganisation(forker, 'Fran Forker', address('forker'), `Fork ${run}`);
  const fork = await forkRepository(db, await actorOf(forker.context()), {
    repositoryId: repository.id,
    releaseId: r10.id,
    acceptLicence: true,
  });

  // The colleague watches the repository from its frame, and asks for emails about releases.
  await visit(watcher, `/repositories/${repository.id}`);
  await watcher.waitForLoadState('networkidle');
  await watcher.getByRole('button', { name: 'Watch', exact: true }).click();
  await expect(watcher.getByRole('button', { name: 'Stop watching' })).toBeVisible();
  await visit(watcher, '/inbox');
  await expect(watcher.getByRole('heading', { level: 1, name: 'Inbox' })).toBeVisible();
  await expect(watcher.getByText('Nothing needs your attention')).toBeVisible();
  await watcher.waitForLoadState('networkidle');
  const releasesByEmail = watcher.getByRole('checkbox', { name: 'New releases: by email' });
  await expect(releasesByEmail).not.toBeChecked();
  await expect(
    watcher.getByRole('checkbox', { name: 'New releases: in your inbox' }),
  ).toBeChecked();
  await releasesByEmail.check();
  await watcher.getByRole('button', { name: 'Save notification settings' }).click();
  await expect(watcher.getByText('Your notification settings are saved.')).toBeVisible();
  expect(await axeViolations(watcher)).toEqual([]);

  // The publisher releases 1.1 on screen.
  await visit(publisher, `/repositories/${repository.id}/releases/new`);
  await publisher.waitForLoadState('networkidle');
  await publisher.getByLabel('Release number').fill('1.1');
  await publisher.getByLabel('Release notes').fill('Sharper pricing rules.');
  await publisher.getByRole('button', { name: 'Publish release' }).click();
  await expect(publisher.getByText('Release 1.1 is published.')).toBeVisible();

  // The forking company's inbox has the update, linking to its fork's updates.
  await visit(forker, '/inbox');
  const forkItem = forker.getByRole('link', { name: `Update available: ${name} 1.1` });
  await expect(forkItem).toBeVisible();
  await expect(forkItem).toHaveAttribute('href', `/repositories/${fork.id}/updates`);
  await expect(forker.getByText('1 unread notification.')).toBeVisible();
  const forkEmail = await emailTo(address('forker'));
  expect(forkEmail.subject).toBe(`Update available: ${name} 1.1`);
  expect(forkEmail.text).toContain(`/repositories/${fork.id}/updates`);

  // The watcher's email links to the repository's releases, and the link works.
  const email = await emailTo(watcherEmail);
  expect(email.subject).toBe(`${name} 1.1 published`);
  const link = /(https?:\/\/\S+\/repositories\/\S+\/releases)/.exec(email.text)?.[1];
  expect(link).toBeDefined();
  await watcher.goto(link!);
  await expect(watcher.getByRole('heading', { level: 2, name: 'Release 1.1' })).toBeVisible();
  await expect(watcher.getByText('Sharper pricing rules.')).toBeVisible();

  // In the watcher's inbox, then marked as read.
  await visit(watcher, '/inbox');
  await expect(watcher.getByRole('link', { name: `${name} 1.1 published` })).toBeVisible();
  await watcher.getByRole('button', { name: `Mark "${name} 1.1 published" as read` }).click();
  await expect(watcher.getByText('Nothing unread.')).toBeVisible();
  expect(findBannedTerms(await productText(watcher))).toEqual([]);
  expect(await axeViolations(watcher)).toEqual([]);

  // The publisher, who acted, is not told about their own release.
  await visit(publisher, '/inbox');
  await expect(publisher.getByText('Nothing needs your attention')).toBeVisible();
});
