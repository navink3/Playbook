'use client';

import { useEffect } from 'react';

/**
 * Shown when the shell itself fails (the root layout), so nothing of the Hub's own design is
 * available: a whole document with its own plain styles (review after Wave 9, finding 8). The
 * wording matches the INTERNAL message in C10; the contracts are not imported here, to keep this
 * page free of anything that could fail with the rest.
 */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => {
    console.error(error);
  }, [error]);
  const digest = (error as { digest?: unknown } | null)?.digest;
  return (
    <html lang="en-GB">
      <body
        style={{
          margin: 0,
          fontFamily: 'system-ui, -apple-system, "Segoe UI", sans-serif',
          background: '#f8fafc',
          color: '#0f172a',
        }}
      >
        <main style={{ maxWidth: '32rem', margin: '0 auto', padding: '6rem 1.5rem' }}>
          <h1 style={{ fontSize: '1.5rem', fontWeight: 600, margin: '0 0 0.75rem' }}>
            The Hub could not be shown
          </h1>
          <p style={{ fontSize: '1rem', lineHeight: 1.6, margin: '0 0 1.5rem', color: '#334155' }}>
            Something went wrong on our side. Nothing was changed. Try again; if it keeps happening,
            contact support.
          </p>
          <button
            type="button"
            onClick={() => retry()}
            style={{
              font: 'inherit',
              fontWeight: 600,
              padding: '0.5rem 1rem',
              borderRadius: '0.375rem',
              border: '1px solid #0f172a',
              background: '#0f172a',
              color: '#ffffff',
              cursor: 'pointer',
            }}
          >
            Try again
          </button>
          {typeof digest === 'string' && digest ? (
            <p style={{ fontSize: '0.875rem', marginTop: '1.5rem', color: '#475569' }}>
              If you ask for help, give this reference:{' '}
              <span style={{ fontFamily: 'ui-monospace, monospace' }}>{digest}</span>
            </p>
          ) : null}
        </main>
      </body>
    </html>
  );
}
