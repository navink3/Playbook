/**
 * Finding the organisation's Company Brain and reading its entries, through row-level security in
 * the caller's transaction. Another organisation's brain is never loaded: the lookup is confined to
 * the actor's own organisation, and row-level security hides it underneath (brain-private).
 */
import { and, eq } from 'drizzle-orm';
import type { Actor, Entry } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import { readRef, readVersion } from '@playbook/vcs';
import { loadRepository, type RepositoryResource } from '../repositories/index.js';
import { readDraftState, stateOf, type VersionState } from '../repositories/entries.js';

/**
 * The actor's Company Brain as an access resource, or null when the organisation has none yet,
 * or when orgId names any other organisation (reported as NOT_FOUND).
 */
export async function loadBrain(
  tx: Transaction,
  actor: Actor,
  orgId?: string,
): Promise<RepositoryResource | null> {
  if (orgId !== undefined && orgId !== actor.orgId) return null;
  const r = schema.repositories;
  const [row] = await tx
    .select({ id: r.id })
    .from(r)
    .where(and(eq(r.orgId, actor.orgId), eq(r.kind, 'brain')))
    .limit(1);
  return row ? loadRepository(tx, row.id) : null;
}

/** The brain's main version: its id and every entry in it. */
export async function readBrainMain(
  tx: Transaction,
  repositoryId: string,
): Promise<{ versionId: string; state: VersionState }> {
  const main = await readRef(tx, repositoryId, 'main');
  const version = await readVersion(tx, repositoryId, main.commitId);
  return { versionId: main.commitId, state: stateOf(version) };
}

/** Every entry of a draft as it stands, unsaved changes included. */
export async function readBrainDraft(
  tx: Transaction,
  repositoryId: string,
  refName: string,
  headCommitId: string,
): Promise<VersionState> {
  return (await readDraftState(tx, repositoryId, refName, headCommitId)).state;
}

/** The entries of a state, in a stable order. */
export function entriesOf(state: VersionState): Entry[] {
  return [...state.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
