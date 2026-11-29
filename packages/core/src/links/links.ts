/**
 * What a company-private entry points at outside its own fields must exist in the same
 * organisation: data-source fields (dataSource: a Company Brain entry, a dataset column or a
 * connected app's tool), a system's connection, and the company sources in its provenance (files,
 * datasets, connected apps and people). Anything missing, deleted or in another organisation is the
 * same invalid-reference issue, so nothing about another organisation is revealed.
 *
 * Used by the Company Brain and, for every company-private entry in any repository kind, by
 * core/repositories checkEntries. It imports no other core module, so both can use it without an
 * import cycle.
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import {
  ISSUE_CODES,
  type Actor,
  type DataSourceValue,
  type Entry,
  type EntryProvenance,
  type ValidationIssue,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import type { TypeRegistry } from '@playbook/ontology';
import { readRef, readVersion } from '@playbook/vcs';
import { collectValues, isRecord, typeOf, type EntryState } from './fields.js';

/** The base type type of a relationship between two Company Brain entries. */
export const BRAIN_RELATIONSHIP_TYPE = 'hub.company.relationship';

/**
 * Text fields that hold the id of one of the organisation's connections. the base types gives a
 * system its connection as text (`connectionId`), not as a data-source field.
 */
export const CONNECTION_ID_FIELDS: Readonly<Record<string, readonly string[]>> = {
  'hub.company.system': ['connectionId'],
};

function issue(field: string, detail: string): ValidationIssue {
  return {
    field,
    code: 'invalid-reference',
    message: `${ISSUE_CODES['invalid-reference']} ${detail}`,
  };
}

type Need =
  | { pointer: string; kind: 'brain-entry'; entryId: string; field?: string }
  | { pointer: string; kind: 'dataset-column'; datasetId: string; column: string }
  | {
      pointer: string;
      kind: 'dataset-version';
      datasetId: string;
      version: number;
      column?: string;
    }
  | { pointer: string; kind: 'connection'; connectionId: string; toolId?: string }
  | { pointer: string; kind: 'file'; fileId: string }
  | { pointer: string; kind: 'person'; userId: string };

function dataSourceNeed(pointer: string, value: unknown): Need | null {
  if (!isRecord(value)) return null;
  const source = value as unknown as DataSourceValue;
  switch (source.kind) {
    case 'brain-entry':
      return typeof source.entryId === 'string'
        ? {
            pointer,
            kind: 'brain-entry',
            entryId: source.entryId,
            ...(typeof source.field === 'string' ? { field: source.field } : {}),
          }
        : null;
    case 'dataset-column':
      return typeof source.datasetId === 'string' && typeof source.column === 'string'
        ? { pointer, kind: 'dataset-column', datasetId: source.datasetId, column: source.column }
        : null;
    case 'connector-tool':
      return typeof source.connectionId === 'string' && typeof source.toolId === 'string'
        ? { pointer, kind: 'connection', connectionId: source.connectionId, toolId: source.toolId }
        : null;
    default:
      return null;
  }
}

/** What one entry points at, with the JSON Pointer of each link in its data. */
function entryNeeds(registry: TypeRegistry, entry: Entry): Need[] {
  const def = typeOf(registry, entry);
  if (!def) return [];
  const needs: Need[] = [];
  for (const { pointer, value } of collectValues(def.fields, entry.data, 'dataSource')) {
    const need = dataSourceNeed(pointer, value);
    if (need) needs.push(need);
  }
  for (const key of CONNECTION_ID_FIELDS[entry.typeId] ?? []) {
    const value = entry.data[key];
    if (typeof value === 'string' && value.length > 0)
      needs.push({ pointer: `/${key}`, kind: 'connection', connectionId: value });
  }
  return needs;
}

/** The company sources a provenance record points at, at /provenance/sources/<i>. */
function sourceNeeds(provenance: EntryProvenance, base: string): Need[] {
  const needs: Need[] = [];
  provenance.sources.forEach((source, i) => {
    const pointer = `${base}/sources/${i}`;
    switch (source.kind) {
      case 'file':
        needs.push({ pointer, kind: 'file', fileId: source.fileId });
        break;
      case 'dataset':
        needs.push({
          pointer,
          kind: 'dataset-version',
          datasetId: source.datasetId,
          version: source.version,
          ...(source.column !== undefined ? { column: source.column } : {}),
        });
        break;
      case 'connector':
        needs.push({
          pointer,
          kind: 'connection',
          connectionId: source.connectionId,
          toolId: source.toolId,
        });
        break;
      case 'person':
        needs.push({ pointer, kind: 'person', userId: source.userId });
        break;
      default:
        // Entries, guided-capture answers, outside material and runs are resolved when read
        // (resolveSources); nothing here can confirm them yet.
        break;
    }
  });
  return needs;
}

