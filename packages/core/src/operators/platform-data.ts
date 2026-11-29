/**
 * Platform data operators publish (metamodel types and units are data; connector connector
 * definitions are data): entry types and type versions through @playbook/ontology's registerType, units
 * in the units registry, and connector definitions checked against the connector definition schema.
 * Everything published is used at once with no deploy: the repository services' registry is keyed
 * by a fingerprint of the stored rows and the catalogue reads the table. Industries are maintained
 * with upsertIndustry (core/industry).
 */
import { and, asc, desc, eq } from 'drizzle-orm';
import { Ajv2020 } from 'ajv/dist/2020.js';
import addFormatsModule from 'ajv-formats';
import { parse as parseYaml } from 'yaml';
import {
  PATTERNS,
  validationError,
  type ConnectorDefinition,
  type EntryTypeDefinition,
  type TypeStatus,
  type UnitsRegistry,
  type ValidationIssue,
} from '@playbook/contracts';
import { loadSchemas } from '@playbook/contracts/data';
import { schema, withActor, type Database } from '@playbook/db';
import { RESERVED_TYPE_PREFIX, mapAjvErrors, registerTypeInTransaction } from '@playbook/ontology';
import type { Actor } from '@playbook/contracts';
import { defineService } from '../service/index.js';
import { recordPlatformAudit, type PlatformResource } from './access.js';
import { UNPUBLISHABLE_CONNECTOR_IDS, connectorSettingIssues } from './connector-settings.js';

const addFormats = addFormatsModule as unknown as (ajv: Ajv2020) => Ajv2020;

// ------------------------------------------------------------ definitions written as text

/**
 * Reads a definition an operator wrote as structured text (the metamodel or connector format, as
 * YAML or its subset, JSON) into an object. Anything that is not one object is VALIDATION_FAILED at
 * /definition.
 */
