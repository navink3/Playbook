/**
 * Fixtures for the fork tests, on the repository harness: a source playbook published by one
 * organisation (h.org), forked and customised by another (h.outside). Everything runs through the
 * core services as hub_app.
 */
import type { Actor, Release, Visibility } from '@playbook/contracts';
import {
  createDraft,
  createRelease,
  forkRepository,
  listEntries,
  publishDraft,
  putDraftEntry,
  removeDraftEntry,
  saveVersion,
  type EntryView,
  type RepositoryDetails,
} from '../src/index.js';
import type { RepositoryHarness } from './repositories-fixtures.js';

export interface EntryData {
  typeId: string;
  data: Record<string, unknown>;
}

export const principle = (name: string, statement: string): EntryData => ({
  typeId: 'hub.principle',
  data: { name, statement },
});

export const step = (name: string, instructions: string, responsibleRole: string): EntryData => ({
  typeId: 'hub.step',
  data: { name, instructions, responsibleRole },
});

/** Puts and removes entries in one new draft, saves it and applies it to the main version. */
export async function edit(
  h: RepositoryHarness,
  actor: Actor,
  repositoryId: string,
  changes: { put?: (EntryData & { entryId?: string })[]; remove?: string[] },
  message = 'Edited entries',
): Promise<string[]> {
  const draft = await createDraft(h.db, actor, { repositoryId, title: message });
  const ids: string[] = [];
  for (const spec of changes.put ?? []) {
    const out = await putDraftEntry(h.db, actor, {
      repositoryId,
      draftId: draft.id,
      ...(spec.entryId ? { entryId: spec.entryId } : {}),
      entry: { typeId: spec.typeId, data: spec.data },
    });
    ids.push(out.entryId);
  }
  for (const entryId of changes.remove ?? [])
    await removeDraftEntry(h.db, actor, { repositoryId, draftId: draft.id, entryId });
  await saveVersion(h.db, actor, { repositoryId, draftId: draft.id, message });
  await publishDraft(h.db, actor, { repositoryId, draftId: draft.id });
  return ids;
}

/** The source's three entries at 1.0. */
export interface SourceIds {
  /** A principle: Cash first. */
  p: string;
  /** A step: Review prices. */
  s: string;
  /** A principle: Margin. */
  q: string;
}

export interface Source {
  repository: RepositoryDetails;
  ids: SourceIds;
  r10: Release;
}

/** A playbook by h.org with three entries and release 1.0. */
export async function publishSource(
  h: RepositoryHarness,
  options: { visibility?: Visibility; name?: string } = {},
): Promise<Source> {
  const repository = await h.newRepository(h.org.owner, {
    name: options.name ?? 'Working capital playbook',
    visibility: options.visibility ?? 'public',
    licence: 'cc-by-4.0',
  });
  const [p, s, q] = await edit(h, h.org.editor, repository.id, {
    put: [
      principle('Cash first', 'Fix the cash cycle first.'),
      step('Review prices', 'Review every price each quarter.', 'Finance lead'),
      principle('Margin', 'Protect the margin.'),
    ],
  });
  const r10 = await createRelease(h.db, h.org.approver, {
    repositoryId: repository.id,
    version: '1.0',
    notes: 'First release',
  });
  return { repository, ids: { p: p!, s: s!, q: q! }, r10 };
}

export async function release(h: RepositoryHarness, source: Source, version: string) {
  return createRelease(h.db, h.org.approver, {
    repositoryId: source.repository.id,
    version,
    notes: `Release ${version}`,
  });
}

/** h.outside forks release 1.0. */
export function fork(h: RepositoryHarness, source: Source, actor: Actor = h.outside.editor) {
  return forkRepository(h.db, actor, {
    repositoryId: source.repository.id,
    releaseId: source.r10.id,
    acceptLicence: true,
  });
}

/**
 * The company's customisations: its own statement for "Cash first", its own owner for the step,
 * a principle of its own, and "Margin" removed.
 */
export async function customise(h: RepositoryHarness, forkId: string, ids: SourceIds) {
  const [, , x] = await edit(
    h,
    h.outside.editor,
    forkId,
    {
      put: [
        { entryId: ids.p, ...principle('Cash first', 'Fix the cash cycle first, our way.') },
        {
          entryId: ids.s,
          ...step('Review prices', 'Review every price each quarter.', 'Head of commercial'),
        },
        principle('Our own rule', 'Never discount in the last week of a quarter.'),
      ],
      remove: [ids.q],
    },
    'Fitted to our company',
  );
  return { x: x! };
}

/** Entries of a repository at main, by id, as the actor sees them. */
export async function entriesById(
  h: RepositoryHarness,
  actor: Actor,
  repositoryId: string,
): Promise<Map<string, EntryView>> {
  const { entries } = await listEntries(h.db, actor, { repositoryId });
  return new Map(entries.map((e) => [e.id, e]));
}

/** Row counts of a fork's versioned content, read as the owner (no row-level security). */
export async function contentCounts(h: RepositoryHarness, repositoryId: string) {
  const one = async (table: string) =>
    Number(
      (
        await h.owner.query<{ n: string }>(
          `select count(*)::text as n from ${table} where repository_id = $1`,
          [repositoryId],
        )
      ).rows[0]!.n,
    );
  return { commits: await one('commits'), objects: await one('objects') };
}
