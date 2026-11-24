'use client';

/**
 * Keeps a run record up to date while the run is in progress: the page is fetched again from the
 * server every few seconds (router.refresh, so nothing typed is lost), and less often while the
 * run waits for a person to decide. It stops once the run has ended, while the tab is hidden, and
 * while someone is typing in a field on the page. The status is announced to assistive technology
 * when it changes.
 */
import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

/** How often the page is fetched again, in milliseconds. */
export const LIVE_REFRESH_MS = { running: 3_000, waiting: 10_000 } as const;

function typing(): boolean {
  const active = globalThis.document?.activeElement;
  if (!active) return false;
  const tag = active.tagName;
  return (
    tag === 'TEXTAREA' ||
    tag === 'SELECT' ||
    (tag === 'INPUT' && (active as HTMLInputElement).type !== 'submit') ||
    (active as HTMLElement).isContentEditable
  );
}

export function LiveRunRefresh({
  pace,
  statusLabel,
}: {
  /** "running" while it is queued or running, "waiting" at an approval, "ended" once it has ended. */
  pace: 'running' | 'waiting' | 'ended';
  /** The run's status in words, announced when it changes. */
  statusLabel: string;
}) {
  const router = useRouter();
  useEffect(() => {
    if (pace === 'ended') return;
    const timer = setInterval(() => {
      if (document.visibilityState !== 'visible' || typing()) return;
      router.refresh();
    }, LIVE_REFRESH_MS[pace]);
    return () => clearInterval(timer);
  }, [pace, router]);
  return (
    <>
      <p role="status" aria-live="polite" className="sr-only">
        {statusLabel}
      </p>
      {pace === 'ended' ? null : (
        <p className="text-sm text-ink-muted">
          {pace === 'waiting'
            ? 'This page updates by itself once the approval is decided.'
            : 'This page updates by itself as each step completes.'}
        </p>
      )}
    </>
  );
}
