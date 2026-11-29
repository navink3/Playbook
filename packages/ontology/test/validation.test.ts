import { describe, expect, it } from 'vitest';
import {
  findBannedTerms,
  PlaybookError,
  type EntryTypeDefinition,
  type FieldDefinition,
  type ValidationIssue,
} from '@playbook/contracts';
import { loadTypeExamples } from '@playbook/contracts/data';
import {
  assertValidEntry,
  canConvert,
  checkUnit,
  convertQuantity,
  createBaseRegistry,
  findUnit,
  isAllowedIn,
  sharingClassOf,
  unitsInDimension,
  validateEntry,
  type ResolveEntry,
  type ResolvedEntry,
} from '../src/index.js';

const UUID_A = '00000000-0000-4000-8000-0000000000a1';
const UUID_B = '00000000-0000-4000-8000-0000000000b2';
const UUID_MISSING = '00000000-0000-4000-8000-0000000000ff';

const noEntries: ResolveEntry = () => null;

function scorecard(overrides: Partial<EntryTypeDefinition> = {}): EntryTypeDefinition {
  return {
    id: 'ops.supplier-scorecard',
    version: 1,
    label: 'Supplier scorecard',
    pluralLabel: 'Supplier scorecards',
    description: 'How to score a supplier.',
    category: 'knowledge',
    sharingClass: 'knowledge',
    allowedIn: ['knowledge'],
    titleField: 'name',
    fields: [
      { key: 'name', label: 'Name', kind: 'text', required: true },
      { key: 'weight', label: 'Weight', kind: 'quantity', dimension: 'ratio', required: true },
    ],
    ...overrides,
  };
}

/** A resolver that finds every reference in the data, as an entry of the field's first target type. */
function resolverFor(
  fields: readonly FieldDefinition[],
  data: unknown,
): (id: string) => ResolvedEntry | null {
  const found = new Map<string, string>();
  const walk = (fs: readonly FieldDefinition[], value: unknown) => {
    if (!value || typeof value !== 'object') return;
    for (const f of fs) {
      const raw = (value as Record<string, unknown>)[f.key];
      const items = f.many && Array.isArray(raw) ? raw : [raw];
      for (const item of items) {
        if (f.kind === 'group') walk(f.fields, item);
        if (f.kind === 'reference' && item && typeof item === 'object') {
          const target = f.targetTypes[0] === '*' ? 'hub.overview' : f.targetTypes[0]!;
          found.set((item as { entryId: string }).entryId, target);
        }
      }
    }
  };
  walk(fields, data);
  return (id) => {
    const typeId = found.get(id);
    return typeId ? { typeId } : null;
  };
}

const registry = createBaseRegistry();

