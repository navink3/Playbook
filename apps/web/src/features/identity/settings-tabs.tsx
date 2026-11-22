import Link from 'next/link';
import { SCREENS } from '@hub/contracts';
import { cn } from '../../ui';

const TABS = ['organisation-settings', 'members', 'groups', 'tokens'] as const;

/** Links between the organisation's settings screens, named as in the screen map. */
export function SettingsTabs({ current }: { current: (typeof TABS)[number] }) {
  return (
    <nav aria-label="Settings" className="mb-6 flex gap-1 border-b border-line">
      {TABS.map((id) => {
        const screen = SCREENS.find((s) => s.id === id)!;
        const active = id === current;
        return (
          <Link
            key={id}
            href={screen.path}
            aria-current={active ? 'page' : undefined}
            className={cn(
              '-mb-px border-b-2 px-3 py-2 text-base no-underline',
              active
                ? 'border-accent font-medium text-ink'
                : 'border-transparent text-ink-muted hover:text-ink',
            )}
          >
            {screen.title}
          </Link>
        );
      })}
    </nav>
  );
}
