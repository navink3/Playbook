/**
 * What the repository screens need on the server: who is asking, the repository they are looking
 * at, the entry types they can write, and people's names. Everything goes through @hub/core.
 */
import { cache } from 'react';
import { notFound } from 'next/navigation';
import {
  HubError,
  type Actor,
  type EntryTypeDefinition,
  type IndustryList,
  type OrgRole,
  type RepositoryKind,
  type UnitsRegistry,
  type Visibility,
} from '@hub/contracts';
import { loadBaseTypes, loadIndustries, loadUnits } from '@hub/contracts/data';
import { appDatabase, getRepository, listMembers, type RepositoryDetails } from '@hub/core';
import { requireOrganisation, type OrganisationContext } from '../identity/server';

/** Runs a service read; NOT_FOUND (and a malformed id) becomes the not-found screen. */
export async function orNotFound<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof HubError && error.code === 'NOT_FOUND') notFound();
    throw error;
  }
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** An id in a path that cannot be a repository or draft id is simply not found. */
export function requireUuid(id: string): string {
  if (!UUID.test(id)) notFound();
  return id;
}

export interface RepositoryContext extends OrganisationContext {
  repository: RepositoryDetails;
  /** The person's role in the owning organisation; null when reading from outside it. */
  role: OrgRole | null;
  outsider: boolean;
}

/**
 * The signed-in person and the repository, once per request (the frame and the page share it).
 * A repository the person cannot see is the not-found screen.
 */
export const repositoryContext = cache(async (id: string): Promise<RepositoryContext> => {
  const context = await requireOrganisation(`/repositories/${id}`);
  const repository = await orNotFound(
    getRepository(appDatabase(), context.actor, { repositoryId: requireUuid(id) }),
  );
  const outsider = repository.orgId !== context.actor.orgId;
  return {
    ...context,
    repository,
    outsider,
    role: outsider ? null : context.organisation.role,
  };
});

/** The names of people in the actor's organisation, by user id. */
export const peopleNames = cache(async (actor: Actor): Promise<Record<string, string>> => {
  try {
    const members = await listMembers(appDatabase(), actor, { organizationId: actor.orgId });
    return Object.fromEntries(members.map((m) => [m.userId, m.name]));
  } catch (error) {
    if (error instanceof HubError && (error.code === 'NOT_FOUND' || error.code === 'FORBIDDEN'))
      return {};
    throw error;
  }
});

/** A display name for an actor: a colleague's name, or a plain description. */
export function nameOf(names: Record<string, string>, actor: Actor, outsider: boolean): string {
  if (actor.kind === 'system') return 'The Hub';
  const name = names[actor.id];
  if (name) return name;
  if (actor.kind === 'agent') return 'An AI agent';
  return outsider ? 'An author at the publishing organisation' : 'A former member';
}

// ------------------------------------------------------------ entry types

let baseTypes: EntryTypeDefinition[] | undefined;
let units: UnitsRegistry | undefined;
let industries: IndustryList | undefined;

/** The entry types, units and industries, loaded once as data. */
export function catalogue(): {
  types: readonly EntryTypeDefinition[];
  units: UnitsRegistry;
  industries: IndustryList;
} {
  baseTypes ??= loadBaseTypes();
  units ??= loadUnits();
  industries ??= loadIndustries();
  return { types: baseTypes, units, industries };
}

/** The latest version of an entry type, or undefined when it is not known to the screens. */
export function entryType(typeId: string): EntryTypeDefinition | undefined {
  return catalogue()
    .types.filter((t) => t.id === typeId)
    .sort((a, b) => b.version - a.version)[0];
}

export interface WritableType {
  id: string;
  label: string;
  description: string;
  companyPrivate: boolean;
  singleton: boolean;
}

/**
 * The entry types a person can add to a repository of this kind. Company-private types
 * (private notes, data links) are offered only while the repository is private, because
 * saving one keeps it private for good.
 */
export function writableTypes(kind: RepositoryKind, visibility: Visibility): WritableType[] {
  return catalogue()
    .types.filter((t) => t.allowedIn.includes(kind))
    .filter((t) => t.sharingClass === 'knowledge' || visibility === 'private')
    .map((t) => ({
      id: t.id,
      label: t.label,
      description: t.description,
      companyPrivate: t.sharingClass === 'company-private',
      singleton: t.singleton === true,
    }))
    .sort((a, b) => a.label.localeCompare(b.label, 'en-GB'));
}
