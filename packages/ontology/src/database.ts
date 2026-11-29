/**
 * The database-backed registry: seeding platform data, loading the registry and registering type
 * versions at runtime. Reads and writes run through withActor, except seeding, which runs as hub_owner.
 */
import { eq, sql } from 'drizzle-orm';
import {
  PlaybookError,
  validationError,
  type EntryTypeDefinition,
  type IndustryList,
  type UnitsRegistry,
} from '@playbook/contracts';
import {
  schema,
  withActor,
  type ActorContext,
  type Database,
  type Transaction,
} from '@playbook/db';
import { makeIssue } from './issues.js';
import { loadPlatformData, type PlatformData } from './platform-data.js';
import { TypeRegistry } from './registry.js';

export interface SeedSummary {
  types: number;
  units: number;
  dimensions: number;
  industries: number;
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object')
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical((value as Record<string, unknown>)[k])}`)
      .join(',')}}`;
  return JSON.stringify(value);
}

/**
 * Loads base types, units, unit dimensions and industries into the database. Idempotent: running it
 * again adds nothing new, refreshes unit, dimension and industry labels, and leaves type versions
 * untouched. Throws if a stored base type version differs from the contract, since type versions
 * never change. `ownerDb` must connect as hub_owner (setup and tests only).
 */
export async function seedPlatformData(
  ownerDb: Database,
  data: PlatformData = loadPlatformData(),
): Promise<SeedSummary> {
  return ownerDb.transaction(async (tx) => {
    if (data.units.dimensions.length > 0)
      await tx
        .insert(schema.unitDimensions)
        .values(
          data.units.dimensions.map((d) => ({
            id: d.id,
            label: d.label,
            description: d.description ?? null,
          })),
        )
        .onConflictDoUpdate({
          target: schema.unitDimensions.id,
          set: { label: sql`excluded.label`, description: sql`excluded.description` },
        });
    if (data.units.units.length > 0)
      await tx
        .insert(schema.units)
        .values(
          data.units.units.map((u) => ({
            code: u.code,
            dimension: u.dimension,
            label: u.label,
            symbol: u.symbol ?? null,
          })),
        )
        .onConflictDoUpdate({
          target: schema.units.code,
          set: {
            dimension: sql`excluded.dimension`,
            label: sql`excluded.label`,
            symbol: sql`excluded.symbol`,
          },
        });
    if (data.industries.industries.length > 0)
      await tx
        .insert(schema.industries)
        .values(
          data.industries.industries.map((i) => ({
            code: i.code,
            parentCode: i.parent ?? null,
            label: i.label,
            description: i.description ?? null,
          })),
        )
        .onConflictDoUpdate({
          target: schema.industries.code,
          set: {
            parentCode: sql`excluded.parent_code`,
            label: sql`excluded.label`,
            description: sql`excluded.description`,
          },
        });
    if (data.types.length > 0)
      await tx
        .insert(schema.entryTypes)
        .values(
          data.types.map((t) => ({
            id: t.id,
            version: t.version,
            definition: t,
            status: t.status ?? 'active',
            publishedBy: null,
          })),
        )
        .onConflictDoNothing();

    const stored = await tx
      .select({
        id: schema.entryTypes.id,
        version: schema.entryTypes.version,
        definition: schema.entryTypes.definition,
      })
      .from(schema.entryTypes);
    const byKey = new Map(stored.map((r) => [`${r.id}@${r.version}`, r.definition]));
    for (const t of data.types) {
      const existing = byKey.get(`${t.id}@${t.version}`);
      if (existing && canonical(existing) !== canonical(t))
        throw new PlaybookError('INTERNAL', {
          message: `Base type ${t.id} version ${t.version} differs from the stored version. Type versions never change: publish a new version.`,
        });
    }
    return {
      types: data.types.length,
      units: data.units.units.length,
      dimensions: data.units.dimensions.length,
      industries: data.industries.industries.length,
    };
  });
}

