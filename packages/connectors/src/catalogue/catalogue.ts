/**
 * The connector catalogue (C6 rule 1): connector definitions are data in connector_definitions.
 * Seeding loads the contract catalogue; listing reads the table, so a definition added as data
 * appears with no code change.
 */
import { and, desc, eq } from 'drizzle-orm';
import {
  HubError,
  validationError,
  type ConnectorDefinition,
  type ValidationIssue,
} from '@hub/contracts';
import { loadConnectorCatalogue } from '@hub/contracts/data';
import { connectorSettingIssues } from '@hub/core';
import { schema, type Database, type Transaction } from '@hub/db';
import { mapAjvErrors } from '@hub/ontology';
import { CONNECTOR_DEFINITION_SCHEMA_ID, connectorAjv } from '../validation/ajv.js';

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
 * Every reason a connector definition is not valid: the C6 definition schema (which includes the
 * C1 field rules for tool inputs and outputs), unique tool ids, a base URL for http tools, and
 * OAuth settings named after the app (CONNECTOR_<APP_ID>_CLIENT_ID and _CLIENT_SECRET, S-02).
 */
export function checkConnectorDefinition(definition: unknown): ValidationIssue[] {
  const validate = connectorAjv().getSchema(CONNECTOR_DEFINITION_SCHEMA_ID);
  if (!validate) throw new HubError('INTERNAL');
  if (!validate(definition)) return mapAjvErrors(validate.errors, definition, []);
  const def = definition as ConnectorDefinition;
  const issues: ValidationIssue[] = [];
  const seen = new Set<string>();
  def.tools.forEach((tool, i) => {
    if (seen.has(tool.id))
      issues.push({
        field: `/tools/${i}/id`,
        code: 'not-unique',
        message: `Tools (item ${i + 1}), id: This must be unique.`,
      });
    seen.add(tool.id);
    if (tool.operation.kind === 'http' && !def.baseUrl)
      issues.push({
        field: '/baseUrl',
        code: 'required',
        message: 'Base address: This is required when a tool sends web requests.',
      });
  });
  issues.push(...connectorSettingIssues(def));
  return issues;
}

/** checkConnectorDefinition, throwing VALIDATION_FAILED listing every issue. */
export function assertValidConnectorDefinition(
  definition: unknown,
): asserts definition is ConnectorDefinition {
  const issues = checkConnectorDefinition(definition);
  if (issues.length > 0) throw validationError(issues);
}

export interface CatalogueSeedSummary {
  definitions: number;
  added: number;
}

/**
 * Loads connector definitions (by default the contract catalogue) into connector_definitions.
 * Idempotent: a definition version already stored is left alone. Throws if a stored version
 * differs, since connector versions never change once published. `ownerDb` connects as hub_owner.
 */
export async function seedCatalogue(
  ownerDb: Database,
  definitions: readonly ConnectorDefinition[] = loadConnectorCatalogue(),
): Promise<CatalogueSeedSummary> {
  for (const def of definitions) assertValidConnectorDefinition(def);
  return ownerDb.transaction(async (tx) => {
    let added = 0;
    for (const def of definitions) {
      const [stored] = await tx
        .select({ definition: schema.connectorDefinitions.definition })
        .from(schema.connectorDefinitions)
        .where(
          and(
            eq(schema.connectorDefinitions.id, def.id),
            eq(schema.connectorDefinitions.version, def.version),
          ),
        );
      if (stored) {
        if (canonical(stored.definition) !== canonical(def))
          throw new HubError('INTERNAL', {
            message: `Connector ${def.id} version ${def.version} is already stored with different content. Publish a new version instead.`,
          });
        continue;
      }
      await tx.insert(schema.connectorDefinitions).values({
        id: def.id,
        version: def.version,
        definition: def,
        status: def.status,
      });
      added += 1;
    }
    return { definitions: definitions.length, added };
  });
}

/** The latest version of every connector definition: available first, then by name. */
export async function listDefinitions(tx: Transaction): Promise<ConnectorDefinition[]> {
  const rows = await tx
    .select({ definition: schema.connectorDefinitions.definition })
    .from(schema.connectorDefinitions)
    .orderBy(schema.connectorDefinitions.id, desc(schema.connectorDefinitions.version));
  const latest = new Map<string, ConnectorDefinition>();
  for (const row of rows)
    if (!latest.has(row.definition.id)) latest.set(row.definition.id, row.definition);
  return [...latest.values()].sort(
    (a, b) =>
      Number(b.status === 'available') - Number(a.status === 'available') ||
      a.name.localeCompare(b.name, 'en-GB'),
  );
}

/** One connector definition: the given version, or the latest. Null when there is none. */
export async function getDefinition(
  tx: Transaction,
  connectorId: string,
  version?: number,
): Promise<ConnectorDefinition | null> {
  const [row] = await tx
    .select({ definition: schema.connectorDefinitions.definition })
    .from(schema.connectorDefinitions)
    .where(
      version === undefined
        ? eq(schema.connectorDefinitions.id, connectorId)
        : and(
            eq(schema.connectorDefinitions.id, connectorId),
            eq(schema.connectorDefinitions.version, version),
          ),
    )
    .orderBy(desc(schema.connectorDefinitions.version))
    .limit(1);
  return row?.definition ?? null;
}
