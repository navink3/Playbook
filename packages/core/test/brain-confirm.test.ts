/**
 * Change request 012, part 1: confirming a Company Brain fact without editing it. A version may
 * hold a re-attested provenance record for an entry it leaves unchanged, so an assumption becomes
 * a verified fact with the same content. Real PostgreSQL, as hub_app.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  confirmBrainEntry,
  getEntry,
  getEntryHistory,
  listEntries,
  listMissingInformation,
  publishDraft,
  putBrainEntry,
  saveVersion,
} from '../src/index.js';
import { expectHubError } from './fixtures.js';
import { createRepositoryHarness, type RepositoryHarness } from './repositories-fixtures.js';
import { freshOrganisation, objective, stated, writeBrain } from './brain-fixtures.js';

let h: RepositoryHarness;

beforeAll(async () => {
  h = await createRepositoryHarness();
});
afterAll(async () => {
  await h?.close();
});

describe('change request 012: confirming a fact with no edit', () => {
  it('an assumption becomes a verified fact, the content is unchanged, and the missing-information list drops it', async () => {
    const org = await freshOrganisation(h);
    const written = await writeBrain(h, org.editor, [objective('Release £2m of cash')]);
    const { repositoryId } = written;
    const entryId = written.entryIds[0]!;
    const before = await getEntry(h.db, org.viewer, { repositoryId, entryId });
    expect(before.provenance?.basis).toBe('assumption');
    const confirmKey = `confirm:${entryId}`;
    const keys = async () =>
      (await listMissingInformation(h.db, org.viewer, { limit: 200 })).items.map((i) => i.key);
    expect(await keys()).toContain(confirmKey);

    // Confirmed: the draft holds a change with the same content and new provenance only.
    const confirmation = stated(org.owner);
    const confirmed = await confirmBrainEntry(h.db, org.editor, {
      entryId,
      provenance: { basis: 'verified-fact', sources: [confirmation] },
    });
    expect(confirmed.change).toBe('changed');
    expect(confirmed.entry.data).toEqual(before.data);
    const saved = await saveVersion(h.db, org.editor, {
      repositoryId,
      draftId: confirmed.draftId,
      message: 'Confirmed the cash target',
    });
    expect(saved.changedEntryIds).toEqual([]);
    expect(saved.provenance).toEqual([
      expect.objectContaining({ entryId, basis: 'verified-fact', sources: [confirmation] }),
    ]);
    const published = await publishDraft(h.db, org.editor, {
      repositoryId,
      draftId: confirmed.draftId,
    });
    expect(published.changedEntryIds).toEqual([]);
    expect(published.provenance).toEqual([expect.objectContaining({ basis: 'verified-fact' })]);

    // The content is exactly as it was; the provenance behind it is the confirmation.
    const after = await getEntry(h.db, org.viewer, { repositoryId, entryId });
    expect(after.data).toEqual(before.data);
    expect(after.provenance).toMatchObject({
      basis: 'verified-fact',
      sources: [{ kind: 'person', userId: org.owner.id }],
    });
    const entries = await listEntries(h.db, org.viewer, { repositoryId });
    expect(entries.entries.find((e) => e.id === entryId)?.data).toEqual(before.data);
    // The entry's history still shows one version that changed its content.
    expect(await getEntryHistory(h.db, org.viewer, { repositoryId, entryId })).toHaveLength(1);
    expect(await keys()).not.toContain(confirmKey);
  });

  it('nothing new to confirm is refused, and putting the fact back as it is changes nothing', async () => {
    const org = await freshOrganisation(h);
    const source = stated(org.editor);
    const written = await writeBrain(h, org.editor, [
      {
        ...objective('Open a second site'),
        provenance: { basis: 'assumption', sources: [source] },
      },
    ]);
    const { repositoryId } = written;
    const entryId = written.entryIds[0]!;

    await expectHubError(
      confirmBrainEntry(h.db, org.editor, {
        entryId,
        provenance: { basis: 'assumption', sources: [source] },
      }),
      'VALIDATION_FAILED',
    );
    const same = await putBrainEntry(h.db, org.editor, {
      entryId,
      entry: objective('Open a second site'),
      provenance: { basis: 'assumption', sources: [source] },
    });
    expect(same.change).toBe('unchanged');
    // Saving a draft with nothing in it is still refused.
    await expectHubError(
      saveVersion(h.db, org.editor, { repositoryId, draftId: same.draftId, message: 'Nothing' }),
      'VALIDATION_FAILED',
    );

    // Confirming still runs the brain's checks: a source from outside the organisation fails.
    const error = await expectHubError(
      confirmBrainEntry(h.db, org.editor, {
        entryId,
        provenance: { basis: 'verified-fact', sources: [stated(h.outside.owner)] },
      }),
      'VALIDATION_FAILED',
    );
    expect(error.details?.issues).toContainEqual(
      expect.objectContaining({ field: '/provenance/sources/0', code: 'invalid-reference' }),
    );
    // A missing entry is NOT_FOUND.
    await expectHubError(
      confirmBrainEntry(h.db, org.editor, {
        entryId: '00000000-0000-4000-8000-000000000000',
        provenance: { basis: 'verified-fact', sources: [source] },
      }),
      'NOT_FOUND',
    );
  });
});
