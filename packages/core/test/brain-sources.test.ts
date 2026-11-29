/**
 * A Company Brain fact is refused without an explicit basis and a source, through the repository
 * service (the REST operation putDraftEntry and the MCP tool put_draft_entry) as through the
 * Company Brain screens, and a draft holding an unsourced entry is never applied.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withActor } from '@playbook/db';
import { openRepository, putDraftChange, saveDraft } from '@playbook/vcs';
import {
  createDraft,
  ensureBrain,
  listEntries,
  publishDraft,
  putDraftEntry,
} from '../src/index.js';
import { draftRefName } from '../src/repositories/model.js';
import { expectPlaybookError } from './fixtures.js';
import { createRepositoryHarness, type RepositoryHarness } from './repositories-fixtures.js';
import { freshOrganisation, stated } from './brain-fixtures.js';

let h: RepositoryHarness;

beforeAll(async () => {
  h = await createRepositoryHarness();
});
afterAll(async () => {
  await h?.close();
});

const fact = (name: string) => ({
  typeId: 'hub.company.fact',
  typeVersion: 1,
  data: { name, statement: `${name}: nobody knows where this came from.` },
});
const fields = (error: { details?: { issues?: { field: string }[] } }) =>
  (error.details?.issues ?? []).map((i) => i.field);

describe('Company Brain sources', () => {
  it('putDraftEntry refuses a Company Brain fact without an explicit basis and source', async () => {
    const org = await freshOrganisation(h);
    const brain = await ensureBrain(h.db, org.editor);
    const draft = await createDraft(h.db, org.editor, { repositoryId: brain.id });
    const put = (provenance?: Record<string, unknown>) =>
      putDraftEntry(h.db, org.editor, {
        repositoryId: brain.id,
        draftId: draft.id,
        entry: fact('Unsourced claim'),
        ...(provenance ? { provenance } : {}),
      });

    expect(fields(await expectPlaybookError(put(), 'VALIDATION_FAILED'))).toEqual([
      '/provenance/basis',
      '/provenance/sources',
    ]);
    expect(
      fields(await expectPlaybookError(put({ basis: 'assumption' }), 'VALIDATION_FAILED')),
    ).toEqual(['/provenance/sources']);
    // Bad data and the missing source are listed together.
    const both = await expectPlaybookError(
      putDraftEntry(h.db, org.editor, {
        repositoryId: brain.id,
        draftId: draft.id,
        entry: { typeId: 'hub.company.fact', typeVersion: 1, data: {} },
        provenance: { basis: 'assumption' },
      }),
      'VALIDATION_FAILED',
    );
    expect(fields(both)).toContain('/provenance/sources');
    expect(fields(both)).toEqual(expect.arrayContaining(['/name', '/statement']));

    // With both, it is saved.
    const saved = await put({ basis: 'assumption', sources: [stated(org.editor)] });
    expect(saved.change).toBe('added');
  });

  it('publishDraft refuses a Company Brain draft holding an entry with no source', async () => {
    const org = await freshOrganisation(h);
    const brain = await ensureBrain(h.db, org.editor);
    const draft = await createDraft(h.db, org.editor, { repositoryId: brain.id });
    // An unsourced entry that reached a draft some other way (written below the services).
    await withActor(h.db, org.editor, async (tx) =>
      putDraftChange(tx, await openRepository(tx, brain.id), {
        refName: draftRefName(draft.id),
        entryId: '7d1f3c56-2a4b-4c8e-9f10-5b6a7c8d9e0f',
        entry: { id: '7d1f3c56-2a4b-4c8e-9f10-5b6a7c8d9e0f', ...fact('Slipped in') },
        provenance: {
          entryId: '7d1f3c56-2a4b-4c8e-9f10-5b6a7c8d9e0f',
          basis: 'assumption',
          sources: [],
          ai: 'none',
        },
        updatedBy: org.editor.id,
      }),
    );
    // ...and was saved below the services too, which check sources when saving.
    await withActor(h.db, org.editor, async (tx) =>
      saveDraft(tx, await openRepository(tx, brain.id), {
        refName: draftRefName(draft.id),
        author: org.editor,
        message: 'Unsourced',
        // Company Brain facts are company-private.
        isCompanyPrivate: () => true,
      }),
    );
    const refused = await expectPlaybookError(
      publishDraft(h.db, org.owner, { repositoryId: brain.id, draftId: draft.id }),
      'VALIDATION_FAILED',
    );
    expect(fields(refused)).toEqual([
      '/entries/7d1f3c56-2a4b-4c8e-9f10-5b6a7c8d9e0f/provenance/sources',
    ]);
    const main = await listEntries(h.db, org.viewer, { repositoryId: brain.id });
    expect(main.entries.map((e) => e.id)).not.toContain('7d1f3c56-2a4b-4c8e-9f10-5b6a7c8d9e0f');
  });
});
