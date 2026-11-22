/**
 * The library index (C8 search_documents): one row per repository, built from its latest release
 * and the settings shown on its card. Only released content is indexed, and only knowledge
 * entries: drafts, unsaved changes, versions after the latest release and company-private
 * entries never reach it. Who may read a row is decided by row-level security (the repository's
 * own visibility), so a change of visibility or sharing takes effect at once.
 *
 * indexRepository runs inside the owning organisation's transaction: createRelease calls it when
 * a release is published, and the settings services when the card changes. This file imports
 * only leaf modules of core/repositories, so core/repositories can import it without a cycle.
 */
import { and, count, eq, inArray, sql } from 'drizzle-orm';
import type { Entry } from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';
import { readVersion } from '@hub/vcs';
import { readIndustries } from '../industry/industries.js';
import { latestReleaseRow, readRepositoryRow } from '../repositories/load.js';

/** The kinds of repository the library lists: playbooks. */
export const LIBRARY_KINDS = ['knowledge'] as const;

/** The text search configuration for every document and query. */
export const SEARCH_CONFIGURATION = 'english';

/** At most this much entry text is indexed per repository (PostgreSQL limits a tsvector to 1 MB). */
const MAX_CONTENT_LENGTH = 400_000;

/** Values that are identifiers, not words: entry and file ids, hashes. */
const IDENTIFIER =
  /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{64})$/i;

/** Keys whose text names an entry, weighted above the rest of its content. */
const NAME_KEYS = new Set(['name', 'title']);

/** Every word-bearing string in an entry's data: its names, then the rest. */
function entryText(entry: Entry): { names: string[]; text: string[] } {
  const names: string[] = [];
  const text: string[] = [];
  const walk = (value: unknown, key: string | null) => {
    if (typeof value === 'string') {
      const trimmed = value.trim();
      if (trimmed === '' || IDENTIFIER.test(trimmed)) return;
      (key !== null && NAME_KEYS.has(key) ? names : text).push(trimmed);
    } else if (Array.isArray(value)) value.forEach((item) => walk(item, null));
    else if (value && typeof value === 'object')
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) walk(v, k);
  };
  walk(entry.data, null);
  return { names, text };
}

function capped(parts: readonly string[], room: number): string {
  const joined = parts.join('\n');
  return joined.length <= room ? joined : joined.slice(0, room);
}

/**
 * Builds, replaces or removes a repository's library document, in the owning organisation's
 * transaction. The row is removed when the repository has no release, is archived or is not a
 * playbook. Returns whether a document now exists.
 */
export async function indexRepository(tx: Transaction, repositoryId: string): Promise<boolean> {
  const d = schema.searchDocuments;
  const row = await readRepositoryRow(tx, repositoryId);
  if (!row) return false;
  const release = await latestReleaseRow(tx, row.id);
  const listed =
    release !== null &&
    row.status !== 'archived' &&
    (LIBRARY_KINDS as readonly string[]).includes(row.kind);
  if (!listed) {
    await tx.delete(d).where(eq(d.repositoryId, row.id));
    return false;
  }

  // The released version's knowledge entries: company-private ones are never indexed.
  const version = await readVersion(tx, row.id, release.commitId);
  const hashes = Object.values(version.tree.entries);
  const o = schema.objects;
  const privateHashes = new Set(
    hashes.length === 0
      ? []
      : (
          await tx
            .select({ hash: o.hash })
            .from(o)
            .where(
              and(eq(o.repositoryId, row.id), inArray(o.hash, hashes), eq(o.companyPrivate, true)),
            )
        ).map((r) => r.hash),
  );
  const names: string[] = [];
  const text: string[] = [];
  for (const [entryId, hash] of Object.entries(version.tree.entries)) {
    if (privateHashes.has(hash)) continue;
    const entry = version.entries[entryId] as Entry | undefined;
    if (!entry) continue;
    const parts = entryText(entry);
    names.push(...parts.names);
    text.push(...parts.text);
  }

  const industries = new Map(
    (await readIndustries(tx, { includeDeprecated: true })).map((i) => [i.code, i.label]),
  );
  const industryWords = row.industryCodes.map((code) => industries.get(code) ?? code);
  const tags = [...industryWords, ...row.functions, ...row.useCases].join('\n');
  const entryNames = capped(names, MAX_CONTENT_LENGTH);
  const entryBody = capped(text, MAX_CONTENT_LENGTH - entryNames.length);

  // Weights: A the name; B the summary and objective; C industries, functions and use cases;
  // D the released entries. ts_filter on a weight tells which part a query matched.
  const config = sql.raw(`'${SEARCH_CONFIGURATION}'`);
  const document = sql`
    setweight(to_tsvector(${config}, ${row.name}), 'A') ||
    setweight(to_tsvector(${config}, ${[row.summary ?? '', row.objective ?? ''].join('\n')}), 'B') ||
    setweight(to_tsvector(${config}, ${tags}), 'C') ||
    setweight(to_tsvector(${config}, ${`${entryNames}\n${entryBody}`}), 'D')`;

  const f = schema.forkAdoptions;
  const [forks] = await tx.select({ n: count() }).from(f).where(eq(f.sourceRepositoryId, row.id));

  const values = {
    orgId: row.orgId,
    releaseId: release.id,
    title: row.name,
    summary: row.summary,
    objective: row.objective,
    industryCodes: row.industryCodes,
    functions: row.functions,
    useCases: row.useCases,
    creatorOrgId: row.orgId,
    document,
    forkCount: forks?.n ?? 0,
    updatedAt: sql`now()`,
  };
  await tx
    .insert(d)
    .values({ repositoryId: row.id, ...values })
    .onConflictDoUpdate({ target: d.repositoryId, set: values });
  return true;
}
