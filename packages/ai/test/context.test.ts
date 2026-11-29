/** The context builder and source readers, against real PostgreSQL. */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PlaybookError, type Actor, type SourceRef } from '@playbook/contracts';
import { withActor } from '@playbook/db';
import {
  buildContext,
  createSourceReaders,
  readResolvedSource,
  registerSourceReader,
  sourceReaders,
} from '../src/index.js';
import { createHarness, entry, expectPlaybookError, type Harness } from './fixtures.js';

let h: Harness;
let actor: Actor;
let outsider: Actor;
let entrySource: SourceRef;
let fileSource: SourceRef;

beforeAll(async () => {
  h = await createHarness();
  const orgId = await h.createOrganisation('Alpha');
  actor = await h.createMember(orgId, 'viewer');
  outsider = await h.createMember(await h.createOrganisation('Bravo'), 'owner');
  const brain = await h.createRepository(orgId, actor.id, { kind: 'brain', name: 'Company Brain' });
  const fact = entry({ title: 'Head office', statement: 'Leeds' }, 'brain.fact');
  entrySource = {
    kind: 'entry',
    repositoryId: brain,
    entryId: fact.id,
    commitId: await h.createVersion(brain, orgId, actor, [fact]),
    fieldPath: '/statement',
  };
  const text = `${'x'.repeat(10)}Revenue grew 4%.${'y'.repeat(10)}`;
  fileSource = {
    kind: 'file',
    fileId: await h.createFile(orgId, actor.id, 'Board pack.txt', text),
    location: { start: 10, end: 26 },
  };
});

afterAll(async () => {
  await h?.close();
});

describe('buildContext', () => {
  it('reads entries through versioning and company material through resolveSources, as the actor', async () => {
    const external: SourceRef = {
      kind: 'external',
      title: 'Industry survey 2026',
      url: 'https://example.test',
    };
    const context = await withActor(h.db, actor, (tx) =>
      buildContext(tx, actor, [entrySource, fileSource, external, entrySource]),
    );
    expect(context.sources).toEqual([entrySource, fileSource, external]);
    expect(context.blocks.map((b) => [b.id, b.label])).toEqual([
      ['source-1', 'Head office (Company Brain)'],
      ['source-2', 'Board pack.txt'],
      ['source-3', 'Industry survey 2026'],
    ]);
    expect(JSON.parse(context.blocks[0]!.text)).toEqual({
      type: 'brain.fact@1',
      citedField: '/statement',
      data: { title: 'Head office', statement: 'Leeds' },
    });
    expect(context.blocks[1]!.text).toBe('Revenue grew 4%.');
    expect(context.text).toContain('<source id="source-2" kind="file">');
  });

  it('refuses the whole context when any source is unreadable', async () => {
    for (const source of [entrySource, fileSource])
      await expectPlaybookError(
        withActor(h.db, outsider, (tx) =>
          buildContext(tx, outsider, [{ kind: 'external', title: 'Fine' }, source]),
        ),
        'NOT_FOUND',
      );
  });

  it('uses readers registered by kind, in a registry or the shared one', async () => {
    const readers = createSourceReaders();
    readers.register('dataset', async (_tx, _actor, source) => ({
      label: `Dataset ${source.datasetId}`,
      text: 'month,sales\n2026-10,100',
    }));
    const dataset: SourceRef = { kind: 'dataset', datasetId: 'd1', version: 1 };
    const context = await withActor(h.db, actor, (tx) =>
      buildContext(tx, actor, [dataset], { readers }),
    );
    expect(context.blocks[0]).toMatchObject({
      label: 'Dataset d1',
      text: 'month,sales\n2026-10,100',
    });

    // The shared registry: what the services use.
    registerSourceReader('run', async () => {
      throw new PlaybookError('NOT_FOUND');
    });
    try {
      await expectPlaybookError(
        withActor(h.db, actor, (tx) => buildContext(tx, actor, [{ kind: 'run', runId: 'r1' }])),
        'NOT_FOUND',
      );
    } finally {
      sourceReaders.register('run', readResolvedSource);
    }
  });
});
