/**
 * The repository service's other rules: repository kinds, entry types, draft ownership, saving
 * and applying drafts, sharing, settings and publishing details. Real PostgreSQL, as hub_app.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Conflict } from '@playbook/contracts';
import {
  addShare,
  createDraft,
  createRelease,
  createRepository,
  deleteDraft,
  discardDraftChange,
  getDraft,
  getEntry,
  getEntryHistory,
  getRepository,
  listDrafts,
  listEntries,
  listRepositories,
  listShares,
  listVersions,
  previewPublishDraft,
  publishDraft,
  putDraftEntry,
  removeDraftEntry,
  removeShare,
  saveVersion,
  setVisibility,
  updateRepository,
} from '../src/index.js';
import { expectPlaybookError } from './fixtures.js';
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
const fact = (name: string) => ({
  typeId: 'hub.company.fact',
  data: { name, statement: `${name} is true.` },
});

describe('repository kinds', () => {
  it('creates a repository with an initial version and a main version', async () => {
    const repo = await h.newRepository(h.org.editor, { name: 'Pricing playbook' });
    expect(repo).toMatchObject({
      kind: 'knowledge',
      visibility: 'private',
      licence: 'hub-standard',
      slug: 'pricing-playbook',
      createdBy: h.org.editor.id,
      reviewPolicy: { requiredApprovals: 1 },
      latestRelease: null,
    });
    const again = await h.newRepository(h.org.editor, { name: 'Pricing playbook' });
    expect(again.slug).toBe('pricing-playbook-2');
    await expectPlaybookError(
      h.newRepository(h.org.editor, { name: 'Taken', slug: 'pricing-playbook' }),
      'VALIDATION_FAILED',
    );
    const versions = await listVersions(h.db, h.org.viewer, { repositoryId: repo.id });
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatchObject({
      kind: 'initial',
      parents: [],
      author: { id: h.org.editor.id },
    });
    expect((await listEntries(h.db, h.org.viewer, { repositoryId: repo.id })).entries).toEqual([]);
    const owned = await listRepositories(h.db, h.org.viewer, {});
    expect(owned.map((r) => r.id)).toEqual(expect.arrayContaining([repo.id, again.id]));
    expect(await listRepositories(h.db, h.outside.owner, {})).not.toContainEqual(
      expect.objectContaining({ id: repo.id }),
    );
  });

  it('enforces REPOSITORY_KIND_RULES for industry packs and the Company Brain', async () => {
    await expectPlaybookError(
      h.newRepository(h.org.owner, { name: 'Retail pack', kind: 'industry' }),
      'FORBIDDEN',
    );
    const pack = await h.newRepository(h.operator.owner, { name: 'Retail pack', kind: 'industry' });
    expect(pack.visibility).toBe('public');
    await expectPlaybookError(
      h.newRepository(h.operator.owner, {
        name: 'Private pack',
        kind: 'industry',
        visibility: 'private',
      }),
      'VISIBILITY_NOT_ALLOWED',
    );
    await expectPlaybookError(
      h.newRepository(h.outside.owner, { name: 'Brain', kind: 'brain', visibility: 'public' }),
      'VISIBILITY_NOT_ALLOWED',
    );
    const brain = await h.newRepository(h.outside.owner, { name: 'Company Brain', kind: 'brain' });
    await expectPlaybookError(
      h.newRepository(h.outside.admin, { name: 'Second brain', kind: 'brain' }),
      'SINGLETON_EXISTS',
    );
    for (const visibility of ['shared', 'public'] as const)
      await expectPlaybookError(
        setVisibility(h.db, h.outside.owner, { repositoryId: brain.id, visibility }),
        'VISIBILITY_NOT_ALLOWED',
      );
    await expectPlaybookError(
      addShare(h.db, h.outside.owner, {
        repositoryId: brain.id,
        granteeKind: 'organisation',
        granteeId: h.org.id,
      }),
      'VISIBILITY_NOT_ALLOWED',
    );
    await expectPlaybookError(
      updateRepository(h.db, h.outside.owner, {
        repositoryId: brain.id,
        acceptsContributions: true,
      }),
      'VALIDATION_FAILED',
    );
    await expectPlaybookError(
      createRelease(h.db, h.outside.owner, { repositoryId: brain.id, version: '1.0' }),
      'FORBIDDEN',
    );
  });

  it('refuses viewers, other organisations and unknown industries', async () => {
    await expectPlaybookError(h.newRepository(h.org.viewer, { name: 'Nope' }), 'FORBIDDEN');
    await expectPlaybookError(
      createRepository(h.db, h.org.owner, { name: 'Elsewhere', orgId: h.outside.id }),
      'NOT_FOUND',
    );
    const error = await expectPlaybookError(
      h.newRepository(h.org.owner, { name: 'Odd', industryCodes: ['not-an-industry'] }),
      'VALIDATION_FAILED',
    );
    expect(error.details?.issues).toEqual([
      expect.objectContaining({ field: '/industryCodes/0', code: 'not-an-option' }),
    ]);
  });
});

describe('entries in drafts', () => {
  it('refuses types the repository kind does not allow, and a second singleton', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Types' });
    const draft = await createDraft(h.db, h.org.editor, { repositoryId: repo.id });
    const put = (entry: { typeId: string; data: Record<string, unknown> }, draftId = draft.id) =>
      putDraftEntry(h.db, h.org.editor, { repositoryId: repo.id, draftId, entry });
    await expectPlaybookError(put(fact('Largest customer')), 'TYPE_NOT_ALLOWED_HERE');
    await expectPlaybookError(put({ typeId: 'hub.no-such-type', data: {} }), 'VALIDATION_FAILED');
    const first = await put(overview('Working capital'));
    // Changing the one overview is fine; adding another is not.
    await putDraftEntry(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: draft.id,
      entryId: first.entryId,
      entry: overview('Working capital in 90 days'),
    });
    await expectPlaybookError(put(overview('Second overview')), 'SINGLETON_EXISTS');

    const brain = await h.newRepository(h.org.owner, { name: 'Company Brain', kind: 'brain' });
    const brainDraft = await createDraft(h.db, h.org.editor, { repositoryId: brain.id });
    await expectPlaybookError(
      putDraftEntry(h.db, h.org.editor, {
        repositoryId: brain.id,
        draftId: brainDraft.id,
        entry: principle('No'),
      }),
      'TYPE_NOT_ALLOWED_HERE',
    );
    // A Company Brain fact needs an explicit basis and source, through this service as through the
    // Company Brain screens.
    const unstated = await expectPlaybookError(
      putDraftEntry(h.db, h.org.editor, {
        repositoryId: brain.id,
        draftId: brainDraft.id,
        entry: fact('Largest customer'),
      }),
      'VALIDATION_FAILED',
    );
    expect(unstated.details?.issues?.map((i) => i.field)).toEqual([
      '/provenance/basis',
      '/provenance/sources',
    ]);
    // A person stating it is its source (decision 1), when they say so.
    const stated = await putDraftEntry(h.db, h.org.editor, {
      repositoryId: brain.id,
      draftId: brainDraft.id,
      entry: fact('Largest customer'),
      provenance: {
        basis: 'assumption',
        sources: [{ kind: 'person', userId: h.org.editor.id, statedAt: new Date().toISOString() }],
      },
    });
    expect(stated.provenance).toMatchObject({
      basis: 'assumption',
      sources: [{ kind: 'person', userId: h.org.editor.id }],
    });
    await expectPlaybookError(
      putDraftEntry(h.db, h.org.editor, {
        repositoryId: brain.id,
        draftId: brainDraft.id,
        entry: fact('Unsourced'),
        provenance: { basis: 'verified-fact', sources: [] },
      }),
      'VALIDATION_FAILED',
    );
    await saveVersion(h.db, h.org.editor, {
      repositoryId: brain.id,
      draftId: brainDraft.id,
      message: 'Facts',
    });
    await publishDraft(h.db, h.org.editor, { repositoryId: brain.id, draftId: brainDraft.id });
    expect(
      (await getRepository(h.db, h.org.owner, { repositoryId: brain.id })).containsPrivateClass,
    ).toBe(true);
    await expectPlaybookError(
      getRepository(h.db, h.outside.owner, { repositoryId: brain.id }),
      'NOT_FOUND',
    );
  });

  it('checks attached files and references when saving', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Files' });
    const draft = await createDraft(h.db, h.org.editor, { repositoryId: repo.id });
    const missing = randomUUID();
    const error = await expectPlaybookError(
      putDraftEntry(h.db, h.org.editor, {
        repositoryId: repo.id,
        draftId: draft.id,
        entry: {
          typeId: 'hub.document',
          data: {
            name: 'Guide',
            body: 'Text',
            attachments: [{ fileId: missing, name: 'a.pdf', mediaType: 'application/pdf' }],
          },
        },
      }),
      'VALIDATION_FAILED',
    );
    expect(error.details?.issues).toEqual([
      expect.objectContaining({ field: '/attachments/0', code: 'invalid-reference' }),
    ]);
    // Another organisation's unpublished file cannot be attached either.
    const theirs = await h.createFile(h.outside.id, h.outside.editor.id);
    await expectPlaybookError(
      putDraftEntry(h.db, h.org.editor, {
        repositoryId: repo.id,
        draftId: draft.id,
        entry: {
          typeId: 'hub.document',
          data: {
            name: 'Guide',
            body: 'Text',
            attachments: [{ fileId: theirs, name: 'a.pdf', mediaType: 'application/pdf' }],
          },
        },
      }),
      'VALIDATION_FAILED',
    );

    // A removal that leaves a reference pointing at nothing is refused when saving.
    const base = await h.write(h.org.editor, repo.id, [principle('Cash before profit')]);
    const target = base.entryIds[0]!;
    const repoDraft = await createDraft(h.db, h.org.owner, { repositoryId: repo.id });
    const framework = await putDraftEntry(h.db, h.org.owner, {
      repositoryId: repo.id,
      draftId: repoDraft.id,
      entry: {
        typeId: 'hub.framework',
        data: {
          name: 'Cash conversion cycle',
          purpose: 'Locate where cash is tied up.',
          components: [{ name: 'Receivables', order: 1 }],
          relatedPrinciples: [{ entryId: target }],
        },
      },
    });
    await removeDraftEntry(h.db, h.org.owner, {
      repositoryId: repo.id,
      draftId: repoDraft.id,
      entryId: target,
    });
    const saveError = await expectPlaybookError(
      saveVersion(h.db, h.org.owner, {
        repositoryId: repo.id,
        draftId: repoDraft.id,
        message: 'Remove',
      }),
      'VALIDATION_FAILED',
    );
    expect(saveError.details?.issues).toEqual([
      expect.objectContaining({
        code: 'invalid-reference',
        field: `/entries/${framework.entryId}/data/relatedPrinciples/0`,
      }),
    ]);
  });

  it('lets editors change only their own drafts, and keeps drafts inside the organisation', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Ownership' });
    await expectPlaybookError(
      createDraft(h.db, h.org.viewer, { repositoryId: repo.id }),
      'FORBIDDEN',
    );
    const draft = await createDraft(h.db, h.org.editor, { repositoryId: repo.id, title: 'Mine' });
    const put = (actor: typeof h.org.editor) =>
      putDraftEntry(h.db, actor, {
        repositoryId: repo.id,
        draftId: draft.id,
        entry: principle('Idea'),
      });
    await expectPlaybookError(put(h.org.approver), 'FORBIDDEN');
    await expectPlaybookError(
      deleteDraft(h.db, h.org.approver, { repositoryId: repo.id, draftId: draft.id }),
      'FORBIDDEN',
    );
    const added = await put(h.org.admin);
    await put(h.org.editor);
    const read = await getDraft(h.db, h.org.viewer, { repositoryId: repo.id, draftId: draft.id });
    expect(read).toMatchObject({ title: 'Mine', ownerUserId: h.org.editor.id });
    expect(read.pendingChanges).toHaveLength(2);
    expect(read.pendingChanges).toContainEqual({
      entryId: added.entryId,
      change: 'added',
      title: 'Idea',
    });
    expect(read.entries).toHaveLength(2);
    await discardDraftChange(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: draft.id,
      entryId: added.entryId,
    });
    expect(
      (await getDraft(h.db, h.org.viewer, { repositoryId: repo.id, draftId: draft.id })).entries,
    ).toHaveLength(1);
    await expectPlaybookError(
      getDraft(h.db, h.outside.owner, { repositoryId: repo.id, draftId: draft.id }),
      'NOT_FOUND',
    );
    expect(
      (await listDrafts(h.db, h.org.viewer, { repositoryId: repo.id })).map((d) => d.id),
    ).toEqual([draft.id]);
    await deleteDraft(h.db, h.org.editor, { repositoryId: repo.id, draftId: draft.id });
    expect(await listDrafts(h.db, h.org.viewer, { repositoryId: repo.id })).toEqual([]);
  });
});

describe('applying drafts to the main version', () => {
  it('moves the main version, takes both drafts, and asks for every overlap', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Two writers' });
    const base = await h.write(h.org.owner, repo.id, [principle('Shared', 'Original statement.')]);
    const shared = base.entryIds[0]!;
    const a = await createDraft(h.db, h.org.editor, { repositoryId: repo.id });
    const b = await createDraft(h.db, h.org.approver, { repositoryId: repo.id });
    await putDraftEntry(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: a.id,
      entry: principle('From A'),
    });
    await putDraftEntry(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: a.id,
      entryId: shared,
      entry: principle('Shared', 'A says this.'),
    });
    await expectPlaybookError(
      publishDraft(h.db, h.org.editor, { repositoryId: repo.id, draftId: a.id }),
      'VALIDATION_FAILED',
    );
    await saveVersion(h.db, h.org.editor, { repositoryId: repo.id, draftId: a.id, message: 'A' });
    const fast = await publishDraft(h.db, h.org.editor, {
      repositoryId: repo.id,
      draftId: a.id,
      expectedMainVersionId: base.version.id,
    });
    expect(fast.fastForward).toBe(true);
    expect(fast.changedEntryIds).toHaveLength(2);

    await putDraftEntry(h.db, h.org.approver, {
      repositoryId: repo.id,
      draftId: b.id,
      entry: principle('From B'),
    });
    await putDraftEntry(h.db, h.org.approver, {
      repositoryId: repo.id,
      draftId: b.id,
      entryId: shared,
      entry: principle('Shared', 'B says that.'),
    });
    await saveVersion(h.db, h.org.approver, { repositoryId: repo.id, draftId: b.id, message: 'B' });
    await expectPlaybookError(
      publishDraft(h.db, h.org.approver, {
        repositoryId: repo.id,
        draftId: b.id,
        expectedMainVersionId: base.version.id,
      }),
      'CONFLICT_STALE',
    );
    const preview = await previewPublishDraft(h.db, h.org.viewer, {
      repositoryId: repo.id,
      draftId: b.id,
    });
    expect(preview).toMatchObject({
      fastForward: false,
      reviewRequired: false,
      hasUnsavedChanges: false,
    });
    expect(preview.conflicts.map((c: Conflict) => c.id)).toEqual([`${shared}/statement`]);
    expect(preview.summary).toEqual(['Added "From B" (Principle).']);
    const refused = await expectPlaybookError(
      publishDraft(h.db, h.org.approver, { repositoryId: repo.id, draftId: b.id }),
      'MERGE_CONFLICTS',
    );
    expect(refused.details?.conflicts).toHaveLength(1);

    const merged = await publishDraft(h.db, h.org.approver, {
      repositoryId: repo.id,
      draftId: b.id,
      resolutions: [{ conflictId: `${shared}/statement`, choice: 'theirs' }],
    });
    expect(merged.fastForward).toBe(false);
    expect(merged.version.parents).toEqual([fast.version.id, expect.any(String)]);
    const entries = await listEntries(h.db, h.org.viewer, { repositoryId: repo.id });
    expect(Object.fromEntries(entries.entries.map((e) => [e.title, e.data.statement]))).toEqual({
      'From A': 'From A: why it matters.',
      'From B': 'From B: why it matters.',
      Shared: 'B says that.',
    });
    const history = await getEntryHistory(h.db, h.org.viewer, {
      repositoryId: repo.id,
      entryId: shared,
    });
    // Added, changed in A, changed in B; the version that took B's change changed nothing itself.
    expect(history.map((i) => [i.change, i.version.author.id])).toEqual([
      ['changed', h.org.approver.id],
      ['changed', h.org.editor.id],
      ['added', h.org.owner.id],
    ]);
    const entry = await getEntry(h.db, h.org.viewer, { repositoryId: repo.id, entryId: shared });
    expect(entry.authorship?.createdBy.id).toBe(h.org.owner.id);
    expect(entry.provenance?.basis).toBe('expert-knowledge');
  });
});

describe('sharing, settings and publishing', () => {
  it('shares a released repository with one organisation only', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'For a client' });
    await h.write(h.org.editor, repo.id, [principle('Advice')]);
    await createRelease(h.db, h.org.approver, { repositoryId: repo.id, version: '1.0' });
    await setVisibility(h.db, h.org.owner, { repositoryId: repo.id, visibility: 'shared' });
    await expectPlaybookError(
      listEntries(h.db, h.outside.viewer, { repositoryId: repo.id }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      addShare(h.db, h.org.editor, {
        repositoryId: repo.id,
        granteeKind: 'organisation',
        granteeId: h.outside.id,
      }),
      'FORBIDDEN',
    );
    await expectPlaybookError(
      addShare(h.db, h.org.owner, {
        repositoryId: repo.id,
        granteeKind: 'organisation',
        granteeId: h.org.id,
      }),
      'VALIDATION_FAILED',
    );
    const share = await addShare(h.db, h.org.admin, {
      repositoryId: repo.id,
      granteeKind: 'organisation',
      granteeId: h.outside.id,
    });
    expect(share).toMatchObject({
      granteeKind: 'organisation',
      granteeId: h.outside.id,
      createdBy: h.org.admin.id,
    });
    expect(await listShares(h.db, h.org.viewer, { repositoryId: repo.id })).toEqual([share]);
    expect(
      (await listEntries(h.db, h.outside.viewer, { repositoryId: repo.id })).entries.map(
        (e) => e.title,
      ),
    ).toEqual(['Advice']);
    expect(await listShares(h.db, h.outside.viewer, { repositoryId: repo.id })).toEqual([]);
    await expectPlaybookError(
      getRepository(h.db, h.operator.owner, { repositoryId: repo.id }),
      'NOT_FOUND',
    );
    await removeShare(h.db, h.org.owner, {
      repositoryId: repo.id,
      granteeKind: 'organisation',
      granteeId: h.outside.id,
    });
    await expectPlaybookError(
      listEntries(h.db, h.outside.viewer, { repositoryId: repo.id }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      removeShare(h.db, h.org.owner, {
        repositoryId: repo.id,
        granteeKind: 'organisation',
        granteeId: h.outside.id,
      }),
      'NOT_FOUND',
    );
  });

  it('a fork of a source that is not public cannot be shared, made public or turn export back on', async () => {
    const source = await h.newRepository(h.outside.owner, {
      name: 'Source',
      allowExportAndAgents: false,
    });
    const fork = await h.newRepository(h.org.owner, { name: 'Fork', allowExportAndAgents: false });
    await h.owner.query(
      `update repositories set fork_of_repository_id = $1, fork_of_release_id = $2, fork_of_commit_id = $3 where id = $4`,
      [source.id, randomUUID(), 'b'.repeat(64), fork.id],
    );
    expect(
      (await getRepository(h.db, h.org.owner, { repositoryId: fork.id })).forkOf,
    ).toMatchObject({
      repositoryId: source.id,
    });
    for (const visibility of ['shared', 'public'] as const)
      await expectPlaybookError(
        setVisibility(h.db, h.org.owner, { repositoryId: fork.id, visibility }),
        'VISIBILITY_NOT_ALLOWED',
      );
    await expectPlaybookError(
      updateRepository(h.db, h.org.owner, { repositoryId: fork.id, allowExportAndAgents: true }),
      'FORBIDDEN',
    );
  });

  it('settings: review rule, metadata and archiving', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Settings' });
    await expectPlaybookError(
      updateRepository(h.db, h.org.editor, { repositoryId: repo.id, name: 'Mine' }),
      'FORBIDDEN',
    );
    const updated = await updateRepository(h.db, h.org.admin, {
      repositoryId: repo.id,
      name: 'Settings, renamed',
      summary: 'A short description.',
      industryCodes: ['manufacturing.food-beverage'],
      licence: 'cc-by-4.0',
      reviewRequired: true,
      requiredApprovals: 2,
    });
    expect(updated).toMatchObject({
      name: 'Settings, renamed',
      summary: 'A short description.',
      industryCodes: ['manufacturing.food-beverage'],
      licence: 'cc-by-4.0',
      reviewRequired: true,
      reviewPolicy: { requiredApprovals: 2, approverRoles: ['owner', 'admin', 'approver'] },
    });
    await expectPlaybookError(
      updateRepository(h.db, h.org.admin, { repositoryId: repo.id, requiredApprovals: 11 }),
      'VALIDATION_FAILED',
    );
    await updateRepository(h.db, h.org.admin, { repositoryId: repo.id, status: 'archived' });
    await expectPlaybookError(
      createDraft(h.db, h.org.editor, { repositoryId: repo.id }),
      'FORBIDDEN',
    );
    await updateRepository(h.db, h.org.admin, { repositoryId: repo.id, status: 'active' });
    await createDraft(h.db, h.org.editor, { repositoryId: repo.id });
  });

  it('a release publishes its version, entries and provenance rows, and nothing company-private', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Publishing' });
    const v1 = await h.write(h.org.editor, repo.id, [principle('Released')]);
    await h.write(h.org.editor, repo.id, [principle('Later')]);
    const release = await createRelease(h.db, h.org.owner, {
      repositoryId: repo.id,
      version: '1.0',
      versionId: v1.version.id,
    });
    expect(release.commitId).toBe(v1.version.id);
    expect(Object.keys(release.authorship)).toEqual(v1.entryIds);
    expect(release.entryProvenance[v1.entryIds[0]!]).toMatchObject({
      basis: 'expert-knowledge',
      ai: 'none',
    });
    const published = await h.owner.query<{ commit_id: string; published: boolean }>(
      `select commit_id, published from provenance where repository_id = $1`,
      [repo.id],
    );
    expect(published.rows.filter((r) => r.published).map((r) => r.commit_id)).toEqual([
      v1.version.id,
    ]);
    const commits = await h.owner.query<{ id: string }>(
      `select id from commits where repository_id = $1 and published`,
      [repo.id],
    );
    expect(commits.rows.map((r) => r.id)).toEqual([v1.version.id]);
    await expectPlaybookError(
      createRelease(h.db, h.org.owner, {
        repositoryId: repo.id,
        version: '2.0',
        versionId: 'c'.repeat(64),
      }),
      'VALIDATION_FAILED',
    );

    // A private repository with company-private entries: they are never marked published.
    const priv = await h.newRepository(h.org.owner, { name: 'With notes' });
    const first = await h.write(h.org.editor, priv.id, [principle('Knowledge')]);
    await h.write(h.org.editor, priv.id, [
      {
        typeId: 'hub.private-note',
        data: { name: 'Note', about: { entryId: first.entryIds[0]! }, body: 'Ours.' },
      },
    ]);
    const privRelease = await createRelease(h.db, h.org.owner, {
      repositoryId: priv.id,
      version: '1.0',
    });
    expect(Object.keys(privRelease.authorship)).toEqual(first.entryIds);
    const privateObjects = await h.owner.query<{ published: boolean }>(
      `select published from objects where repository_id = $1 and company_private`,
      [priv.id],
    );
    expect(privateObjects.rows).toEqual([{ published: false }]);
  });
});
