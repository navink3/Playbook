import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import type { NavSection } from '@playbook/contracts';
import { actorFor, appDatabase, isPlaybookOperator, listMyOrganizations } from '@playbook/core';
import { OrganisationFrame } from '../features/identity/organisation-frame';
import { currentOrganisation, currentPerson } from '../features/identity/server';
import { ToastProvider, type OrganisationOption } from '../ui';
import { HiddenNavSections } from '../ui/shell/hidden-sections';
import { ROLE_LABELS } from '../features/identity/roles';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'Playbook', template: '%s · Playbook' },
  description: 'Business knowledge, versioned, adapted and put to work.',
};

/**
 * The navigation sections to leave out for the person: Operators unless they work in a Playbook operator
 * organisation (the console is visible only to them).
 */
async function hiddenSectionsFor(
  userId: string | undefined,
  organisationId: string | undefined,
): Promise<NavSection[]> {
  if (!userId || !organisationId) return ['operators'];
  const db = appDatabase();
  const actor = await actorFor(db, { userId, activeOrganizationId: organisationId });
  return actor && (await isPlaybookOperator(db, actor)) ? [] : ['operators'];
}

/**
 * The root layout: global styles, notifications and the app shell around every screen, with the
 * signed-in person's organisations in the switcher.
 */
export default async function RootLayout({ children }: { children: ReactNode }) {
  const person = await currentPerson();
  const organisations = person
    ? await listMyOrganizations({ kind: 'user', id: person.userId })
    : [];
  const current = person ? currentOrganisation(person, organisations) : undefined;
  const hiddenSections = await hiddenSectionsFor(person?.userId, current?.id);
  const options: OrganisationOption[] = organisations.map((o) => ({
    id: o.id,
    name: o.name,
    description: ROLE_LABELS[o.role],
  }));
  return (
    <html lang="en-GB">
      <body>
        <ToastProvider>
          <HiddenNavSections sections={hiddenSections}>
            <OrganisationFrame
              organisations={options}
              currentOrganisationId={current?.id ?? ''}
              {...(person ? { personName: person.name } : {})}
            >
              {children}
            </OrganisationFrame>
          </HiddenNavSections>
        </ToastProvider>
      </body>
    </html>
  );
}
