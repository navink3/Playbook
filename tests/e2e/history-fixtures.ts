/**
 * Fixtures for the history browser tests: people sign up through the screens, then their
 * repositories and versions are made through the @playbook/core services as that person, using the
 * session cookie the browser holds. Nothing here touches the database except through core.
 */
import { randomBytes } from 'node:crypto';
import { expect as baseExpect, type BrowserContext, type Page } from '@playwright/test';
import type { Actor, Visibility } from '@playbook/contracts';
import {
  appDatabase,
  createDraft,
  createRelease,
  createRepository,
  getActor,
  publishDraft,
  putDraftEntry,
  removeDraftEntry,
  saveVersion,
} from '@playbook/core';
import { confirmSignUp } from './email-confirmation.js';

/** The development server compiles each screen on first visit, which can take a while. */
export const expect = baseExpect.configure({ timeout: 60_000 });

export const run = randomBytes(4).toString('hex');
const PASSWORD = 'a long browser test password';

/** A unique address: Mailpit and the database are shared with other runs. */
export function address(label: string): string {
  return `wp13-e2e-${label}-${run}@example.test`;
}

/**
 * Opens a screen. The development server compiles screens on first visit and can reload the page
 * while it does, which aborts a navigation; try again then.
 */
export async function visit(page: Page, path: string) {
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

/** Signs a new person up through the screens and creates their organisation. */
export async function signUpWithOrganisation(
  page: Page,
  name: string,
  email: string,
  organisation: string,
) {
  await visit(page, '/sign-up');
  await page.getByLabel('Your name').fill(name);
  await page.getByLabel('Work email address').fill(email);
  await page.getByLabel('Password').fill(PASSWORD);
  await page.getByRole('button', { name: 'Create account' }).click();
  await confirmSignUp(page, email, PASSWORD);
  await expect(page).toHaveURL(/\/organisations\/new$/);
  await expect(page.getByRole('heading', { level: 1, name: 'New organisation' })).toBeVisible();
  await page.waitForLoadState('networkidle');
  await page.getByLabel('Organisation name').fill(organisation);
  await expect(page.getByLabel('Organisation name')).toHaveValue(organisation);
  await page.getByRole('button', { name: 'Create organisation' }).click();
  // The form stays put when it refuses something (an address already taken, for example): say what.
  const refusal = page.getByRole('main').locator('[role="alert"], [id$="-error"], [id$="-issues"]');
  await expect
    .poll(
      async () => {
        if (/\/settings$/.test(page.url())) return 'done';
        if (await refusal.count()) return `refused: ${(await refusal.allInnerTexts()).join(' ')}`;
        return 'waiting';
      },
      { timeout: 60_000 },
    )
    .toBe('done');
}

/** The actor for the person signed in in a browser context, from its session cookie. */
export async function actorOf(context: BrowserContext): Promise<Actor> {
  const cookie = (await context.cookies()).map((c) => `${c.name}=${c.value}`).join('; ');
  const actor = await getActor(new Headers({ cookie }));
  if (!actor) throw new Error('The browser is not signed in with an organisation.');
  return actor;
}

/** What one entry should show at a version: its title and text that must appear. */
export interface ExpectedEntry {
  title: string;
  text: string[];
}

export interface SavedState {
  versionId: string;
  message: string;
  entries: ExpectedEntry[];
}

export interface RepositoryWithHistory {
  repositoryId: string;
  name: string;
  entryIds: { principle: string; metric: string; rule: string };
  /** The five saved versions, oldest first. */
  versions: SavedState[];
  /** Every title that appears in some version. */
  titles: string[];
}

const PRINCIPLE = 'Cash before profit';
const METRIC = 'Days sales outstanding';
const RULE = 'Chase overdue invoices';
const RULE_RENAMED = 'Chase overdue invoices weekly';

export const TEXT = {
  statement1: 'Fix the cash cycle before chasing margin.',
  statement2: 'Fix the cash cycle first, then chase margin.',
  rationale: 'A business that runs out of cash never gets to enjoy its margin.',
  definition: 'Average number of days taken to collect payment after invoicing.',
  when: 'An invoice is 30 days overdue.',
  then1: "Call the customer's finance team.",
  then2: "Call the customer's finance team every Monday until it is paid.",
};

/**
 * A repository with five saved versions, each published to the main version, and releases 1.0
 * (at the third) and 1.1 (at the fifth):
 * 1. adds a principle and a metric;
 * 2. changes the principle and gives its rationale;
 * 3. adds a decision rule (release 1.0);
 * 4. removes the metric;
 * 5. renames the rule and changes what it says to do (release 1.1).
 */
export async function repositoryWithFiveVersions(
  actor: Actor,
  options: { name: string; visibility?: Visibility },
): Promise<RepositoryWithHistory> {
  const db = appDatabase();
  const repository = await createRepository(db, actor, {
    name: options.name,
    summary: 'How to free up working capital.',
    ...(options.visibility ? { visibility: options.visibility } : {}),
  });
  const repositoryId = repository.id;
  const draft = await createDraft(db, actor, { repositoryId, title: 'Working capital' });
  const draftId = draft.id;
  const versions: SavedState[] = [];

  async function save(message: string, entries: ExpectedEntry[]): Promise<string> {
    const saved = await saveVersion(db, actor, { repositoryId, draftId, message });
    await publishDraft(db, actor, { repositoryId, draftId });
    versions.push({ versionId: saved.version.id, message, entries });
    return saved.version.id;
  }
  const put = async (typeId: string, data: Record<string, unknown>, entryId?: string) =>
    (
      await putDraftEntry(db, actor, {
        repositoryId,
        draftId,
        ...(entryId ? { entryId } : {}),
        entry: { typeId, data },
      })
    ).entryId;

  const principle = await put('hub.principle', { name: PRINCIPLE, statement: TEXT.statement1 });
  const metric = await put('hub.metric', { name: METRIC, definition: TEXT.definition });
  await save('Added the first principle and metric', [
    { title: PRINCIPLE, text: [TEXT.statement1] },
    { title: METRIC, text: [TEXT.definition] },
  ]);

  await put(
    'hub.principle',
    { name: PRINCIPLE, statement: TEXT.statement2, rationale: TEXT.rationale },
    principle,
  );
  await save('Sharpened the principle', [
    { title: PRINCIPLE, text: [TEXT.statement2, TEXT.rationale] },
    { title: METRIC, text: [TEXT.definition] },
  ]);

  const rule = await put('hub.decision-rule', { name: RULE, when: TEXT.when, then: TEXT.then1 });
  const third = await save('Added the rule for chasing invoices', [
    { title: PRINCIPLE, text: [TEXT.statement2, TEXT.rationale] },
    { title: METRIC, text: [TEXT.definition] },
    { title: RULE, text: [TEXT.when, TEXT.then1] },
  ]);
  await createRelease(db, actor, {
    repositoryId,
    version: '1.0',
    notes: 'First release: one principle, one metric and one rule.',
    versionId: third,
  });

  await removeDraftEntry(db, actor, { repositoryId, draftId, entryId: metric });
  await save('Took out the collection metric', [
    { title: PRINCIPLE, text: [TEXT.statement2, TEXT.rationale] },
    { title: RULE, text: [TEXT.when, TEXT.then1] },
  ]);

  await put('hub.decision-rule', { name: RULE_RENAMED, when: TEXT.when, then: TEXT.then2 }, rule);
  const fifth = await save('Made the chasing rule weekly', [
    { title: PRINCIPLE, text: [TEXT.statement2, TEXT.rationale] },
    { title: RULE_RENAMED, text: [TEXT.when, TEXT.then2] },
  ]);
  await createRelease(db, actor, {
    repositoryId,
    version: '1.1',
    notes: 'The chasing rule now runs every week.',
    versionId: fifth,
  });

  return {
    repositoryId,
    name: options.name,
    entryIds: { principle, metric, rule },
    versions,
    titles: [PRINCIPLE, METRIC, RULE, RULE_RENAMED],
  };
}
