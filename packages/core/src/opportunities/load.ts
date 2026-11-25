/**
 * What the scan reads (change request 043), as the actor, so row-level security decides what it
 * may see: the company's own inventory (Company Brain entries, dataset columns, connected apps'
 * read tools, described by names, kinds and units only, never rows and never a call to an app),
 * and the latest release of each playbook it can see in the Library.
 */
import { and, desc, eq, inArray, ne, sql } from 'drizzle-orm';
import type {
  Actor,
  ConnectorDefinition,
  DataSourceValue,
  Entry,
  FieldDefinition,
  QuantityValue,
} from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import { readVersion } from '@hub/vcs';
import { readBrain } from '../adaptation/load.js';
import { referenceIds } from '../adaptation/analyse.js';
import { ADAPTATION_TYPES } from '../adaptation/model.js';
import { industryLineage, industryOf } from '../industry/index.js';
import { stateOf } from '../repositories/entries.js';
import {
  MAX_SCANNED_PLAYBOOKS,
  type Candidate,
  type CompanyInventory,
  type CompanySystem,
  type DataKind,
  type Need,
  type PlaybookNeeds,
} from './model.js';

const DATA_KINDS: readonly DataKind[] = [
  'number',
  'quantity',
  'table',
  'document',
  'text',
  'date',
  'list',
];

function text(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined;
}

function quantity(value: unknown): QuantityValue | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const { value: v, unit } = value as { value?: unknown; unit?: unknown };
  return typeof v === 'number' && typeof unit === 'string' ? { value: v, unit } : undefined;
}

