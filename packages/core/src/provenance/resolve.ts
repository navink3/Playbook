/**
 * Resolving sources for a reader (C4 outsiders-see-labels, sources-are-pointers). Provenance stores
 * where a source is; what it says is read here, through the reader's transaction, and only when
 * the reader may read it. A company source the reader cannot read becomes
 * INACCESSIBLE_SOURCE_LABEL, with no excerpt and no link.
 */
import { and, eq } from 'drizzle-orm';
import {
  COMPANY_SOURCE_KINDS,
  INACCESSIBLE_SOURCE_LABEL,
  TERMS,
  type Actor,
  type Entry,
  type ResolvedSource,
  type SourceLocation,
  type SourceRef,
  type TreeObject,
} from '@hub/contracts';
import { schema, type Transaction } from '@hub/db';

/** Longest excerpt returned for a source (C4 ResolvedSource). */
export const MAX_EXCERPT_LENGTH = 2000;

export interface ResolveSourcesOptions {
  /**
   * The organisation that owns the content these sources are attached to (the repository's
   * organisation). When it is not the reader's own, every company source resolves to
   * INACCESSIBLE_SOURCE_LABEL, whatever else the reader can see.
   */
  ownerOrgId?: string;
  /**
   * The entry these sources are attached to. A person's statement has no page of its own, so it
   * links to this entry's history, which records who stated it and when (C4: every source can be
   * turned into a link). Without it, a person's statement has no link.
   */
  entry?: { repositoryId: string; entryId: string };
}

/** The history of an entry: where a person's statement about it is recorded (C10 entry-history). */
function entryHistoryHref(entry: { repositoryId: string; entryId: string }): string {
  return `/repositories/${encodeURIComponent(entry.repositoryId)}/entries/${encodeURIComponent(
    entry.entryId,
  )}/history`;
}

const inaccessible = (source: SourceRef): ResolvedSource => ({
  source,
  label: INACCESSIBLE_SOURCE_LABEL,
  accessible: false,
});

/** Up to MAX_EXCERPT_LENGTH characters of `text` at a location (characters, or a page). */
export function excerptAt(
  text: string,
  location?: SourceLocation,
  pages?: readonly { page: number; start: number; end: number }[] | null,
): string {
  let start = 0;
  let end = text.length;
  if (location?.page !== undefined && pages) {
    const page = pages.find((p) => p.page === location.page);
    if (page) {
      start = page.start;
      end = page.end;
    }
  }
  if (location?.start !== undefined) {
    start = location.start;
    end = location.end ?? start + MAX_EXCERPT_LENGTH;
  } else if (location?.end !== undefined) end = location.end;
  start = Math.max(0, Math.min(start, text.length));
  end = Math.max(start, Math.min(end, text.length, start + MAX_EXCERPT_LENGTH));
  return text.slice(start, end);
}

