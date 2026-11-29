/**
 * Loading forks, their source and their adoption as the actor, through row-level security. A fork
 * is a repositories row with fork_of_repository_id, fork_of_release_id and fork_of_commit_id set.
 * Everything about a fork's source is read live, so a source the organisation can no longer see is
 * simply not loaded (FORK_RULES revocation).
 */
import { desc, eq, sql } from 'drizzle-orm';
import { PlaybookError, type Actor } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import { loadRepository, type RepositoryResource } from '../repositories/index.js';
import type {
  ForkAdoptionRow,
  ForkReleaseRow,
  ForkRepositoryRow,
  LicenceAcceptanceRow,
} from './model.js';

/** A fork of the actor's own organisation, as the resource for fork services. */
export interface ForkResource extends RepositoryResource {
  fork: {
    sourceRepositoryId: string;
    forkedReleaseId: string;
    forkedCommitId: string;
  };
}

/**
 * Loads a fork as the actor. Null (NOT_FOUND) when it cannot be seen, is not a fork, or belongs to
 * another organisation: only the forking organisation works with a fork's source and updates.
 */
export async function loadFork(
  tx: Transaction,
  actor: Actor,
  repositoryId: string,
): Promise<ForkResource | null> {
  const resource = await loadRepository(tx, repositoryId);
  if (!resource || resource.orgId !== actor.orgId) return null;
  const row = resource.row;
  if (!row.forkOfRepositoryId || !row.forkOfReleaseId || !row.forkOfCommitId) return null;
  return {
    ...resource,
    fork: {
      sourceRepositoryId: row.forkOfRepositoryId,
      forkedReleaseId: row.forkOfReleaseId,
      forkedCommitId: row.forkOfCommitId,
    },
  };
}

/** The fork's row, locked so that updates to one fork are applied one at a time. */
export async function lockForkRow(tx: Transaction, forkId: string): Promise<ForkRepositoryRow> {
  const r = schema.repositories;
  const [row] = await tx.select().from(r).where(eq(r.id, forkId)).limit(1).for('update');
  if (!row) throw new PlaybookError('NOT_FOUND');
  return row;
}

/** Every release of a repository the actor can see, newest first. */
export async function readReleases(
  tx: Transaction,
  repositoryId: string,
): Promise<ForkReleaseRow[]> {
  const r = schema.releases;
  return tx
    .select()
    .from(r)
    .where(eq(r.repositoryId, repositoryId))
    .orderBy(desc(r.major), desc(r.minor), desc(r.patch));
}

export async function readAdoption(
  tx: Transaction,
  forkId: string,
): Promise<ForkAdoptionRow | null> {
  const a = schema.forkAdoptions;
  const [row] = await tx.select().from(a).where(eq(a.forkRepositoryId, forkId)).limit(1);
  return row ?? null;
}

export async function readLicenceAcceptance(
  tx: Transaction,
  forkId: string,
): Promise<LicenceAcceptanceRow | null> {
  const l = schema.licenceAcceptances;
  const [row] = await tx
    .select()
    .from(l)
    .where(eq(l.forkRepositoryId, forkId))
    .orderBy(desc(l.acceptedAt))
    .limit(1);
  return row ?? null;
}

/** The source as the fork's organisation sees it now: null when it can no longer be seen. */
export interface SourceView {
  source: RepositoryResource | null;
  /** The source's releases, newest first; empty when it cannot be seen. */
  releases: ForkReleaseRow[];
  /** The release the fork last took. */
  currentReleaseId: string;
}

export async function readSource(tx: Transaction, fork: ForkResource): Promise<SourceView> {
  const adoption = await readAdoption(tx, fork.id);
  const currentReleaseId = adoption?.currentReleaseId ?? fork.fork.forkedReleaseId;
  const source = await loadRepository(tx, fork.fork.sourceRepositoryId);
  const releases = source ? await readReleases(tx, source.id) : [];
  return { source, releases, currentReleaseId };
}

/**
 * Records whether the organisation can still see the source (repositories
 * source_access_revoked_at): stamped when access is first found lost, cleared if it comes back.
 */
export async function recordSourceAccess(
  tx: Transaction,
  fork: ForkResource,
  visible: boolean,
): Promise<string | null> {
  const r = schema.repositories;
  const revokedAt = fork.row.sourceAccessRevokedAt;
  if (visible && revokedAt !== null) {
    await tx.update(r).set({ sourceAccessRevokedAt: null }).where(eq(r.id, fork.id));
    return null;
  }
  if (!visible && revokedAt === null) {
    const [row] = await tx
      .update(r)
      .set({ sourceAccessRevokedAt: sql`now()` })
      .where(eq(r.id, fork.id))
      .returning({ at: r.sourceAccessRevokedAt });
    return row?.at ?? null;
  }
  return revokedAt;
}

/** Refuses an update once the organisation has lost access to the source. */
export function sourceAccessRevoked(): PlaybookError {
  return new PlaybookError('SOURCE_ACCESS_REVOKED');
}
