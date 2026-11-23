'use client';

import { createContext, type ReactNode } from 'react';
import type { NavSection } from '@hub/contracts';

/**
 * The navigation sections the app shell leaves out for the signed-in person (change request 035).
 * The root layout decides them on the server, such as operators for everyone outside an operator
 * organisation, and the shell reads them from here unless it is given its own.
 */
export const HiddenNavSectionsContext = createContext<readonly NavSection[]>([]);

/** Hides these navigation sections in every app shell inside it. */
export function HiddenNavSections({
  sections,
  children,
}: {
  sections: readonly NavSection[];
  children: ReactNode;
}) {
  return (
    <HiddenNavSectionsContext.Provider value={sections}>
      {children}
    </HiddenNavSectionsContext.Provider>
  );
}
