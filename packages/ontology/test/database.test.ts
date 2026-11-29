import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { count, eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PlaybookError, type EntryTypeDefinition, type ValidationIssue } from '@playbook/contracts';
import {
  loadBaseTypes,
  loadIndustries,
  loadTypeExamples,
  loadUnits,
} from '@playbook/contracts/data';
import { createDatabase, schema, type ActorContext, type Database } from '@playbook/db';
import { createTestDatabase, type TestDatabase } from '@playbook/db/testing';
import {
  loadRegistry,
  registerType,
  seedPlatformData,
  validateEntry,
  type ResolveEntry,
} from '../src/index.js';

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

/** Creates, as hub_owner, an organisation with one owner, optionally an operator organisation. */
async function createActor(owner: Database, isOperator: boolean): Promise<ActorContext> {
  const userId = randomUUID();
  const orgId = randomUUID();
  await owner.insert(schema.user).values({
    id: userId,
    name: 'Olivia Operator',
    email: `${userId}@example.test`,
  });
  await owner.insert(schema.organization).values({ id: orgId, name: 'Org', slug: orgId });
  await owner.insert(schema.member).values({ organizationId: orgId, userId, role: 'owner' });
  await owner.insert(schema.organizationPlatform).values({ orgId, isOperator });
  return { kind: 'user', id: userId, orgId };
}

async function rejection(promise: Promise<unknown>): Promise<PlaybookError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PlaybookError);
  return error as PlaybookError;
}

