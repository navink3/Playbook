/**
 * Change request 008 C: listEntries with each entry's authorship from one history read, and
 * getEntry with its sources resolved for the reader. Real PostgreSQL as hub_app.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { INACCESSIBLE_SOURCE_LABEL } from '@hub/contracts';
import { createRelease, getEntry, getRelease, listEntries, setVisibility } from '../src/index.js';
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

describe('repository reads for the screens', () => {
  it('lists entries with their authorship, inside the organisation and from a release outside it', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Authors' });
    const first = await h.write(h.org.editor, repo.id, [
      principle('Cash before profit'),
      principle('Price on value'),
    ]);
    const [cash, price] = first.entryIds as [string, string];
    await h.write(h.org.owner, repo.id, [
      { ...principle('Cash before profit', 'Fix the cash cycle first.'), entryId: cash },
    ]);

    const plain = await listEntries(h.db, h.org.viewer, { repositoryId: repo.id });
    expect(plain.entries.every((e) => !('authorship' in e))).toBe(true);

    const listed = await listEntries(h.db, h.org.viewer, {
      repositoryId: repo.id,
      withAuthorship: true,
    });
    expect(listed.entries).toHaveLength(2);
    for (const entry of listed.entries) {
      const details = await getEntry(h.db, h.org.viewer, {
        repositoryId: repo.id,
        entryId: entry.id,
      });
      expect(entry.authorship).toEqual(details.authorship);
    }
    const byId = Object.fromEntries(listed.entries.map((e) => [e.id, e.authorship]));
    expect(byId[cash]?.createdBy).toMatchObject({ kind: 'user', id: h.org.editor.id });
    expect(byId[cash]?.contributors.map((c) => c.actor.id)).toContain(h.org.owner.id);
    expect(byId[price]?.createdBy).toMatchObject({ id: h.org.editor.id });
    expect(byId[price]?.contributors.map((c) => c.actor.id)).not.toContain(h.org.owner.id);

    // At an earlier version, before the owner's change.
    const earlier = await listEntries(h.db, h.org.viewer, {
      repositoryId: repo.id,
      at: first.version.id,
      withAuthorship: true,
    });
    const earlierCash = earlier.entries.find((e) => e.id === cash)!;
    expect(earlierCash.authorship?.contributors.map((c) => c.actor.id)).not.toContain(
      h.org.owner.id,
    );

    // Outside the organisation: the release snapshot.
    await setVisibility(h.db, h.org.owner, { repositoryId: repo.id, visibility: 'public' });
    const release = await createRelease(h.db, h.org.owner, {
      repositoryId: repo.id,
      version: '1.0',
    });
    const outside = await listEntries(h.db, h.outside.viewer, {
      repositoryId: repo.id,
      withAuthorship: true,
    });
    const snapshot = await getRelease(h.db, h.outside.viewer, {
      repositoryId: repo.id,
      release: release.id,
    });
    expect(outside.release?.version).toBe('1.0');
    for (const entry of outside.entries)
      expect(entry.authorship).toEqual(snapshot.authorship[entry.id] ?? null);
    expect(outside.entries.every((e) => e.authorship !== undefined)).toBe(true);
  });

  it('resolves an entry’s sources for the reader: company sources only inside the organisation', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Sources' });
    const fileId = await h.createFile(h.org.id, h.org.owner.id);
    const written = await h.write(h.org.owner, repo.id, [
      {
        ...principle('Know your margins'),
        provenance: {
          basis: 'expert-knowledge',
          sources: [
            {
              kind: 'external',
              title: 'Pricing survey 2026',
              url: 'https://example.test/survey',
            },
            { kind: 'file', fileId, location: { page: 2 } },
          ],
        },
      },
      principle('No sources'),
    ]);
    const [cited, bare] = written.entryIds as [string, string];

    const inside = await getEntry(h.db, h.org.viewer, { repositoryId: repo.id, entryId: cited });
    expect(inside.provenance?.sources).toHaveLength(2);
    expect(inside.sources).toHaveLength(2);
    expect(inside.sources[0]).toMatchObject({
      source: { kind: 'external', title: 'Pricing survey 2026' },
      label: 'Pricing survey 2026',
      accessible: true,
      href: 'https://example.test/survey',
    });
    expect(inside.sources[1]).toMatchObject({ source: { kind: 'file', fileId }, accessible: true });
    expect(inside.sources[1]?.label).not.toBe(INACCESSIBLE_SOURCE_LABEL);

    expect(
      (await getEntry(h.db, h.org.viewer, { repositoryId: repo.id, entryId: bare })).sources,
    ).toEqual([]);

    await setVisibility(h.db, h.org.owner, { repositoryId: repo.id, visibility: 'public' });
    await createRelease(h.db, h.org.owner, { repositoryId: repo.id, version: '1.0' });
    const outside = await getEntry(h.db, h.outside.owner, {
      repositoryId: repo.id,
      entryId: cited,
    });
    expect(outside.sources[0]).toMatchObject({ accessible: true, label: 'Pricing survey 2026' });
    expect(outside.sources[1]).toMatchObject({
      accessible: false,
      label: INACCESSIBLE_SOURCE_LABEL,
    });
    expect(outside.sources[1]).not.toHaveProperty('href');
    expect(outside.sources[1]).not.toHaveProperty('excerpt');
  });

  it('change request 020: a statement links to its entry’s history, a cited entry opens as cited, and listEntries gives what getEntry gives', async () => {
    const repo = await h.newRepository(h.org.owner, { name: 'Cited' });
    const base = await h.write(h.org.editor, repo.id, [principle('Margin floor')]);
    const [cited] = base.entryIds as [string];
    const written = await h.write(h.org.editor, repo.id, [
      {
        ...principle('Price above the floor'),
        provenance: {
          basis: 'expert-knowledge',
          sources: [
            { kind: 'person', userId: h.org.editor.id, statedAt: '2026-11-01T09:00:00.000Z' },
            {
              kind: 'entry',
              repositoryId: repo.id,
              entryId: cited,
              commitId: base.version.id,
            },
          ],
        },
      },
    ]);
    const [citing] = written.entryIds as [string];

    const details = await getEntry(h.db, h.org.viewer, { repositoryId: repo.id, entryId: citing });
    expect(details.sources[0]).toMatchObject({
      accessible: true,
      href: `/repositories/${repo.id}/entries/${citing}/history`,
    });
    expect(details.sources[0]!.label).toMatch(/^Stated by /);
    expect(details.sources[1]).toMatchObject({
      accessible: true,
      href: `/repositories/${repo.id}/entries/${cited}?at=${base.version.id}`,
    });

    // listEntries with provenance: the same record and sources for every entry, from one read.
    const listed = await listEntries(h.db, h.org.viewer, {
      repositoryId: repo.id,
      withProvenance: true,
    });
    expect(listed.entries).toHaveLength(2);
    for (const entry of listed.entries) {
      const one = await getEntry(h.db, h.org.viewer, { repositoryId: repo.id, entryId: entry.id });
      expect({ provenance: entry.provenance, sources: entry.sources }).toEqual({
        provenance: one.provenance,
        sources: one.sources,
      });
      expect(entry).not.toHaveProperty('authorship');
    }
    const plain = await listEntries(h.db, h.org.viewer, { repositoryId: repo.id });
    expect(plain.entries.every((e) => !('provenance' in e) && !('sources' in e))).toBe(true);

    // Outside the organisation: from the release snapshot, the statement without a link.
    await setVisibility(h.db, h.org.owner, { repositoryId: repo.id, visibility: 'public' });
    await createRelease(h.db, h.org.owner, { repositoryId: repo.id, version: '1.0' });
    const outside = await listEntries(h.db, h.outside.owner, {
      repositoryId: repo.id,
      withProvenance: true,
      withAuthorship: true,
    });
    const outsideCiting = outside.entries.find((e) => e.id === citing)!;
    const outsideOne = await getEntry(h.db, h.outside.owner, {
      repositoryId: repo.id,
      entryId: citing,
    });
    expect(outsideCiting.sources).toEqual(outsideOne.sources);
    expect(outsideCiting.provenance).toEqual(outsideOne.provenance);
    expect(outsideCiting.authorship).toEqual(outsideOne.authorship);
    expect(outsideCiting.sources![0]).toMatchObject({
      accessible: false,
      label: INACCESSIBLE_SOURCE_LABEL,
    });
    expect(outsideCiting.sources![0]).not.toHaveProperty('href');
  });
});
