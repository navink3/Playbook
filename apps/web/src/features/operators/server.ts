/**
 * Who may open the operator console, for its screen and server actions. The console exists only
 * for people working in a Playbook operator organisation (organization_platform.is_operator, decided
 * by core/operators); for everyone else it is "not found", so it reveals nothing.
 */
import { notFound } from 'next/navigation';
import { appDatabase, isPlaybookOperator } from '@playbook/core';
import { requireOrganisation, type OrganisationContext } from '../identity/server';

export const CONSOLE_PATH = '/operators';

/** The signed-in operator and their organisation; anyone else gets the not-found screen. */
export async function requireOperator(returnTo = CONSOLE_PATH): Promise<OrganisationContext> {
  const context = await requireOrganisation(returnTo);
  if (!(await isPlaybookOperator(appDatabase(), context.actor))) notFound();
  return context;
}
