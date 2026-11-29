/**
 * What every history screen needs on the server: the signed-in actor, the repository, the names
 * of the people who wrote it, and the entry types, units and industries for showing entries.
 * Everything is read through @playbook/core with the request's actor.
 */
import { notFound } from 'next/navigation';
import type { Actor, IndustryList, UnitsRegistry } from '@playbook/contracts';
import { appDatabase, getRepository, listMembers, type RepositoryDetails } from '@playbook/core';
import { requireOrganisation, type OrganisationContext } from '../identity/server';
import { catalogue, typesFor } from '../repository/server';
import { actorNamer, typeIndex, type TypeIndex } from './labels';
import { isNotFound } from './not-found';

export { isNotFound };

/** Runs a service read; anything the actor cannot see becomes the not-found screen. */
export async function orNotFound<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (error) {
    if (isNotFound(error)) notFound();
    throw error;
  }
}

export interface RepositoryContext extends OrganisationContext {
  repository: RepositoryDetails;
  /** Whether the actor reads from inside the organisation that owns the repository. */
  insider: boolean;
  /** A person's or agent's name, as far as the reader may know it. */
  actorName: (actor: Actor) => string;
  /** The name of a person by user id. */
  personName: (userId: string) => string;
}

/**
 * The entry types screens show entries with, by id, as stored (listEntryTypes), plus any type
 * among `typeIds` that is no longer offered (getEntryType). Read once per request.
 */
export async function entryTypes(actor: Actor, typeIds: Iterable<string> = []): Promise<TypeIndex> {
  return typeIndex(await typesFor(actor, typeIds));
}

/** Units and industries as stored, for showing quantities and industry codes in words. */
export async function valueContext(actor: Actor): Promise<{
  units: UnitsRegistry;
  industries: IndustryList;
}> {
  const { units, industries } = await catalogue(actor);
  return { units, industries };
}

/**
 * The signed-in actor and the repository, or the not-found screen when the actor cannot see it.
 * Members of the owning organisation see each other's names; readers outside it do not.
 */
export async function requireRepository(
  repositoryId: string,
  returnTo: string,
): Promise<RepositoryContext> {
  const context = await requireOrganisation(returnTo);
  const db = appDatabase();
  const repository = await orNotFound(getRepository(db, context.actor, { repositoryId }));
  const insider = repository.orgId === context.actor.orgId;
  const names = new Map<string, string>();
  if (insider) {
    const members = await listMembers(db, context.actor, { organizationId: repository.orgId });
    for (const m of members) names.set(m.userId, m.name);
  }
  const actorName = actorNamer(names, { insider });
  return {
    ...context,
    repository,
    insider,
    actorName,
    personName: (userId) => actorName({ kind: 'user', id: userId, orgId: repository.orgId }),
  };
}

/** Paths of the history screens (screen map). */
export const historyPaths = {
  repository: (id: string) => `/repositories/${id}`,
  history: (id: string) => `/repositories/${id}/history`,
  version: (id: string, versionId: string) =>
    `/repositories/${id}/versions/${encodeURIComponent(versionId)}`,
  compare: (id: string, from?: string, to?: string) => {
    const query = new URLSearchParams();
    if (from) query.set('from', from);
    if (to) query.set('to', to);
    const search = query.toString();
    return `/repositories/${id}/compare${search ? `?${search}` : ''}`;
  },
  releases: (id: string) => `/repositories/${id}/releases`,
  newRelease: (id: string) => `/repositories/${id}/releases/new`,
  entry: (id: string, entryId: string) =>
    `/repositories/${id}/entries/${encodeURIComponent(entryId)}`,
  entryHistory: (id: string, entryId: string) =>
    `/repositories/${id}/entries/${encodeURIComponent(entryId)}/history`,
};
