/**
 * The provenance table: an index of the provenance carried in commit bodies (provenance is part of
 * each version). The commit body stays the record; these rows make it queryable per entry.
 */
import { and, desc, eq } from 'drizzle-orm';
import { PlaybookError, type Actor, type Commit, type EntryProvenance } from '@playbook/contracts';
import type { RepositoryKind } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';

/** The repository a commit belongs to, as @playbook/vcs openRepository returns it. */
export interface ProvenanceScope {
  readonly repositoryId: string;
  readonly orgId: string;
  readonly kind: RepositoryKind;
}

/** One entry's provenance in one version, with the actor who saved that version. */
export interface ProvenanceRecord {
  repositoryId: string;
  commitId: string;
  entryId: string;
  provenance: EntryProvenance;
  actor: Actor;
  /** Whether the version is part of a release (readable outside the organisation). */
  published: boolean;
  recordedAt: string;
}

/**
 * Mirrors a stored commit's provenance into the provenance table, one row per entry record, with
 * the commit's author and its published mark. Recording the same commit again changes nothing.
 * Returns the number of rows the commit has in the table.
 */
export async function recordCommitProvenance(
  tx: Transaction,
  scope: ProvenanceScope,
  commit: Commit,
): Promise<number> {
  const stored = await tx
    .select({ published: schema.commits.published })
    .from(schema.commits)
    .where(
      and(eq(schema.commits.repositoryId, scope.repositoryId), eq(schema.commits.id, commit.id)),
    )
    .limit(1);
  if (!stored[0]) throw new PlaybookError('NOT_FOUND');

  const existing = await tx
    .select({ id: schema.provenance.id })
    .from(schema.provenance)
    .where(
      and(
        eq(schema.provenance.repositoryId, scope.repositoryId),
        eq(schema.provenance.commitId, commit.id),
      ),
    );
  if (existing.length > 0 || commit.provenance.length === 0) return existing.length;

  await tx.insert(schema.provenance).values(
    commit.provenance.map((p) => ({
      repositoryId: scope.repositoryId,
      orgId: scope.orgId,
      commitId: commit.id,
      entryId: p.entryId,
      basis: p.basis,
      sources: p.sources,
      ai: p.ai,
      aiCallId: p.aiCallId ?? null,
      acceptedBy: p.acceptedBy ?? null,
      published: stored[0]!.published,
      actorKind: commit.author.kind,
      actorId: commit.author.id,
      onBehalfOf: commit.author.onBehalfOf ?? null,
    })),
  );
  return commit.provenance.length;
}

/**
 * The provenance of one entry across the versions the actor can read, newest first. Outside the
 * owning organisation row-level security returns released versions only.
 */
export async function readProvenance(
  tx: Transaction,
  repositoryId: string,
  entryId: string,
): Promise<ProvenanceRecord[]> {
  const joined = await tx
    .select({ row: schema.provenance })
    .from(schema.provenance)
    .innerJoin(
      schema.commits,
      and(
        eq(schema.commits.repositoryId, schema.provenance.repositoryId),
        eq(schema.commits.id, schema.provenance.commitId),
      ),
    )
    .where(
      and(eq(schema.provenance.repositoryId, repositoryId), eq(schema.provenance.entryId, entryId)),
    )
    .orderBy(desc(schema.commits.committedAt), desc(schema.provenance.createdAt));
  return joined.map(({ row }) => {
    const provenance: EntryProvenance = {
      entryId: row.entryId,
      basis: row.basis as EntryProvenance['basis'],
      sources: row.sources as EntryProvenance['sources'],
      ai: row.ai as EntryProvenance['ai'],
      ...(row.aiCallId ? { aiCallId: row.aiCallId } : {}),
      ...(row.acceptedBy ? { acceptedBy: row.acceptedBy } : {}),
    };
    const actor: Actor = {
      kind: row.actorKind,
      id: row.actorId,
      orgId: row.orgId,
      ...(row.onBehalfOf ? { onBehalfOf: row.onBehalfOf } : {}),
    };
    return {
      repositoryId: row.repositoryId,
      commitId: row.commitId,
      entryId: row.entryId,
      provenance,
      actor,
      published: row.published,
      recordedAt: row.createdAt,
    };
  });
}
