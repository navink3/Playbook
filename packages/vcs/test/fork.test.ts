import type { Commit, Entry } from '@hub/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  copyRelease,
  createRef,
  entryHistory,
  hashEntry,
  listHistory,
  openRepository,
  putDraftChange,
  readVersion,
  saveDraft,
} from '../src/index.js';
import {
  PRIVATE_TYPE,
  commitState,
  createHarness,
  draftName,
  entry,
  expectHubError,
  isCompanyPrivate,
  provenanceFor,
  type Harness,
  type Member,
} from './fixtures.js';

describe('copyRelease and forks', () => {
  let h: Harness;
  let author: Member;
  let company: Member;

  beforeAll(async () => {
    h = await createHarness();
    author = await h.createMember();
    company = await h.createMember();
  });
  afterAll(async () => {
    await h?.close();
  });

  const principle = entry({ title: 'Price for value' });
  const step = entry({ title: 'Interview five customers' }, 'playbook.step');
  const privateNote = entry({ note: 'Our real margins' }, PRIVATE_TYPE);

  /**
   * A public source repository with an earlier version holding a company-private note and an
   * older principle, and a release that changed the principle, added a step and dropped the note.
   */
  async function releasedSource(): Promise<{
    sourceId: string;
    earlier: Commit;
    release: Commit;
    newPrinciple: Entry;
  }> {
    const sourceId = await h.createRepository(author, { visibility: 'public' });
    const newPrinciple = { ...principle, data: { title: 'Price for value, not cost' } };
    const { earlier, release } = await h.as(author, async (tx) => {
      const scope = await openRepository(tx, sourceId);
      const earlier = await commitState(
        tx,
        scope,
        author.actor,
        [principle, privateNote],
        [],
        'Earlier',
      );
      const release = await commitState(
        tx,
        scope,
        author.actor,
        [newPrinciple, step],
        [earlier.id],
        'Release',
      );
      await createRef(tx, scope, { name: 'main', commitId: release.id });
      return { earlier, release };
    });
    await h.markReleased(sourceId, release.id);
    return { sourceId, earlier, release, newPrinciple };
  }

  async function rowsOf(repositoryId: string) {
    const commits = await h.owner.query<{ id: string; published: boolean }>(
      `select id, published from commits where repository_id = $1`,
      [repositoryId],
    );
    const objects = await h.owner.query<{
      hash: string;
      kind: string;
      company_private: boolean;
      published: boolean;
      org_id: string;
    }>(
      `select hash, kind, company_private, published, org_id from objects where repository_id = $1`,
      [repositoryId],
    );
    return { commits: commits.rows, objects: objects.rows };
  }

  it('acceptance 6: copyRelease copies the release commit, tree and knowledge entries only', async () => {
    const { sourceId, earlier, release, newPrinciple } = await releasedSource();
    const forkId = await h.createRepository(company);

    const copied = await h.as(company, async (tx) =>
      copyRelease(
        tx,
        await openRepository(tx, sourceId),
        await openRepository(tx, forkId),
        release.id,
      ),
    );
    expect(copied).toEqual(release);

    const { commits, objects } = await rowsOf(forkId);
    // No earlier commit: only the release, with its parents recorded but not copied.
    expect(commits).toEqual([{ id: release.id, published: false }]);
    expect(copied.parents).toEqual([earlier.id]);
    // Its tree and its two knowledge entries, owned by the forking organisation, unpublished.
    const hashes = objects.map((o) => o.hash).sort();
    expect(hashes).toEqual([release.tree, hashEntry(newPrinciple), hashEntry(step)].sort());
    for (const o of objects)
      expect(o).toMatchObject({ company_private: false, published: false, org_id: company.orgId });
    // No company-private entry and no earlier entry version arrived.
    expect(hashes).not.toContain(hashEntry(privateNote));
    expect(hashes).not.toContain(hashEntry(principle));
    expect(hashes).not.toContain(earlier.tree);

    // The fork reads the release exactly as the source does.
    const [inSource, inFork] = await Promise.all([
      h.as(author, (tx) => readVersion(tx, sourceId, release.id)),
      h.as(company, (tx) => readVersion(tx, forkId, release.id)),
    ]);
    expect(inFork).toEqual(inSource);

    // Copying again (as an update would) adds nothing.
    await h.as(company, async (tx) =>
      copyRelease(
        tx,
        await openRepository(tx, sourceId),
        await openRepository(tx, forkId),
        release.id,
      ),
    );
    const again = await rowsOf(forkId);
    expect(again.commits).toHaveLength(1);
    expect(again.objects).toHaveLength(3);
  });

  it('copyRelease refuses a release holding a company-private entry, and anything unreleased', async () => {
    const sourceId = await h.createRepository(author);
    const forkId = await h.createRepository(author);
    const { withPrivate, unreleased } = await h.as(author, async (tx) => {
      const scope = await openRepository(tx, sourceId);
      const withPrivate = await commitState(tx, scope, author.actor, [principle, privateNote]);
      const unreleased = await commitState(tx, scope, author.actor, [principle], [withPrivate.id]);
      return { withPrivate, unreleased };
    });
    await h.markReleased(sourceId, withPrivate.id);

    await expectHubError(
      h.as(author, async (tx) =>
        copyRelease(
          tx,
          await openRepository(tx, sourceId),
          await openRepository(tx, forkId),
          withPrivate.id,
        ),
      ),
      'VISIBILITY_NOT_ALLOWED',
    );
    await expectHubError(
      h.as(author, async (tx) =>
        copyRelease(
          tx,
          await openRepository(tx, sourceId),
          await openRepository(tx, forkId),
          unreleased.id,
        ),
      ),
      'NOT_FOUND',
    );
    await expectHubError(
      h.as(author, async (tx) => {
        const scope = await openRepository(tx, sourceId);
        return copyRelease(tx, scope, scope, withPrivate.id);
      }),
      'VALIDATION_FAILED',
    );
    const { commits, objects } = await rowsOf(forkId);
    expect(commits).toEqual([]);
    expect(objects).toEqual([]);
  });

  it('acceptance 7: history of a forked repository starts at the copied release without error', async () => {
    const { sourceId, earlier, release, newPrinciple } = await releasedSource();
    const forkId = await h.createRepository(company);
    const draft = draftName();
    const adapted = { ...newPrinciple, data: { title: 'Price for value in our market' } };

    const local = await h.as(company, async (tx) => {
      const fork = await openRepository(tx, forkId);
      await copyRelease(tx, await openRepository(tx, sourceId), fork, release.id);
      await createRef(tx, fork, { name: 'main', commitId: release.id });

      // Straight after the fork: history is the release alone.
      for (const mode of ['first-parent', 'full'] as const) {
        const history = await listHistory(tx, forkId, { ref: 'main' }, { mode });
        expect(history.commits.map((c) => c.id)).toEqual([release.id]);
        expect(history.missingParents).toEqual([earlier.id]);
      }
      const principleHistory = await entryHistory(tx, forkId, { ref: 'main' }, newPrinciple.id);
      expect(principleHistory.map((v) => [v.commit.id, v.change])).toEqual([[release.id, 'added']]);

      // The company adapts it in a draft and saves a version on top.
      await createRef(tx, fork, { name: draft, commitId: release.id, ownerUserId: company.userId });
      await putDraftChange(tx, fork, {
        refName: draft,
        entryId: adapted.id,
        entry: adapted,
        provenance: provenanceFor(adapted.id),
        updatedBy: company.userId,
      });
      return saveDraft(tx, fork, {
        refName: draft,
        author: company.actor,
        message: 'Adapted to our market',
        isCompanyPrivate,
      });
    });

    await h.as(company, async (tx) => {
      for (const mode of ['first-parent', 'full'] as const) {
        const history = await listHistory(tx, forkId, { ref: draft }, { mode });
        expect(history.commits.map((c) => c.id)).toEqual([local.id, release.id]);
        expect(history.missingParents).toEqual([earlier.id]);
      }
      const principleHistory = await entryHistory(tx, forkId, { ref: draft }, newPrinciple.id);
      expect(principleHistory.map((v) => [v.commit.id, v.change])).toEqual([
        [local.id, 'changed'],
        [release.id, 'added'],
      ]);
      const stepHistory = await entryHistory(tx, forkId, { ref: draft }, step.id);
      expect(stepHistory.map((v) => v.commit.id)).toEqual([release.id]);
    });
  });
});