/** Reads every type version, unit, dimension and industry inside an open transaction. */
export async function loadRegistryInTransaction(tx: Transaction): Promise<TypeRegistry> {
  const typeRows = await tx
    .select({ definition: schema.entryTypes.definition })
    .from(schema.entryTypes)
    .orderBy(schema.entryTypes.id, schema.entryTypes.version);
  const unitRows = await tx.select().from(schema.units).orderBy(schema.units.code);
  const dimensionRows = await tx
    .select()
    .from(schema.unitDimensions)
    .orderBy(schema.unitDimensions.id);
  const industryRows = await tx.select().from(schema.industries).orderBy(schema.industries.code);
  const units: UnitsRegistry = {
    dimensions: dimensionRows.map((d) => ({
      id: d.id,
      label: d.label,
      ...(d.description ? { description: d.description } : {}),
    })),
    units: unitRows.map((u) => ({
      code: u.code,
      dimension: u.dimension,
      label: u.label,
      ...(u.symbol ? { symbol: u.symbol } : {}),
    })),
  };
  const industries: IndustryList = {
    industries: industryRows.map((i) => ({
      code: i.code,
      label: i.label,
      ...(i.parentCode ? { parent: i.parentCode } : {}),
      ...(i.description ? { description: i.description } : {}),
    })),
  };
  return new TypeRegistry({ types: typeRows.map((r) => r.definition), units, industries });
}

/** Loads the registry from the database as the actor. */
export async function loadRegistry(db: Database, actor: ActorContext): Promise<TypeRegistry> {
  return withActor(db, actor, (tx) => loadRegistryInTransaction(tx));
}

function isUniqueViolation(error: unknown): boolean {
  for (let e: unknown = error; e && typeof e === 'object'; e = (e as { cause?: unknown }).cause)
    if ((e as { code?: unknown }).code === '23505') return true;
  return false;
}

export interface RegisteredType {
  /** The stored, frozen definition. */
  definition: EntryTypeDefinition;
  /** The registry as loaded in the same transaction, with the new version added. */
  registry: TypeRegistry;
}

/**
 * Registers a new type version inside an open transaction. Only people in an operator
 * organisation may do this; AI agents never may. Throws AGENT_NOT_ALLOWED, FORBIDDEN or
 * VALIDATION_FAILED (every problem with the definition, by field).
 */
export async function registerTypeInTransaction(
  tx: Transaction,
  actor: ActorContext,
  definition: unknown,
): Promise<RegisteredType> {
  if (actor.kind === 'agent') throw new PlaybookError('AGENT_NOT_ALLOWED');
  const [platform] = await tx
    .select({ isOperator: schema.organizationPlatform.isOperator })
    .from(schema.organizationPlatform)
    .where(eq(schema.organizationPlatform.orgId, actor.orgId));
  if (!platform?.isOperator)
    throw new PlaybookError('FORBIDDEN', {
      message: 'Only Playbook operators can publish new kinds of entry.',
    });

  const registry = await loadRegistryInTransaction(tx);
  const stored = registry.register(definition);
  try {
    await tx.insert(schema.entryTypes).values({
      id: stored.id,
      version: stored.version,
      definition: stored,
      status: stored.status ?? 'active',
      publishedBy: actor.kind === 'user' ? actor.id : null,
    });
  } catch (error) {
    if (isUniqueViolation(error))
      throw validationError([
        makeIssue(
          [{ key: 'version', label: 'Version' }],
          '/version',
          'not-unique',
          'Someone published this version a moment ago. Publish the next version instead.',
        ),
      ]);
    throw error;
  }
  await tx.insert(schema.auditLog).values({
    orgId: actor.orgId,
    actorKind: actor.kind,
    actorId: actor.id,
    onBehalfOf: actor.onBehalfOf ?? null,
    action: 'operator.manage-types',
    resourceKind: 'entry-type',
    resourceId: `${stored.id}@${stored.version}`,
    result: 'allowed',
    details: { typeId: stored.id, version: stored.version, sharingClass: stored.sharingClass },
  });
  return { definition: stored, registry };
}

/** Registers a new type version as the actor. Its entries validate at once, with no restart. */
export async function registerType(
  db: Database,
  actor: ActorContext,
  definition: unknown,
): Promise<RegisteredType> {
  if (actor.kind === 'agent') throw new PlaybookError('AGENT_NOT_ALLOWED');
  return withActor(db, actor, (tx) => registerTypeInTransaction(tx, actor, definition));
}
