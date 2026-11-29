/**
 * The Company Brain service's other rules: starting the brain, who may write, links to datasets,
 * connections, entries and sources, required fields, relationships and paging. Real PostgreSQL,
 * as hub_app.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerType } from '@playbook/ontology';
import {
  checkBrainEntry,
  ensureBrain,
  getBrain,
  listDrafts,
  listEntries,
  listMissingInformation,
  listRelationships,
  listRepositories,
  publishDraft,
  putBrainEntry,
  saveVersion,
} from '../src/index.js';
import { expectPlaybookError } from './fixtures.js';
import { createRepositoryHarness, type RepositoryHarness } from './repositories-fixtures.js';
import {
  freshOrganisation,
  insertConnection,
  insertDataset,
  metric,
  objective,
  profile,
  relationship,
  role,
  stated,
  system,
  writeBrain,
} from './brain-fixtures.js';

let h: RepositoryHarness;

beforeAll(async () => {
  h = await createRepositoryHarness();
});
afterAll(async () => {
  await h?.close();
});

const issuesOf = (error: { details?: { issues?: unknown[] } }) => error.details?.issues ?? [];

describe('starting the brain', () => {
  it('starts one brain however many ask at once, and getBrain starts it on first use', async () => {
    const org = await freshOrganisation(h);
    const brains = await Promise.all([
      ensureBrain(h.db, org.editor),
      ensureBrain(h.db, org.owner),
      ensureBrain(h.db, org.admin),
    ]);
    expect(new Set(brains.map((b) => b.id)).size).toBe(1);
    expect(await listRepositories(h.db, org.owner, { kind: 'brain' })).toHaveLength(1);
    expect(brains[0]).toMatchObject({ name: 'Company Brain', slug: 'company-brain' });

    const other = await freshOrganisation(h);
    const brain = await getBrain(h.db, other.editor, { orgId: other.id });
    expect(brain).toMatchObject({
      repository: { kind: 'brain', orgId: other.id, visibility: 'private' },
      profileComplete: false,
      entryCounts: {},
    });
  });

  it('a viewer reads the brain but cannot start or write it', async () => {
    const org = await freshOrganisation(h);
    await expectPlaybookError(getBrain(h.db, org.viewer), 'NOT_FOUND');
    await expectPlaybookError(listMissingInformation(h.db, org.viewer), 'NOT_FOUND');
    await expectPlaybookError(ensureBrain(h.db, org.viewer), 'FORBIDDEN');

    await writeBrain(h, org.editor, [profile(), role('Buyer'), role('Planner')]);
    const brain = await getBrain(h.db, org.viewer);
    expect(brain.entryCounts).toEqual({ 'hub.company.profile': 1, 'hub.company.role': 2 });
    expect(brain.profileComplete).toBe(true);
    await expectPlaybookError(
      putBrainEntry(h.db, org.viewer, {
        entry: role('Viewer role'),
        provenance: { basis: 'assumption', sources: [stated(org.viewer)] },
      }),
      'FORBIDDEN',
    );
  });

  it("an agent's facts wait in a draft for a person", async () => {
    const org = await freshOrganisation(h);
    const brain = await ensureBrain(h.db, org.editor);
    const agent = await h.agentFor(org.editor);
    const put = await putBrainEntry(h.db, agent, {
      entry: role('Credit controller'),
      provenance: { basis: 'assumption', sources: [stated(org.editor)] },
    });
    await saveVersion(h.db, agent, {
      repositoryId: brain.id,
      draftId: put.draftId,
      message: 'Suggested a role',
    });
    await expectPlaybookError(
      publishDraft(h.db, agent, { repositoryId: brain.id, draftId: put.draftId }),
      'AGENT_NOT_ALLOWED',
    );
    expect((await listEntries(h.db, org.editor, { repositoryId: brain.id })).entries).toEqual([]);
    const drafts = await listDrafts(h.db, org.editor, { repositoryId: brain.id });
    expect(drafts).toContainEqual(
      expect.objectContaining({ id: put.draftId, ownerUserId: org.editor.id }),
    );

    await publishDraft(h.db, org.editor, { repositoryId: brain.id, draftId: put.draftId });
    expect(
      (await listEntries(h.db, org.editor, { repositoryId: brain.id })).entries.map((e) => e.id),
    ).toEqual([put.entryId]);
  });

  it('refuses types that do not belong in a brain, and a second profile', async () => {
    const org = await freshOrganisation(h);
    await writeBrain(h, org.editor, [profile()]);
    const provenance = { basis: 'assumption' as const, sources: [stated(org.editor)] };
    await expectPlaybookError(
      putBrainEntry(h.db, org.editor, {
        entry: { typeId: 'hub.principle', data: { name: 'Cash first', statement: 'Why.' } },
        provenance,
      }),
      'TYPE_NOT_ALLOWED_HERE',
    );
    await expectPlaybookError(
      putBrainEntry(h.db, org.editor, { entry: profile('Second Ltd'), provenance }),
      'SINGLETON_EXISTS',
    );
    // Neither left a draft behind.
    const brain = await ensureBrain(h.db, org.editor);
    expect(await listDrafts(h.db, org.editor, { repositoryId: brain.id })).toHaveLength(1);
  });
});

describe('links to company data', () => {
  it('a data source must be a dataset column or connected app tool of the same organisation', async () => {
    const org = await freshOrganisation(h);
    const provenance = { basis: 'verified-fact' as const, sources: [stated(org.editor)] };
    const datasetId = await insertDataset(h, org.id, org.owner.id, ['margin', 'revenue']);
    const foreignDataset = await insertDataset(h, h.outside.id, h.outside.owner.id, ['margin']);
    const connectionId = await insertConnection(h, org.id, org.owner.id);
    const foreignConnection = await insertConnection(h, h.outside.id, h.outside.owner.id);

    const refused = async (source: Record<string, unknown>, detail: string) => {
      const error = await expectPlaybookError(
        putBrainEntry(h.db, org.editor, { entry: metric('Gross margin', source), provenance }),
        'VALIDATION_FAILED',
      );
      expect(issuesOf(error)).toEqual([
        expect.objectContaining({
          field: '/entry/data/source',
          code: 'invalid-reference',
          message: expect.stringContaining(detail),
        }),
      ]);
    };
    await refused(
      { kind: 'dataset-column', datasetId: randomUUID(), column: 'margin' },
      'dataset that does not exist in your organisation',
    );
    await refused(
      { kind: 'dataset-column', datasetId: foreignDataset, column: 'margin' },
      'dataset that does not exist in your organisation',
    );
    await refused({ kind: 'dataset-column', datasetId, column: 'cost' }, 'no column called "cost"');
    await refused(
      { kind: 'connector-tool', connectionId: foreignConnection, toolId: 'list-records' },
      'connected app that does not exist in your organisation',
    );
    await refused(
      { kind: 'connector-tool', connectionId, toolId: 'delete-everything' },
      'no tool called "delete-everything"',
    );
    await refused({ kind: 'brain-entry', entryId: randomUUID() }, 'not in the Company Brain');

    const written = await writeBrain(h, org.editor, [
      {
        ...metric('Gross margin', { kind: 'dataset-column', datasetId, column: 'margin' }),
        provenance,
      },
      {
        ...metric('Open orders', { kind: 'connector-tool', connectionId, toolId: 'list-records' }),
        provenance,
      },
    ]);
    expect(written.entryIds).toHaveLength(2);
    // A brain entry link resolves in the draft being written.
    const linked = await putBrainEntry(h.db, org.editor, {
      entry: metric('Margin again', {
        kind: 'brain-entry',
        entryId: written.entryIds[0],
        field: 'value',
      }),
      provenance,
    });
    expect(linked.change).toBe('added');
    await expectPlaybookError(
      putBrainEntry(h.db, org.editor, {
        entry: metric('Margin field', {
          kind: 'brain-entry',
          entryId: written.entryIds[0],
          field: 'nothing',
        }),
        provenance,
      }),
      'VALIDATION_FAILED',
    );
  });

  it("a system's connection must be one of the organisation's", async () => {
    const org = await freshOrganisation(h);
    const provenance = { basis: 'verified-fact' as const, sources: [stated(org.editor)] };
    const connectionId = await insertConnection(h, org.id, org.owner.id);
    const foreign = await insertConnection(h, h.outside.id, h.outside.owner.id);
    const error = await expectPlaybookError(
      putBrainEntry(h.db, org.editor, {
        entry: system('Ledger', { connectionId: foreign }),
        provenance,
      }),
      'VALIDATION_FAILED',
    );
    expect(issuesOf(error)).toEqual([
      expect.objectContaining({ field: '/entry/data/connectionId', code: 'invalid-reference' }),
    ]);
    const ok = await putBrainEntry(h.db, org.editor, {
      entry: system('Ledger', { connectionId }),
      provenance,
    });
    expect(ok.change).toBe('added');
  });

  it('company sources must exist in the organisation, and every problem is listed at once', async () => {
    const org = await freshOrganisation(h);
    const foreignFile = await h.createFile(h.outside.id, h.outside.owner.id);
    const ownFile = await h.createFile(org.id, org.owner.id);
    const datasetId = await insertDataset(h, org.id, org.owner.id, ['margin']);
    const error = await expectPlaybookError(
      putBrainEntry(h.db, org.editor, {
        entry: { typeId: 'hub.company.fact', data: { name: 'Margin' } },
        provenance: {
          basis: 'verified-fact',
          sources: [
            { kind: 'file', fileId: foreignFile },
            stated(h.outside.owner),
            { kind: 'dataset', datasetId, version: 2 },
            { kind: 'dataset', datasetId, version: 1, column: 'cost' },
          ],
        },
      }),
      'VALIDATION_FAILED',
    );
    expect(issuesOf(error)).toEqual([
      expect.objectContaining({ field: '/entry/data/statement', code: 'required' }),
      expect.objectContaining({ field: '/provenance/sources/0', code: 'invalid-reference' }),
      expect.objectContaining({ field: '/provenance/sources/1', code: 'invalid-reference' }),
      expect.objectContaining({ field: '/provenance/sources/2', code: 'invalid-reference' }),
      expect.objectContaining({ field: '/provenance/sources/3', code: 'invalid-reference' }),
    ]);

    const checked = await checkBrainEntry(h.db, org.editor, {
      entry: { typeId: 'hub.company.fact', data: { name: 'Margin', statement: 'It is 12%.' } },
      provenance: {
        basis: 'verified-fact',
        sources: [
          { kind: 'file', fileId: ownFile, location: { page: 1 } },
          { kind: 'dataset', datasetId, version: 1, column: 'margin' },
        ],
      },
    });
    expect(checked.entry.typeVersion).toBe(1);
    // Checking stores nothing.
    expect(await listDrafts(h.db, org.editor, { repositoryId: checked.repositoryId })).toEqual([]);
  });
});

describe('relationships', () => {
  it('a relationship joins two different entries, and can be listed for one entry', async () => {
    const org = await freshOrganisation(h);
    const provenance = { basis: 'assumption' as const, sources: [stated(org.editor)] };
    const written = await writeBrain(h, org.editor, [
      role('Finance director'),
      system('Ledger'),
      system('Bank'),
    ]);
    const [financeId, ledgerId, bankId] = written.entryIds as [string, string, string];
    const self = await expectPlaybookError(
      putBrainEntry(h.db, org.editor, {
        entry: relationship('Itself', ledgerId, ledgerId),
        provenance,
      }),
      'VALIDATION_FAILED',
    );
    expect(issuesOf(self)).toEqual([
      expect.objectContaining({ field: '/entry/data/to', code: 'invalid' }),
    ]);

    await writeBrain(h, org.editor, [
      relationship('Finance uses the ledger', financeId, ledgerId),
      relationship('Bank feeds the ledger', bankId, ledgerId, 'feeds'),
      relationship('Finance uses the bank', financeId, bankId),
    ]);
    const all = await listRelationships(h.db, org.viewer);
    expect(all.items.map((r) => `${r.fromTitle} ${r.kind} ${r.toTitle}`)).toEqual([
      'Bank feeds Ledger',
      'Finance director uses Bank',
      'Finance director uses Ledger',
    ]);
    const forBank = await listRelationships(h.db, org.viewer, { entryId: bankId });
    expect(forBank.items.map((r) => r.name)).toEqual([
      'Bank feeds the ledger',
      'Finance uses the bank',
    ]);

    const first = await listRelationships(h.db, org.viewer, { limit: 2 });
    expect(first.items).toHaveLength(2);
    const second = await listRelationships(h.db, org.viewer, {
      limit: 2,
      cursor: first.nextCursor,
    });
    expect(second.nextCursor).toBeUndefined();
    expect([...first.items, ...second.items]).toEqual(all.items);
    await expectPlaybookError(
      listRelationships(h.db, org.viewer, { cursor: 'not-a-cursor' }),
      'VALIDATION_FAILED',
    );
  });
});

describe('missing information', () => {
  it('lists required fields left empty under a newer type version, and pages', async () => {
    const base = {
      id: `acme.company.site${randomUUID().slice(0, 8).replace(/[0-9]/g, 'x')}`,
      label: 'Site',
      pluralLabel: 'Sites',
      description: 'A place the company works from.',
      category: 'company',
      sharingClass: 'company-private',
      allowedIn: ['brain'],
      titleField: 'name',
    };
    const name = { key: 'name', label: 'Name', kind: 'text', required: true };
    await registerType(h.db, h.operator.owner, { ...base, version: 1, fields: [name] });

    const org = await freshOrganisation(h);
    const provenance = { basis: 'verified-fact' as const, sources: [stated(org.owner)] };
    const written = await writeBrain(h, org.editor, [
      { typeId: base.id, data: { name: 'Leeds depot' }, provenance },
      { ...objective('Grow exports'), provenance },
    ]);
    const siteId = written.entryIds[0]!;
    const fieldKey = `field:${siteId}:address`;
    const keys = async () =>
      (await listMissingInformation(h.db, org.viewer, { limit: 200 })).items.map((i) => i.key);
    expect(await keys()).not.toContain(fieldKey);

    await registerType(h.db, h.operator.owner, {
      ...base,
      version: 2,
      fields: [name, { key: 'address', label: 'Address', kind: 'text', required: true }],
    });
    const page = await listMissingInformation(h.db, org.viewer, { limit: 200 });
    expect(page.items).toContainEqual({
      key: fieldKey,
      label: 'Leeds depot: Address',
      reason: 'This is needed but has not been filled in.',
      kind: 'required-field',
      typeId: base.id,
      entryId: siteId,
      field: 'address',
    });

    // Pages cover the list exactly once.
    const all = page.items;
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const next = await listMissingInformation(h.db, org.viewer, {
        limit: 4,
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...next.items.map((i) => i.key));
      cursor = next.nextCursor;
    } while (cursor);
    expect(seen).toEqual(all.map((i) => i.key));

    await writeBrain(h, org.editor, [
      {
        entryId: siteId,
        typeId: base.id,
        data: { name: 'Leeds depot', address: '1 Canal Street, Leeds' },
        provenance,
      },
    ]);
    expect(await keys()).not.toContain(fieldKey);
  });
});
