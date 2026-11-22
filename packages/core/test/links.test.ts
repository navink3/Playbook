/**
 * Change request 012, part 2: what a company-private entry links to is checked in every
 * repository kind, through the repository services themselves (checkEntries), not only through
 * putBrainEntry. Here: data links and private notes in a company's own knowledge repository.
 * Real PostgreSQL, as hub_app.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createDraft, putDraftEntry, saveVersion } from '../src/index.js';
import { expectHubError } from './fixtures.js';
import { createRepositoryHarness, type RepositoryHarness } from './repositories-fixtures.js';
import { freshOrganisation, insertDataset, metric, stated, writeBrain } from './brain-fixtures.js';

let h: RepositoryHarness;

beforeAll(async () => {
  h = await createRepositoryHarness();
});
afterAll(async () => {
  await h?.close();
});

const requirement = {
  typeId: 'hub.data-requirement',
  data: { name: 'Monthly revenue', description: 'Revenue, by month.', dataKind: 'number' },
};
const dataLink = (requirementId: string, source: Record<string, unknown>) => ({
  typeId: 'hub.data-link',
  data: { name: 'Our revenue', requirement: { entryId: requirementId }, source },
});

async function setUp() {
  const org = await freshOrganisation(h);
  const repo = await h.newRepository(org.owner, { name: 'Cash playbook (our copy)' });
  const written = await h.write(org.editor, repo.id, [requirement]);
  const requirementId = written.entryIds[0]!;
  const draft = await createDraft(h.db, org.editor, { repositoryId: repo.id, title: 'Links' });
  const put = (entryId: string | undefined, spec: ReturnType<typeof dataLink>, extra = {}) =>
    putDraftEntry(h.db, org.editor, {
      repositoryId: repo.id,
      draftId: draft.id,
      ...(entryId ? { entryId } : {}),
      entry: spec,
      ...extra,
    });
  return { org, repo, draft, requirementId, put };
}

describe('change request 012: link checks in every repository', () => {
  it('a data link in a knowledge repository must point at the organisation’s own data', async () => {
    const { org, repo, draft, requirementId, put } = await setUp();
    const own = await insertDataset(h, org.id, org.owner.id, ['revenue']);
    const theirs = await insertDataset(h, h.outside.id, h.outside.owner.id, ['revenue']);

    // Another organisation's dataset, and a column that does not exist: refused, nothing stored.
    for (const source of [
      { kind: 'dataset-column', datasetId: theirs, column: 'revenue' },
      { kind: 'dataset-column', datasetId: own, column: 'margin' },
    ]) {
      const error = await expectHubError(
        put(undefined, dataLink(requirementId, source)),
        'VALIDATION_FAILED',
      );
      expect(error.details?.issues).toEqual([
        expect.objectContaining({ field: '/source', code: 'invalid-reference' }),
      ]);
    }
    // The same messages whether the dataset is missing or another organisation's.
    const missing = await expectHubError(
      put(
        undefined,
        dataLink(requirementId, {
          kind: 'dataset-column',
          datasetId: '00000000-0000-4000-8000-000000000000',
          column: 'revenue',
        }),
      ),
      'VALIDATION_FAILED',
    );
    const other = await expectHubError(
      put(
        undefined,
        dataLink(requirementId, { kind: 'dataset-column', datasetId: theirs, column: 'revenue' }),
      ),
      'VALIDATION_FAILED',
    );
    expect(missing.details?.issues).toEqual(other.details?.issues);

    // The organisation's own dataset and column: stored and saved.
    const ok = await put(
      undefined,
      dataLink(requirementId, { kind: 'dataset-column', datasetId: own, column: 'revenue' }),
    );
    expect(ok.change).toBe('added');

    // saveVersion checks again: once the dataset is gone, the link no longer saves.
    await h.owner.query('delete from dataset_versions where dataset_id = $1', [own]);
    await h.owner.query('delete from datasets where id = $1', [own]);
    const stale = await expectHubError(
      saveVersion(h.db, org.editor, { repositoryId: repo.id, draftId: draft.id, message: 'Links' }),
      'VALIDATION_FAILED',
    );
    expect(stale.details?.issues).toEqual([
      expect.objectContaining({
        field: `/entries/${ok.entryId}/data/source`,
        code: 'invalid-reference',
      }),
    ]);
  });

  it('a brain-entry link outside the Company Brain resolves in the organisation’s brain', async () => {
    const { org, requirementId, put } = await setUp();
    const brain = await writeBrain(h, org.editor, [metric('Gross margin')]);
    const factId = brain.entryIds[0]!;
    const ok = await put(
      undefined,
      dataLink(requirementId, { kind: 'brain-entry', entryId: factId }),
    );
    expect(ok.change).toBe('added');

    // An entry of this repository, an unknown entry, or another organisation's fact: refused.
    const outsider = await freshOrganisation(h);
    const theirs = (await writeBrain(h, outsider.editor, [metric('Their margin')])).entryIds[0]!;
    for (const entryId of [requirementId, '00000000-0000-4000-8000-000000000000', theirs]) {
      const error = await expectHubError(
        put(undefined, dataLink(requirementId, { kind: 'brain-entry', entryId })),
        'VALIDATION_FAILED',
      );
      expect(error.details?.issues).toEqual([
        expect.objectContaining({
          field: '/source',
          code: 'invalid-reference',
          message: expect.stringContaining('not in the Company Brain'),
        }),
      ]);
    }
  });

  it('the company sources of a private note must be in the organisation', async () => {
    const { org, repo, draft, requirementId } = await setUp();
    const note = {
      typeId: 'hub.private-note',
      data: {
        name: 'Why we track this',
        about: { entryId: requirementId },
        body: 'Our bank asks.',
      },
    };
    const error = await expectHubError(
      putDraftEntry(h.db, org.editor, {
        repositoryId: repo.id,
        draftId: draft.id,
        entry: note,
        provenance: { basis: 'expert-knowledge', sources: [stated(h.outside.owner)] },
      }),
      'VALIDATION_FAILED',
    );
    expect(error.details?.issues).toEqual([
      expect.objectContaining({ field: '/provenance/sources/0', code: 'invalid-reference' }),
    ]);
    const ok = await putDraftEntry(h.db, org.editor, {
      repositoryId: repo.id,
      draftId: draft.id,
      entry: note,
      provenance: { basis: 'expert-knowledge', sources: [stated(org.owner)] },
    });
    expect(ok.change).toBe('added');
    await saveVersion(h.db, org.editor, {
      repositoryId: repo.id,
      draftId: draft.id,
      message: 'Note',
    });
  });
});
