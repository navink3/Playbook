/**
 * Entry types and units read as stored, so a type an operator publishes is offered at once with no
 * restart. Real PostgreSQL as hub_app.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadBaseTypes, loadUnits } from '@playbook/contracts/data';
import { registerType } from '@playbook/ontology';
import { getEntryType, listEntryTypes, listUnits } from '../src/index.js';
import { expectPlaybookError } from './fixtures.js';
import { createRepositoryHarness, type RepositoryHarness } from './repositories-fixtures.js';

let h: RepositoryHarness;

beforeAll(async () => {
  h = await createRepositoryHarness();
});
afterAll(async () => {
  await h?.close();
});

const tier = (version: number, extra: Record<string, unknown> = {}) => ({
  id: 'acme.service-tier',
  version,
  label: 'Service tier',
  pluralLabel: 'Service tiers',
  description: 'A level of service and who it is for.',
  category: 'knowledge',
  sharingClass: 'knowledge',
  allowedIn: ['knowledge'],
  titleField: 'name',
  fields: [{ key: 'name', label: 'Name', kind: 'text', required: true }],
  ...extra,
});

describe('entry types and units as stored', () => {
  it('lists the latest version of every active base type, by kind of repository', async () => {
    const base = loadBaseTypes();
    const all = await listEntryTypes(h.db, h.org.viewer);
    expect(all.map((t) => t.id)).toEqual([...new Set(base.map((t) => t.id))].sort());
    for (const type of all)
      expect(type.version).toBe(
        Math.max(...base.filter((b) => b.id === type.id).map((b) => b.version)),
      );

    const brain = await listEntryTypes(h.db, h.org.viewer, { repositoryKind: 'brain' });
    expect(brain.length).toBeGreaterThan(0);
    expect(brain.every((t) => t.allowedIn.includes('brain'))).toBe(true);
    expect(brain.map((t) => t.id)).toEqual(
      all.filter((t) => t.allowedIn.includes('brain')).map((t) => t.id),
    );

    await expectPlaybookError(
      listEntryTypes(h.db, h.org.viewer, { repositoryKind: 'nonsense' }),
      'VALIDATION_FAILED',
    );
  });

  it('offers a type an operator publishes at once, and drops it when its latest version is deprecated', async () => {
    const before = await listEntryTypes(h.db, h.org.editor, { repositoryKind: 'knowledge' });
    expect(before.some((t) => t.id === 'acme.service-tier')).toBe(false);
    await expectPlaybookError(
      getEntryType(h.db, h.org.editor, { typeId: 'acme.service-tier' }),
      'NOT_FOUND',
    );

    await registerType(h.db, h.operator.owner, tier(1));
    const after = await listEntryTypes(h.db, h.org.editor, { repositoryKind: 'knowledge' });
    expect(after.find((t) => t.id === 'acme.service-tier')).toMatchObject({
      version: 1,
      label: 'Service tier',
    });
    expect(
      await listEntryTypes(h.db, h.org.editor, { repositoryKind: 'brain' }),
    ).not.toContainEqual(expect.objectContaining({ id: 'acme.service-tier' }));
    expect(await getEntryType(h.db, h.org.editor, { typeId: 'acme.service-tier' })).toMatchObject({
      version: 1,
    });

    await registerType(h.db, h.operator.owner, tier(2, { status: 'deprecated' }));
    const deprecated = await listEntryTypes(h.db, h.org.editor);
    expect(deprecated.some((t) => t.id === 'acme.service-tier')).toBe(false);
    // Entries of it still read: the type itself, at any version.
    expect(await getEntryType(h.db, h.org.editor, { typeId: 'acme.service-tier' })).toMatchObject({
      version: 2,
      status: 'deprecated',
    });
    expect(
      await getEntryType(h.db, h.org.editor, { typeId: 'acme.service-tier', version: 1 }),
    ).toMatchObject({ version: 1 });
    await expectPlaybookError(
      getEntryType(h.db, h.org.editor, { typeId: 'acme.service-tier', version: 3 }),
      'NOT_FOUND',
    );
  });

  it('reads one type by id and version, and refuses malformed input', async () => {
    const principle = loadBaseTypes().find((t) => t.id === 'hub.principle')!;
    expect(
      await getEntryType(h.db, h.outside.viewer, {
        typeId: 'hub.principle',
        version: principle.version,
      }),
    ).toEqual(principle);
    await expectPlaybookError(
      getEntryType(h.db, h.org.viewer, { typeId: 'hub.nothing' }),
      'NOT_FOUND',
    );
    await expectPlaybookError(
      getEntryType(h.db, h.org.viewer, { typeId: 'Not a type' }),
      'VALIDATION_FAILED',
    );
    await expectPlaybookError(
      getEntryType(h.db, h.org.viewer, { typeId: 'hub.principle', version: 0 }),
      'VALIDATION_FAILED',
    );
    await expectPlaybookError(getEntryType(h.db, h.org.viewer, {}), 'VALIDATION_FAILED');
  });

  it('lists the units as stored, by dimension, for any signed-in actor', async () => {
    const seeded = loadUnits();
    const units = await listUnits(h.db, h.org.viewer);
    expect(units.dimensions.map((d) => d.id).sort()).toEqual(
      seeded.dimensions.map((d) => d.id).sort(),
    );
    expect(units.units.map((u) => u.code).sort()).toEqual(seeded.units.map((u) => u.code).sort());

    const currency = await listUnits(h.db, h.outside.owner, { dimension: 'currency' });
    expect(currency.units.length).toBeGreaterThan(0);
    expect(currency.units.every((u) => u.dimension === 'currency')).toBe(true);
    expect(currency.dimensions).toEqual(units.dimensions);

    const agent = await h.agentFor(h.org.editor);
    expect((await listUnits(h.db, agent)).units.length).toBe(units.units.length);
    expect((await listEntryTypes(h.db, agent)).length).toBeGreaterThan(0);
    await expectPlaybookError(
      listUnits(h.db, h.org.viewer, { colour: 'red' }),
      'VALIDATION_FAILED',
    );
  });
});
