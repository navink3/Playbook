import type { ReactNode } from 'react';
import { cn } from '../cn';
import { formatDateTime } from '../format';

export type TimelineTone = 'neutral' | 'accent' | 'positive' | 'caution' | 'critical';

export interface TimelineItem {
  id: string;
  title: ReactNode;
  /** ISO 8601 date and time. */
  at: string;
  /** Who did it, already in screen words. */
  actor?: ReactNode;
  description?: ReactNode;
  /** Badges or links shown after the title. */
  meta?: ReactNode;
  tone?: TimelineTone;
}

const DOT_TONES: Record<TimelineTone, string> = {
  neutral: 'bg-line-strong',
  accent: 'bg-accent',
  positive: 'bg-positive',
  caution: 'bg-caution',
  critical: 'bg-critical',
};

/** A list of events in time order: versions, releases, reviews, runs. */
export function Timeline({
  items,
  label,
  className,
}: {
  items: readonly TimelineItem[];
  /** Names the list for screen readers, such as "History". */
  label: string;
  className?: string;
}) {
  return (
    <ol aria-label={label} className={cn('relative space-y-4', className)}>
      {items.map((item, index) => (
        <li key={item.id} className="relative flex gap-3">
          <div className="flex flex-col items-center" aria-hidden>
            <span
              className={cn(
                'mt-1.5 size-2.5 shrink-0 rounded-full ring-4 ring-surface',
                DOT_TONES[item.tone ?? 'neutral'],
              )}
            />
            {index < items.length - 1 ? <span className="mt-1 w-px flex-1 bg-line" /> : null}
          </div>
          <div className="min-w-0 flex-1 pb-1">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="font-medium text-ink">{item.title}</span>
              {item.meta}
            </div>
            <p className="text-sm text-ink-muted">
              {item.actor ? <>{item.actor} · </> : null}
              <time dateTime={item.at}>{formatDateTime(item.at)}</time>
            </p>
            {item.description ? (
              <div className="mt-1 text-base text-ink">{item.description}</div>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
