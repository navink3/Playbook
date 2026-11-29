/**
 * What a model may read when it proposes an automation, and how each source reads. The sources are
 * the organisation's own: the entries of the repository the automation goes into (for a fork: the
 * recipe, the playbook and the company's data links and settings), its datasets with their columns,
 * the app actions it has allowed for automations, and its Company Brain. Each is a provenance
 * pointer, read as the actor through row-level security by the readers below, so the AI call log
 * lists exactly what the model saw.
 *
 * The readers show the identifiers a workflow uses (entry, dataset, connection and action ids),
 * so the model binds a workflow to what it was given and nothing else; the proposal is then
 * checked against the same list (resolveBinding).
 */
import { and, eq, inArray } from 'drizzle-orm';
import {
  PlaybookError,
  type Actor,
  type ConnectorDefinition,
  type Entry,
  type SourceRef,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import { readEntryAt } from '@playbook/vcs';
import type { AiSourceReader, AiSourceReaderMap } from '../ai-gateway/index.js';
import { resolveSources } from '../provenance/index.js';

/** One source for a generation call, and what a workflow may use it as. */
export type PromptSource =
  | {
      use: 'fork-entry';
      source: Extract<SourceRef, { kind: 'entry' }>;
      entry: Entry;
    }
  | { use: 'brain-entry'; source: Extract<SourceRef, { kind: 'entry' }> }
  | { use: 'dataset'; source: Extract<SourceRef, { kind: 'dataset' }> }
  | { use: 'tool'; source: Extract<SourceRef, { kind: 'connector' }> };

async function labelOf(tx: Transaction, actor: Actor, source: SourceRef): Promise<string> {
  const [resolved] = await resolveSources(tx, actor, [source]);
  if (!resolved?.accessible) throw new PlaybookError('NOT_FOUND');
  return resolved.label;
}

/** An entry at a version, with its id, so a workflow can name it. */
const readEntry: AiSourceReader<'entry'> = async (tx, actor, source) => {
  const label = await labelOf(tx, actor, source);
  const entry = await readEntryAt(tx, source.repositoryId, source.commitId, source.entryId);
  const text = JSON.stringify(
    { entryId: entry.id, repositoryId: source.repositoryId, type: entry.typeId, data: entry.data },
    null,
    2,
  );
  return { label, text };
};

/** A dataset of the organisation: its id, name, version and columns (never its rows). */
const readDataset: AiSourceReader<'dataset'> = async (tx, actor, source) => {
  const d = schema.datasets;
  const v = schema.datasetVersions;
  const [dataset] = await tx
    .select({ id: d.id, orgId: d.orgId, name: d.name, description: d.description })
    .from(d)
    .where(eq(d.id, source.datasetId))
    .limit(1);
  if (!dataset || dataset.orgId !== actor.orgId) throw new PlaybookError('NOT_FOUND');
  const [version] = await tx
    .select({ columns: v.columns })
    .from(v)
    .where(and(eq(v.datasetId, dataset.id), eq(v.version, source.version)))
    .limit(1);
  if (!version) throw new PlaybookError('NOT_FOUND');
  const text = JSON.stringify(
    {
      datasetId: dataset.id,
      name: dataset.name,
      ...(dataset.description ? { description: dataset.description } : {}),
      version: source.version,
      columns: version.columns,
    },
    null,
    2,
  );
  return { label: `${dataset.name}, version ${source.version}`, text };
};

/** An app action the organisation allowed for automations: what it does, its risk, its fields. */
const readTool: AiSourceReader<'connector'> = async (tx, actor, source) => {
  const found = (await usableTools(tx, actor, [source.connectionId])).find(
    (t) => t.connectionId === source.connectionId && t.tool.id === source.toolId,
  );
  if (!found) throw new PlaybookError('NOT_FOUND');
  const { tool } = found;
  const text = JSON.stringify(
    {
      connectionId: found.connectionId,
      toolId: tool.id,
      app: found.appName,
      connection: found.connectionName,
      name: tool.name,
      description: tool.description,
      risk: tool.risk,
      input: tool.input.fields.map((f) => ({
        key: f.key,
        label: f.label,
        kind: f.kind,
        required: f.required === true,
      })),
      output: tool.output.fields.map((f) => ({ key: f.key, label: f.label, kind: f.kind })),
    },
    null,
    2,
  );
  return { label: `${tool.name} in ${found.connectionName}`, text };
};

/** The readers a generation call passes to the AI gateway. */
export const GENERATION_SOURCE_READERS: AiSourceReaderMap = {
  entry: readEntry,
  dataset: readDataset,
  connector: readTool,
};

/** An app action usable in automations: connected, available, and allowed for automations. */
export interface UsableTool {
  connectionId: string;
  connectionName: string;
  appName: string;
  tool: ConnectorDefinition['tools'][number];
}

/** The organisation's usable app actions, read as the actor; only the connections given, if any. */
export async function usableTools(
  tx: Transaction,
  actor: Actor,
  connectionIds?: readonly string[],
): Promise<UsableTool[]> {
  const c = schema.connections;
  const connections = await tx
    .select({
      id: c.id,
      name: c.name,
      connectorId: c.connectorId,
      connectorVersion: c.connectorVersion,
      status: c.status,
      granted: c.grantedToolIds,
    })
    .from(c)
    .where(
      and(
        eq(c.orgId, actor.orgId),
        eq(c.status, 'connected'),
        connectionIds ? inArray(c.id, [...connectionIds]) : undefined,
      ),
    )
    .orderBy(c.name, c.id);
  if (connections.length === 0) return [];
  const d = schema.connectorDefinitions;
  const definitions = await tx
    .select({ id: d.id, version: d.version, definition: d.definition })
    .from(d)
    .where(inArray(d.id, [...new Set(connections.map((x) => x.connectorId))]));
  const byVersion = new Map(definitions.map((x) => [`${x.id}@${x.version}`, x.definition]));
  const out: UsableTool[] = [];
  for (const connection of connections) {
    const definition = byVersion.get(`${connection.connectorId}@${connection.connectorVersion}`);
    if (!definition || definition.status !== 'available') continue;
    for (const tool of definition.tools ?? [])
      if (connection.granted.includes(tool.id))
        out.push({
          connectionId: connection.id,
          connectionName: connection.name,
          appName: definition.name,
          tool,
        });
  }
  return out;
}

/** The organisation's datasets that have a version, as sources at their current version. */
export async function datasetSources(
  tx: Transaction,
  actor: Actor,
): Promise<Extract<SourceRef, { kind: 'dataset' }>[]> {
  const d = schema.datasets;
  const rows = await tx
    .select({ id: d.id, version: d.currentVersion })
    .from(d)
    .where(eq(d.orgId, actor.orgId))
    .orderBy(d.name, d.id);
  return rows.flatMap((row) =>
    row.version ? [{ kind: 'dataset' as const, datasetId: row.id, version: row.version }] : [],
  );
}