const unique = (values: string[]) => [...new Set(values)];

/** Datasets of the actor's organisation, with the columns of each version. */
async function readDatasets(tx: Transaction, actor: Actor, ids: string[]) {
  const out = new Map<string, { current: number | null; versions: Map<number, Set<string>> }>();
  if (ids.length === 0) return out;
  const d = schema.datasets;
  const rows = await tx
    .select({ id: d.id, current: d.currentVersion })
    .from(d)
    .where(and(inArray(d.id, ids), eq(d.orgId, actor.orgId)));
  for (const row of rows) out.set(row.id, { current: row.current, versions: new Map() });
  if (rows.length === 0) return out;
  const v = schema.datasetVersions;
  const versions = await tx
    .select({ datasetId: v.datasetId, version: v.version, columns: v.columns })
    .from(v)
    .where(
      and(
        inArray(
          v.datasetId,
          rows.map((r) => r.id),
        ),
        eq(v.orgId, actor.orgId),
      ),
    );
  for (const version of versions)
    out
      .get(version.datasetId)
      ?.versions.set(version.version, new Set(version.columns.map((c) => c.key)));
  return out;
}

/** The columns a dataset-column link is checked against: the current version, or the latest. */
function linkableColumns(dataset: {
  current: number | null;
  versions: Map<number, Set<string>>;
}): Set<string> {
  const version = dataset.current ?? Math.max(0, ...dataset.versions.keys());
  return dataset.versions.get(version) ?? new Set();
}

/** Connections of the actor's organisation, with the tool ids of the definition each was made with. */
async function readConnections(tx: Transaction, actor: Actor, ids: string[]) {
  const out = new Map<string, Set<string>>();
  if (ids.length === 0) return out;
  const c = schema.connections;
  const rows = await tx
    .select({ id: c.id, connectorId: c.connectorId, connectorVersion: c.connectorVersion })
    .from(c)
    .where(and(inArray(c.id, ids), eq(c.orgId, actor.orgId)));
  if (rows.length === 0) return out;
  const cd = schema.connectorDefinitions;
  const definitions = await tx
    .select({ id: cd.id, version: cd.version, definition: cd.definition })
    .from(cd)
    .where(inArray(cd.id, unique(rows.map((r) => r.connectorId))));
  for (const row of rows) {
    const definition = definitions.find(
      (d) => d.id === row.connectorId && d.version === row.connectorVersion,
    );
    out.set(row.id, new Set((definition?.definition.tools ?? []).map((t) => t.id)));
  }
  return out;
}

async function readFiles(tx: Transaction, actor: Actor, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const f = schema.files;
  const rows = await tx
    .select({ id: f.id })
    .from(f)
    .where(and(inArray(f.id, ids), eq(f.orgId, actor.orgId), isNull(f.deletedAt)));
  return new Set(rows.map((r) => r.id));
}

async function readMembers(tx: Transaction, actor: Actor, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const m = schema.member;
  const rows = await tx
    .select({ userId: m.userId })
    .from(m)
    .where(and(inArray(m.userId, ids), eq(m.organizationId, actor.orgId)));
  return new Set(rows.map((r) => r.userId));
}

export interface LinkCheckOptions {
  /** Where the entry's data sits, for issue paths. Defaults to the data paths themselves. */
  dataPath?: string;
  /** The issue path for a path in the entry's data; overrides dataPath. */
  dataPathOf?: (pointer: string) => string;
  /** Where the entry's provenance sits. Defaults to /provenance. */
  provenancePath?: string;
  /**
   * The Company Brain entries that brain-entry links resolve in. Defaults to `state`, which is
   * right inside the brain; another repository (a data link in a fork) passes orgBrainEntries.
   */
  brainEntries?: () => Promise<EntryState>;
}

/**
 * The entries of the actor's organisation's Company Brain at its main version, read through
 * row-level security; empty when the organisation has no brain yet.
 */
export async function orgBrainEntries(tx: Transaction, actor: Actor): Promise<EntryState> {
  const r = schema.repositories;
  const [row] = await tx
    .select({ id: r.id })
    .from(r)
    .where(and(eq(r.orgId, actor.orgId), eq(r.kind, 'brain')))
    .limit(1);
  if (!row) return new Map();
  const main = await readRef(tx, row.id, 'main');
  const version = await readVersion(tx, row.id, main.commitId);
  return new Map(Object.entries(version.entries).map(([id, e]) => [id, e as Entry]));
}

