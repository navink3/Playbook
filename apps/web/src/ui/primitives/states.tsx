import type { ReactNode } from 'react';
import { Inbox } from 'lucide-react';
import type { PlaybookErrorShape } from '@playbook/contracts';
import { cn } from '../cn';
import { ErrorMessage } from './error-message';

export interface EmptyStateProps {
  title: string;
  /** One sentence on what belongs here, often a TERMS explanation. */
  explanation?: ReactNode;
  icon?: ReactNode;
  /** The next step, usually a primary button. */
  action?: ReactNode;
  className?: string;
}

/** Shown when a list or area has nothing in it yet, with what belongs there and the next step. */
export function EmptyState({ title, explanation, icon, action, className }: EmptyStateProps) {
  return (
    <div
      className={cn(
        'flex flex-col items-center rounded-lg border border-dashed border-line-strong bg-surface px-6 py-10 text-center',
        className,
      )}
    >
      <div className="mb-3 text-ink-subtle [&_svg]:size-6" aria-hidden>
        {icon ?? <Inbox />}
      </div>
      <p className="text-lg font-semibold text-ink">{title}</p>
      {explanation ? <p className="mt-1 max-w-md text-base text-ink-muted">{explanation}</p> : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}

export interface LoadingStateProps {
  /** Read out to screen readers, such as "Loading versions". */
  label?: string;
  /** Number of placeholder rows. */
  rows?: number;
  className?: string;
}

/** Placeholder rows while something loads. Quiet, so the screen does not jump. */
export function LoadingState({ label = 'Loading', rows = 3, className }: LoadingStateProps) {
  return (
    <div role="status" aria-live="polite" className={cn('space-y-2.5', className)}>
      <span className="sr-only">{label}</span>
      {Array.from({ length: rows }, (_, i) => (
        <div key={i} aria-hidden className="flex items-center gap-3">
          <div className="h-3 w-1/4 animate-pulse rounded-sm bg-surface-sunken" />
          <div
            className="h-3 animate-pulse rounded-sm bg-surface-sunken"
            style={{ width: `${55 - i * 10}%` }}
          />
        </div>
      ))}
    </div>
  );
}

export interface ErrorStateProps {
  error: PlaybookErrorShape;
  /** Shown above the message, such as "This repository could not be opened". */
  title?: string;
  action?: ReactNode;
  className?: string;
}

/** Shown in place of an area that failed to load. */
export function ErrorState({ error, title, action, className }: ErrorStateProps) {
  return (
    <div className={cn('rounded-lg border border-line bg-surface p-5', className)}>
      {title ? <p className="mb-3 text-lg font-semibold text-ink">{title}</p> : null}
      <ErrorMessage error={error} action={action} />
    </div>
  );
}
