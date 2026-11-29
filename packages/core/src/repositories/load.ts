/**
 * Loading repositories, drafts and releases as the actor, through row-level security, as the
 * resources defineService authorises. Anything the actor cannot see is simply not loaded, which
 * defineService reports as NOT_FOUND.
 */
import { and, desc, eq } from 'drizzle-orm';
import { PlaybookError, type Actor } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import type { AccessResource } from '../access/index.js';
import { draftRefName, type RefRow, type ReleaseRow, type RepositoryRow } from './model.js';

export interface RepositoryResource extends AccessResource {
  kind: 'repository';
  orgId: string;
  row: RepositoryRow;
}

export interface DraftResource extends AccessResource {
  kind: 'draft';
  orgId: string;
  row: RepositoryRow;
  ref: RefRow;
}

export interface OrganisationResource extends AccessResource {
  kind: 'organisation';
  orgId: string;
}

/** Reads a repositories row as the actor, locking it for update when asked. Null when unseen. */
export async function readRepositoryRow(
  tx: Transaction,
  repositoryId: string,
  options: { forUpdate?: boolean } = {},
): Promise<RepositoryRow | null> {
  const query = tx
    .select()
    .from(schema.repositories)
    .where(eq(schema.repositories.id, repositoryId))
    .limit(1);
  const rows = options.forUpdate ? await query.for('update') : await query;
  return rows[0] ?? null;
}

export async function loadRepository(
  tx: Transaction,
  repositoryId: string,
): Promise<RepositoryResource | null> {
  const row = await readRepositoryRow(tx, repositoryId);
  if (!row) return null;
  return { kind: 'repository', id: row.id, orgId: row.orgId, createdBy: row.createdBy, row };
}

/** A draft, as the resource for draft.* actions: its owner decides the O cells. */
export async function loadDraft(
  tx: Transaction,
  repositoryId: string,
  draftId: string,
): Promise<DraftResource | null> {
  const row = await readRepositoryRow(tx, repositoryId);
  if (!row) return null;
  const r = schema.refs;
  const [ref] = await tx
    .select()
    .from(r)
    .where(and(eq(r.repositoryId, repositoryId), eq(r.name, draftRefName(draftId))))
    .limit(1);
  if (!ref) return null;
  return {
    kind: 'draft',
    id: draftId,
    orgId: row.orgId,
    ...(ref.ownerUserId ? { ownedBy: ref.ownerUserId, createdBy: ref.ownerUserId } : {}),
    row,
    ref,
  };
}

/** The actor's own organisation, as the resource for creating and listing its repositories. */
export function organisationResource(
  actor: Actor,
  orgId: string | undefined,
): OrganisationResource | null {
  if (orgId !== undefined && orgId !== actor.orgId) return null;
  return { kind: 'organisation', id: actor.orgId, orgId: actor.orgId };
}

/** The person behind an actor: the user, or the person an agent acts for. */
export function personOf(actor: Actor): string {
  const person = actor.kind === 'agent' ? actor.onBehalfOf : actor.id;
  if (actor.kind === 'system' || !person)
    throw new PlaybookError('FORBIDDEN', {
      message: 'Only a person, or an agent for a person, can do this.',
    });
  return person;
}

/** Whether the actor reads this repository from outside the owning organisation. */
export function isOutsider(actor: Actor, row: RepositoryRow): boolean {
  return actor.orgId !== row.orgId;
}

/** Refuses changes to an archived repository. */
export function assertActive(row: RepositoryRow): void {
  if (row.status === 'archived')
    throw new PlaybookError('FORBIDDEN', {
      message: 'This repository is archived. Restore it before making changes.',
    });
}

/** Every release of a repository the actor can see, newest version first. */
export async function readReleaseRows(
  tx: Transaction,
  repositoryId: string,
): Promise<ReleaseRow[]> {
  const r = schema.releases;
  return tx
    .select()
    .from(r)
    .where(eq(r.repositoryId, repositoryId))
    .orderBy(desc(r.major), desc(r.minor), desc(r.patch));
}

export async function latestReleaseRow(
  tx: Transaction,
  repositoryId: string,
): Promise<ReleaseRow | null> {
  return (await readReleaseRows(tx, repositoryId))[0] ?? null;
}