describe('validateEntry', () => {
  it('AT1: wrong type, missing required field and unknown unit are each rejected with a message naming the field', async () => {
    const ref = { id: 'hub.company.profile', version: 1 };
    const base = { name: 'Northfield Foods', description: 'Chilled meals.', industry: 'retail' };

    const wrongType = await validateEntry(
      registry,
      ref,
      { ...base, headcount: 'many' },
      {
        resolveEntry: noEntries,
      },
    );
    expect(wrongType).toEqual([
      {
        field: '/headcount',
        code: 'wrong-type',
        message: 'Employees: This is the wrong kind of value.',
      },
    ]);

    const { name: _name, ...withoutName } = base;
    const missing = await validateEntry(registry, ref, withoutName, { resolveEntry: noEntries });
    expect(missing).toEqual([
      { field: '/name', code: 'required', message: 'Company name: This is required.' },
    ]);

    const unknownUnit = await validateEntry(
      registry,
      ref,
      { ...base, annualRevenue: { value: 10, unit: 'doubloons' } },
      { resolveEntry: noEntries },
    );
    expect(unknownUnit).toEqual([
      {
        field: '/annualRevenue/unit',
        code: 'unknown-unit',
        message: 'Annual revenue (unit): This unit is not recognised. Choose a unit for money.',
      },
    ]);
  });

  it('AT4: every base type valid example passes and every invalid example fails with the stated issue code and path', async () => {
    const failures: string[] = [];
    let checked = 0;
    for (const examples of loadTypeExamples()) {
      const ref = { id: examples.typeId, version: examples.typeVersion };
      const def = registry.requireType(ref);
      for (const [i, data] of examples.valid.entries()) {
        const issues = await validateEntry(registry, ref, data, {
          resolveEntry: resolverFor(def.fields, data),
        });
        if (issues.length > 0)
          failures.push(`${examples.typeId} valid ${i}: ${JSON.stringify(issues)}`);
        checked++;
      }
      for (const example of examples.invalid) {
        const issues = await validateEntry(registry, ref, example.data, {
          resolveEntry: resolverFor(def.fields, example.data),
        });
        const match = issues.some(
          (issue) => issue.field === example.expect.path && issue.code === example.expect.code,
        );
        if (!match)
          failures.push(
            `${examples.typeId} "${example.description}": expected ${JSON.stringify(example.expect)}, got ${JSON.stringify(issues)}`,
          );
        for (const issue of issues)
          if (findBannedTerms(issue.message).length > 0)
            failures.push(`${examples.typeId}: banned word in "${issue.message}"`);
        checked++;
      }
    }
    expect(failures).toEqual([]);
    expect(checked).toBeGreaterThanOrEqual(36 + 49);
  });

  it('AT5: a reference to a missing entry, or to an entry of a type not in targetTypes, is rejected with invalid-reference', async () => {
    const ref = { id: 'hub.benchmark', version: 1 };
    const example = loadTypeExamples().find((e) => e.typeId === 'hub.benchmark')!;
    const data = { ...example.valid[0], metric: { entryId: UUID_A } };

    const missing = await validateEntry(registry, ref, data, { resolveEntry: () => null });
    expect(missing).toEqual([
      {
        field: '/metric',
        code: 'invalid-reference',
        message: expect.stringMatching(
          /^Metric entry: This points at something that does not exist/,
        ),
      },
    ]);

    const wrongType = await validateEntry(registry, ref, data, {
      resolveEntry: async () => ({ typeId: 'hub.principle' }),
    });
    expect(wrongType).toEqual([
      {
        field: '/metric',
        code: 'invalid-reference',
        message: expect.stringContaining('It must point at one of: Metric.'),
      },
    ]);

    const fine = await validateEntry(registry, ref, data, {
      resolveEntry: () => ({ typeId: 'hub.metric' }),
    });
    expect(fine).toEqual([]);

    // References in lists are each checked, and "*" accepts any existing entry.
    const process = { id: 'hub.process', version: 1 };
    const processDef = registry.requireType(process);
    const processExample = loadTypeExamples().find((e) => e.typeId === 'hub.process')!.valid[0]!;
    const steps = {
      ...processExample,
      steps: [{ entryId: UUID_A }, { entryId: UUID_MISSING }, { entryId: UUID_B }],
    };
    const known = new Map([
      [UUID_A, 'hub.step'],
      [UUID_B, 'hub.metric'],
    ]);
    const resolveKnown: ResolveEntry = (id) => {
      const typeId = known.get(id) ?? resolverFor(processDef.fields, processExample)(id)?.typeId;
      return typeId ? { typeId } : null;
    };
    const listIssues = await validateEntry(registry, process, steps, {
      resolveEntry: resolveKnown,
    });
    expect(listIssues.map((i) => [i.field, i.code])).toEqual([
      ['/steps/1', 'invalid-reference'],
      ['/steps/2', 'invalid-reference'],
    ]);
    expect(listIssues[0]!.message).toMatch(/^Steps, in order \(item 2\): /);

    const note = { id: 'hub.private-note', version: 1 };
    const noteExample = loadTypeExamples().find((e) => e.typeId === 'hub.private-note')!.valid[0]!;
    const about = { ...noteExample, about: { entryId: UUID_A } };
    expect(
      await validateEntry(registry, note, about, { resolveEntry: () => ({ typeId: 'hub.step' }) }),
    ).toEqual([]);
    expect(
      (await validateEntry(registry, note, about, { resolveEntry: noEntries })).map((i) => i.code),
    ).toEqual(['invalid-reference']);
  });

  it('lists every issue at once, with field paths into lists and groups', async () => {
    const ref = { id: 'hub.company.profile', version: 1 };
    const issues = await validateEntry(
      registry,
      ref,
      {
        description: '',
        industry: 'nowhere',
        businessModels: ['b2b', 'bartering'],
        annualRevenue: { value: -5, unit: 'kg' },
        surprise: true,
      },
      { resolveEntry: noEntries },
    );
    expect(issues.map((i) => [i.field, i.code])).toEqual(
      expect.arrayContaining([
        ['/name', 'required'],
        ['/description', 'required'],
        ['/industry', 'not-an-option'],
        ['/businessModels/1', 'not-an-option'],
        ['/annualRevenue/value', 'out-of-range'],
        ['/annualRevenue/unit', 'unknown-unit'],
        ['/surprise', 'unknown-field'],
      ]),
    );
    expect(issues).toHaveLength(7);
    const byField = new Map(issues.map((i) => [i.field, i.message]));
    expect(byField.get('/businessModels/1')).toMatch(/^Business model \(item 2\): /);
    expect(byField.get('/annualRevenue/value')).toBe(
      'Annual revenue (amount): This value is outside the allowed range. It must be at least 0.',
    );
    expect(byField.get('/surprise')).toBe(
      '"surprise": This field is not part of this kind of entry.',
    );
  });

  it('treats null and empty values in required fields as missing', async () => {
    const ref = { id: 'hub.company.profile', version: 1 };
    const issues = await validateEntry(
      registry,
      ref,
      { name: null, description: '', industry: 'retail' },
      { resolveEntry: noEntries },
    );
    expect(issues.map((i) => [i.field, i.code])).toEqual([
      ['/name', 'required'],
      ['/description', 'required'],
    ]);
  });

  it('reports a data source of the right kind by its own parts', async () => {
    const ref = { id: 'hub.data-link', version: 1 };
    const example = loadTypeExamples().find((e) => e.typeId === 'hub.data-link')!.valid[0]!;
    const data = { ...example, source: { kind: 'dataset-column', datasetId: 'not-an-id' } };
    const issues = await validateEntry(registry, ref, data, {
      resolveEntry: () => ({ typeId: 'hub.data-requirement' }),
    });
    expect(issues.map((i) => [i.field, i.code])).toEqual([
      ['/source/column', 'required'],
      ['/source/datasetId', 'invalid-format'],
    ]);
  });

  it('rejects requirement bindings in a company automation', async () => {
    const ref = { id: 'hub.automation', version: 1 };
    const example = loadTypeExamples().find((e) => e.typeId === 'hub.automation')!.valid[0]!;
    const spec = structuredClone((example as { spec: { inputs: { binding: unknown }[] } }).spec);
    spec.inputs[0]!.binding = { kind: 'requirement', entryId: UUID_A };
    const issues = await validateEntry(
      registry,
      ref,
      { ...example, spec },
      { resolveEntry: resolverFor(registry.requireType(ref).fields, example) },
    );
    expect(issues.map((i) => [i.field, i.code])).toEqual([['/spec/inputs/0/binding', 'invalid']]);
  });

  it('reports an unknown type version as a single issue, and assertValidEntry throws VALIDATION_FAILED', async () => {
    const issues = await validateEntry(
      registry,
      { id: 'hub.principle', version: 99 },
      {},
      { resolveEntry: noEntries },
    );
    expect(issues).toHaveLength(1);
    expect(issues[0]!.code).toBe('invalid');

    const error = await assertValidEntry(
      registry,
      { id: 'hub.company.profile', version: 1 },
      {},
      { resolveEntry: noEntries },
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PlaybookError);
    expect((error as PlaybookError).code).toBe('VALIDATION_FAILED');
    const listed = (error as PlaybookError).details?.issues as ValidationIssue[];
    expect(listed.map((i) => i.field)).toEqual(['/name', '/description', '/industry']);
  });
});