function titleOf(entry: Entry | undefined): string | undefined {
  const data = entry?.data;
  if (!data) return undefined;
  for (const key of ['title', 'name', 'statement']) {
    const value = data[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return undefined;
}

async function resolveEntry(
  tx: Transaction,
  source: Extract<SourceRef, { kind: 'entry' }>,
): Promise<ResolvedSource> {
  const [repository] = await tx
    .select({ name: schema.repositories.name, kind: schema.repositories.kind })
    .from(schema.repositories)
    .where(eq(schema.repositories.id, source.repositoryId))
    .limit(1);
  const [commit] = await tx
    .select({ treeHash: schema.commits.treeHash })
    .from(schema.commits)
    .where(
      and(
        eq(schema.commits.repositoryId, source.repositoryId),
        eq(schema.commits.id, source.commitId),
      ),
    )
    .limit(1);
  if (!repository || !commit) return inaccessible(source);
  const objectAt = async (hash: string) =>
    (
      await tx
        .select({ body: schema.objects.body })
        .from(schema.objects)
        .where(
          and(eq(schema.objects.repositoryId, source.repositoryId), eq(schema.objects.hash, hash)),
        )
        .limit(1)
    )[0]?.body;
  const tree = (await objectAt(commit.treeHash)) as TreeObject | undefined;
  const entryHash = tree?.entries[source.entryId];
  // Company-private entries are not readable outside their organisation, so they stay hidden.
  const entry = entryHash ? ((await objectAt(entryHash)) as Entry | undefined) : undefined;
  if (!entry) return inaccessible(source);
  const place = repository.kind === 'brain' ? TERMS.brain.label : repository.name;
  const title = titleOf(entry);
  return {
    source,
    label: title ? `${title} (${place})` : place,
    accessible: true,
    // Both entry screens read ?at= (a version id, or a release number): the entry as cited
    // (C4 point 3; for the Company Brain, change request 030 C).
    href:
      repository.kind === 'brain'
        ? `/company/entries/${encodeURIComponent(source.entryId)}?at=${encodeURIComponent(
            source.commitId,
          )}`
        : `/repositories/${encodeURIComponent(source.repositoryId)}/entries/${encodeURIComponent(
            source.entryId,
          )}?at=${encodeURIComponent(source.commitId)}`,
  };
}

function resolveExternal(source: Extract<SourceRef, { kind: 'external' }>): ResolvedSource {
  const href =
    source.url && /^https?:\/\//i.test(source.url) && URL.canParse(source.url)
      ? source.url
      : undefined;
  return { source, label: source.title, accessible: true, ...(href ? { href } : {}) };
}

/** A company source, resolved only inside the reader's own organisation. */
async function resolveCompanySource(
  tx: Transaction,
  actor: Actor,
  source: SourceRef,
  options: ResolveSourcesOptions,
): Promise<ResolvedSource> {
  const own = (orgId: string | undefined) => orgId !== undefined && orgId === actor.orgId;
  switch (source.kind) {
    case 'file': {
      const [file] = await tx
        .select({
          orgId: schema.files.orgId,
          name: schema.files.name,
          deletedAt: schema.files.deletedAt,
        })
        .from(schema.files)
        .where(eq(schema.files.id, source.fileId))
        .limit(1);
      if (!file || !own(file.orgId) || file.deletedAt !== null) return inaccessible(source);
      const [text] = await tx
        .select({ text: schema.fileTexts.text, pages: schema.fileTexts.pages })
        .from(schema.fileTexts)
        .where(eq(schema.fileTexts.fileId, source.fileId))
        .limit(1);
      return {
        source,
        label: file.name,
        accessible: true,
        ...(text ? { excerpt: excerptAt(text.text, source.location, text.pages) } : {}),
        href: `/api/v1/files/${encodeURIComponent(source.fileId)}/content`,
      };
    }
    case 'dataset': {
      const [dataset] = await tx
        .select({ orgId: schema.datasets.orgId, name: schema.datasets.name })
        .from(schema.datasets)
        .where(eq(schema.datasets.id, source.datasetId))
        .limit(1);
      if (!dataset || !own(dataset.orgId)) return inaccessible(source);
      const column = source.column ? `, column ${source.column}` : '';
      return {
        source,
        label: `${dataset.name}, version ${source.version}${column}`,
        accessible: true,
        href: `/data/${encodeURIComponent(source.datasetId)}`,
      };
    }
    case 'connector': {
      const [connection] = await tx
        .select({ orgId: schema.connections.orgId, name: schema.connections.name })
        .from(schema.connections)
        .where(eq(schema.connections.id, source.connectionId))
        .limit(1);
      if (!connection || !own(connection.orgId)) return inaccessible(source);
      return {
        source,
        label: connection.name,
        accessible: true,
        href: `/connections/${encodeURIComponent(source.connectionId)}`,
      };
    }
    case 'person': {
      // A statement is readable by the organisation the person belongs to.
      const [membership] = await tx
        .select({ orgId: schema.member.organizationId })
        .from(schema.member)
        .where(
          and(
            eq(schema.member.organizationId, actor.orgId),
            eq(schema.member.userId, source.userId),
          ),
        )
        .limit(1);
      if (!membership || !own(membership.orgId)) return inaccessible(source);
      const [person] = await tx
        .select({ name: schema.user.name })
        .from(schema.user)
        .where(eq(schema.user.id, source.userId))
        .limit(1);
      return {
        source,
        label: `Stated by ${person?.name ?? 'a colleague'}`,
        accessible: true,
        ...(options.entry ? { href: entryHistoryHref(options.entry) } : {}),
      };
    }
    case 'capture-answer': {
      const [answer] = await tx
        .select({
          orgId: schema.captureAnswers.orgId,
          question: schema.captureAnswers.question,
          answer: schema.captureAnswers.answer,
          repositoryId: schema.captureSessions.repositoryId,
        })
        .from(schema.captureAnswers)
        .innerJoin(
          schema.captureSessions,
          eq(schema.captureSessions.id, schema.captureAnswers.sessionId),
        )
        .where(
          and(
            eq(schema.captureAnswers.id, source.answerId),
            eq(schema.captureAnswers.sessionId, source.sessionId),
          ),
        )
        .limit(1);
      if (!answer || !own(answer.orgId)) return inaccessible(source);
      return {
        source,
        label: `Answer to "${answer.question}"`,
        accessible: true,
        excerpt: excerptAt(answer.answer, source.location),
        href: `/repositories/${encodeURIComponent(answer.repositoryId)}/capture/${encodeURIComponent(
          source.sessionId,
        )}`,
      };
    }
    case 'run': {
      const [run] = await tx
        .select({
          orgId: schema.automationRuns.orgId,
          automationId: schema.automationRuns.automationId,
          name: schema.automations.name,
        })
        .from(schema.automationRuns)
        .innerJoin(
          schema.automations,
          eq(schema.automations.id, schema.automationRuns.automationId),
        )
        .where(eq(schema.automationRuns.id, source.runId))
        .limit(1);
      if (!run || !own(run.orgId)) return inaccessible(source);
      return {
        source,
        label: `${TERMS.run.label} of ${run.name}`,
        accessible: true,
        href: `/automations/${encodeURIComponent(run.automationId)}/runs/${encodeURIComponent(
          source.runId,
        )}`,
      };
    }
    default:
      return inaccessible(source);
  }
}

/**
 * Resolves sources for the actor of this transaction. Company sources (COMPANY_SOURCE_KINDS) are
 * readable only inside their own organisation; for anyone else they become
 * INACCESSIBLE_SOURCE_LABEL with no excerpt or link. Entry sources resolve when the reader can
 * read that version of the entry. Excerpts (up to 2,000 characters) are read only when readable.
 */
export async function resolveSources(
  tx: Transaction,
  actor: Actor,
  sources: readonly SourceRef[],
  options: ResolveSourcesOptions = {},
): Promise<ResolvedSource[]> {
  const outsider = options.ownerOrgId !== undefined && options.ownerOrgId !== actor.orgId;
  const resolved: ResolvedSource[] = [];
  for (const source of sources) {
    if (source.kind === 'external') resolved.push(resolveExternal(source));
    else if (source.kind === 'entry') resolved.push(await resolveEntry(tx, source));
    else if (COMPANY_SOURCE_KINDS.includes(source.kind) && !outsider)
      resolved.push(await resolveCompanySource(tx, actor, source, options));
    else resolved.push(inaccessible(source));
  }
  return resolved;
}