export function parseDefinitionText(text: string): Record<string, unknown> {
  let value: unknown;
  try {
    value = parseYaml(text, { maxAliasCount: 0 });
  } catch (error) {
    const line = (error as { linePos?: { line: number }[] }).linePos?.[0]?.line;
    throw validationError([
      {
        field: '/definition',
        code: 'invalid',
        message: `This could not be read${line ? ` (line ${line})` : ''}. Check the brackets, quotes and indentation.`,
      },
    ]);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw validationError([
      {
        field: '/definition',
        code: 'invalid',
        message: 'Write one definition: its id, version, labels and fields.',
      },
    ]);
  return value as Record<string, unknown>;
}

/**
 * Reads an app's tools written as structured text (a YAML or JSON list of connector tools) for the
 * app form of the console. Empty text is no tools. Anything that is not a list is VALIDATION_FAILED
 * at /tools; each tool is then checked with the rest of the definition.
 */
export function parseToolsText(text: string): unknown[] {
  if (!text.trim()) return [];
  let value: unknown;
  try {
    value = parseYaml(text, { maxAliasCount: 0 });
  } catch (error) {
    const line = (error as { linePos?: { line: number }[] }).linePos?.[0]?.line;
    throw validationError([
      {
        field: '/tools',
        code: 'invalid',
        message: `The tools could not be read${line ? ` (line ${line})` : ''}. Check the brackets, quotes and indentation.`,
      },
    ]);
  }
  if (!Array.isArray(value))
    throw validationError([
      {
        field: '/tools',
        code: 'invalid',
        message: 'Write the tools as a list, one item per tool.',
      },
    ]);
  return value;
}

// ------------------------------------------------------------ entry types

/** One stored entry type version, as operators see the list. */
export interface EntryTypeVersion {
  definition: EntryTypeDefinition;
  status: TypeStatus;
  /** Base types come with the platform; the others were published by an operator. */
  base: boolean;
  publishedAt: string;
}

/**
 * Every stored entry type version, by id then newest version first, deprecated ones included.
 * Platform data that every signed-in actor may read; not audited, like listEntryTypes.
 */
export async function listEntryTypeVersions(
  db: Database,
  actor: Actor,
): Promise<EntryTypeVersion[]> {
  return withActor(db, actor, async (tx) => {
    const t = schema.entryTypes;
    const rows = await tx.select().from(t).orderBy(asc(t.id), desc(t.version));
    return rows.map((row) => ({
      definition: row.definition,
      status: row.status,
      base: row.publishedBy === null && row.id.startsWith(RESERVED_TYPE_PREFIX),
      publishedAt: new Date(row.createdAt).toISOString(),
    }));
  });
}

const typeResource = (id: string): PlatformResource => ({ kind: 'entry-type', id, orgId: null });

/**
 * Publishes a new entry type, or a new version of one, as data (publishEntryType). Every
 * registration check of the ontology engine applies (the metamodel, the type lint, a higher
 * version, the same sharing class). Operators only; agents never. Entries can use it at once.
 */
export const publishEntryType = defineService<
  Record<string, unknown>,
  PlatformResource,
  EntryTypeDefinition
>({
  action: 'operator.manage-types',
  resourceKind: 'entry-type',
  input: (raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw validationError([
        { field: '', code: 'invalid', message: 'Send one entry type definition.' },
      ]);
    return raw as Record<string, unknown>;
  },
  load: async (_tx, input) =>
    typeResource(
      typeof input.id === 'string' && typeof input.version === 'number'
        ? `${input.id}@${input.version}`
        : 'new',
    ),
  act: async ({ tx, actor, input }) => {
    const { definition } = await registerTypeInTransaction(tx, actor, input);
    await recordPlatformAudit(tx, actor, {
      action: 'operator.manage-types',
      resourceKind: 'entry-type',
      resourceId: `${definition.id}@${definition.version}`,
      details: {
        change: 'published',
        typeId: definition.id,
        version: definition.version,
        sharingClass: definition.sharingClass,
      },
    });
    return definition;
  },
  auditDetails: (output) => ({ typeId: output.id, version: output.version }),
});

export interface SetEntryTypeStatusInput {
  typeId: string;
  version: number;
  status: TypeStatus;
}

/**
 * Deprecates a type version, or restores it (setEntryTypeStatus). A deprecated latest version is no
 * longer offered for new entries; entries already written with it still read and validate. Nothing
 * else about the version changes. Base types come with the platform's contracts and change only
 * through them, so they are refused.
 */
export const setEntryTypeStatus = defineService<
  SetEntryTypeStatusInput,
  PlatformResource,
  EntryTypeDefinition
>({
  action: 'operator.manage-types',
  resourceKind: 'entry-type',
  input: {
    type: 'object',
    required: ['typeId', 'version', 'status'],
    additionalProperties: false,
    properties: {
      typeId: { type: 'string', pattern: PATTERNS.typeId, maxLength: 100 },
      version: { type: 'integer', minimum: 1 },
      status: { enum: ['active', 'deprecated'] },
    },
  },
  load: async (tx, input) => {
    const t = schema.entryTypes;
    const [row] = await tx
      .select({ id: t.id })
      .from(t)
      .where(and(eq(t.id, input.typeId), eq(t.version, input.version)))
      .limit(1);
    return row ? typeResource(`${input.typeId}@${input.version}`) : null;
  },
  act: async ({ tx, actor, input }) => {
    if (input.typeId.startsWith(RESERVED_TYPE_PREFIX))
      throw validationError([
        {
          field: '/typeId',
          code: 'invalid',
          message:
            'This is a base entry type. It comes with the platform and changes only with a new version of the platform contracts.',
        },
      ]);
    const t = schema.entryTypes;
    const [row] = await tx
      .select()
      .from(t)
      .where(and(eq(t.id, input.typeId), eq(t.version, input.version)))
      .limit(1);
    const previous = row!.status;
    const definition: EntryTypeDefinition = { ...row!.definition, status: input.status };
    await tx
      .update(t)
      .set({ status: input.status, definition })
      .where(and(eq(t.id, input.typeId), eq(t.version, input.version)));
    await recordPlatformAudit(tx, actor, {
      action: 'operator.manage-types',
      resourceKind: 'entry-type',
      resourceId: `${input.typeId}@${input.version}`,
      details: { change: 'status', status: input.status, previous },
    });
    return definition;
  },
  auditDetails: (output) => ({ typeId: output.id, version: output.version, status: output.status }),
});

// ------------------------------------------------------------ units

/** One unit in the registry (Unit). */
export type Unit = UnitsRegistry['units'][number];

export interface AddUnitInput {
  code: string;
  dimension: string;
  label: string;
  symbol?: string;
}

/**
 * Adds a unit to the units registry (addUnit, under operator.manage-types: types and units). Its
 * dimension must exist and its code must be new. Quantity fields of that dimension accept it at
 * once. Units are never changed or removed once added, since stored entries use them.
 */
export const addUnit = defineService<AddUnitInput, PlatformResource, Unit>({
  action: 'operator.manage-types',
  resourceKind: 'unit',
  input: {
    type: 'object',
    required: ['code', 'dimension', 'label'],
    additionalProperties: false,
    properties: {
      code: { type: 'string', minLength: 1, maxLength: 40, pattern: PATTERNS.unitCode },
      dimension: { type: 'string', minLength: 1, maxLength: 100 },
      label: { type: 'string', minLength: 1, maxLength: 80, pattern: '\\S' },
      symbol: { type: 'string', maxLength: 20 },
    },
  },
  load: async (_tx, input) => ({ kind: 'unit', id: input.code, orgId: null }),
  act: async ({ tx, actor, input }) => {
    const issues: ValidationIssue[] = [];
    const [dimension] = await tx
      .select({ id: schema.unitDimensions.id })
      .from(schema.unitDimensions)
      .where(eq(schema.unitDimensions.id, input.dimension))
      .limit(1);
    if (!dimension) {
      const known = await tx
        .select({ id: schema.unitDimensions.id })
        .from(schema.unitDimensions)
        .orderBy(asc(schema.unitDimensions.id));
      issues.push({
        field: '/dimension',
        code: 'invalid-reference',
        message: `This dimension is not in the units registry. Choose one of: ${known.map((d) => d.id).join(', ')}.`,
      });
    }
    const [taken] = await tx
      .select({ code: schema.units.code })
      .from(schema.units)
      .where(eq(schema.units.code, input.code))
      .limit(1);
    if (taken)
      issues.push({
        field: '/code',
        code: 'not-unique',
        message: 'A unit with this code already exists. Units never change once added.',
      });
    if (issues.length > 0) throw validationError(issues);
    const unit: Unit = {
      code: input.code,
      dimension: input.dimension,
      label: input.label.trim(),
      ...(input.symbol?.trim() ? { symbol: input.symbol.trim() } : {}),
    };
    await tx.insert(schema.units).values({ ...unit, symbol: unit.symbol ?? null });
    await recordPlatformAudit(tx, actor, {
      action: 'operator.manage-types',
      resourceKind: 'unit',
      resourceId: unit.code,
      details: { change: 'added', dimension: unit.dimension },
    });
    return unit;
  },
  auditDetails: (output) => ({ code: output.code, dimension: output.dimension }),
});

// ------------------------------------------------------------ connector definitions

let connectorValidator: ReturnType<Ajv2020['compile']> | undefined;

function validateConnectorSchema() {
  if (!connectorValidator) {
    const schemas = loadSchemas();
    const ajv = new Ajv2020({ allErrors: true, strict: true, strictTypes: false, verbose: true });
    addFormats(ajv);
    ajv.addSchema(schemas.metamodel);
    ajv.addSchema(schemas.automationSpec);
    connectorValidator = ajv.compile(schemas.connectorDefinition);
  }
  return connectorValidator;
}

/**
 * Every reason a connector definition is not valid: the connector definition schema (with the
 * metamodel field rules for tool inputs and outputs), unique tool ids, a base address for tools
 * that send web requests, and OAuth settings named after the app. The same checks as
 * @playbook/connectors' checkConnectorDefinition, which core cannot import.
 */
export function connectorDefinitionIssues(definition: unknown): ValidationIssue[] {
  const validate = validateConnectorSchema();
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
  });
  issues.push(...connectorRequestIssues(def));
  issues.push(...connectorSettingIssues(def));
  return issues.filter(
    (issue, i) => issues.findIndex((other) => other.field === issue.field) === i,
  );
}

