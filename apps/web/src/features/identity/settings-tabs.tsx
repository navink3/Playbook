import Link from 'next/link';
import { SCREENS } from '@playbook/contracts';
import { cn } from '../../ui';
import { mayReadAuditLogHere } from '../audit/server';

const TABS = ['organisation-settings', 'members', 'groups', 'tokens', 'audit-log'] as const;

/**
 * Links between the organisation's settings screens, named as in the screen map. The audit log
 * is shown only to those who may read it (owners and admins).
 */
export async function SettingsTabs({ current }: { current: (typeof TABS)[number] }) {
  const auditLog = await mayReadAuditLogHere();
  return (
    <nav aria-label="Settings" className="mb-6 flex gap-1 border-b border-line">
      {TABS.filter((id) => id !== 'audit-log' || auditLog).map((id) => {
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
