'use client';

import { DropdownMenu } from 'radix-ui';
import { Check, ChevronsUpDown, Plus } from 'lucide-react';
import Link from 'next/link';
import { cn } from '../cn';

export interface OrganisationOption {
  id: string;
  name: string;
  /** A short description, such as "Company" or "Portfolio". */
  description?: string;
}

export interface OrganisationSwitcherProps {
  organisations: readonly OrganisationOption[];
  currentId: string;
  /** Called with the chosen organisation's id. */
  onSwitch?: (organisationId: string) => void;
  /** Link to create an organisation; shown only when given. */
  newOrganisationHref?: string;
}

function Initial({ name }: { name: string }) {
  return (
    <span
      aria-hidden
      className="flex size-6 shrink-0 items-center justify-center rounded-md bg-accent text-xs font-semibold text-ink-inverse"
    >
      {name.trim().charAt(0).toUpperCase() || '?'}
    </span>
  );
}

/** Shows the organisation you are working in and lets you switch to another. */
export function OrganisationSwitcher({
  organisations,
  currentId,
  onSwitch,
  newOrganisationHref,
}: OrganisationSwitcherProps) {
  const current = organisations.find((o) => o.id === currentId) ?? organisations[0];
  if (!current) return null;
  return (
    <DropdownMenu.Root>
      <DropdownMenu.Trigger className="flex w-full items-center gap-2 rounded-md border border-line bg-surface px-2 py-1.5 text-left hover:bg-surface-muted">
        <span className="sr-only">Switch organisation. Current organisation: </span>
        <Initial name={current.name} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-base font-medium text-ink">{current.name}</span>
          {current.description ? (
            <span className="block truncate text-xs text-ink-muted">{current.description}</span>
          ) : null}
        </span>
        <ChevronsUpDown aria-hidden className="size-4 shrink-0 text-ink-subtle" />
      </DropdownMenu.Trigger>
      <DropdownMenu.Content
        align="start"
        sideOffset={4}
        className="z-50 min-w-[var(--radix-dropdown-menu-trigger-width)] rounded-lg border border-line bg-surface p-1 shadow-overlay"
      >
        <DropdownMenu.Label className="px-2 py-1 text-xs font-medium text-ink-muted">
          Your organisations
        </DropdownMenu.Label>
        {organisations.map((o) => (
          <DropdownMenu.Item
            key={o.id}
            onSelect={() => onSwitch?.(o.id)}
            className={cn(
              'flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-base text-ink outline-none data-[highlighted]:bg-surface-muted',
            )}
          >
            <Initial name={o.name} />
            <span className="flex-1 truncate">{o.name}</span>
            {o.id === current.id ? (
              <Check aria-label="Current organisation" className="size-4 text-accent" />
            ) : null}
          </DropdownMenu.Item>
        ))}
        {newOrganisationHref ? (
          <>
            <DropdownMenu.Separator className="my-1 h-px bg-line" />
            <DropdownMenu.Item asChild>
              <Link
                href={newOrganisationHref}
                className="flex items-center gap-2 rounded-md px-2 py-1.5 text-base text-ink no-underline outline-none data-[highlighted]:bg-surface-muted"
              >
                <Plus aria-hidden className="size-4" />
                New organisation
              </Link>
            </DropdownMenu.Item>
          </>
        ) : null}
      </DropdownMenu.Content>
    </DropdownMenu.Root>
  );
}