const ACCOUNT_PLACEHOLDER = /\{account\.([a-zA-Z][a-zA-Z0-9]*)\}/g;

/** Every `{account.key}` named in some text, or in the texts inside a value. */
function accountKeysIn(value: unknown, found: Set<string> = new Set()): Set<string> {
  if (typeof value === 'string')
    for (const match of value.matchAll(ACCOUNT_PLACEHOLDER)) found.add(match[1]!);
  else if (Array.isArray(value)) for (const item of value) accountKeysIn(item, found);
  else if (value && typeof value === 'object')
    for (const item of Object.values(value)) accountKeysIn(item, found);
  return found;
}

/**
 * Checks of how a definition's web requests are made, beyond the connector schema: a tool that
 * sends requests has an address (fixed, or a template); only a reading tool reads page by page; an
 * address template names the hosts it may lead to; account values are declared once, only for an
 * app people sign in to; and every `{account.key}` used anywhere is a value the connection will
 * have (a declared account field, or for an app signed in to with a key, one of the key's fields
 * that is not secret). Used when an operator publishes an app and when the catalogue is loaded.
 */
export function connectorRequestIssues(def: ConnectorDefinition): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  def.tools.forEach((tool, i) => {
    if (tool.operation.kind !== 'http') return;
    if (!def.baseUrl && !def.baseUrlTemplate)
      issues.push({
        field: '/baseUrl',
        code: 'required',
        message: 'Base address: This is required when a tool sends web requests.',
      });
    if (tool.operation.paging && tool.operation.method !== 'GET')
      issues.push({
        field: `/tools/${i}/operation/paging`,
        code: 'invalid',
        message: `Tools (item ${i + 1}), paging: Only a tool that reads (GET) can read page by page.`,
      });
  });
  if (def.baseUrl && def.baseUrlTemplate)
    issues.push({
      field: '/baseUrlTemplate',
      code: 'invalid',
      message: 'Address template: Give a base address or an address template, not both.',
    });
  if (def.baseUrlTemplate && !def.baseUrlHosts)
    issues.push({
      field: '/baseUrlHosts',
      code: 'required',
      message:
        'Allowed hosts: This is required with an address template, so an account value can never send a sign-in anywhere but the app.',
    });
  if (def.baseUrlHosts && !def.baseUrlTemplate)
    issues.push({
      field: '/baseUrlHosts',
      code: 'invalid',
      message: 'Allowed hosts: These are only for an address template.',
    });
  const fields = def.account?.fields ?? [];
  if (fields.length > 0 && def.auth?.kind !== 'oauth2')
    issues.push({
      field: '/account',
      code: 'invalid',
      message:
        'Account values: These are for apps people sign in to (OAuth). For an app with an access key, add a field to the key that is not secret.',
    });
  const known = new Set<string>();
  fields.forEach((field, i) => {
    if (known.has(field.key))
      issues.push({
        field: `/account/fields/${i}/key`,
        code: 'not-unique',
        message: `Account values (item ${i + 1}), key: This must be unique.`,
      });
    known.add(field.key);
  });
  if (def.auth?.kind === 'api-key')
    for (const field of def.auth.fields) if (!field.secret) known.add(field.key);

  const used: { where: string; label: string; keys: Set<string> }[] = [
    {
      where: '/baseUrlTemplate',
      label: 'Address template',
      keys: accountKeysIn(def.baseUrlTemplate),
    },
    { where: '/headers', label: 'Headers', keys: accountKeysIn(def.headers) },
  ];
  fields.forEach((field, i) => {
    if (field.lookup)
      used.push({
        where: `/account/fields/${i}/lookup/path`,
        label: `Account values (item ${i + 1}), lookup`,
        keys: accountKeysIn(field.lookup.path),
      });
  });
  def.tools.forEach((tool, i) => {
    if (tool.operation.kind !== 'http') return;
    const { path, query, headers, body } = tool.operation;
    used.push({
      where: `/tools/${i}/operation`,
      label: `Tools (item ${i + 1}), operation`,
      keys: accountKeysIn([path, query, headers, body]),
    });
  });
  for (const use of used)
    for (const key of use.keys)
      if (!known.has(key))
        issues.push({
          field: use.where,
          code: 'invalid-reference',
          message: `${use.label}: {account.${key}} is not an account value of this app.`,
        });
  return issues;
}

