/**
 * Further fork rules: declining, decisions and resolutions, who may update, stale updates,
 * repository rules on the result, choosing a release, and access coming back.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyUpdate,
  forkRepository,
  getEntry,
  getForkSource,
  listForkUpdates,
  previewUpdate,
  setVisibility,
  updateRepository,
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

const overview = (name: string) => ({
  typeId: 'hub.overview',
  data: { name, problem: 'Cash is tied up.', outcome: 'Cash is released.' },
});

describe('declining a change', () => {
  it('keeps the fork version, needs no resolution, records the decision and is not offered again', async () => {
    const source = await publishSource(h);
    const forked = await fork(h, source);
    const { p, s, q } = source.ids;
    await customise(h, forked.id, source.ids);
    // A company-private note about one of the source's entries stays in the fork throughout.
    const [note] = await edit(h, h.outside.editor, forked.id, {
      put: [
        {
          typeId: 'hub.private-note',
          data: { name: 'Our margin', about: { entryId: p }, body: 'We run at 12%.' },
        },
      ],
    });

    const [, , n] = await edit(h, h.org.editor, source.repository.id, {
      put: [
        { entryId: p, ...principle('Cash first', 'Fix the cash cycle before anything else.') },
        { entryId: s, ...step('Review prices', 'Review every price each month.', 'Finance lead') },
        principle('Collect early', 'Invoice the day the work is done.'),
      ],
    });
    const r11 = await release(h, source, '1.1');
    const preview = await previewUpdate(h.db, h.outside.editor, { repositoryId: forked.id });
    expect(preview.conflicts.map((c) => c.id)).toEqual([`${p}/statement`]);

    // Declining the overlapping change and choosing "theirs" for it contradicts the decision.
    const decisions = [
      { entryId: p, decision: 'decline' as const },
      { entryId: s, decision: 'decline' as const },
      { entryId: n!, decision: 'accept' as const },
    ];
    const contradiction = await expectPlaybookError(
      applyUpdate(h.db, h.outside.editor, {
        repositoryId: forked.id,
        updateId: preview.updateId,
        decisions,
        resolutions: [{ conflictId: `${p}/statement`, choice: 'theirs' }],
      }),
      'VALIDATION_FAILED',
    );
    expect(contradiction.details?.issues?.[0]?.field).toBe('/resolutions/0/choice');

    const applied = await applyUpdate(h.db, h.outside.editor, {
      repositoryId: forked.id,
      updateId: preview.updateId,
      decisions,
    });
    expect(applied.accepted).toEqual([n]);
    expect(applied.declined).toEqual([p, s].sort());
    expect(applied.version.parents[1]).toBe(r11.commitId);

    const after = await entriesById(h, h.outside.editor, forked.id);
    expect(after.get(p)!.data.statement).toBe('Fix the cash cycle first, our way.');
    expect(after.get(s)!.data).toMatchObject({
      instructions: 'Review every price each quarter.',
      responsibleRole: 'Head of commercial',
    });
    expect(after.has(n!)).toBe(true);
    expect(after.has(q)).toBe(false);
    expect(after.get(note!)!.companyPrivate).toBe(true);

    const [record] = await listForkUpdates(h.db, h.outside.editor, { repositoryId: forked.id });
    expect(record).toMatchObject({ id: preview.updateId, status: 'applied', decisions });

    // The next release offers only what changed since 1.1: the declined changes do not return.
    await edit(h, h.org.editor, source.repository.id, {
      put: [{ entryId: q, ...principle('Margin', 'Protect the margin on every deal.') }],
    });
    await release(h, source, '1.2');
    const next = await previewUpdate(h.db, h.outside.editor, { repositoryId: forked.id });
    expect(next.fromRelease.version).toBe('1.1');
    expect(next.incoming.map((c) => c.entryId)).toEqual([q]);
    expect(next.conflicts.map((c) => [c.id, c.kind])).toEqual([[q, 'delete-modify']]);
  });
});

describe('decisions and resolutions', () => {
  it('needs exactly one decision per incoming change, and validates edited values', async () => {
    const source = await publishSource(h);
    const forked = await fork(h, source);
    const { p, s } = source.ids;
    await customise(h, forked.id, source.ids);
    await edit(h, h.org.editor, source.repository.id, {
      put: [
        { entryId: p, ...principle('Cash first', 'Fix the cash cycle before anything else.') },
        { entryId: s, ...step('Review prices', 'Review every price each month.', 'Finance lead') },
      ],
    });
    await release(h, source, '1.1');
    const preview = await previewUpdate(h.db, h.outside.editor, { repositoryId: forked.id });
    const base = { repositoryId: forked.id, updateId: preview.updateId };
    const counts = await contentCounts(h, forked.id);

    const missing = await expectPlaybookError(
      applyUpdate(h.db, h.outside.editor, {
        ...base,
        decisions: [{ entryId: p, decision: 'accept' }],
      }),
      'VALIDATION_FAILED',
    );
    expect(missing.details?.issues).toEqual([
      expect.objectContaining({ field: '/decisions', code: 'required' }),
    ]);
    const wrong = await expectPlaybookError(
      applyUpdate(h.db, h.outside.editor, {
        ...base,
        decisions: [
          { entryId: p, decision: 'accept' },
          { entryId: p, decision: 'decline' },
          { entryId: s, decision: 'accept' },
          { entryId: 'not-a-change', decision: 'accept' },
        ],
      }),
      'VALIDATION_FAILED',
    );
    expect(wrong.details?.issues?.map((i) => [i.field, i.code])).toEqual([
      ['/decisions/1/entryId', 'not-unique'],
      ['/decisions/3/entryId', 'invalid-reference'],
    ]);

    const decisions = [
      { entryId: p, decision: 'accept' as const },
      { entryId: s, decision: 'accept' as const },
    ];
    // An edited value must pass the entry's type: a statement must be text.
    const invalid = await expectPlaybookError(
      applyUpdate(h.db, h.outside.editor, {
        ...base,
        decisions,
        resolutions: [{ conflictId: `${p}/statement`, choice: 'edited', value: 42 }],
      }),
      'VALIDATION_FAILED',
    );
    expect(invalid.details?.issues?.length).toBeGreaterThan(0);
    expect(await contentCounts(h, forked.id)).toEqual(counts);

    const applied = await applyUpdate(h.db, h.outside.editor, {
      ...base,
      decisions,
      resolutions: [
        {
          conflictId: `${p}/statement`,
          choice: 'edited',
          value: 'Fix the cash cycle before anything else, our way.',
        },
      ],
    });
    const entry = await getEntry(h.db, h.outside.editor, { repositoryId: forked.id, entryId: p });
    expect(entry.data.statement).toBe('Fix the cash cycle before anything else, our way.');
    // A resolved overlap is credited to the person who resolved it.
    expect(applied.provenance.find((r) => r.entryId === p)).toMatchObject({ ai: 'none' });
    expect(entry.authorship?.contributors.map((c) => c.actor.id)).toContain(h.outside.editor.id);
  });
});

describe('who may update, and stale updates', () => {
  it('lets members preview; only editors and above apply, never an agent', async () => {
    const source = await publishSource(h);
    const forked = await fork(h, source);
    await edit(h, h.org.editor, source.repository.id, {
      put: [principle('Collect early', 'Invoice the day the work is done.')],
    });
    await release(h, source, '1.1');
    const preview = await previewUpdate(h.db, h.outside.viewer, { repositoryId: forked.id });
    const input = {
      repositoryId: forked.id,
      updateId: preview.updateId,
      decisions: preview.incoming.map((c) => ({ entryId: c.entryId, decision: 'accept' })),
    };
    await expectPlaybookError(applyUpdate(h.db, h.outside.viewer, input), 'FORBIDDEN');
    const agent = await h.agentFor(h.outside.owner);
    await expectPlaybookError(applyUpdate(h.db, agent, input), 'AGENT_NOT_ALLOWED');
    await expectPlaybookError(
      applyUpdate(h.db, h.outside.editor, {
        ...input,
        expectedVersionId: source.r10.commitId.replace(/^./, (c) => (c === 'a' ? 'b' : 'a')),
      }),
      'CONFLICT_STALE',
    );

    await applyUpdate(h.db, h.outside.editor, input);
    await expectPlaybookError(applyUpdate(h.db, h.outside.editor, input), 'CONFLICT_STALE');
    await expectPlaybookError(
      previewUpdate(h.db, h.outside.editor, { repositoryId: forked.id }),
      'VALIDATION_FAILED',
    );
  });

  it('lets the company choose an earlier newer release, and replaces the other offers', async () => {
    const source = await publishSource(h);
    const forked = await fork(h, source);
    await edit(h, h.org.editor, source.repository.id, {
      put: [principle('Collect early', 'Invoice the day the work is done.')],
    });
    const r11 = await release(h, source, '1.1');
    await edit(h, h.org.editor, source.repository.id, {
      put: [principle('Pay on time', 'Pay suppliers on the agreed day.')],
    });
    await release(h, source, '1.2');

    const offered = await getForkSource(h.db, h.outside.editor, { repositoryId: forked.id });
    expect(offered.newerReleases.map((r) => r.version)).toEqual(['1.1', '1.2']);
    const first = await previewUpdate(h.db, h.outside.editor, {
      repositoryId: forked.id,
      toReleaseId: r11.id,
    });
    expect(first.incoming).toHaveLength(1);
    await expectPlaybookError(
      previewUpdate(h.db, h.outside.editor, {
        repositoryId: forked.id,
        toReleaseId: source.r10.id,
      }),
      'VALIDATION_FAILED',
    );
    await applyUpdate(h.db, h.outside.editor, {
      repositoryId: forked.id,
      updateId: first.updateId,
      decisions: first.incoming.map((c) => ({ entryId: c.entryId, decision: 'accept' })),
    });
    const updates = await listForkUpdates(h.db, h.outside.editor, { repositoryId: forked.id });
    expect(updates.find((u) => u.id === offered.pendingUpdateId)?.status).toBe('abandoned');

    const rest = await previewUpdate(h.db, h.outside.editor, { repositoryId: forked.id });
    expect(rest.fromRelease.version).toBe('1.1');
    expect(rest.toRelease.version).toBe('1.2');
    expect(rest.incoming).toHaveLength(1);
  });
});

describe('repository rules on the updated result', () => {
  it('refuses an update that would leave two overviews, and applies nothing', async () => {
    const source = await publishSource(h);
    const forked = await fork(h, source);
    await edit(h, h.outside.editor, forked.id, { put: [overview('Our overview')] });
    await edit(h, h.org.editor, source.repository.id, { put: [overview('The overview')] });
    await release(h, source, '1.1');
    const preview = await previewUpdate(h.db, h.outside.editor, { repositoryId: forked.id });
    expect(preview.conflicts).toEqual([]);
    const counts = await contentCounts(h, forked.id);
    await expectPlaybookError(
      applyUpdate(h.db, h.outside.editor, {
        repositoryId: forked.id,
        updateId: preview.updateId,
        decisions: preview.incoming.map((c) => ({ entryId: c.entryId, decision: 'accept' })),
      }),
      'SINGLETON_EXISTS',
    );
    expect(await contentCounts(h, forked.id)).toEqual(counts);
  });
});

describe('forking', () => {
  it('copies the export setting, makes a new web address, and refuses what cannot be forked', async () => {
    const source = await publishSource(h);
    await updateRepository(h.db, h.org.owner, {
      repositoryId: source.repository.id,
      allowExportAndAgents: false,
    });
    const one = await fork(h, source);
    const two = await fork(h, source);
    expect(one.allowExportAndAgents).toBe(false);
    expect(two.slug).not.toBe(one.slug);
    expect(two.slug).toMatch(/^working-capital-playbook-\d+$/);
    const named = await forkRepository(h.db, h.outside.editor, {
      repositoryId: source.repository.id,
      releaseId: source.r10.id,
      acceptLicence: true,
      name: 'Our working capital',
    });
    expect(named).toMatchObject({ name: 'Our working capital', slug: 'our-working-capital' });

    const unreleased = await h.newRepository(h.org.owner, {
      name: 'Not yet released',
      visibility: 'public',
    });
    await expectPlaybookError(
      forkRepository(h.db, h.outside.editor, {
        repositoryId: unreleased.id,
        releaseId: source.r10.id,
        acceptLicence: true,
      }),
      'NOT_FOUND',
    );
  });
});

describe('access coming back', () => {
  it('offers updates again once the source can be seen again', async () => {
    const source = await publishSource(h);
    const forked = await fork(h, source);
    await edit(h, h.org.editor, source.repository.id, {
      put: [principle('Collect early', 'Invoice the day the work is done.')],
    });
    await release(h, source, '1.1');
    const visibility = (v: 'private' | 'public') =>
      setVisibility(h.db, h.org.owner, { repositoryId: source.repository.id, visibility: v });

    await visibility('private');
    expect(
      (await getForkSource(h.db, h.outside.editor, { repositoryId: forked.id })).accessRevoked,
    ).toBe(true);
    await visibility('public');
    const back = await getForkSource(h.db, h.outside.editor, { repositoryId: forked.id });
    expect(back).toMatchObject({
      accessRevoked: false,
      accessRevokedAt: null,
      updateAvailable: true,
    });
  });
});