describe('registering a type (no database)', () => {
  it('a type registered in the registry validates entries at once', async () => {
    const local = createBaseRegistry();
    const ref = { id: 'ops.supplier-scorecard', version: 1 };
    expect((await validateEntry(local, ref, {}, { resolveEntry: noEntries }))[0]!.code).toBe(
      'invalid',
    );
    const stored = local.register(scorecard());
    expect(Object.isFrozen(stored)).toBe(true);
    expect(Object.isFrozen(stored.fields[0])).toBe(true);
    expect(
      await validateEntry(
        local,
        ref,
        { name: 'Delivery', weight: { value: 30, unit: 'percent' } },
        { resolveEntry: noEntries },
      ),
    ).toEqual([]);
    expect(
      (
        await validateEntry(
          local,
          ref,
          { name: 'Delivery', weight: { value: 30, unit: 'GBP' } },
          { resolveEntry: noEntries },
        )
      ).map((i) => [i.field, i.code]),
    ).toEqual([['/weight/unit', 'unknown-unit']]);
  });

  it('requires a sharing class, passes lint, and needs a new and higher version', () => {
    const local = createBaseRegistry();
    const { sharingClass: _s, ...noSharing } = scorecard();
    expect(local.checkDefinition(noSharing)).toEqual([
      { field: '/sharingClass', code: 'required', message: 'Sharing class: This is required.' },
    ]);

    const leaky = scorecard({
      fields: [
        { key: 'name', label: 'Name', kind: 'text', required: true },
        { key: 'source', label: 'Source', kind: 'dataSource' },
      ],
    });
    expect(local.checkDefinition(leaky)).toEqual([
      {
        field: '/source',
        code: 'invalid',
        message:
          'Source: This is not valid. Data source fields are allowed only in company-private types.',
      },
    ]);

    local.register(scorecard({ version: 2 }));
    expect(local.checkDefinition(scorecard({ version: 2 })).map((i) => i.code)).toEqual([
      'not-unique',
    ]);
    expect(local.checkDefinition(scorecard({ version: 1 })).map((i) => i.code)).toEqual([
      'out-of-range',
    ]);
    expect(
      local.checkDefinition(scorecard({ version: 3, sharingClass: 'company-private' })),
    ).toEqual([expect.objectContaining({ field: '/sharingClass', code: 'invalid' })]);
    expect(local.checkDefinition(scorecard({ id: 'hub.scorecard' }))).toEqual([
      expect.objectContaining({ field: '/id', code: 'invalid' }),
    ]);
    expect(() => local.register(scorecard({ version: 2 }))).toThrow(PlaybookError);
    expect(local.typeVersions('ops.supplier-scorecard')).toEqual([2]);
  });

  it('names fields of a bad definition by label and position', () => {
    const local = createBaseRegistry();
    const bad = scorecard({
      fields: [
        { key: 'name', label: 'Name', kind: 'text', required: true },
        { key: 'Weight', label: 'Weight', kind: 'quantity' },
      ],
    });
    const issues = local.checkDefinition(bad);
    expect(issues).toEqual([
      {
        field: '/fields/1/key',
        code: 'invalid-format',
        message: 'Fields (item 2) › Key: This is not in the right format.',
      },
    ]);
  });
});

