'use client';

import { useEffect } from 'react';
import { ERROR_CODES } from '@hub/contracts';
import { Button, ErrorState } from '../ui';

/** The reference the server logged this fault under, when there is one. */
function referenceOf(error: unknown): string | undefined {
  const digest = (error as { digest?: unknown } | null)?.digest;
  return typeof digest === 'string' && digest ? digest : undefined;
}

/**
 * Shown in place of a screen that failed unexpectedly, inside the shell (review after Wave 9,
 * finding 8). It says what happened in plain words, offers to try again, and gives the reference
 * the server logged, never the fault's own text.
 */
export default function ScreenError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const reference = referenceOf(error);
  return (
    <div className="space-y-3">
      <ErrorState
        title="This page could not be shown"
        error={{ code: 'INTERNAL', message: ERROR_CODES.INTERNAL.message }}
        action={<Button onClick={() => retry()}>Try again</Button>}
      />
      {reference ? (
        <p className="text-sm text-ink-muted">
          If you ask for help, give this reference: <span className="font-mono">{reference}</span>
        </p>
      ) : null}
    </div>
  );
}
