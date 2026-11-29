/**
 * What the repository screens need on the server: who is asking, the repository they are looking
 * at, the entry types they can write (as stored), and people's names. Everything goes through
 * @playbook/core.
 */
import { cache } from 'react';
import { notFound } from 'next/navigation';
import {
  PlaybookError,
  type Actor,
  type EntryTypeDefinition,
  type IndustryList,
  type OrgRole,
  type RepositoryKind,
  type UnitsRegistry,
  type Visibility,
} from '@playbook/contracts';
import {
  appDatabase,
  getEntryType,
  getRepository,
  listEntryTypes,
  listIndustries,
  listMembers,
  listUnits,
  type RepositoryDetails,
} from '@playbook/core';
import { requireOrganisation, type OrganisationContext } from '../identity/server';

/** Runs a service read; NOT_FOUND (and a malformed id) becomes the not-found screen. */
export async function orNotFound<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof PlaybookError && error.code === 'NOT_FOUND') notFound();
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
    if (
      error instanceof PlaybookError &&
      (error.code === 'NOT_FOUND' || error.code === 'FORBIDDEN')
    )
      return {};
    throw error;
  }
});

/** A display name for an actor: a colleague's name, or a plain description. */
export function nameOf(names: Record<string, string>, actor: Actor, outsider: boolean): string {
  if (actor.kind === 'system') return 'Playbook';
  const name = names[actor.id];
  if (name) return name;
  if (actor.kind === 'agent') return 'An AI agent';
  return outsider ? 'An author at the publishing organisation' : 'A former member';
}

// ------------------------------------------------------------ entry types

export interface Catalogue {
  /** The latest version of every active entry type, as stored. */
  types: readonly EntryTypeDefinition[];
  units: UnitsRegistry;
  industries: IndustryList;
}

/** Every active industry, as stored, in the shape forms and labels take. */
async function storedIndustries(actor: Actor): Promise<IndustryList> {
  const db = appDatabase();
  const industries: IndustryList['industries'] = [];
  let cursor: string | undefined;
  do {
    const page = await listIndustries(db, actor, { limit: 200, ...(cursor ? { cursor } : {}) });
    for (const i of page.items)
      industries.push({
        code: i.code,
        label: i.label,
        ...(i.parent ? { parent: i.parent } : {}),
        ...(i.description ? { description: i.description } : {}),
      });
    cursor = page.nextCursor;
  } while (cursor);
  return { industries };
}

/**
 * The entry types, units and industries as stored, once per request. Types are data: one an
 * operator publishes is offered at once, with no restart.
 */
export const catalogue = cache(async (actor: Actor): Promise<Catalogue> => {
  const db = appDatabase();
  const [types, units, industries] = await Promise.all([
    listEntryTypes(db, actor),
    listUnits(db, actor),
    storedIndustries(actor),
  ]);
  return { types, units, industries };
});

/** An entry type in a list of types, or undefined when it is not there. */
export function entryType(
  types: readonly EntryTypeDefinition[],
  typeId: string,
): EntryTypeDefinition | undefined {
  return types.find((t) => t.id === typeId);
}

/**
 * One entry type as stored, at a version (default: the latest), including types no longer
 * offered. Undefined when the registry does not know it.
 */
export const storedEntryType = cache(
  async (
    actor: Actor,
    typeId: string,
    version?: number,
  ): Promise<EntryTypeDefinition | undefined> => {
    try {
      return await getEntryType(appDatabase(), actor, {
        typeId,
        ...(version !== undefined ? { version } : {}),
      });
    } catch (error) {
      if (
        error instanceof PlaybookError &&
        (error.code === 'NOT_FOUND' || error.code === 'VALIDATION_FAILED')
      )
        return undefined;
      throw error;
    }
  },
);

/**
 * The entry types needed to show entries of these type ids: the catalogue's, then any other
 * (a type no longer offered) read from the registry. Ids the registry does not know are left out.
 */
export async function typesFor(
  actor: Actor,
  typeIds: Iterable<string>,
): Promise<EntryTypeDefinition[]> {
  const { types } = await catalogue(actor);
  const missing = [...new Set(typeIds)].filter((id) => !entryType(types, id));
  const others = await Promise.all(missing.map((id) => storedEntryType(actor, id)));
  return [...types, ...others.filter((t): t is EntryTypeDefinition => t !== undefined)];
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
export function writableTypes(
  types: readonly EntryTypeDefinition[],
  kind: RepositoryKind,
  visibility: Visibility,
): WritableType[] {
  return types
    .filter((t) => t.allowedIn.includes(kind))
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