describe('units', () => {
  it('looks units up and checks dimensions', () => {
    expect(findUnit(registry, 'GBP')?.dimension).toBe('currency');
    expect(findUnit(registry, 'doubloons')).toBeUndefined();
    expect(unitsInDimension(registry, 'mass').map((u) => u.code)).toContain('kg');
    expect(checkUnit(registry, 'GBP', 'currency')).toBeNull();
    expect(checkUnit(registry, 'kg', 'currency')).toBe('unit-mismatch');
    expect(checkUnit(registry, 'doubloons')).toBe('unknown-unit');
  });

  it('converts within a dimension where a factor exists, and refuses otherwise', () => {
    expect(convertQuantity(registry, { value: 2.5, unit: 'tonne' }, 'kg')).toEqual({
      value: 2500,
      unit: 'kg',
    });
    expect(convertQuantity(registry, { value: 15, unit: 'percent' }, 'ratio')).toEqual({
      value: 0.15,
      unit: 'ratio',
    });
    expect(convertQuantity(registry, { value: 2, unit: 'year' }, 'quarter')).toEqual({
      value: 8,
      unit: 'quarter',
    });
    expect(convertQuantity(registry, { value: 3, unit: 'GBP' }, 'GBP')).toEqual({
      value: 3,
      unit: 'GBP',
    });
    expect(canConvert(registry, 'GBP', 'USD')).toBe(false);
    expect(canConvert(registry, 'day', 'month')).toBe(false);
    expect(canConvert(registry, 'kg', 'm')).toBe(false);

    const error = (() => {
      try {
        convertQuantity(registry, { value: 1, unit: 'GBP' }, 'USD');
      } catch (e) {
        return e as PlaybookError;
      }
    })();
    expect(error?.code).toBe('VALIDATION_FAILED');
    expect(error?.details?.issues).toEqual([
      {
        field: '/unit',
        code: 'unit-mismatch',
        message: 'This unit cannot be used here. Pound sterling cannot be converted to US dollar.',
      },
    ]);
  });
});

describe('sharing', () => {
  it('gives the sharing class and where a type may be used', () => {
    expect(sharingClassOf(registry, { id: 'hub.principle', version: 1 })).toBe('knowledge');
    expect(sharingClassOf(registry, 'hub.data-link')).toBe('company-private');
    expect(() => sharingClassOf(registry, 'ops.nothing')).toThrow(PlaybookError);
    expect(isAllowedIn(registry, { id: 'hub.principle', version: 1 }, 'knowledge')).toBe(true);
    expect(isAllowedIn(registry, { id: 'hub.principle', version: 1 }, 'brain')).toBe(false);
    expect(isAllowedIn(registry, 'hub.company.profile', 'brain')).toBe(true);
    expect(isAllowedIn(registry, 'ops.nothing', 'knowledge')).toBe(false);
  });
});
