/**
 * Entry types and units as stored (C1: types and units are data). Screens, the API and MCP read
 * them here instead of the contract files, so a type or unit an operator publishes is offered at
 * once, with no restart (checkpoint 2, check 3). Everything comes from the registry the
 * repository services validate with (registryFor), which is cached by a fingerprint of the stored
 * rows: a read costs one small query unless something changed.
 *
 * Platform data is readable by every signed-in actor and is not tenant content, so these take no
 * C7 matrix action and are not audited, like listIndustries (WP-17). They still read as the actor,
 * through withActor. The industry list is listIndustries in core/industry.
 */
import {
  HubError,
  PATTERNS,
  REPOSITORY_KINDS,
  type Actor,
  type EntryTypeDefinition,
  type RepositoryKind,
  type UnitsRegistry,
} from '@hub/contracts';
import { withActor, type Database } from '@hub/db';
import { registryFor } from '../repositories/registry.js';
import { inputSchema } from '../service/index.js';

export interface ListEntryTypesInput {
  /** Only the types allowed in this kind of repository. */
  repositoryKind?: RepositoryKind;
}

export interface GetEntryTypeInput {
  typeId: string;
  /** Default: the latest version. */
  version?: number;
}

export interface ListUnitsInput {
  /** Only the units of this dimension (all dimensions are still listed). */
  dimension?: string;
}

const parseListTypes = inputSchema<ListEntryTypesInput>({
  type: 'object',
  additionalProperties: false,
  properties: { repositoryKind: { enum: [...REPOSITORY_KINDS] } },
});

const parseGetType = inputSchema<GetEntryTypeInput>({
  type: 'object',
  required: ['typeId'],
  additionalProperties: false,
  properties: {
    typeId: { type: 'string', pattern: PATTERNS.typeId, maxLength: 100 },
    version: { type: 'integer', minimum: 1 },
  },
});

const parseListUnits = inputSchema<ListUnitsInput>({
  type: 'object',
  additionalProperties: false,
  properties: { dimension: { type: 'string', minLength: 1, maxLength: 100 } },
});

/**
 * The latest version of every active entry type, by id, as stored. A type whose latest version is
 * deprecated is left out; its entries still read through getEntryType.
 */
export async function listEntryTypes(
  db: Database,
  actor: Actor,
  raw: unknown = {},
): Promise<EntryTypeDefinition[]> {
  const input = parseListTypes(raw ?? {});
  return withActor(db, actor, async (tx) => {
    const registry = await registryFor(tx);
    return registry
      .latestTypes()
      .filter((t) => t.status !== 'deprecated')
      .filter((t) => !input.repositoryKind || t.allowedIn.includes(input.repositoryKind));
  });
}

/** One entry type at a version (default: the latest, even if deprecated), as stored. NOT_FOUND when unknown. */
export async function getEntryType(
  db: Database,
  actor: Actor,
  raw: unknown,
): Promise<EntryTypeDefinition> {
  const input = parseGetType(raw);
  return withActor(db, actor, async (tx) => {
    const registry = await registryFor(tx);
    const found =
      input.version === undefined
        ? registry.latestType(input.typeId)
        : registry.getType({ id: input.typeId, version: input.version });
    if (!found)
      throw new HubError('NOT_FOUND', {
        details: {
          typeId: input.typeId,
          ...(input.version !== undefined ? { version: input.version } : {}),
        },
      });
    return found;
  });
}

/** The units registry as stored: every dimension and its units. */
export async function listUnits(
  db: Database,
  actor: Actor,
  raw: unknown = {},
): Promise<UnitsRegistry> {
  const input = parseListUnits(raw ?? {});
  return withActor(db, actor, async (tx) => {
    const { units } = await registryFor(tx);
    if (!input.dimension) return units;
    return {
      dimensions: units.dimensions,
      units: units.units.filter((u) => u.dimension === input.dimension),
    };
  });
}
