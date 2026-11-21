/**
 * Industry packs and the industry knowledge relevant to a company.
 *
 * An industry pack is a repository of kind industry, owned by an operator organisation, always
 * public, and written only through core/repositories (which refuses non-operators). A pack is
 * relevant to an organisation when one of its industry codes is the organisation's industry or
 * that industry's parent sector. Only released pack content is surfaced: the latest release of
 * each relevant pack, never its unreleased main version or drafts.
 *
 * Everything surfaced from a pack carries the basis industry-knowledge (C4: true of many
 * companies, not checked for this one) and a source pointing at the pack entry at its release,
 * whatever the provenance stored with the entry says.
 */
import { and, arrayOverlaps, asc, desc, eq } from 'drizzle-orm';
import type { Authorship, Entry, EntryProvenance, SourceRef } from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import { entryTitle, readVersion } from '@hub/vcs';
import type { AccessResource } from '../access/index.js';
import { platformStatusOf } from '../identity/platform.js';
import { isCompanyPrivateEntry } from '../repositories/index.js';
// Not in the repositories index: the cached registry the repository reads use (WP-08).
import { registryFor } from '../repositories/registry.js';
import { defineService } from '../service/index.js';
import {
  decodeCursor,
  encodeCursor,
  industryLineage,
  industryOf,
  type Industry,
  type IndustryPage,
} from './industries.js';

/** The basis every pack entry is surfaced with. */
export const INDUSTRY_KNOWLEDGE_BASIS = 'industry-knowledge' as const;

/** A source pointing at one pack entry at the version it was read from. */
export type PackEntrySource = Extract<SourceRef, { kind: 'entry' }>;

/** A pack entry as surfaced to a company. */
export interface IndustryPackEntry {
  id: string;
  typeId: string;
  typeVersion: number;
  title: string;
  data: Record<string, unknown>;
  /** Always industry-knowledge. */
  basis: typeof INDUSTRY_KNOWLEDGE_BASIS;
  /** Who wrote the entry, from the release snapshot. */
  authorship?: Authorship;
}

/** One piece of industry knowledge (C9 IndustryKnowledge), with where it came from. */
export interface IndustryKnowledge {
  entry: IndustryPackEntry;
  packRepositoryId: string;
  packName: string;
  /** The pack's industry codes. */
  packIndustryCodes: string[];
  /** The pack release it was read from. */
  releaseVersion: string;
  /** The version (commit) of that release. */
  versionId: string;
  /** Always industry-knowledge. */
  basis: typeof INDUSTRY_KNOWLEDGE_BASIS;
  /** The pack entry at its release: the source of everything surfaced. */
  source: PackEntrySource;
  /**
   * C4 provenance as surfaced: basis industry-knowledge; sources the pack entry first, then any
   * outside publications the entry cites. The pack's own company material is never passed on.
   */
  provenance: EntryProvenance;
}

export interface IndustryKnowledgeOptions {
  /** Only entries of this type, such as hub.benchmark. */
  typeId?: string;
}

export interface IndustryKnowledgeResult {
  /** The organisation's industry, or null when it has none (or cannot be seen). */
  industry: Industry | null;
  /** The codes packs were matched on: the industry, then its parent sector. */
  matchedCodes: string[];
  items: IndustryKnowledge[];
}

type RepositoryRow = typeof schema.repositories.$inferSelect;
type ReleaseRow = typeof schema.releases.$inferSelect;

/** The provenance of a pack entry as surfaced, whatever was stored. */
function surfacedProvenance(
  entryId: string,
  source: PackEntrySource,
  stored: EntryProvenance | undefined,
): EntryProvenance {
  const outside = (stored?.sources ?? []).filter((s) => s.kind === 'external');
  return {
    entryId,
    basis: INDUSTRY_KNOWLEDGE_BASIS,
    sources: [source, ...outside],
    ai: stored?.ai ?? 'none',
    ...(stored?.acceptedBy ? { acceptedBy: stored.acceptedBy } : {}),
  };
}

async function latestRelease(tx: Transaction, repositoryId: string): Promise<ReleaseRow | null> {
  const r = schema.releases;
  const [row] = await tx
    .select()
    .from(r)
    .where(eq(r.repositoryId, repositoryId))
    .orderBy(desc(r.major), desc(r.minor), desc(r.patch))
    .limit(1);
  return row ?? null;
}

/**
 * The active industry packs tagged with any of these codes, by name, as the actor sees them.
 * Packs whose organisation is no longer an operator are left out.
 */
export async function industryPacksFor(
  tx: Transaction,
  codes: readonly string[],
): Promise<RepositoryRow[]> {
  if (codes.length === 0) return [];
  const r = schema.repositories;
  const rows = await tx
    .select()
    .from(r)
    .where(
      and(
        eq(r.kind, 'industry'),
        eq(r.status, 'active'),
        arrayOverlaps(r.industryCodes, [...codes]),
      ),
    )
    .orderBy(asc(r.name), asc(r.id));
  const operators = new Map<string, boolean>();
  const out: RepositoryRow[] = [];
  for (const row of rows) {
    if (!operators.has(row.orgId))
      operators.set(row.orgId, (await platformStatusOf(tx, row.orgId)).isOperator);
    if (operators.get(row.orgId)) out.push(row);
  }
  return out;
}

