import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import { AppShell, ToastProvider, type OrganisationOption } from '../ui';
import './globals.css';

export const metadata: Metadata = {
  title: { default: 'The Hub', template: '%s · The Hub' },
  description: 'Business knowledge, versioned, adapted and put to work.',
};

/**
 * Static until organisations exist (WP-07), which replaces this with the signed-in person's
 * organisations.
 */
const ORGANISATIONS: OrganisationOption[] = [{ id: 'current', name: 'Your organisation' }];

/** The root layout: global styles, notifications and the app shell around every screen. */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-GB">
      <body>
        <ToastProvider>
          <AppShell organisations={ORGANISATIONS} currentOrganisationId="current">
            {children}
          </AppShell>
        </ToastProvider>
      </body>
    </html>
  );
}