/**
 * Every problem with what an entry links to, as validation issues: data-source fields, a system's
 * connection, a relationship from an entry to itself, and the company sources in its provenance.
 * `state` is the version the entry will be in, so brain-entry links resolve there unless
 * `options.brainEntries` says otherwise.
 */
export async function brainLinkIssues(
  tx: Transaction,
  registry: TypeRegistry,
  actor: Actor,
  entry: Entry,
  state: EntryState,
  provenance: EntryProvenance | null,
  options: LinkCheckOptions = {},
): Promise<ValidationIssue[]> {
  const dataAt = options.dataPathOf ?? ((pointer: string) => `${options.dataPath ?? ''}${pointer}`);
  const issues: ValidationIssue[] = [];
  const needs = entryNeeds(registry, entry).map((n) => ({
    ...n,
    pointer: dataAt(n.pointer),
  }));
  if (provenance) needs.push(...sourceNeeds(provenance, options.provenancePath ?? '/provenance'));

  if (entry.typeId === BRAIN_RELATIONSHIP_TYPE) {
    const from = entry.data.from;
    const to = entry.data.to;
    if (isRecord(from) && isRecord(to) && from.entryId === to.entryId)
      issues.push({
        field: dataAt('/to'),
        code: 'invalid',
        message: 'A relationship needs two different entries.',
      });
  }

  const datasetIds = unique(
    needs.flatMap((n) =>
      n.kind === 'dataset-column' || n.kind === 'dataset-version' ? [n.datasetId] : [],
    ),
  );
  const connectionIds = unique(
    needs.flatMap((n) => (n.kind === 'connection' ? [n.connectionId] : [])),
  );
  const datasets = await readDatasets(tx, actor, datasetIds);
  const connections = await readConnections(tx, actor, connectionIds);
  const files = await readFiles(
    tx,
    actor,
    unique(needs.flatMap((n) => (n.kind === 'file' ? [n.fileId] : []))),
  );
  const people = await readMembers(
    tx,
    actor,
    unique(needs.flatMap((n) => (n.kind === 'person' ? [n.userId] : []))),
  );

  const brain =
    options.brainEntries && needs.some((n) => n.kind === 'brain-entry')
      ? await options.brainEntries()
      : state;

  for (const need of needs) {
    switch (need.kind) {
      case 'brain-entry': {
        const target = brain.get(need.entryId);
        if (!target || target.id === entry.id) {
          issues.push(
            issue(
              need.pointer,
              target
                ? 'An entry cannot take its data from itself.'
                : 'This points at an entry that is not in the Company Brain.',
            ),
          );
          break;
        }
        const def = typeOf(registry, target);
        if (need.field !== undefined && !def?.fields.some((f) => f.key === need.field))
          issues.push(issue(need.pointer, `That entry has no field called "${need.field}".`));
        break;
      }
      case 'dataset-column': {
        const dataset = datasets.get(need.datasetId);
        if (!dataset)
          issues.push(
            issue(
              need.pointer,
              'This points at a dataset that does not exist in your organisation.',
            ),
          );
        else if (!linkableColumns(dataset).has(need.column))
          issues.push(issue(need.pointer, `This dataset has no column called "${need.column}".`));
        break;
      }
      case 'dataset-version': {
        const columns = datasets.get(need.datasetId)?.versions.get(need.version);
        if (!columns)
          issues.push(
            issue(
              need.pointer,
              'This source points at a dataset version that does not exist in your organisation.',
            ),
          );
        else if (need.column !== undefined && !columns.has(need.column))
          issues.push(
            issue(need.pointer, `This dataset version has no column called "${need.column}".`),
          );
        break;
      }
      case 'connection': {
        const tools = connections.get(need.connectionId);
        if (!tools)
          issues.push(
            issue(
              need.pointer,
              'This points at a connected app that does not exist in your organisation.',
            ),
          );
        else if (need.toolId !== undefined && !tools.has(need.toolId))
          issues.push(issue(need.pointer, `This app has no tool called "${need.toolId}".`));
        break;
      }
      case 'file':
        if (!files.has(need.fileId))
          issues.push(
            issue(
              need.pointer,
              'This source points at a file that does not exist in your organisation.',
            ),
          );
        break;
      case 'person':
        if (!people.has(need.userId))
          issues.push(
            issue(need.pointer, 'This source names someone who is not in your organisation.'),
          );
        break;
    }
  }
  return issues;
}