/** Every entry of a pack's latest release, as industry knowledge. Empty when it has no release. */
export async function packKnowledge(
  tx: Transaction,
  pack: RepositoryRow,
  options: IndustryKnowledgeOptions = {},
): Promise<IndustryKnowledge[]> {
  const release = await latestRelease(tx, pack.id);
  if (!release) return [];
  const version = await readVersion(tx, pack.id, release.commitId);
  const registry = await registryFor(tx);
  const items: IndustryKnowledge[] = [];
  for (const object of Object.values(version.entries)) {
    const entry = object as Entry;
    if (options.typeId && entry.typeId !== options.typeId) continue;
    // Packs cannot hold company-private entries; never surface one if it were there.
    if (isCompanyPrivateEntry(registry, entry)) continue;
    const source: PackEntrySource = {
      kind: 'entry',
      repositoryId: pack.id,
      entryId: entry.id,
      commitId: release.commitId,
    };
    const authorship = release.authorship[entry.id];
    items.push({
      entry: {
        id: entry.id,
        typeId: entry.typeId,
        typeVersion: entry.typeVersion,
        title: entryTitle(registry, entry),
        data: entry.data,
        basis: INDUSTRY_KNOWLEDGE_BASIS,
        ...(authorship ? { authorship } : {}),
      },
      packRepositoryId: pack.id,
      packName: pack.name,
      packIndustryCodes: [...pack.industryCodes],
      releaseVersion: release.version,
      versionId: release.commitId,
      basis: INDUSTRY_KNOWLEDGE_BASIS,
      source,
      provenance: surfacedProvenance(entry.id, source, release.entryProvenance[entry.id]),
    });
  }
  return items.sort(
    (a, b) =>
      a.entry.typeId.localeCompare(b.entry.typeId) ||
      a.entry.title.localeCompare(b.entry.title) ||
      a.entry.id.localeCompare(b.entry.id),
  );
}

/**
 * The industry knowledge relevant to an organisation, read in the caller's transaction: every
 * entry of the latest release of each pack whose industry codes include the organisation's
 * industry or its parent sector, by pack, type and title. For other core services (Company
 * Brain, adaptation, the AI context builder) that already hold a transaction.
 */
export async function industryKnowledgeFor(
  tx: Transaction,
  orgId: string,
  options: IndustryKnowledgeOptions = {},
): Promise<IndustryKnowledgeResult> {
  const industry = await industryOf(tx, orgId);
  if (!industry) return { industry: null, matchedCodes: [], items: [] };
  const matchedCodes = await industryLineage(tx, industry.code);
  const items: IndustryKnowledge[] = [];
  for (const pack of await industryPacksFor(tx, matchedCodes))
    items.push(...(await packKnowledge(tx, pack, options)));
  return { industry, matchedCodes, items };
}

// ------------------------------------------------------------ service

export interface ListIndustryKnowledgeInput {
  organizationId: string;
  typeId?: string;
  cursor?: string;
  limit?: number;
}

/** A page of industry knowledge, with the organisation's industry and the codes matched. */
export interface IndustryKnowledgePage extends IndustryPage<IndustryKnowledge> {
  industry: Industry | null;
  matchedCodes: string[];
}

/** The organisation whose industry knowledge is listed, as the resource of brain.view. */
export interface IndustryOrganisationResource extends AccessResource {
  kind: 'organization';
  orgId: string;
}

interface KnowledgeCursor {
  pack: string;
  entry: string;
}

const isKnowledgeCursor = (value: unknown): value is KnowledgeCursor =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as KnowledgeCursor).pack === 'string' &&
  typeof (value as KnowledgeCursor).entry === 'string';

/**
 * Industry knowledge relevant to the company (C9 listIndustryKnowledge), a page at a time. It
 * belongs with the Company Brain, so it needs brain.view: only the organisation's own members
 * (and agents acting for them) can list it; anyone else gets NOT_FOUND. A company with no
 * industry gets an empty list.
 */
export const listIndustryKnowledge = defineService<
  ListIndustryKnowledgeInput,
  IndustryOrganisationResource,
  IndustryKnowledgePage
>({
  action: 'brain.view',
  input: {
    type: 'object',
    required: ['organizationId'],
    additionalProperties: false,
    properties: {
      organizationId: { type: 'string', format: 'uuid' },
      typeId: { type: 'string', minLength: 1, maxLength: 200 },
      cursor: { type: 'string', maxLength: 2000 },
      limit: { type: 'integer', minimum: 1, maximum: 200 },
    },
  },
  load: async (tx, input) => {
    const [row] = await tx
      .select({ id: schema.organization.id })
      .from(schema.organization)
      .where(eq(schema.organization.id, input.organizationId))
      .limit(1);
    return row ? { kind: 'organization', id: row.id, orgId: row.id } : null;
  },
  act: async ({ tx, input, resource }) => {
    const after = decodeCursor(input.cursor, isKnowledgeCursor);
    const limit = input.limit ?? 50;
    const result = await industryKnowledgeFor(tx, resource.id, {
      ...(input.typeId ? { typeId: input.typeId } : {}),
    });
    let start = 0;
    if (after) {
      const at = result.items.findIndex(
        (item) => item.packRepositoryId === after.pack && item.entry.id === after.entry,
      );
      // A cursor whose entry has gone (a newer release) starts again from the first page.
      start = at >= 0 ? at + 1 : 0;
    }
    const items = result.items.slice(start, start + limit);
    const last = items[items.length - 1];
    return {
      industry: result.industry,
      matchedCodes: result.matchedCodes,
      items,
      ...(start + limit < result.items.length && last
        ? { nextCursor: encodeCursor({ pack: last.packRepositoryId, entry: last.entry.id }) }
        : {}),
    };
  },
  auditDetails: (output) => ({ items: output.items.length }),
});
