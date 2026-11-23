/**
 * The app shell around every screen, with the signed-in person's organisations. A server
 * component: it works out which screens the person may not use in their current organisation
 * (the audit log unless they are an owner or admin, C7 audit.view) and hands them to the client
 * frame, which leaves them out of the navigation.
 */
import type { ReactNode } from 'react';
import type { OrganisationOption } from '../../ui';
import { ROLE_RESTRICTED_SCREENS } from '../../ui/shell/navigation';
import { mayReadAuditLogHere } from '../audit/server';
import { OrganisationFrameClient } from './organisation-frame-client';

/** The app shell with the person's organisations and the navigation they may use. */
export async function OrganisationFrame({
  organisations,
  currentOrganisationId,
  personName,
  children,
}: {
  organisations: readonly OrganisationOption[];
  currentOrganisationId: string;
  personName?: string;
  children: ReactNode;
}) {
  const hiddenScreens =
    currentOrganisationId && (await mayReadAuditLogHere()) ? [] : ROLE_RESTRICTED_SCREENS;
  return (
    <OrganisationFrameClient
      organisations={organisations}
      currentOrganisationId={currentOrganisationId}
      {...(personName ? { personName } : {})}
      hiddenScreens={hiddenScreens}
    >
      {children}
    </OrganisationFrameClient>
  );
}
