/**
 * Whether the signed-in person may read the audit log of the organisation they are working in,
 * for the navigation and the Settings tabs. Worked out once per request (React cache).
 */
import { cache } from 'react';
import { listMyOrganizations } from '@playbook/core';
import { currentOrganisation, currentPerson } from '../identity/server';
import { mayReadAuditLog } from './access';

/** True for owners and admins of the organisation the person is working in (audit.view). */
export const mayReadAuditLogHere = cache(async (): Promise<boolean> => {
  const person = await currentPerson();
  if (!person) return false;
  const organisations = await listMyOrganizations({ kind: 'user', id: person.userId });
  const organisation = currentOrganisation(person, organisations);
  return organisation ? mayReadAuditLog(organisation.role) : false;
});
