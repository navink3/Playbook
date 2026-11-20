import type { ReactNode } from 'react';

export const metadata = {
  title: 'The Hub',
  description: 'Business knowledge, versioned, adapted and put to work.',
};

/** Placeholder root layout. Replaced by the app shell in WP-04. */
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en-GB">
      <body style={{ fontFamily: 'system-ui, sans-serif', margin: 0 }}>{children}</body>
    </html>
  );
}
