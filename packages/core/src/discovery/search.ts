/**
 * The library (C9 searchLibrary, getCreator): released playbooks the actor may see, found by text
 * and by the five filters of the brief (objective, industry, function, creator, use case).
 *
 * Every query reads search_documents joined to repositories as the actor, so row-level security
 * decides what appears: the organisation's own repositories, public ones, and shared ones only
 * where they are shared with the actor's organisation or one of its portfolios. Results, totals
 * and filter counts all come from the same visible rows, so a repository the actor cannot see is
 * never counted.
 */
import { and, asc, desc, eq, inArray, ne, sql, type Column, type SQL } from 'drizzle-orm';
import { HubError, validationError } from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import { canSeeOrganization } from '../access/index.js';
import { readOrganisation } from '../identity/organizations.js';
import type { Organisation } from '../identity/types.js';
import { readIndustries } from '../industry/industries.js';
import { organisationResource, type OrganisationResource } from '../repositories/load.js';
import { toRepository, type ReleaseRow, type RepositoryDetails } from '../repositories/model.js';
import { defineService } from '../service/index.js';
import { averageRatingOf, ratingsOf, reviewCountOf } from '../reviews/services.js';
import { LIBRARY_KINDS, SEARCH_CONFIGURATION } from './indexing.js';

/** What a text query matched, for the card: the repository's own fields, or its released content. */
export const MATCHED_PARTS = [
  'name',
  'summary',
  'objective',
  'functions',
  'use-cases',
  'industries',
  'contents',
] as const;
export type MatchedPart = (typeof MATCHED_PARTS)[number];

/** One result (C9 LibraryResult). */
export interface LibraryResult {
  repository: RepositoryDetails;
  /** The organisation that publishes it. */
  creator: Organisation;
  /** Forks recorded when the repository was last indexed. */
  forkCount: number;
  /** With a text query: the parts it matched. Empty without one. */
  matched: MatchedPart[];
  /** Its visible reviews' average and number (change request 046), when it has any. */
  rating?: { average: number; count: number };
}

/** A page of results (C9 LibraryResultPage), with the number of results across every page. */
export interface LibraryResultPage {
  items: LibraryResult[];
  nextCursor?: string;
  total: number;
}

export interface SearchLibraryInput {
  /** Words to find in the name, description, objective, tags and released content. */
  q?: string;
  /** Words the repository's objective must contain. */
  objective?: string;
  /** An industry code. Repositories tagged with it or any industry beneath it match. */
  industry?: string;
  /** A business function, matched without regard to capitals. */
  function?: string;
  /** The publishing organisation's web address (slug) or id. */
  creator?: string;
  /** A use case, matched without regard to capitals. */
  useCase?: string;
  /** Only repositories another organisation shares with this one or its portfolios. */
  sharedWithMe?: boolean;
  /**
   * best-match (the default): best match first with q, otherwise by name. rating (change request
   * 046): highest average first, then most reviews; playbooks with no review last.
   */
  sort?: 'best-match' | 'rating';
  cursor?: string;
  limit?: number;
}

const TEXT = { type: 'string', maxLength: 200 } as const;

const SEARCH_INPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    q: TEXT,
    objective: TEXT,
    industry: { type: 'string', maxLength: 100 },
    function: TEXT,
    creator: { type: 'string', maxLength: 100 },
    useCase: TEXT,
    sharedWithMe: { type: 'boolean' },
    sort: { enum: ['best-match', 'rating'] },
    cursor: { type: 'string', maxLength: 200 },
    limit: { type: 'integer', minimum: 1, maximum: 200 },
  },
} as const;

const config = sql.raw(`'${SEARCH_CONFIGURATION}'`);
const d = schema.searchDocuments;
const r = schema.repositories;

/**
 * The repository's forks, counted when read (change request 019): a fork made by another
 * organisation counts at once. rls_fork_count reveals the count only, never who forked.
 */
function forkCount(): SQL<number> {
  return sql<number>`public.rls_fork_count(${r.id})`.mapWith(Number);
}

function query(words: string): SQL {
  return sql`websearch_to_tsquery(${config}, ${words})`;
}

function blankToUndefined(value: string | undefined): string | undefined {
  const trimmed = value?.trim();
  return trimmed ? trimmed : undefined;
}

// ------------------------------------------------------------ cursors

function encodeCursor(offset: number): string {
  return Buffer.from(JSON.stringify({ offset })).toString('base64url');
}

function decodeCursor(cursor: string | undefined): number {
  if (cursor === undefined) return 0;
  try {
    const value: unknown = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const offset = (value as { offset?: unknown } | null)?.offset;
    if (typeof offset === 'number' && Number.isInteger(offset) && offset >= 0) return offset;
  } catch {
    // fall through
  }
  throw validationError([
    {
      field: '/cursor',
      code: 'invalid',
      message: 'This is not valid. Start again from the first page.',
    },
  ]);
}