describe('database-backed registry', () => {
  let tdb: TestDatabase;
  let owner: { db: Database; close(): Promise<void> };
  let app: { db: Database; close(): Promise<void> };
  let operator: ActorContext;
  let customer: ActorContext;

  beforeAll(async () => {
    tdb = await createTestDatabase();
    owner = createDatabase(tdb.ownerUrl, { max: 2 });
    app = createDatabase(tdb.appUrl, { max: 2 });
    await seedPlatformData(owner.db);
    operator = await createActor(owner.db, true);
    customer = await createActor(owner.db, false);
  });
  afterAll(async () => {
    await app?.close();
    await owner?.close();
    await tdb?.drop();
  });

  it('AT6: seeding twice leaves exactly one copy of each type, unit and industry', async () => {
    const again = await seedPlatformData(owner.db);
    const types = loadBaseTypes();
    const units = loadUnits();
    const industries = loadIndustries();
    expect(again).toEqual({
      types: types.length,
      units: units.units.length,
      dimensions: units.dimensions.length,
      industries: industries.industries.length,
    });

    const [typeCount] = await owner.db.select({ n: count() }).from(schema.entryTypes);
    const [unitCount] = await owner.db.select({ n: count() }).from(schema.units);
    const [dimensionCount] = await owner.db.select({ n: count() }).from(schema.unitDimensions);
    const [industryCount] = await owner.db.select({ n: count() }).from(schema.industries);
    expect(typeCount?.n).toBe(types.length);
    expect(unitCount?.n).toBe(units.units.length);
    expect(dimensionCount?.n).toBe(units.dimensions.length);
    expect(industryCount?.n).toBe(industries.industries.length);

    const stored = await owner.db
      .select({ id: schema.entryTypes.id, version: schema.entryTypes.version })
      .from(schema.entryTypes);
    expect(stored.map((r) => `${r.id}@${r.version}`).sort()).toEqual(
      types.map((t) => `${t.id}@${t.version}`).sort(),
    );
  });

  it('the seed script loads platform data as hub_owner, and running it again changes nothing', async () => {
    const fresh = await createTestDatabase();
    const conn = createDatabase(fresh.ownerUrl, { max: 1 });
    try {
      const run = () =>
        promisify(execFile)('npm', ['run', 'seed', '--silent', '-w', '@playbook/ontology'], {
          cwd: join(import.meta.dirname, '..', '..', '..'),
          env: { ...process.env, DATABASE_MIGRATION_URL: fresh.ownerUrl },
        });
      const first = await run();
      expect(first.stdout).toContain(`${loadBaseTypes().length} entry types`);
      await run();
      const [typeCount] = await conn.db.select({ n: count() }).from(schema.entryTypes);
      const [industryCount] = await conn.db.select({ n: count() }).from(schema.industries);
      expect(typeCount?.n).toBe(loadBaseTypes().length);
      expect(industryCount?.n).toBe(loadIndustries().industries.length);
    } finally {
      await conn.close();
      await fresh.drop();
    }
  });

  it('refuses to seed a changed base type over the stored version', async () => {
    const types = loadBaseTypes();
    const changed = { ...types[0]!, description: 'Changed without a new version.' };
    await expect(
      seedPlatformData(owner.db, {
        types: [changed],
        units: loadUnits(),
        industries: loadIndustries(),
      }),
    ).rejects.toThrow(/differs from the stored version/);
    const [row] = await owner.db
      .select({ definition: schema.entryTypes.definition })
      .from(schema.entryTypes)
      .where(eq(schema.entryTypes.id, changed.id));
    expect(row?.definition.description).toBe(types[0]!.description);
  });

  it('loads the seeded registry as the acting user, and it validates the base type examples', async () => {
    const registry = await loadRegistry(app.db, customer);
    expect(registry.typeIds()).toEqual(
      loadBaseTypes()
        .map((t) => t.id)
        .sort(),
    );
    expect(registry.units.units).toHaveLength(loadUnits().units.length);
    const profile = loadTypeExamples().find((e) => e.typeId === 'hub.company.profile')!;
    const ref = { id: 'hub.company.profile', version: 1 };
    expect(
      await validateEntry(registry, ref, profile.valid[0], { resolveEntry: noEntries }),
    ).toEqual([]);
    for (const example of profile.invalid) {
      const issues = await validateEntry(registry, ref, example.data, { resolveEntry: noEntries });
      expect(issues.map((i) => ({ path: i.field, code: i.code }))).toContainEqual(example.expect);
    }
  });

  it('AT2: a type registered at runtime validates entries at once, with no restart', async () => {
    const ref = { id: 'ops.supplier-scorecard', version: 1 };
    const entry = { name: 'Delivery', weight: { value: 30, unit: 'percent' } };

    const before = await loadRegistry(app.db, operator);
    expect(await validateEntry(before, ref, entry, { resolveEntry: noEntries })).toEqual([
      expect.objectContaining({ field: '', code: 'invalid' }),
    ]);

    const { definition, registry } = await registerType(app.db, operator, scorecard());
    expect(Object.isFrozen(definition)).toBe(true);
    expect(await validateEntry(registry, ref, entry, { resolveEntry: noEntries })).toEqual([]);

    const reloaded = await loadRegistry(app.db, customer);
    expect(await validateEntry(reloaded, ref, entry, { resolveEntry: noEntries })).toEqual([]);
    expect(
      (
        await validateEntry(
          reloaded,
          ref,
          { name: 'Delivery', weight: { value: 30, unit: 'kg' } },
          { resolveEntry: noEntries },
        )
      ).map((i) => [i.field, i.code]),
    ).toEqual([['/weight/unit', 'unknown-unit']]);

    const [row] = await owner.db
      .select()
      .from(schema.entryTypes)
      .where(eq(schema.entryTypes.id, 'ops.supplier-scorecard'));
    expect(row?.publishedBy).toBe(operator.id);
    const audit = await owner.db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.resourceId, 'ops.supplier-scorecard@1'));
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorId: operator.id, action: 'operator.manage-types' });
  });

  it('AT3: a type with no sharing class cannot be registered; a knowledge type with a data source field cannot be registered', async () => {
    const { sharingClass: _s, ...noSharing } = scorecard({ id: 'ops.no-sharing' });
    const first = await rejection(registerType(app.db, operator, noSharing));
    expect(first.code).toBe('VALIDATION_FAILED');
    expect(first.details?.issues).toEqual([
      { field: '/sharingClass', code: 'required', message: 'Sharing class: This is required.' },
    ]);

    const leaky = scorecard({
      id: 'ops.leaky',
      fields: [
        { key: 'name', label: 'Name', kind: 'text', required: true },
        { key: 'source', label: 'Company data', kind: 'dataSource' },
      ],
    });
    const second = await rejection(registerType(app.db, operator, leaky));
    expect(second.code).toBe('VALIDATION_FAILED');
    expect(second.details?.issues).toEqual([
      {
        field: '/source',
        code: 'invalid',
        message:
          'Company data: This is not valid. Data source fields are allowed only in company-private types.',
      },
    ]);

    const registry = await loadRegistry(app.db, operator);
    expect(registry.hasTypeId('ops.no-sharing')).toBe(false);
    expect(registry.hasTypeId('ops.leaky')).toBe(false);
  });

  it('keeps registered versions unchanged: the same version again is refused, a higher one is added', async () => {
    const id = 'ops.versioned';
    await registerType(app.db, operator, scorecard({ id }));
    const again = await rejection(
      registerType(app.db, operator, scorecard({ id, description: 'Quietly changed.' })),
    );
    expect(again.code).toBe('VALIDATION_FAILED');
    expect((again.details?.issues as ValidationIssue[]).map((i) => [i.field, i.code])).toEqual([
      ['/version', 'not-unique'],
    ]);
    const { registry } = await registerType(app.db, operator, scorecard({ id, version: 2 }));
    expect(registry.typeVersions(id)).toEqual([1, 2]);
    expect(registry.getType({ id, version: 1 })?.description).toBe('How to score a supplier.');
  });

  it('only people in an operator organisation can register types', async () => {
    const notOperator = await rejection(
      registerType(app.db, customer, scorecard({ id: 'ops.by-customer' })),
    );
    expect(notOperator.code).toBe('FORBIDDEN');

    const agent: ActorContext = {
      kind: 'agent',
      id: randomUUID(),
      orgId: operator.orgId,
      onBehalfOf: operator.id,
    };
    const byAgent = await rejection(registerType(app.db, agent, scorecard({ id: 'ops.by-agent' })));
    expect(byAgent.code).toBe('AGENT_NOT_ALLOWED');

    const [n] = await owner.db
      .select({ n: count() })
      .from(schema.entryTypes)
      .where(sql`${schema.entryTypes.id} in ('ops.by-customer', 'ops.by-agent')`);
    expect(n?.n).toBe(0);
  });
});
