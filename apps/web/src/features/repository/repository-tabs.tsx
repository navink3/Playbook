'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { cn } from '../../ui';

export interface RepositoryTab {
  id:
    | 'contents'
    | 'history'
    | 'releases'
    | 'changes'
    | 'updates'
    | 'contribute'
    | 'reviews'
    | 'settings';
  label: string;
  href: string;
}

/** Which tab a path inside a repository belongs to. */
export function activeTab(base: string, pathname: string): RepositoryTab['id'] {
  const rest = pathname.startsWith(base) ? pathname.slice(base.length) : '';
  if (/^\/(history|versions|compare)(\/|$)/.test(rest) || /^\/entries\/[^/]+\/history/.test(rest))
    return 'history';
  if (/^\/releases(\/|$)/.test(rest)) return 'releases';
  if (/^\/changes(\/|$)/.test(rest)) return 'changes';
  if (/^\/updates(\/|$)/.test(rest)) return 'updates';
  if (/^\/contribute(\/|$)/.test(rest)) return 'contribute';
  if (/^\/reviews(\/|$)/.test(rest)) return 'reviews';
  if (/^\/settings(\/|$)/.test(rest)) return 'settings';
  return 'contents';
}

/** The tabs of the repository frame: Contents, History, Releases and Settings. */
export function RepositoryTabs({ base, tabs }: { base: string; tabs: readonly RepositoryTab[] }) {
  const pathname = usePathname() ?? base;
  const current = activeTab(base, pathname);
  return (
    <nav aria-label="Repository" className="mb-6 flex gap-1 border-b border-line">
      {tabs.map((tab) => {
        const active = tab.id === current;
        return (
          <Link
            key={tab.id}
            href={tab.href}
            aria-current={active ? 'page' : undefined}
            className={cn(
              '-mb-px border-b-2 px-3 py-2 text-base no-underline',
              active
                ? 'border-accent font-medium text-ink'
                : 'border-transparent text-ink-muted hover:text-ink',
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