// ------------------------------------------------------------ conditions

/** The industry and every industry beneath it, as stored now. */
async function industryAndBeneath(tx: Transaction, code: string): Promise<string[]> {
  const industries = await readIndustries(tx, { includeDeprecated: true });
  const codes = new Set([code]);
  for (let grew = true; grew;) {
    grew = false;
    for (const i of industries)
      if (i.parent && codes.has(i.parent) && !codes.has(i.code)) {
        codes.add(i.code);
        grew = true;
      }
  }
  return [...codes];
}

/** The organisation a creator filter names, by slug or id, if the actor can see it. */
async function creatorId(tx: Transaction, creator: string): Promise<string | null> {
  const o = schema.organization;
  const [row] = await tx
    .select({ id: o.id })
    .from(o)
    .where(sql`${o.slug} = ${creator} or ${o.id} = ${creator}`)
    .limit(1);
  if (!row) return null;
  // Operators may read every organisation row; the directory rule decides here, as for everyone.
  return (await canSeeOrganization(tx, row.id)) ? row.id : null;
}

function hasValue(column: Column, value: string): SQL {
  return sql`exists (select 1 from unnest(${column}) as v(value) where lower(v.value) = lower(${value}))`;
}

/** Rows every library read starts from: listed kinds, not archived. */
function listedConditions(): SQL[] {
  return [inArray(r.kind, [...LIBRARY_KINDS]), eq(r.status, 'active')];
}

async function searchConditions(
  tx: Transaction,
  actorOrgId: string,
  input: SearchLibraryInput,
): Promise<SQL[] | null> {
  const conditions = listedConditions();
  const q = blankToUndefined(input.q);
  if (q) conditions.push(sql`${d.document} @@ ${query(q)}`);
  const objective = blankToUndefined(input.objective);
  if (objective)
    conditions.push(
      sql`to_tsvector(${config}, coalesce(${d.objective}, '')) @@ ${query(objective)}`,
    );
  const industry = blankToUndefined(input.industry);
  if (industry)
    conditions.push(
      sql`${d.industryCodes} && ${sql.param(await industryAndBeneath(tx, industry))}::text[]`,
    );
  const fn = blankToUndefined(input.function);
  if (fn) conditions.push(hasValue(d.functions, fn));
  const useCase = blankToUndefined(input.useCase);
  if (useCase) conditions.push(hasValue(d.useCases, useCase));
  const creator = blankToUndefined(input.creator);
  if (creator) {
    const id = await creatorId(tx, creator);
    if (!id) return null;
    conditions.push(eq(d.creatorOrgId, id));
  }
  if (input.sharedWithMe) conditions.push(eq(r.visibility, 'shared'), ne(d.orgId, actorOrgId));
  return conditions;
}

// ------------------------------------------------------------ results

type RepositoryRow = typeof schema.repositories.$inferSelect;

interface Hit {
  repository: RepositoryRow;
  forkCount: number;
  matched: MatchedPart[];
}

/** The latest release of each repository, as the actor sees them. */
async function latestReleases(
  tx: Transaction,
  repositoryIds: string[],
): Promise<Map<string, ReleaseRow>> {
  const latest = new Map<string, ReleaseRow>();
  if (repositoryIds.length === 0) return latest;
  const rel = schema.releases;
  const rows = await tx
    .select()
    .from(rel)
    .where(inArray(rel.repositoryId, repositoryIds))
    .orderBy(desc(rel.major), desc(rel.minor), desc(rel.patch));
  for (const row of rows) if (!latest.has(row.repositoryId)) latest.set(row.repositoryId, row);
  return latest;
}

async function creatorsOf(tx: Transaction, orgIds: string[]): Promise<Map<string, Organisation>> {
  const creators = new Map<string, Organisation>();
  for (const id of new Set(orgIds)) {
    const organisation = await readOrganisation(tx, id);
    if (organisation) creators.set(id, organisation);
  }
  return creators;
}

async function toResults(tx: Transaction, hits: Hit[]): Promise<LibraryResult[]> {
  const releases = await latestReleases(
    tx,
    hits.map((h) => h.repository.id),
  );
  const creators = await creatorsOf(
    tx,
    hits.map((h) => h.repository.orgId),
  );
  const ratings = await ratingsOf(
    tx,
    hits.map((h) => h.repository.id),
  );
  const results: LibraryResult[] = [];
  for (const hit of hits) {
    const creator = creators.get(hit.repository.orgId);
    // A creator the directory rule hides cannot be shown, so neither is its repository.
    if (!creator) continue;
    results.push({
      repository: toRepository(hit.repository, releases.get(hit.repository.id) ?? null),
      creator,
      forkCount: hit.forkCount,
      matched: hit.matched,
      ...(ratings.has(hit.repository.id) ? { rating: ratings.get(hit.repository.id)! } : {}),
    });
  }
  return results;
}

