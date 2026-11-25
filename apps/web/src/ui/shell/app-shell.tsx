'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useContext, type ComponentType, type ReactNode, type SVGProps } from 'react';
import {
  BookOpen,
  Brain,
  Briefcase,
  Building,
  CircleCheck,
  ClipboardList,
  Compass,
  Database,
  House,
  Inbox,
  KeyRound,
  Library,
  Network,
  Plug,
  ShieldCheck,
  TrendingUp,
  Users,
  Workflow,
} from 'lucide-react';
import { cn } from '../cn';
import {
  ROLE_RESTRICTED_SCREENS,
  activeNavItemId,
  buildNavigation,
  isScreenShipped,
  matchScreen,
} from './navigation';
import { SCREENS, type NavSection } from '@hub/contracts';
import { HiddenNavSectionsContext } from './hidden-sections';
import { SHIPPED_PACKAGES } from './shipped-packages';
import { OrganisationSwitcher, type OrganisationOption } from './organisation-switcher';

type Icon = ComponentType<SVGProps<SVGSVGElement>>;

/** An icon for each navigation screen. Screens without one get none. */
const SCREEN_ICONS: Record<string, Icon> = {
  home: House,
  inbox: Inbox,
  library: Library,
  'my-repositories': BookOpen,
  brain: Brain,
  data: Database,
  connections: Plug,
  opportunities: Compass,
  automations: Workflow,
  approvals: CircleCheck,
  'automation-progress': TrendingUp,
  portfolio: Briefcase,
  'organisation-settings': Building,
  members: Users,
  groups: Network,
  tokens: KeyRound,
  'audit-log': ClipboardList,
  operators: ShieldCheck,
};

export interface AppShellProps {
  children: ReactNode;
  organisations: readonly OrganisationOption[];
  currentOrganisationId: string;
  onSwitchOrganisation?: (organisationId: string) => void;
  /** Packages whose screens are shown. Defaults to SHIPPED_PACKAGES. */
  shippedPackages?: readonly string[];
  /**
   * Navigation sections left out, such as operators for people outside an operator organisation.
   * Defaults to those set by the nearest HiddenNavSections (the root layout's).
   */
  hiddenSections?: readonly NavSection[];
  /**
   * Screens left out of the navigation, by screen id: those the person may not use in this
   * organisation. Defaults to ROLE_RESTRICTED_SCREENS, so a screen only some roles may use is
   * shown only when the frame says the person may.
   */
  hiddenScreens?: readonly string[];
  /** The current path. Defaults to the browser's; set in tests. */
  pathname?: string;
}

function Brand() {
  return (
    <Link href="/" className="flex items-center gap-2 px-1 text-ink no-underline">
      <span
        aria-hidden
        className="flex size-6 items-center justify-center rounded-md bg-ink text-xs font-bold text-ink-inverse"
      >
        H
      </span>
      <span className="text-base font-semibold tracking-tight">The Hub</span>
    </Link>
  );
}

/**
 * The frame around every signed-in screen: brand, organisation switcher and navigation built
 * from the screen map. Signed-out screens (sign in, sign up) get a plain frame instead.
 */
export function AppShell({
  children,
  organisations,
  currentOrganisationId,
  onSwitchOrganisation,
  shippedPackages = SHIPPED_PACKAGES,
  hiddenSections: hiddenOverride,
  hiddenScreens = ROLE_RESTRICTED_SCREENS,
  pathname: pathnameOverride,
}: AppShellProps) {
  const browserPathname = usePathname();
  const hiddenFromLayout = useContext(HiddenNavSectionsContext);
  const hiddenSections = hiddenOverride ?? hiddenFromLayout;
  const pathname = pathnameOverride ?? browserPathname ?? '/';
  const screen = matchScreen(pathname);
  const groups = buildNavigation(shippedPackages, SCREENS, hiddenSections, hiddenScreens);
  const activeId = activeNavItemId(groups, pathname);
  const newOrganisation = SCREENS.find((s) => s.id === 'new-organisation');
  const newOrganisationHref =
    newOrganisation && isScreenShipped(newOrganisation, shippedPackages)
      ? newOrganisation.path
      : undefined;

  if (screen?.public) {
    return (
      <div className="flex min-h-screen flex-col items-center bg-canvas px-4 py-12">
        <header className="mb-8">
          <Brand />
        </header>
        <main id="main" className="w-full max-w-md">
          {children}
        </main>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen bg-canvas">
      <a
        href="#main"
        className="sr-only z-50 rounded-md bg-surface px-3 py-2 text-base text-ink shadow-overlay focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        Skip to main content
      </a>
      <aside className="sticky top-0 flex h-screen w-60 shrink-0 flex-col gap-4 border-r border-line bg-sidebar px-3 py-4">
        <Brand />
        <OrganisationSwitcher
          organisations={organisations}
          currentId={currentOrganisationId}
          {...(onSwitchOrganisation ? { onSwitch: onSwitchOrganisation } : {})}
          {...(newOrganisationHref ? { newOrganisationHref } : {})}
        />
        <nav aria-label="Main" className="-mx-1 flex-1 space-y-4 overflow-y-auto px-1">
          {groups.map((group) => (
            <div key={group.section} className="space-y-0.5">
              {group.label ? (
                <p className="px-2 pb-1 text-xs font-semibold tracking-wide text-ink-subtle uppercase">
                  {group.label}
                </p>
              ) : null}
              <ul className="space-y-0.5">
                {group.items.map((item) => {
                  const ItemIcon = SCREEN_ICONS[item.id];
                  const active = item.id === activeId;
                  return (
                    <li key={item.id}>
                      <Link
                        href={item.href}
                        aria-current={active ? 'page' : undefined}
                        className={cn(
                          'flex items-center gap-2 rounded-md px-2 py-1.5 text-base no-underline',
                          active
                            ? 'bg-accent-soft font-medium text-accent-ink'
                            : 'text-ink-muted hover:bg-surface-muted hover:text-ink',
                        )}
                      >
                        {ItemIcon ? <ItemIcon aria-hidden className="size-4 shrink-0" /> : null}
                        {item.title}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </div>
          ))}
        </nav>
      </aside>
      <main id="main" tabIndex={-1} className="min-w-0 flex-1 px-8 py-6 outline-none">
        <div className="mx-auto max-w-6xl">{children}</div>
      </main>
    </div>
  );
}
