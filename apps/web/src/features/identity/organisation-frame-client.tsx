'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useTransition, type ReactNode } from 'react';
import { AppShell, Button, matchScreen, useToast, type OrganisationOption } from '../../ui';
import { signOutAction, switchOrganisationAction } from './actions';

/** Who is signed in, with a way to sign out. Hidden on signed-out screens. */
function AccountBar({ name }: { name: string }) {
  const pathname = usePathname() ?? '/';
  if (matchScreen(pathname)?.public) return null;
  return (
    <div className="-mt-2 mb-4 flex items-center justify-end gap-2 text-sm text-ink-muted">
      <span>Signed in as {name}</span>
      <form action={signOutAction}>
        <Button type="submit" size="sm" variant="quiet">
          Sign out
        </Button>
      </form>
    </div>
  );
}

/**
 * The app shell with the signed-in person's organisations. Choosing another organisation in the
 * switcher makes it the one the session works in and reloads the screen for it. Screens the
 * person may not use in this organisation (hiddenScreens) are left out of the navigation.
 */
export function OrganisationFrameClient({
  organisations,
  currentOrganisationId,
  personName,
  hiddenScreens,
  children,
}: {
  organisations: readonly OrganisationOption[];
  currentOrganisationId: string;
  personName?: string;
  hiddenScreens: readonly string[];
  children: ReactNode;
}) {
  const router = useRouter();
  const toast = useToast();
  const [, startTransition] = useTransition();
  const onSwitch = (organizationId: string) => {
    if (organizationId === currentOrganisationId) return;
    startTransition(async () => {
      const result = await switchOrganisationAction(organizationId);
      if (result.error) toast({ title: result.error.message, tone: 'error' });
      router.refresh();
    });
  };
  return (
    <AppShell
      organisations={organisations}
      currentOrganisationId={currentOrganisationId}
      onSwitchOrganisation={onSwitch}
      hiddenScreens={hiddenScreens}
    >
      {personName ? <AccountBar name={personName} /> : null}
      {children}
    </AppShell>
  );
}