/** One stored connector definition version, as operators see the list. */
export interface ConnectorDefinitionVersion {
  definition: ConnectorDefinition;
  /** Loaded from the platform's catalogue at setup, rather than published by an operator. */
  catalogue: boolean;
  publishedAt: string;
}

/**
 * Every stored connector definition version, by id then newest first. Platform data that every
 * signed-in actor may read; not audited. The catalogue people connect from is the latest of each.
 */
export async function listConnectorDefinitionVersions(
  db: Database,
  actor: Actor,
): Promise<ConnectorDefinitionVersion[]> {
  return withActor(db, actor, async (tx) => {
    const c = schema.connectorDefinitions;
    const rows = await tx.select().from(c).orderBy(asc(c.id), desc(c.version));
    return rows.map((row) => ({
      definition: row.definition,
      catalogue: row.publishedBy === null,
      publishedAt: new Date(row.createdAt).toISOString(),
    }));
  });
}

/**
 * Publishes a connector definition, or a new version of one, as data (the API contract
 * publishConnectorDefinition). Checked against the connector definition schema first; the version
 * must be higher than every stored version of the app, since connections keep the version they were
 * made with and a published version never changes. It appears in the catalogue at once. The
 * built-in test app comes with Playbook and is never published here, and the platform audit row
 * holds the whole definition, so the log shows exactly what was published.
 */
