/**
 * Navigation built from the C10 screen map. Pure functions, used by the shell and its tests.
 */
import { NAV_SECTIONS, SCREENS, type NavSection, type Screen } from '@hub/contracts';
import { SHIPPED_PACKAGES } from './shipped-packages';

/** Section headings shown in the navigation. Home has no heading. */
export const NAV_SECTION_LABELS: Record<NavSection, string> = {
  home: '',
  knowledge: 'Knowledge',
  company: 'Company',
  automation: 'Automation',
  portfolio: 'Portfolio',
  settings: 'Settings',
  operators: 'Operators',
};

export interface NavItem {
  id: string;
  href: string;
  title: string;
}

export interface NavGroup {
  section: NavSection;
  label: string;
  items: NavItem[];
}

/** True when the screen's owning package has shipped. */
export function isScreenShipped(
  screen: Pick<Screen, 'owner'>,
  shipped: readonly string[] = SHIPPED_PACKAGES,
): boolean {
  return shipped.includes(screen.owner);
}

/**
 * Screens only some roles may use, left out of the navigation unless the frame around the shell
 * says the person may use them: the audit log, for owners and admins (C7 audit.view; D-01).
 */
export const ROLE_RESTRICTED_SCREENS: readonly string[] = ['audit-log'];

/**
 * The navigation: every screen with a nav section whose owner has shipped, grouped by section in
 * NAV_SECTIONS order. Sections with nothing shipped are left out, and so are hidden sections,
 * such as Operators for people outside an operator organisation (change request 035), and hidden
 * screens, such as the audit log for people who may not read it.
 */
export function buildNavigation(
  shipped: readonly string[] = SHIPPED_PACKAGES,
  screens: readonly Screen[] = SCREENS,
  hiddenSections: readonly NavSection[] = [],
  hiddenScreens: readonly string[] = [],
): NavGroup[] {
  return NAV_SECTIONS.filter((section) => !hiddenSections.includes(section))
    .map((section) => ({
      section,
      label: NAV_SECTION_LABELS[section],
      items: screens
        .filter(
          (s) => s.nav === section && isScreenShipped(s, shipped) && !hiddenScreens.includes(s.id),
        )
        .map((s) => ({ id: s.id, href: s.path, title: s.title })),
    }))
    .filter((group) => group.items.length > 0);
}

function screenPattern(path: string): RegExp {
  const source = path
    .split('/')
    .map((segment) =>
      /^\[.+\]$/.test(segment) ? '[^/]+' : segment.replace(/[.*+?^${}()|\\]/g, '\\$&'),
    )
    .join('/');
  return new RegExp(`^${source}/?$`);
}

const MATCHERS = [...SCREENS]
  .map((screen) => ({
    screen: screen as Screen,
    pattern: screenPattern(screen.path),
    dynamic: (screen.path.match(/\[/g) ?? []).length,
  }))
  .sort((a, b) => a.dynamic - b.dynamic);

/** The screen a path belongs to, preferring fixed paths over ones with placeholders. */
export function matchScreen(pathname: string): Screen | undefined {
  const path = pathname.split(/[?#]/)[0] || '/';
  return MATCHERS.find((m) => m.pattern.test(path))?.screen;
}

function covers(item: NavItem, pathname: string): boolean {
  if (item.href === '/') return pathname === '/';
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}

/** The id of the navigation item for this path: the closest one covering it, if any. */
export function activeNavItemId(groups: readonly NavGroup[], pathname: string): string | undefined {
  let best: NavItem | undefined;
  for (const group of groups)
    for (const item of group.items)
      if (covers(item, pathname) && (!best || item.href.length > best.href.length)) best = item;
  return best?.id;
}
