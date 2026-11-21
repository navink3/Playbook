import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { listMyOrganizations } from '@hub/core';
import { OrganisationFrame } from '../features/identity/organisation-frame';
import { currentOrganisation, currentPerson } from '../features/identity/server';
import { ToastProvider, type OrganisationOption } from '../ui';
import { ROLE_LABELS } from '../features/identity/roles';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'The Hub', template: '%s · The Hub' },
  description: 'Business knowledge, versioned, adapted and put to work.',
};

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
  const options: OrganisationOption[] = organisations.map((o) => ({
    id: o.id,
    name: o.name,
    description: ROLE_LABELS[o.role],
  }));
  return (
    <html lang="en-GB">
      <body>
        <ToastProvider>
          <OrganisationFrame
            organisations={options}
            currentOrganisationId={current?.id ?? ''}
            {...(person ? { personName: person.name } : {})}
          >
            {children}
          </OrganisationFrame>
        </ToastProvider>
      </body>
    </html>
  );
}