export const publishConnectorDefinition = defineService<
  Record<string, unknown>,
  PlatformResource,
  ConnectorDefinition
>({
  action: 'operator.manage-connectors',
  resourceKind: 'connector-definition',
  input: (raw) => {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw))
      throw validationError([
        { field: '', code: 'invalid', message: 'Send one connector definition.' },
      ]);
    return raw as Record<string, unknown>;
  },
  load: async (_tx, input) => ({
    kind: 'connector-definition',
    id:
      typeof input.id === 'string' && typeof input.version === 'number'
        ? `${input.id}@${input.version}`
        : 'new',
    orgId: null,
  }),
  act: async ({ tx, actor, input }) => {
    if (typeof input.id === 'string' && UNPUBLISHABLE_CONNECTOR_IDS.includes(input.id))
      throw validationError([
        {
          field: '/id',
          code: 'invalid',
          message:
            'Id: The built-in test app comes with Playbook and cannot be published here. Choose another id.',
        },
      ]);
    const issues = connectorDefinitionIssues(input);
    if (issues.length > 0) throw validationError(issues);
    const definition = input as unknown as ConnectorDefinition;
    const c = schema.connectorDefinitions;
    const [latest] = await tx
      .select({ version: c.version })
      .from(c)
      .where(eq(c.id, definition.id))
      .orderBy(desc(c.version))
      .limit(1);
    if (latest && definition.version <= latest.version)
      throw validationError([
        {
          field: '/version',
          code: 'not-unique',
          message: `Version ${latest.version} of this app is already published. Publish version ${latest.version + 1} or higher.`,
        },
      ]);
    await tx.insert(c).values({
      id: definition.id,
      version: definition.version,
      definition,
      status: definition.status,
      publishedBy: actor.kind === 'user' ? actor.id : null,
    });
    await recordPlatformAudit(tx, actor, {
      action: 'operator.manage-connectors',
      resourceKind: 'connector-definition',
      resourceId: `${definition.id}@${definition.version}`,
      details: {
        change: 'published',
        connectorId: definition.id,
        version: definition.version,
        status: definition.status,
        definition,
      },
    });
    return definition;
  },
  auditDetails: (output) => ({ connectorId: output.id, version: output.version }),
});