function matchedParts(q: string | undefined): SQL {
  if (!q) return sql`array[]::text[]`;
  const tsq = query(q);
  const part = (name: MatchedPart, vector: SQL) =>
    sql`case when ${vector} @@ ${tsq} then ${name} end`;
  return sql`array_remove(array[
    ${part('name', sql`to_tsvector(${config}, ${d.title})`)},
    ${part('summary', sql`to_tsvector(${config}, coalesce(${d.summary}, ''))`)},
    ${part('objective', sql`to_tsvector(${config}, coalesce(${d.objective}, ''))`)},
    ${part('functions', sql`to_tsvector(${config}, array_to_string(${d.functions}, ' '))`)},
    ${part('use-cases', sql`to_tsvector(${config}, array_to_string(${d.useCases}, ' '))`)},
    ${part('industries', sql`ts_filter(${d.document}, '{c}')`)},
    ${part('contents', sql`ts_filter(${d.document}, '{d}')`)}
  ]::text[], null)`;
}

/**
 * The parts a query matched. Industries share their weight with functions and use cases, so an
 * industry match is claimed only when neither of those matched.
 */
function matchedOf(q: string | undefined, parts: string[] | null): MatchedPart[] {
  if (!q) return [];
  const matched = new Set((parts ?? []) as MatchedPart[]);
  if (matched.has('functions') || matched.has('use-cases')) matched.delete('industries');
  return MATCHED_PARTS.filter((part) => matched.has(part));
}

/**
 * Searches the library (C9 searchLibrary): released playbooks the actor may see, best match
 * first with a text query, otherwise by name. Filters combine; a creator the actor cannot see
 * gives no results.
 */
export const searchLibrary = defineService<
  SearchLibraryInput,
  OrganisationResource,
  LibraryResultPage
>({
  action: 'repo.view',
  resourceKind: 'library',
  input: SEARCH_INPUT,
  load: async (_tx, _input, actor) => organisationResource(actor, undefined),
  act: async ({ tx, actor, input }) => {
    const offset = decodeCursor(input.cursor);
    const limit = input.limit ?? 50;
    const conditions = await searchConditions(tx, actor.orgId, input);
    if (!conditions) return { items: [], total: 0 };
    const where = and(...conditions);
    const q = blankToUndefined(input.q);

    const [counted] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(d)
      .innerJoin(r, eq(r.id, d.repositoryId))
      .where(where);
    const total = counted?.n ?? 0;

    const best = q
      ? [desc(sql`ts_rank_cd(${d.document}, ${query(q)})`), asc(d.title), asc(d.repositoryId)]
      : [asc(sql`lower(${d.title})`), asc(d.repositoryId)];
    const order =
      input.sort === 'rating'
        ? [sql`${averageRatingOf(r.id)} desc nulls last`, desc(reviewCountOf(r.id)), ...best]
        : best;
    const rows = await tx
      .select({
        repository: r,
        forkCount: forkCount(),
        matched: sql<string[]>`${matchedParts(q)}`,
      })
      .from(d)
      .innerJoin(r, eq(r.id, d.repositoryId))
      .where(where)
      .orderBy(...order)
      .limit(limit + 1)
      .offset(offset);
    const more = rows.length > limit;
    const items = await toResults(
      tx,
      rows.slice(0, limit).map((row) => ({
        repository: row.repository,
        forkCount: row.forkCount,
        matched: matchedOf(q, row.matched),
      })),
    );
    return { items, total, ...(more ? { nextCursor: encodeCursor(offset + limit) } : {}) };
  },
  auditDetails: (out) => ({ results: out.total }),
});

// ------------------------------------------------------------ filters

/** One choice in a filter, with how many visible repositories it would show. */
export interface LibraryFilterOption {
  value: string;
  label: string;
  count: number;
}

/** The choices for each filter, from the repositories the actor can see. */
export interface LibraryFilters {
  industries: LibraryFilterOption[];
  functions: LibraryFilterOption[];
  useCases: LibraryFilterOption[];
  /** value is the organisation's web address (slug). */
  creators: LibraryFilterOption[];
  /** Repositories in the library the actor can see. */
  total: number;
}

