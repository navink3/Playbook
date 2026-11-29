/**
 * Fixtures for the collaboration browser tests: people sign up through the screens (with
 * history-fixtures' signUpWithOrganisation), then playbooks, releases, forks and customisations are
 * made through the @playbook/core services as those people, using the session cookie the browser holds.
 * Nothing here touches the database except through core.
 */
import { randomBytes } from 'node:crypto';
import type { Actor } from '@playbook/contracts';
import {
  appDatabase,
  createDraft,
  createRelease,
  createRepository,
  deleteDraft,
  forkRepository,
  listEntries,
  listReleases,
  publishDraft,
  putDraftEntry,
  saveVersion,
} from '@playbook/core';

export const run = randomBytes(4).toString('hex');

/** A unique address: Mailpit and the database are shared with other runs and other agents. */
export function address(label: string): string {
  return `wp18-e2e-${label}-${run}@example.test`;
}

export const TEXT = {
  principle: 'Cash before profit',
  statement: 'Fix the cash cycle before chasing margin.',
  statementByAuthor: 'Fix the cash cycle first, then look at margin every quarter.',
  statementByCompany: 'Fix the cash cycle before chasing margin, starting with our top accounts.',
  rule: 'Chase overdue invoices',
  when: 'An invoice is 30 days overdue.',
  then: "Call the customer's finance team.",
  thenByAuthor: "Call the customer's finance team every Monday until it is paid.",
  thenByCompany: "Call the customer's finance team and copy the account manager.",
  metric: 'Days sales outstanding',
  definition: 'Average number of days taken to collect payment after invoicing.',
};

type Put = (typeId: string, data: Record<string, unknown>, entryId?: string) => Promise<string>;

/**
 * Makes changes in a new draft, saves them as one version and publishes it to the repository's
 * main version, then closes the draft. Returns what `change` returns.
 */
export async function changeRepository<T>(
  actor: Actor,
  repositoryId: string,
  message: string,
  change: (put: Put, draftId: string) => Promise<T>,
): Promise<T> {
  const db = appDatabase();
  const draft = await createDraft(db, actor, { repositoryId, title: message });
  const put: Put = async (typeId, data, entryId) =>
    (
      await putDraftEntry(db, actor, {
        repositoryId,
        draftId: draft.id,
        ...(entryId ? { entryId } : {}),
        entry: { typeId, data },
      })
    ).entryId;
  const out = await change(put, draft.id);
  await saveVersion(db, actor, { repositoryId, draftId: draft.id, message });
  await publishDraft(db, actor, { repositoryId, draftId: draft.id });
  await deleteDraft(db, actor, { repositoryId, draftId: draft.id });
  return out;
}

export interface Playbook {
  repositoryId: string;
  name: string;
  entryIds: { principle: string; rule: string };
}

/** A public playbook with a principle and a decision rule, released as 1.0. */
export async function publishPlaybook(
  actor: Actor,
  options: { name: string; acceptsContributions?: boolean },
): Promise<Playbook> {
  const db = appDatabase();
  const repository = await createRepository(db, actor, {
    name: options.name,
    summary: 'How to free up working capital.',
    visibility: 'public',
    ...(options.acceptsContributions ? { acceptsContributions: true } : {}),
  });
  const entryIds = await changeRepository(actor, repository.id, 'First playbook', async (put) => ({
    principle: await put('hub.principle', { name: TEXT.principle, statement: TEXT.statement }),
    rule: await put('hub.decision-rule', { name: TEXT.rule, when: TEXT.when, then: TEXT.then }),
  }));
  await releaseMain(actor, repository.id, '1.0', 'First release.');
  return { repositoryId: repository.id, name: options.name, entryIds };
}

/** Publishes the repository's main version as a release. */
export async function releaseMain(
  actor: Actor,
  repositoryId: string,
  version: string,
  notes: string,
) {
  await createRelease(appDatabase(), actor, { repositoryId, version, notes });
}

/**
 * The author's release 1.1: the principle's statement changed (the company also changes it, so
 * they overlap), the rule's instruction changed, and a new metric.
 */
export async function releaseConflictingUpdate(actor: Actor, playbook: Playbook): Promise<void> {
  await changeRepository(
    actor,
    playbook.repositoryId,
    'Quarterly margin, weekly chasing',
    async (put) => {
      await put(
        'hub.principle',
        { name: TEXT.principle, statement: TEXT.statementByAuthor },
        playbook.entryIds.principle,
      );
      await put(
        'hub.decision-rule',
        { name: TEXT.rule, when: TEXT.when, then: TEXT.thenByAuthor },
        playbook.entryIds.rule,
      );
      await put('hub.metric', { name: TEXT.metric, definition: TEXT.definition });
    },
  );
  await releaseMain(actor, playbook.repositoryId, '1.1', 'Quarterly margin and weekly chasing.');
}

/** Forks release 1.0 into the actor's organisation, accepting the licence. */
export async function forkRelease(actor: Actor, playbook: Playbook): Promise<string> {
  const db = appDatabase();
  const [release] = (await listReleases(db, actor, { repositoryId: playbook.repositoryId })).filter(
    (r) => r.version === '1.0',
  );
  const fork = await forkRepository(db, actor, {
    repositoryId: playbook.repositoryId,
    releaseId: release!.id,
    acceptLicence: true,
  });
  return fork.id;
}

/** The fork's own change: the principle's statement, which the author also changes in 1.1. */
export async function customisePrinciple(actor: Actor, forkId: string, playbook: Playbook) {
  await changeRepository(actor, forkId, 'Our own emphasis', (put) =>
    put(
      'hub.principle',
      { name: TEXT.principle, statement: TEXT.statementByCompany },
      playbook.entryIds.principle,
    ),
  );
}

/** The entries of a repository's main version, by title, with their data. */
export async function entriesByTitle(
  actor: Actor,
  repositoryId: string,
): Promise<{ versionId: string; byTitle: Map<string, Record<string, unknown>> }> {
  const listing = await listEntries(appDatabase(), actor, { repositoryId });
  return {
    versionId: listing.versionId,
    byTitle: new Map(listing.entries.map((e) => [e.title, e.data])),
  };
}
