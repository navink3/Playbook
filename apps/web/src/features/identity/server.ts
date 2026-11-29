/**
 * Who is asking, for server components and server actions. Every screen resolves the person and
 * actor through @playbook/core (getSignedInPerson, actorFor), never the database.
 */
import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import type { Actor } from '@playbook/contracts';
import {
  actorFor,
  appDatabase,
  getSignedInPerson,
  listMyOrganizations,
  switchOrganization,
  type MyOrganisation,
  type SignedInPerson,
} from '@playbook/core';

/** The signed-in person on this request, or null. */
export async function currentPerson(): Promise<SignedInPerson | null> {
  return getSignedInPerson(await headers());
}

/** The signed-in person, or a redirect to sign in that comes back to `returnTo`. */
export async function requirePerson(returnTo: string): Promise<SignedInPerson> {
  const person = await currentPerson();
  if (!person) redirect(`/sign-in?next=${encodeURIComponent(returnTo)}`);
  return person;
}

export interface OrganisationContext {
  person: SignedInPerson;
  actor: Actor;
  /** The organisation the person is working in, with their role. */
  organisation: MyOrganisation;
  organisations: MyOrganisation[];
}

/** The organisation shown as current: the session's, or the person's first if that is gone. */
export function currentOrganisation(
  person: SignedInPerson,
  organisations: readonly MyOrganisation[],
): MyOrganisation | undefined {
  return organisations.find((o) => o.id === person.activeOrganizationId) ?? organisations[0];
}

/**
 * The person and the organisation they are working in. Signed out: to sign in. No organisation
 * yet: to create one. A session whose organisation is gone moves to the person's first one.
 */
export async function requireOrganisation(returnTo: string): Promise<OrganisationContext> {
  const person = await requirePerson(returnTo);
  const organisations = await listMyOrganizations({ kind: 'user', id: person.userId });
  const organisation = currentOrganisation(person, organisations);
  if (!organisation) redirect('/organisations/new');
  const db = appDatabase();
  if (organisation.id !== person.activeOrganizationId)
    await switchOrganization(db, person, { organizationId: organisation.id });
  const actor = await actorFor(db, {
    userId: person.userId,
    activeOrganizationId: organisation.id,
  });
  if (!actor) redirect(`/sign-in?next=${encodeURIComponent(returnTo)}`);
  return { person, actor, organisation, organisations };
}