async function tagOptions(
  tx: Transaction,
  column: Column,
  where: SQL,
): Promise<LibraryFilterOption[]> {
  const result = await tx.execute<{ label: string; n: number }>(sql`
    select min(t.value) as label, count(distinct t.repository_id)::int as n
      from (select ${d.repositoryId} as repository_id, unnest(${column}) as value
              from ${d} inner join ${r} on ${r.id} = ${d.repositoryId}
             where ${where}) t
     group by lower(t.value)
     order by lower(min(t.value))`);
  return result.rows.map((row) => ({ value: row.label, label: row.label, count: Number(row.n) }));
}

/**
 * The choices for the library's filters (industries, functions, use cases and creators), each
 * with the number of repositories the actor can see under it.
 */
export const listLibraryFilters = defineService<
  Record<string, never>,
  OrganisationResource,
  LibraryFilters
>({
  action: 'repo.view',
  resourceKind: 'library',
  input: { type: 'object', additionalProperties: false, properties: {} },
  load: async (_tx, _input, actor) => organisationResource(actor, undefined),
  act: async ({ tx }) => {
    const where = and(...listedConditions())!;
    const [counted] = await tx
      .select({ n: sql<number>`count(*)::int` })
      .from(d)
      .innerJoin(r, eq(r.id, d.repositoryId))
      .where(where);

    const industryRows = await tx.execute<{ code: string; n: number }>(sql`
      select t.code, count(distinct t.repository_id)::int as n
        from (select ${d.repositoryId} as repository_id, unnest(${d.industryCodes}) as code
                from ${d} inner join ${r} on ${r.id} = ${d.repositoryId}
               where ${where}) t
       group by t.code`);
    const labels = new Map(
      (await readIndustries(tx, { includeDeprecated: true })).map((i) => [i.code, i.label]),
    );
    const industries = industryRows.rows
      .map((row) => ({
        value: row.code,
        label: labels.get(row.code) ?? row.code,
        count: Number(row.n),
      }))
      .sort((a, b) => a.label.localeCompare(b.label, 'en-GB'));

    const creatorRows = await tx
      .select({ orgId: d.creatorOrgId, n: sql<number>`count(*)::int` })
      .from(d)
      .innerJoin(r, eq(r.id, d.repositoryId))
      .where(where)
      .groupBy(d.creatorOrgId);
    const creators: LibraryFilterOption[] = [];
    for (const row of creatorRows) {
      if (!(await canSeeOrganization(tx, row.orgId))) continue;
      const organisation = await readOrganisation(tx, row.orgId);
      if (organisation)
        creators.push({ value: organisation.slug, label: organisation.name, count: row.n });
    }
    creators.sort((a, b) => a.label.localeCompare(b.label, 'en-GB'));

    return {
      industries,
      functions: await tagOptions(tx, d.functions, where),
      useCases: await tagOptions(tx, d.useCases, where),
      creators,
      total: counted?.n ?? 0,
    };
  },
});

// ------------------------------------------------------------ creator

/** An author (C9 Creator): the organisation and its released playbooks the actor can see. */
export interface Creator {
  organisation: Organisation;
  repositories: RepositoryDetails[];
  /** Forks of each repository, by repository id, as last indexed. */
  forkCounts: Record<string, number>;
}

/**
 * An author's page (C9 getCreator), by the organisation's web address. NOT_FOUND unless the
 * organisation is visible to the actor under the C7 directory rule.
 */
export const getCreator = defineService<{ orgSlug: string }, OrganisationResource, Creator>({
  action: 'repo.view',
  resourceKind: 'library',
  input: {
    type: 'object',
    required: ['orgSlug'],
    additionalProperties: false,
    properties: { orgSlug: { type: 'string', minLength: 1, maxLength: 100 } },
  },
  load: async (_tx, _input, actor) => organisationResource(actor, undefined),
  act: async ({ tx, input }) => {
    const o = schema.organization;
    const [found] = await tx.select({ id: o.id }).from(o).where(eq(o.slug, input.orgSlug)).limit(1);
    if (!found || !(await canSeeOrganization(tx, found.id))) throw new HubError('NOT_FOUND');
    const organisation = await readOrganisation(tx, found.id);
    if (!organisation) throw new HubError('NOT_FOUND');
    const rows = await tx
      .select({ repository: r, forkCount: forkCount() })
      .from(d)
      .innerJoin(r, eq(r.id, d.repositoryId))
      .where(and(...listedConditions(), eq(d.creatorOrgId, found.id)))
      .orderBy(asc(sql`lower(${d.title})`), asc(d.repositoryId));
    const releases = await latestReleases(
      tx,
      rows.map((row) => row.repository.id),
    );
    return {
      organisation,
      repositories: rows.map((row) =>
        toRepository(row.repository, releases.get(row.repository.id) ?? null),
      ),
      forkCounts: Object.fromEntries(rows.map((row) => [row.repository.id, row.forkCount])),
    };
  },
  auditDetails: (out) => ({ organizationId: out.organisation.id }),
});
