import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  CONTRACTS_ROOT,
  loadBaseTypes,
  loadConnectorCatalogue,
  loadIndustries,
  loadTypeExamples,
  loadUnits,
} from '../src/data.js';
import {
  METAMODEL_SCHEMA_ID,
  compileEntrySchema,
  lintTypeDefinition,
  type EntryTypeDefinition,
} from '../src/ontology.js';
import { makeAjv, mapErrors } from './ajv.js';

const types = loadBaseTypes();
const units = loadUnits();
const industries = loadIndustries();
const ctx = { units, industries, knownTypeIds: new Set(types.map((t) => t.id)) };
const ajv = makeAjv();

describe('C1 metamodel and C2 base types', () => {
  it('every schema compiles', () => {
    expect(() => ajv.getSchema(METAMODEL_SCHEMA_ID)).not.toThrow();
    expect(ajv.getSchema(METAMODEL_SCHEMA_ID)).toBeTypeOf('function');
    expect(ajv.getSchema('https://schemas.hub.local/automation/spec.schema.json')).toBeTypeOf(
      'function',
    );
    expect(ajv.getSchema('https://schemas.hub.local/connectors/definition.schema.json')).toBeTypeOf(
      'function',
    );
  });

  it('there are base types, each in a file named after its id, with unique ids', () => {
    expect(types.length).toBeGreaterThanOrEqual(30);
    const files = readdirSync(join(CONTRACTS_ROOT, 'ontology', 'base-types')).sort();
    expect(files).toEqual(types.map((t) => `${t.id}.json`).sort());
    expect(new Set(types.map((t) => t.id)).size).toBe(types.length);
  });

  it.each(types.map((t) => [t.id, t] as const))(
    '%s validates against the metamodel and passes lint',
    (_id, t) => {
      const validate = ajv.getSchema(METAMODEL_SCHEMA_ID)!;
      expect(validate(t), JSON.stringify(validate.errors, null, 2)).toBe(true);
      expect(lintTypeDefinition(t, ctx)).toEqual([]);
      expect(t.id.startsWith('hub.')).toBe(true);
    },
  );

  it('every base type has examples, and only base types do', () => {
    const examples = loadTypeExamples();
    expect(examples.map((e) => e.typeId).sort()).toEqual(types.map((t) => t.id).sort());
    for (const e of examples) {
      expect(e.valid.length, e.typeId).toBeGreaterThan(0);
      expect(e.invalid.length, e.typeId).toBeGreaterThan(0);
    }
  });

  describe.each(loadTypeExamples().map((e) => [e.typeId, e] as const))(
    '%s examples',
    (typeId, examples) => {
      const def = types.find((t) => t.id === typeId)!;
      const validate = ajv.compile(compileEntrySchema(def, ctx));

      it.each(examples.valid.map((v, i) => [i, v] as const))(
        'valid example %i passes',
        (_i, data) => {
          expect(validate(data), JSON.stringify(validate.errors, null, 2)).toBe(true);
        },
      );

      it.each(examples.invalid.map((v) => [v.description, v] as const))(
        'invalid: %s',
        (_d, example) => {
          expect(validate(example.data)).toBe(false);
          const issues = mapErrors(validate.errors);
          expect(issues, JSON.stringify(issues, null, 2)).toContainEqual(example.expect);
        },
      );
    },
  );

  it('a type published later as data compiles and validates with no code change', () => {
    const newType: EntryTypeDefinition = {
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
    };
    const meta = ajv.getSchema(METAMODEL_SCHEMA_ID)!;
    expect(meta(newType)).toBe(true);
    expect(
      lintTypeDefinition(newType, {
        ...ctx,
        knownTypeIds: new Set([...ctx.knownTypeIds, newType.id]),
      }),
    ).toEqual([]);
    const validate = ajv.compile(compileEntrySchema(newType, ctx));
    expect(validate({ name: 'Delivery', weight: { value: 30, unit: 'percent' } })).toBe(true);
    expect(validate({ name: 'Delivery', weight: { value: 30, unit: 'GBP' } })).toBe(false);
  });

  it('lint rejects knowledge types that point at company data', () => {
    const bad: EntryTypeDefinition = {
      id: 'ops.leaky',
      version: 1,
      label: 'Leaky',
      pluralLabel: 'Leaky',
      description: 'd',
      category: 'knowledge',
      sharingClass: 'knowledge',
      allowedIn: ['knowledge', 'brain'],
      titleField: 'name',
      fields: [
        { key: 'name', label: 'Name', kind: 'text', required: true },
        { key: 'source', label: 'Source', kind: 'dataSource' },
      ],
    };
    const issues = lintTypeDefinition(bad, { ...ctx, knownTypeIds: new Set(['ops.leaky']) });
    expect(issues.map((i) => i.path)).toEqual(expect.arrayContaining(['/allowedIn', '/source']));
  });
});

describe('units, industries and connector catalogue', () => {
  it('unit codes are unique and every unit has a known dimension', () => {
    const codes = units.units.map((u) => u.code);
    expect(new Set(codes).size).toBe(codes.length);
    const dims = new Set(units.dimensions.map((d) => d.id));
    for (const u of units.units) expect(dims.has(u.dimension), u.code).toBe(true);
  });

  it('industry codes are unique and every parent exists', () => {
    const codes = industries.industries.map((i) => i.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const i of industries.industries) if (i.parent) expect(codes).toContain(i.parent);
  });

  it('every connector definition validates, and the test connector is available', () => {
    const validate = ajv.getSchema('https://schemas.hub.local/connectors/definition.schema.json')!;
    const catalogue = loadConnectorCatalogue();
    for (const c of catalogue)
      expect(validate(c), `${c.id}: ${JSON.stringify(validate.errors)}`).toBe(true);
    expect(catalogue.find((c) => c.id === 'hub-test')?.status).toBe('available');
    expect(catalogue.filter((c) => c.status === 'available').map((c) => c.id)).toEqual([
      'hub-test',
    ]);
  });
});