/** The plain words of a Markdown text, short enough to match against. */
function plain(value: unknown, limit = 400): string {
  return (text(value) ?? '').replace(/[#*_`>[\]()!-]/g, ' ').slice(0, limit);
}

// ------------------------------------------------------------ the company

const BRAIN_TEXT_TYPES: Record<string, string> = {
  'hub.company.process': 'description',
  'hub.company.policy': 'statement',
  'hub.company.offering': 'description',
  'hub.company.customer-segment': 'description',
  'hub.company.supplier': 'description',
  'hub.company.market': 'description',
  'hub.company.objective': 'description',
  'hub.company.constraint': 'description',
};

function brainCandidates(
  entries: Iterable<Entry>,
  basisOf: (entryId: string) => Candidate['basis'] | undefined,
): { candidates: Candidate[]; systems: CompanySystem[] } {
  const candidates: Candidate[] = [];
  const systems: CompanySystem[] = [];
  for (const entry of entries) {
    const name = text(entry.data.name) ?? 'Untitled';
    const basis = basisOf(entry.id) ?? 'assumption';
    const source = (field?: string): DataSourceValue => ({
      kind: 'brain-entry',
      entryId: entry.id,
      ...(field ? { field } : {}),
    });
    switch (entry.typeId) {
      case 'hub.company.system':
        systems.push({
          entryId: entry.id,
          name,
          systemKind: text(entry.data.systemKind) ?? 'other',
          ...(text(entry.data.vendor) ? { vendor: text(entry.data.vendor)! } : {}),
        });
        break;
      case 'hub.company.metric': {
        const value = quantity(entry.data.value);
        candidates.push({
          source: source('value'),
          label: name,
          dataKind: 'quantity',
          ...(value ? { unit: value.unit } : {}),
          words: plain(entry.data.definition),
          basis,
        });
        break;
      }
      case 'hub.company.fact': {
        const value = quantity(entry.data.quantity);
        candidates.push(
          value
            ? {
                source: source('quantity'),
                label: name,
                dataKind: 'quantity',
                unit: value.unit,
                words: plain(entry.data.statement),
                basis,
              }
            : {
                source: source('statement'),
                label: name,
                dataKind: 'text',
                words: plain(entry.data.statement),
                basis,
              },
        );
        break;
      }
      default: {
        const field = BRAIN_TEXT_TYPES[entry.typeId];
        if (field)
          candidates.push({
            source: source(),
            label: name,
            dataKind: 'text',
            words: plain(entry.data[field]),
            basis,
          });
      }
    }
  }
  return { candidates, systems };
}

async function datasetCandidates(tx: Transaction, orgId: string): Promise<Candidate[]> {
  const d = schema.datasets;
  const v = schema.datasetVersions;
  const rows = await tx
    .select({
      id: d.id,
      name: d.name,
      description: d.description,
      columns: v.columns,
    })
    .from(d)
    .innerJoin(v, and(eq(v.datasetId, d.id), eq(v.version, d.currentVersion)))
    .where(eq(d.orgId, orgId));
  const out: Candidate[] = [];
  for (const row of rows) {
    const first = row.columns[0];
    if (!first) continue;
    const words = `${row.name} ${row.description ?? ''}`;
    out.push({
      source: { kind: 'dataset-column', datasetId: row.id, column: first.key },
      label: row.name,
      dataKind: 'table',
      words,
      columns: row.columns.map((c) => c.label),
      system: row.name,
      basis: 'verified-fact',
    });
    for (const column of row.columns)
      out.push({
        source: { kind: 'dataset-column', datasetId: row.id, column: column.key },
        label: `${row.name}: ${column.label}`,
        dataKind: column.kind,
        ...(column.unit ? { unit: column.unit } : {}),
        words,
        system: row.name,
        basis: 'verified-fact',
      });
  }
  return out;
}

const FIELD_KINDS: Partial<Record<FieldDefinition['kind'], Candidate['dataKind']>> = {
  number: 'number',
  quantity: 'quantity',
  text: 'text',
  richText: 'text',
  date: 'date',
  datetime: 'date',
  boolean: 'boolean',
};

async function appCandidates(tx: Transaction, orgId: string): Promise<Candidate[]> {
  const c = schema.connections;
  const defs = schema.connectorDefinitions;
  const rows = await tx
    .select({
      id: c.id,
      name: c.name,
      definition: defs.definition,
    })
    .from(c)
    .innerJoin(defs, and(eq(defs.id, c.connectorId), eq(defs.version, c.connectorVersion)))
    .where(and(eq(c.orgId, orgId), ne(c.status, 'disconnected')));
  const out: Candidate[] = [];
  for (const row of rows) {
    const definition = row.definition as ConnectorDefinition;
    const system = `${definition.name} ${definition.category}`;
    for (const tool of definition.tools ?? []) {
      if (tool.risk !== 'read') continue;
      const label = `${row.name}: ${tool.name}`;
      for (const field of tool.output?.fields ?? []) {
        const many = (field as { many?: boolean }).many === true;
        const source: DataSourceValue = {
          kind: 'connector-tool',
          connectionId: row.id,
          toolId: tool.id,
          outputPath: field.key,
        };
        if (field.kind === 'group' && many)
          out.push({
            source,
            label: `${label} (${field.label})`,
            dataKind: 'table',
            words: tool.description,
            columns: (field as { fields?: FieldDefinition[] }).fields?.map((f) => f.label) ?? [],
            system,
            basis: 'verified-fact',
          });
        else {
          const kind = FIELD_KINDS[field.kind];
          if (!kind) continue;
          out.push({
            source,
            label: `${label}: ${field.label}`,
            dataKind: many ? 'table' : kind,
            words: tool.description,
            system,
            basis: 'verified-fact',
          });
        }
      }
    }
  }
  return out;
}

/** What the Hub knows about the actor's company, described only. */
export async function readInventory(tx: Transaction, actor: Actor): Promise<CompanyInventory> {
  const [brain, industry, datasets, apps] = await Promise.all([
    readBrain(tx, actor),
    industryOf(tx, actor.orgId),
    datasetCandidates(tx, actor.orgId),
    appCandidates(tx, actor.orgId),
  ]);
  const fromBrain = brain
    ? brainCandidates(brain.entries.values(), (id) => brain.basisOf(id))
    : { candidates: [], systems: [] };
  return {
    industryCode: industry?.code ?? null,
    industryLineage: industry ? await industryLineage(tx, industry.code) : [],
    candidates: [...fromBrain.candidates, ...datasets, ...apps],
    systems: fromBrain.systems,
  };
}

// ------------------------------------------------------------ the playbooks

/** A playbook's requirements, conditions and recipes, from the entries of a version. */
export function needsOf(
  entries: Iterable<Entry>,
): Pick<PlaybookNeeds, 'needs' | 'conditions' | 'recipes'> {
  const needs: Need[] = [];
  const conditions: PlaybookNeeds['conditions'] = [];
  const recipes: PlaybookNeeds['recipes'] = [];
  for (const entry of entries) {
    const title = text(entry.data.name) ?? 'Untitled';
    if (entry.typeId === ADAPTATION_TYPES.requirement) {
      const kind = entry.data.dataKind;
      const columns = Array.isArray(entry.data.columns) ? entry.data.columns : [];
      const sources = Array.isArray(entry.data.typicalSources) ? entry.data.typicalSources : [];
      needs.push({
        entryId: entry.id,
        title,
        description: plain(entry.data.description),
        essential: entry.data.essential === true,
        dataKind: DATA_KINDS.includes(kind as DataKind) ? (kind as DataKind) : 'text',
        ...(text(entry.data.unit) ? { unit: text(entry.data.unit)! } : {}),
        columns: columns.flatMap((c) => {
          const name = text((c as { name?: unknown })?.name);
          return name ? [name] : [];
        }),
        typicalSources: sources.flatMap((s) => (text(s) ? [text(s)!] : [])),
      });
    } else if (entry.typeId === ADAPTATION_TYPES.condition) {
      const effect = entry.data.effect;
      if (effect === 'applies-when' || effect === 'fails-when' || effect === 'caution-when')
        conditions.push({ entryId: entry.id, title, effect });
    } else if (entry.typeId === ADAPTATION_TYPES.recipe)
      recipes.push({ entryId: entry.id, title, requires: referenceIds(entry.data.requires) });
  }
  const byTitle = <T extends { title: string }>(a: T, b: T) => a.title.localeCompare(b.title);
  return {
    needs: needs.sort(byTitle),
    conditions: conditions.sort(byTitle),
    recipes: recipes.sort(byTitle),
  };
}

interface PlaybookRow {
  repositoryId: string;
  name: string;
  summary: string | null;
  objective: string | null;
  industryCodes: string[];
  creatorId: string;
  creatorName: string | null;
  creatorSlug: string | null;
  releaseId: string;
  version: string;
  commitId: string;
}

/**
 * The playbooks the actor can see in the Library (released, public or shared with it), apart from
 * its own organisation's, at most `limit`: those for its industry first, then the most forked.
 */
/** How the playbooks are read: for an outside AI tool, only those whose publisher allows them. */
export interface PlaybookReadOptions {
  /** One playbook only. */
  only?: string;
  /**
   * For an outside AI tool (the MCP server): leave out every playbook whose publisher has turned
   * off "allow export and outside AI tools" (change request 044).
   */
  outsideTools?: boolean;
}

async function visiblePlaybooks(
  tx: Transaction,
  actor: Actor,
  lineage: readonly string[],
  { only, outsideTools }: PlaybookReadOptions,
  limit = MAX_SCANNED_PLAYBOOKS,
): Promise<PlaybookRow[]> {
  const d = schema.searchDocuments;
  const r = schema.repositories;
  const rel = schema.releases;
  const o = schema.organization;
  // Playbooks for the company's industry first, when it has chosen one.
  const order = [
    ...(lineage.length > 0
      ? [desc(sql`(${d.industryCodes} && ${sql.param([...lineage])}::text[])`)]
      : []),
    desc(d.forkCount),
    desc(d.updatedAt),
    d.repositoryId,
  ];
  return tx
    .select({
      repositoryId: d.repositoryId,
      name: r.name,
      summary: r.summary,
      objective: r.objective,
      industryCodes: r.industryCodes,
      creatorId: d.creatorOrgId,
      creatorName: o.name,
      creatorSlug: o.slug,
      releaseId: rel.id,
      version: rel.version,
      commitId: rel.commitId,
    })
    .from(d)
    .innerJoin(r, eq(r.id, d.repositoryId))
    .innerJoin(rel, eq(rel.id, d.releaseId))
    .leftJoin(o, eq(o.id, d.creatorOrgId))
    .where(
      and(
        ne(r.orgId, actor.orgId),
        eq(r.kind, 'knowledge'),
        only ? eq(d.repositoryId, only) : undefined,
        outsideTools ? eq(r.allowExportAndAgents, true) : undefined,
      ),
    )
    .orderBy(...order)
    .limit(limit);
}

/** What a release needs, by release, at most this many kept. */
export const MAX_KEPT_RELEASES = 1000;

type ReleaseNeeds = Pick<PlaybookNeeds, 'needs' | 'conditions' | 'recipes'>;
const keptNeeds = new Map<string, ReleaseNeeds>();

/**
 * What one release needs. A release never changes, so what it needs is worked out once and kept
 * by release and commit (review after the plumbing, progress and scan, finding 7). It is only
 * ever read for a release the actor's own query has just returned under row-level security, so
 * keeping it shared between organisations shows nobody anything they could not read themselves.
 */
async function releaseNeeds(
  tx: Transaction,
  repositoryId: string,
  releaseId: string,
  commitId: string,
): Promise<ReleaseNeeds> {
  const key = `${releaseId}\u0000${commitId}`;
  const kept = keptNeeds.get(key);
  if (kept) {
    // Most recently used last, so the oldest is the one let go.
    keptNeeds.delete(key);
    keptNeeds.set(key, kept);
    return structuredClone(kept);
  }
  const needs = needsOf(stateOf(await readVersion(tx, repositoryId, commitId)).values());
  if (keptNeeds.size >= MAX_KEPT_RELEASES) keptNeeds.delete(keptNeeds.keys().next().value!);
  keptNeeds.set(key, structuredClone(needs));
  return needs;
}

/** Forgets every release's needs worked out so far. For tests only. */
export function forgetReleaseNeeds(): void {
  keptNeeds.clear();
}

/** Each visible playbook's latest release, read as the actor. */
export async function readPlaybooks(
  tx: Transaction,
  actor: Actor,
  lineage: readonly string[],
  options: PlaybookReadOptions = {},
): Promise<PlaybookNeeds[]> {
  const rows = await visiblePlaybooks(tx, actor, lineage, options);
  const out: PlaybookNeeds[] = [];
  for (const row of rows) {
    out.push({
      repositoryId: row.repositoryId,
      name: row.name,
      ...(row.summary ? { summary: row.summary } : {}),
      ...(row.objective ? { objective: row.objective } : {}),
      industryCodes: [...row.industryCodes],
      creator: {
        id: row.creatorId,
        name: row.creatorName ?? 'A publisher',
        slug: row.creatorSlug ?? row.creatorId,
      },
      release: { id: row.releaseId, version: row.version, commitId: row.commitId },
      ...(await releaseNeeds(tx, row.repositoryId, row.releaseId, row.commitId)),
    });
  }
  return out;
}

/** The actor's organisation's forks of these playbooks, by source. */
export async function forksOf(
  tx: Transaction,
  actor: Actor,
  repositoryIds: readonly string[],
): Promise<Map<string, { repositoryId: string; name: string }>> {
  const out = new Map<string, { repositoryId: string; name: string }>();
  if (repositoryIds.length === 0) return out;
  const r = schema.repositories;
  const rows = await tx
    .select({ id: r.id, name: r.name, source: r.forkOfRepositoryId })
    .from(r)
    .where(and(eq(r.orgId, actor.orgId), inArray(r.forkOfRepositoryId, [...repositoryIds])))
    .orderBy(desc(r.createdAt));
  for (const row of rows)
    if (row.source && !out.has(row.source))
      out.set(row.source, { repositoryId: row.id, name: row.name });
  return out;
}

/** The dimension of each unit, and the name of each industry, for the rules. */
export async function readReferenceData(tx: Transaction) {
  const [units, industries] = await Promise.all([
    tx.select({ code: schema.units.code, dimension: schema.units.dimension }).from(schema.units),
    tx
      .select({ code: schema.industries.code, label: schema.industries.label })
      .from(schema.industries),
  ]);
  const dimensions = new Map(units.map((u) => [u.code, u.dimension]));
  const labels = new Map(industries.map((i) => [i.code, i.label]));
  return {
    dimensionOf: (unit: string) => dimensions.get(unit),
    industryLabel: (code: string) => labels.get(code) ?? code,
  };
}
