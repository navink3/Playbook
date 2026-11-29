/**
 * Fork and update from source (FORK_RULES, UPDATE_RULES). A source playbook is published by one
 * organisation (h.org) and forked by another (h.outside).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema, withActor } from '@playbook/db';
import {
  addShare,
  applyUpdate,
  forkRepository,
  getEntry,
  getForkSource,
  getRepository,
  listAdoptions,
  listEntries,
  listForkUpdates,
  listVersions,
  previewUpdate,
  setVisibility,
} from '../src/index.js';
import { expectPlaybookError } from './fixtures.js';
import {
  contentCounts,
  customise,
  edit,
  entriesById,
  fork,
  principle,
  publishSource,
  release,
  step,
} from './forks-fixtures.js';
import { createRepositoryHarness, type RepositoryHarness } from './repositories-fixtures.js';

let h: RepositoryHarness;

beforeAll(async () => {
  h = await createRepositoryHarness();
});
afterAll(async () => {
  await h?.close();
});

const accept = (entryIds: string[]) =>
  entryIds.map((entryId) => ({ entryId, decision: 'accept' as const }));

describe('forks and updates from source', () => {
  it('A fork shows its source and version', async () => {
    const source = await publishSource(h);
    const forked = await fork(h, source);

    expect(forked.forkOf).toEqual({
      repositoryId: source.repository.id,
      releaseId: source.r10.id,
      commitId: source.r10.commitId,
    });
    expect(forked).toMatchObject({
      orgId: h.outside.id,
      kind: 'knowledge',
      visibility: 'private',
      licence: 'cc-by-4.0',
      name: source.repository.name,
    });

    const where = await getForkSource(h.db, h.outside.viewer, { repositoryId: forked.id });
    expect(where.repository?.id).toBe(source.repository.id);
    expect(where.repository?.name).toBe('Working capital playbook');
    expect(where.forkedRelease?.version).toBe('1.0');
    expect(where.currentRelease?.version).toBe('1.0');
    expect(where.currentReleaseId).toBe(source.r10.id);
    expect(where.updateAvailable).toBe(false);
    expect(where.pendingUpdateId).toBeNull();
    expect(where.accessRevoked).toBe(false);
    expect(where.licence).toMatchObject({
      licence: 'cc-by-4.0',
      releaseId: source.r10.id,
      acceptedBy: h.outside.editor.id,
    });

    // The fork holds the release, and only the release: its history starts there.
    const inFork = await listEntries(h.db, h.outside.editor, { repositoryId: forked.id });
    const inRelease = await listEntries(h.db, h.outside.editor, {
      repositoryId: source.repository.id,
      at: '1.0',
    });
    expect(inFork.versionId).toBe(source.r10.commitId);
    expect(inFork.entries).toEqual(inRelease.entries);
    const versions = await listVersions(h.db, h.outside.editor, { repositoryId: forked.id });
    expect(versions.map((v) => v.id)).toEqual([source.r10.commitId]);
    expect((await contentCounts(h, forked.id)).commits).toBe(1);

    // Licence acceptance, receiving rights, and a release to fork from are all required.
    await expectPlaybookError(
      forkRepository(h.db, h.outside.editor, {
        repositoryId: source.repository.id,
        releaseId: source.r10.id,
      }),
      'LICENCE_NOT_ACCEPTED',
    );
    await expectPlaybookError(fork(h, source, h.outside.viewer), 'FORBIDDEN');
  });

  it('Non-overlapping source changes apply cleanly and keep every customisation', async () => {
    const source = await publishSource(h);
    const forked = await fork(h, source);
    const { p, s, q } = source.ids;
    const { x } = await customise(h, forked.id, source.ids);
    const before = await getRepository(h.db, h.outside.editor, { repositoryId: forked.id });
    const forkHead = (await listVersions(h.db, h.outside.editor, { repositoryId: forked.id }))[0]!;

    // The source changes other fields of the same entries, and adds one.
    const [, , n] = await edit(h, h.org.editor, source.repository.id, {
      put: [
        { entryId: p, ...principle('Cash before profit', 'Fix the cash cycle first.') },
        { entryId: s, ...step('Review prices', 'Review every price each month.', 'Finance lead') },
        principle('Collect early', 'Invoice the day the work is done.'),
      ],
    });
    const r11 = await release(h, source, '1.1');

    const offered = await getForkSource(h.db, h.outside.editor, { repositoryId: forked.id });
    expect(offered.updateAvailable).toBe(true);
    expect(offered.latestRelease?.version).toBe('1.1');
    expect(offered.newerReleases.map((r) => r.version)).toEqual(['1.1']);
    expect(offered.pendingUpdateId).not.toBeNull();

    const preview = await previewUpdate(h.db, h.outside.editor, { repositoryId: forked.id });
    expect(preview.updateId).toBe(offered.pendingUpdateId);
    expect(preview.fromRelease).toEqual({ id: source.r10.id, version: '1.0' });
    expect(preview.toRelease).toEqual({ id: r11.id, version: '1.1' });
    expect(preview.baseCommitId).toBe(source.r10.commitId);
    expect(preview.conflicts).toEqual([]);
    expect(preview.incoming.map((c) => [c.entryId, c.change, c.conflicts]).sort()).toEqual(
      [
        [n, 'added', false],
        [p, 'changed', false],
        [s, 'changed', false],
      ].sort(),
    );
    expect(preview.summary).toHaveLength(3);
    // Nothing changed in the fork by previewing.
    expect((await listVersions(h.db, h.outside.editor, { repositoryId: forked.id }))[0]!.id).toBe(
      forkHead.id,
    );

    const applied = await applyUpdate(h.db, h.outside.editor, {
      repositoryId: forked.id,
      updateId: preview.updateId,
      decisions: accept(preview.incoming.map((c) => c.entryId)),
      expectedVersionId: preview.forkVersionId,
    });
    expect(applied.version.kind).toBe('update-from-source');
    expect(applied.version.parents).toEqual([forkHead.id, r11.commitId]);

    const after = await entriesById(h, h.outside.editor, forked.id);
    // The source's changes are in.
    expect(after.get(p)!.data).toEqual({
      name: 'Cash before profit',
      statement: 'Fix the cash cycle first, our way.',
    });
    expect(after.get(s)!.data).toEqual({
      name: 'Review prices',
      instructions: 'Review every price each month.',
      responsibleRole: 'Head of commercial',
    });
    expect(after.get(n!)!.data).toEqual({
      name: 'Collect early',
      statement: 'Invoice the day the work is done.',
    });
    // Every customisation is kept: own statement, own owner, own entry, own removal.
    expect(after.get(x)!.data.name).toBe('Our own rule');
    expect(after.has(q)).toBe(false);
    expect([...after.keys()].sort()).toEqual([n!, p, s, x].sort());

    const now = await getForkSource(h.db, h.outside.editor, { repositoryId: forked.id });
    expect(now.currentRelease?.version).toBe('1.1');
    expect(now.updateAvailable).toBe(false);
    expect(now.forkedRelease?.version).toBe('1.0');
    expect(
      (await getRepository(h.db, h.outside.editor, { repositoryId: forked.id })).forkOf,
    ).toEqual(before.forkOf);
    // The entry taken from the source carries the source's provenance.
    const added = await getEntry(h.db, h.outside.editor, { repositoryId: forked.id, entryId: n! });
    expect(added.provenance).toMatchObject({ entryId: n, basis: 'expert-knowledge' });
    const [record] = await listForkUpdates(h.db, h.outside.editor, { repositoryId: forked.id });
    expect(record).toMatchObject({ status: 'applied', resultVersionId: applied.version.id });
  });

  it('Overlapping changes produce conflicts; nothing is applied until all are resolved', async () => {
    const source = await publishSource(h);
    const forked = await fork(h, source);
    const { p, s, q } = source.ids;
    await customise(h, forked.id, source.ids);

    // The source rewrites the statement the company also rewrote, and changes the principle the
    // company removed; it also makes one change that does not overlap.
    await edit(h, h.org.editor, source.repository.id, {
      put: [
        { entryId: p, ...principle('Cash first', 'Fix the cash cycle before anything else.') },
        { entryId: q, ...principle('Margin', 'Protect the margin on every deal.') },
        { entryId: s, ...step('Review prices', 'Review every price each month.', 'Finance lead') },
      ],
    });
    await release(h, source, '1.1');

    const preview = await previewUpdate(h.db, h.outside.editor, { repositoryId: forked.id });
    expect(preview.conflicts.map((c) => [c.id, c.kind])).toEqual(
      [
        [`${p}/statement`, 'field'],
        [q, 'delete-modify'],
      ].sort((a, b) => (a[0]! < b[0]! ? -1 : 1)),
    );
    const byEntry = new Map(preview.incoming.map((c) => [c.entryId, c]));
    expect(byEntry.get(p)).toMatchObject({ conflicts: true, conflictIds: [`${p}/statement`] });
    expect(byEntry.get(q)).toMatchObject({ conflicts: true, conflictIds: [q] });
    expect(byEntry.get(s)).toMatchObject({ conflicts: false, conflictIds: [] });

    const decisions = accept([p, q, s]);
    const headBefore = (await listVersions(h.db, h.outside.editor, { repositoryId: forked.id }))[0]!
      .id;
    const countsBefore = await contentCounts(h, forked.id);
    const unchanged = async () => {
      expect((await listVersions(h.db, h.outside.editor, { repositoryId: forked.id }))[0]!.id).toBe(
        headBefore,
      );
      expect(await contentCounts(h, forked.id)).toEqual(countsBefore);
      const where = await getForkSource(h.db, h.outside.editor, { repositoryId: forked.id });
      expect(where.currentRelease?.version).toBe('1.0');
      const [update] = await listForkUpdates(h.db, h.outside.editor, { repositoryId: forked.id });
      expect(update).toMatchObject({ id: preview.updateId, status: 'previewed' });
    };

    // No resolutions: refused, listing both overlaps.
    const none = await expectPlaybookError(
      applyUpdate(h.db, h.outside.editor, {
        repositoryId: forked.id,
        updateId: preview.updateId,
        decisions,
      }),
      'MERGE_CONFLICTS',
    );
    expect(none.details?.conflicts).toHaveLength(2);
    await unchanged();

    // One of two resolved: still refused, listing the other.
    const one = await expectPlaybookError(
      applyUpdate(h.db, h.outside.editor, {
        repositoryId: forked.id,
        updateId: preview.updateId,
        decisions,
        resolutions: [{ conflictId: `${p}/statement`, choice: 'theirs' }],
      }),
      'MERGE_CONFLICTS',
    );
    expect((one.details?.conflicts as { id: string }[]).map((c) => c.id)).toEqual([q]);
    await unchanged();

    // Both resolved: applied.
    const applied = await applyUpdate(h.db, h.outside.editor, {
      repositoryId: forked.id,
      updateId: preview.updateId,
      decisions,
      resolutions: [
        { conflictId: `${p}/statement`, choice: 'theirs' },
        { conflictId: q, choice: 'ours' },
      ],
    });
    expect(applied.version.parents[0]).toBe(headBefore);
    const after = await entriesById(h, h.outside.editor, forked.id);
    expect(after.get(p)!.data.statement).toBe('Fix the cash cycle before anything else.');
    expect(after.has(q)).toBe(false);
    expect(after.get(s)!.data).toMatchObject({
      instructions: 'Review every price each month.',
      responsibleRole: 'Head of commercial',
    });
  });

  it("The source's owner cannot read the fork", async () => {
    const source = await publishSource(h);
    const forked = await fork(h, source);
    await customise(h, forked.id, source.ids);
    const owner = h.org.owner;
    const repositoryId = forked.id;

    await expectPlaybookError(getRepository(h.db, owner, { repositoryId }), 'NOT_FOUND');
    await expectPlaybookError(listEntries(h.db, owner, { repositoryId }), 'NOT_FOUND');
    await expectPlaybookError(listVersions(h.db, owner, { repositoryId }), 'NOT_FOUND');
    await expectPlaybookError(
      getEntry(h.db, owner, { repositoryId, entryId: source.ids.p }),
      'NOT_FOUND',
    );
    await expectPlaybookError(getForkSource(h.db, owner, { repositoryId }), 'NOT_FOUND');
    await expectPlaybookError(listForkUpdates(h.db, owner, { repositoryId }), 'NOT_FOUND');
    await expectPlaybookError(previewUpdate(h.db, owner, { repositoryId }), 'NOT_FOUND');

    // Not a row of the fork's content, history or records reaches the source's owner.
    const seen = await withActor(h.db, owner, async (tx) => ({
      repositories: await tx
        .select()
        .from(schema.repositories)
        .where(eq(schema.repositories.id, repositoryId)),
      objects: await tx
        .select()
        .from(schema.objects)
        .where(eq(schema.objects.repositoryId, repositoryId)),
      commits: await tx
        .select()
        .from(schema.commits)
        .where(eq(schema.commits.repositoryId, repositoryId)),
      refs: await tx.select().from(schema.refs).where(eq(schema.refs.repositoryId, repositoryId)),
      provenance: await tx
        .select()
        .from(schema.provenance)
        .where(eq(schema.provenance.repositoryId, repositoryId)),
      licences: await tx
        .select()
        .from(schema.licenceAcceptances)
        .where(eq(schema.licenceAcceptances.forkRepositoryId, repositoryId)),
      updates: await tx
        .select()
        .from(schema.forkUpdates)
        .where(eq(schema.forkUpdates.forkRepositoryId, repositoryId)),
    }));
    expect(Object.values(seen).every((rows) => rows.length === 0)).toBe(true);

    // The owner sees that a company forked, and at which release: the adoption only.
    const adoptions = await listAdoptions(h.db, owner, { repositoryId: source.repository.id });
    expect(adoptions).toEqual([
      {
        forkOrgId: h.outside.id,
        forkedReleaseId: source.r10.id,
        currentReleaseId: source.r10.id,
        updatedAt: expect.any(String),
      },
    ]);
    await expectPlaybookError(
      listAdoptions(h.db, h.outside.owner, { repositoryId: source.repository.id }),
      'NOT_FOUND',
    );
  });

  it('After revocation, no update is offered and the fork still opens', async () => {
    const source = await publishSource(h);
    const forked = await fork(h, source);
    await customise(h, forked.id, source.ids);
    const before = await entriesById(h, h.outside.editor, forked.id);
    await edit(h, h.org.editor, source.repository.id, {
      put: [principle('Collect early', 'Invoice the day the work is done.')],
    });
    await release(h, source, '1.1');
    const offered = await getForkSource(h.db, h.outside.editor, { repositoryId: forked.id });
    expect(offered.updateAvailable).toBe(true);

    // The source's owner makes it private: the company loses access.
    await setVisibility(h.db, h.org.owner, {
      repositoryId: source.repository.id,
      visibility: 'private',
    });

    const where = await getForkSource(h.db, h.outside.editor, { repositoryId: forked.id });
    expect(where).toMatchObject({
      accessRevoked: true,
      updateAvailable: false,
      pendingUpdateId: null,
      repository: null,
      latestRelease: null,
      newerReleases: [],
      currentReleaseId: source.r10.id,
    });
    expect(where.accessRevokedAt).not.toBeNull();
    await expectPlaybookError(
      previewUpdate(h.db, h.outside.editor, { repositoryId: forked.id }),
      'SOURCE_ACCESS_REVOKED',
    );
    await expectPlaybookError(
      applyUpdate(h.db, h.outside.editor, {
        repositoryId: forked.id,
        updateId: offered.pendingUpdateId!,
        decisions: [],
      }),
      'SOURCE_ACCESS_REVOKED',
    );

    // The fork keeps its last version and still opens.
    const repository = await getRepository(h.db, h.outside.viewer, { repositoryId: forked.id });
    expect(repository.forkOf?.repositoryId).toBe(source.repository.id);
    expect(await entriesById(h, h.outside.viewer, forked.id)).toEqual(before);
    const entry = await getEntry(h.db, h.outside.viewer, {
      repositoryId: forked.id,
      entryId: source.ids.p,
    });
    expect(entry.data.statement).toBe('Fix the cash cycle first, our way.');
  });

  it('A fork of a private source cannot be set to public', async () => {
    // Shared with the company only: the fork can be neither public nor shared.
    const shared = await publishSource(h, { visibility: 'shared', name: 'Shared playbook' });
    await addShare(h.db, h.org.owner, {
      repositoryId: shared.repository.id,
      granteeKind: 'organisation',
      granteeId: h.outside.id,
    });
    const ofShared = await fork(h, shared);
    for (const visibility of ['public', 'shared'] as const)
      await expectPlaybookError(
        setVisibility(h.db, h.outside.owner, { repositoryId: ofShared.id, visibility }),
        'VISIBILITY_NOT_ALLOWED',
      );

    // Private: only its own organisation can fork it, and that fork can never be public either.
    const secret = await publishSource(h, { visibility: 'private', name: 'Private playbook' });
    await expectPlaybookError(fork(h, secret), 'NOT_FOUND');
    const ofPrivate = await fork(h, secret, h.org.editor);
    expect(ofPrivate.visibility).toBe('private');
    await expectPlaybookError(
      setVisibility(h.db, h.org.owner, { repositoryId: ofPrivate.id, visibility: 'public' }),
      'VISIBILITY_NOT_ALLOWED',
    );
    const stillPrivate = await getRepository(h.db, h.org.owner, { repositoryId: ofPrivate.id });
    expect(stillPrivate.visibility).toBe('private');
  });
});
