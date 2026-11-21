/**
 * Fixes from the review after Wave 3 (docs/work-packages/review-after-wave-3.md), findings 1, 4
 * and 5. Each test failed before its fix.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createDraft,
  getDraft,
  getRepository,
  listEntries,
  publishDraft,
  putDraftEntry,
  saveVersion,
} from '../src/index.js';
import { expectHubError } from './fixtures.js';
import {
  createRepositoryHarness,
  principle,
  type RepositoryHarness,
} from './repositories-fixtures.js';

let h: RepositoryHarness;

beforeAll(async () => {
  h = await createRepositoryHarness();
});
afterAll(async () => {
  await h?.close();
});

const overview = (name: string) => ({
  typeId: 'hub.overview',
  data: { name, problem: 'Cash is tied up.', outcome: 'Cash is released.' },
});

describe('review finding 1: starting outside private needs the right to change visibility', () => {
  it('refuses an editor and an agent creating a public or shared repository', async () => {
    for (const visibility of ['public', 'shared'] as const) {
      await expectHubError(
        h.newRepository(h.org.editor, { name: `Editor ${visibility}`, visibility }),
        'FORBIDDEN',
      );
      await expectHubError(
        h.newRepository(await h.agentFor(h.org.editor), {
          name: `Agent ${visibility}`,
          visibility,
        }),
        'AGENT_NOT_ALLOWED',
      );
    }
  });

  it('lets an editor create a private repository, and an admin a public one', async () => {
    const own = await h.newRepository(h.org.editor, { name: 'Private by editor' });
    expect(own.visibility).toBe('private');
    const open = await h.newRepository(h.org.admin, {
      name: 'Public by admin',
      visibility: 'public',
    });
    expect(open.visibility).toBe('public');
    const seen = await getRepository(h.db, h.outside.viewer, { repositoryId: open.id });
    expect(seen.visibility).toBe('public');
  });

  it('still lets an operator create an industry pack, which can only be public', async () => {
    const pack = await h.newRepository(h.operator.editor, {
      name: 'Retail pack',
      kind: 'industry',
    });
    expect(pack.visibility).toBe('public');
  });
});

describe('review finding 4: repository rules apply to a merged main version', () => {
  it('refuses a second overview arriving through a merge, and changes nothing', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Two overviews' });
    const a = await createDraft(h.db, h.org.editor, { repositoryId: repo.id, title: 'A' });
    const b = await createDraft(h.db, h.org.editor, { repositoryId: repo.id, title: 'B' });
    for (const [draft, name] of [
      [a, 'Overview A'],
      [b, 'Overview B'],
    ] as const) {
      await putDraftEntry(h.db, h.org.editor, {
        repositoryId: repo.id,
        draftId: draft.id,
        entry: overview(name),
      });
      await saveVersion(h.db, h.org.editor, {
        repositoryId: repo.id,
        draftId: draft.id,
        message: name,
      });
    }
    await publishDraft(h.db, h.org.editor, { repositoryId: repo.id, draftId: a.id });
    const before = await listEntries(h.db, h.org.editor, { repositoryId: repo.id });

    await expectHubError(
      publishDraft(h.db, h.org.editor, { repositoryId: repo.id, draftId: b.id }),
      'SINGLETON_EXISTS',
    );
    const after = await listEntries(h.db, h.org.editor, { repositoryId: repo.id });
    expect(after.entries.filter((e) => e.typeId === 'hub.overview')).toHaveLength(1);
    expect(after.versionId).toBe(before.versionId);
  });

  it('still merges two drafts that together keep the rules', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Two principles' });
    const a = await createDraft(h.db, h.org.editor, { repositoryId: repo.id, title: 'A' });
    const b = await createDraft(h.db, h.org.editor, { repositoryId: repo.id, title: 'B' });
    for (const [draft, name] of [
      [a, 'Cash before profit'],
      [b, 'Price for value'],
    ] as const) {
      const spec = principle(name);
      await putDraftEntry(h.db, h.org.editor, {
        repositoryId: repo.id,
        draftId: draft.id,
        entry: { typeId: spec.typeId, data: spec.data },
      });
      await saveVersion(h.db, h.org.editor, {
        repositoryId: repo.id,
        draftId: draft.id,
        message: name,
      });
    }
    await publishDraft(h.db, h.org.editor, { repositoryId: repo.id, draftId: a.id });
    const merged = await publishDraft(h.db, h.org.editor, { repositoryId: repo.id, draftId: b.id });
    expect(merged.fastForward).toBe(false);
    const after = await listEntries(h.db, h.org.editor, { repositoryId: repo.id });
    expect(after.entries).toHaveLength(2);
  });
});

describe('review finding 5: putting an entry back unchanged leaves no unsaved change', () => {
  it('keeps the draft able to save and publish', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Unchanged entry' });
    const spec = principle('Cash before profit');
    const written = await h.write(h.org.editor, repo.id, [spec]);
    const entryId = written.entryIds[0]!;
    const draft = await createDraft(h.db, h.org.editor, { repositoryId: repo.id, title: 'Tidy' });

    const same = await putDraftEntry(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: draft.id,
      entryId,
      entry: { typeId: spec.typeId, data: spec.data },
    });
    expect(same.change).toBe('unchanged');
    expect(
      (await getDraft(h.db, h.org.editor, { repositoryId: repo.id, draftId: draft.id }))
        .pendingChanges,
    ).toEqual([]);

    // Changed, then changed back: the unsaved change goes away again.
    await putDraftEntry(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: draft.id,
      entryId,
      entry: { typeId: spec.typeId, data: { ...spec.data, name: 'Cash first' } },
    });
    expect(
      (await getDraft(h.db, h.org.editor, { repositoryId: repo.id, draftId: draft.id }))
        .pendingChanges,
    ).toHaveLength(1);
    await putDraftEntry(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: draft.id,
      entryId,
      entry: { typeId: spec.typeId, data: spec.data },
    });
    expect(
      (await getDraft(h.db, h.org.editor, { repositoryId: repo.id, draftId: draft.id }))
        .pendingChanges,
    ).toEqual([]);

    // A real change still saves and publishes.
    await putDraftEntry(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: draft.id,
      entryId,
      entry: { typeId: spec.typeId, data: { ...spec.data, name: 'Cash first' } },
    });
    await saveVersion(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: draft.id,
      message: 'Renamed',
    });
    await publishDraft(h.db, h.org.editor, { repositoryId: repo.id, draftId: draft.id });
  });
});
