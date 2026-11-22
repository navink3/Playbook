/**
 * Change request 020 on the Company Brain, data and connection screens: what their server
 * helpers read. Real PostgreSQL as hub_app, through the same core and connector services the
 * screens call (appDatabase() is pointed at the test database).
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor, ConnectorDefinition } from '@hub/contracts';
import { createConnection, seedCatalogue } from '@hub/connectors';
import {
  createDataset,
  deleteDraft,
  getBrain,
  publishDraft,
  putBrainEntry,
  saveVersion,
  uploadFile,
} from '@hub/core';
import { createDatabase } from '@hub/db';
import { createApiHarness, type ApiHarness, type Organisation } from '../../api/testing/harness';
import { connectionDefinition } from '../connections/server';
import { brainFacts, connectionChoices, documentList } from './server';

let h: ApiHarness;
let a: Organisation;
const savedDatabaseUrl = process.env.DATABASE_URL;

beforeAll(async () => {
  h = await createApiHarness();
  // The screens' helpers use appDatabase(), which reads DATABASE_URL on first use.
  process.env.DATABASE_URL = h.tdb.appUrl;
  a = await h.organisation({ name: 'Oat Works' });
});

afterAll(async () => {
  process.env.DATABASE_URL = savedDatabaseUrl;
  await h?.close();
});

const bytes = (text: string) => new Uint8Array(Buffer.from(text, 'utf8'));

/** Adds a fact to the Company Brain as the screens do: a draft of its own, saved and applied. */
async function addFact(actor: Actor, name: string, sources: unknown[], basis = 'assumption') {
  const put = await putBrainEntry(h.db, actor, {
    entry: { typeId: 'hub.company.objective', data: { name } },
    provenance: { basis, sources },
  } as Parameters<typeof putBrainEntry>[2]);
  await saveVersion(h.db, actor, {
    repositoryId: put.repositoryId,
    draftId: put.draftId,
    message: `Added ${name}`,
  });
  await publishDraft(h.db, actor, { repositoryId: put.repositoryId, draftId: put.draftId });
  await deleteDraft(h.db, actor, { repositoryId: put.repositoryId, draftId: put.draftId });
  return put.entryId;
}

describe('change request 020 on the Company Brain and data screens', () => {
  it('brainFacts reads every fact with its basis and openable sources in one read of the Company Brain', async () => {
    const brain = await getBrain(h.db, a.owner);
    const brainId = brain.repository.id;
    const document = await uploadFile(h.db, a.editor, {
      fileName: 'Board minutes.txt',
      bytes: bytes('Cash stays tight until spring.'),
    });
    const stated = { kind: 'person', userId: a.editor.id, statedAt: new Date().toISOString() };
    const grow = await addFact(a.editor, 'Grow revenue', [stated], 'verified-fact');
    const cash = await addFact(a.editor, 'Keep cash', [{ kind: 'file', fileId: document.id }]);

    const reads = async () =>
      Number(
        (
          await h.owner.query<{ n: number }>(
            `select count(*)::int as n from audit_log
              where action = 'repo.view' and resource_id = $1 and actor_id = $2`,
            [brainId, a.viewer.id],
          )
        ).rows[0]!.n,
      );
    const before = await reads();
    const facts = await brainFacts(a.viewer, brainId);
    // One listEntries call, not one read per fact.
    expect((await reads()) - before).toBe(1);

    const byId = Object.fromEntries(facts.map((f) => [f.id, f]));
    expect(byId[grow]).toMatchObject({
      title: 'Grow revenue',
      provenance: { basis: 'verified-fact' },
      authorship: { createdBy: { id: a.editor.id } },
    });
    // A person's statement opens the fact's history, from core (change request 020 A).
    expect(byId[grow]!.sources).toEqual([
      expect.objectContaining({
        accessible: true,
        label: 'Stated by Ed Editor',
        href: `/repositories/${brainId}/entries/${grow}/history`,
      }),
    ]);
    expect(byId[cash]).toMatchObject({ provenance: { basis: 'assumption' } });
    expect(byId[cash]!.sources).toEqual([
      expect.objectContaining({
        label: 'Board minutes.txt',
        href: `/api/v1/files/${document.id}/content`,
        excerpt: 'Cash stays tight until spring.',
      }),
    ]);
    for (const fact of facts) expect(fact.versionId).toMatch(/^[0-9a-f]{64}$/);
  });

  it('documentList gives the documents for the data screen and the fact editor, newest first', async () => {
    const org = await h.organisation({ name: 'Paper Mill' });
    const first = await uploadFile(h.db, org.editor, {
      fileName: 'Supplier terms.txt',
      bytes: bytes('Thirty days.'),
    });
    const second = await uploadFile(h.db, org.editor, {
      fileName: 'Pricing memo.md',
      bytes: bytes('# Prices'),
    });
    await createDataset(h.db, org.editor, {
      fileName: 'orders.csv',
      bytes: bytes('Region,Orders\nNorth,12\n'),
    });
    expect((await documentList(org.viewer)).map((d) => d.id)).toEqual([second.id, first.id]);
    // Another organisation's people see only their own.
    expect((await documentList(a.viewer)).map((d) => d.id)).not.toContain(first.id);
  });
});

describe('change request 020 on the connection screens', () => {
  it("a connection's tools are those of the version it was made with, after a newer version is published", async () => {
    const id = `tide-desk-${randomBytes(3).toString('hex')}`;
    const tool = (toolId: string, name: string) => ({
      id: toolId,
      name,
      description: `${name} for a harbour.`,
      risk: 'read' as const,
      input: { fields: [] },
      output: {
        fields: [{ key: 'summary', label: 'Summary', kind: 'text' as const, required: true }],
      },
      operation: { kind: 'http' as const, method: 'GET' as const, path: `/${toolId}` },
    });
    const first: ConnectorDefinition = {
      id,
      version: 1,
      name: 'Tide desk',
      category: 'data',
      description: 'Tide tables for a harbour.',
      status: 'available',
      auth: { kind: 'none' },
      baseUrl: 'https://api.tide-desk.example',
      tools: [tool('tides', 'Tides')],
    };
    const seeder = createDatabase(h.tdb.ownerUrl, { max: 1 });
    try {
      await seedCatalogue(seeder.db, [first]);
      const { connection } = await createConnection(h.db, a.owner, {
        connectorId: id,
        name: 'Tides',
      });
      await seedCatalogue(seeder.db, [
        { ...first, version: 2, tools: [tool('tides', 'Tides'), tool('surge', 'Storm surge')] },
      ]);

      const definition = await connectionDefinition(a.viewer, connection);
      expect(definition?.version).toBe(1);
      expect(definition?.tools.map((t) => t.id)).toEqual(['tides']);
      // The Company Brain's source choices offer the same tools.
      const choice = (await connectionChoices(a.viewer)).find(
        (c) => c.connection.id === connection.id,
      );
      expect(choice?.definition?.tools.map((t) => t.id)).toEqual(['tides']);
      // An app with no definition at that version has none to show.
      expect(
        await connectionDefinition(a.viewer, { connectorId: id, connectorVersion: 9 }),
      ).toBeUndefined();
    } finally {
      await seeder.close();
    }
  });
});
