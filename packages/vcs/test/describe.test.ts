import { loadPlatformData, TypeRegistry } from '@playbook/ontology';
import { loadTypeExamples } from '@playbook/contracts/data';
import { findBannedTerms, type EntryChange, type EntryObject } from '@playbook/contracts';
import { describe, expect, it } from 'vitest';
import { compareTrees, describeChanges, entryTitle, hashEntry } from '../src/index.js';
import { registry } from './merge-fixtures.js';

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;
const POINTER = /(^|[\s(:"])\/[A-Za-z]/;

function changesBetween(before: EntryObject[], after: EntryObject[]): EntryChange[] {
  const tree = (entries: EntryObject[]) => ({
    entries: Object.fromEntries(entries.map((e) => [e.id, hashEntry(e)])),
  });
  const lookup = new Map([...before, ...after].map((e) => [hashEntry(e), e]));
  return compareTrees(tree(before), tree(after), lookup, {
    titleOf: (e) => entryTitle(registry, e),
  });
}

describe('describeChanges', () => {
  it('an added, changed and removed entry of each base type match the snapshot and use no banned terms', async () => {
    const examples = loadTypeExamples().sort((a, b) => (a.typeId < b.typeId ? -1 : 1));
    const lines: string[] = [];
    examples.forEach((example, i) => {
      const def = registry.requireType({ id: example.typeId, version: example.typeVersion });
      const data = example.valid[0]!;
      const id = `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`;
      const added: EntryObject = { id, typeId: def.id, typeVersion: def.version, data };
      // Changed: a new title, and the last other field the example fills is cleared.
      const present = def.fields.map((f) => f.key).filter((k) => k !== def.titleField && k in data);
      const changedData: Record<string, unknown> = {
        ...data,
        [def.titleField]: `${String(data[def.titleField])} (revised)`,
      };
      if (present.length > 0) delete changedData[present.at(-1)!];
      const changed: EntryObject = { ...added, data: changedData };

      lines.push(`${def.id}`);
      for (const step of [
        changesBetween([], [added]),
        changesBetween([added], [changed]),
        changesBetween([changed], []),
      ]) {
        expect(step).toHaveLength(1);
        const [sentence] = describeChanges(step, registry);
        expect(findBannedTerms(sentence!)).toEqual([]);
        expect(sentence).not.toMatch(UUID);
        expect(sentence).not.toMatch(POINTER);
        lines.push(`  ${sentence}`);
      }
    });
    expect(examples.length).toBe(registry.latestTypes().length);
    await expect(`${lines.join('\n')}\n`).toMatchFileSnapshot(
      './__snapshots__/describe-base-types.txt',
    );
  });

  it('reads as the plain-language example and orders sentences deterministically', () => {
    const process = (name: string, owner: string, steps: string[]): EntryObject => ({
      id: '00000000-0000-4000-8000-000000000100',
      typeId: 'hub.process',
      typeVersion: 1,
      data: {
        name,
        objective: 'Keep prices current.',
        ownerRole: owner,
        steps: steps.map((entryId) => ({ entryId })),
      },
    });
    const step = (id: string, name: string): EntryObject => ({
      id,
      typeId: 'hub.step',
      typeVersion: 1,
      data: { name, instructions: 'Do it.' },
    });
    const s1 = step('00000000-0000-4000-8000-000000000201', 'Collect prices');
    const s2 = step('00000000-0000-4000-8000-000000000202', 'Compare with rivals');
    const old = step('00000000-0000-4000-8000-000000000203', 'Fax the list');
    const changes = changesBetween(
      [process('Price review', 'Finance', [s1.id, old.id]), s1, old],
      [process('Price review', 'Sales', [s1.id, s2.id]), s1, s2],
    );
    const summary = describeChanges(changes, registry);
    expect(summary).toEqual([
      'Added "Compare with rivals" (Step).',
      'Changed "Price review" (Process): Owner (role); Steps, in order.',
      'Removed "Fax the list" (Step).',
    ]);
    expect(describeChanges([...changes].reverse(), registry)).toEqual(summary);
  });

  it('names an untitled entry, an unknown field and a change of type version without ids', () => {
    const platform = loadPlatformData();
    const v1 = {
      id: 'test.widget',
      version: 1,
      label: 'Widget',
      pluralLabel: 'Widgets',
      description: 'A test type.',
      category: 'knowledge' as const,
      sharingClass: 'knowledge' as const,
      allowedIn: ['knowledge' as const],
      titleField: 'name',
      fields: [
        { key: 'name', label: 'Name', kind: 'text' as const, required: true },
        { key: 'size', label: 'Size', kind: 'number' as const },
      ],
    };
    const v2 = {
      ...v1,
      version: 2,
      fields: [...v1.fields, { key: 'colour', label: 'Colour', kind: 'text' as const }],
    };
    const widgets = new TypeRegistry({ ...platform, types: [v1, v2] });
    const id = '00000000-0000-4000-8000-000000000300';
    const summary = describeChanges(
      [
        { entryId: id, typeId: 'test.widget', title: '', change: 'added', fields: [] },
        {
          entryId: id,
          typeId: 'test.widget',
          title: 'Blue widget',
          change: 'changed',
          fields: [{ path: '/colour' }, { path: '/legacyCode' }],
          typeVersionChanged: { from: 1, to: 2 },
        },
        {
          entryId: id,
          typeId: 'test.widget',
          title: 'Plain widget',
          change: 'changed',
          fields: [],
          typeVersionChanged: { from: 1, to: 2 },
        },
        { entryId: id, typeId: 'test.unknown', title: 'Mystery', change: 'removed', fields: [] },
      ],
      widgets,
    );
    expect(summary).toEqual([
      'Added an untitled entry (Widget).',
      'Changed "Blue widget" (Widget): Colour, Legacy code. It now uses version 2 of the Widget type, instead of version 1.',
      'Changed "Plain widget" (Widget): it now uses version 2 of the Widget type, instead of version 1.',
      'Removed "Mystery" (Entry).',
    ]);
    for (const sentence of summary) expect(sentence).not.toMatch(UUID);
  });
});
