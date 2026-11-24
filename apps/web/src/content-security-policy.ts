/**
 * The content security policy every screen is sent with (security review S-08, the fuller
 * policy). proxy.ts makes a fresh nonce for each request and sends this policy, so a browser
 * runs only the scripts Next.js itself puts on the page (each carries the nonce, and the scripts
 * they load are trusted through 'strict-dynamic'): a script injected into a page, inline or from
 * another site, does not run. Nothing is loaded from, sent to or framed by another site.
 *
 * Styles may be inline: React and the workflow diagram set style attributes, which a nonce cannot
 * cover, and a style cannot run code. In development React needs eval for its error overlay; a
 * production server never allows it.
 */

export interface PolicyOptions {
  /** The request's nonce: base64, at least 128 random bits. */
  nonce: string;
  /** `next dev`: allows eval for React's development tools. */
  development: boolean;
  /** Served over HTTPS (APP_URL): every address on the page is loaded over HTTPS too. */
  https: boolean;
}

/** A fresh nonce: 16 random bytes in base64. */
export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return btoa(String.fromCharCode(...bytes));
}

/** The Content-Security-Policy header value for one screen request. */
export function contentSecurityPolicy({ nonce, development, https }: PolicyOptions): string {
  const directives = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${development ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' blob: data:",
    "font-src 'self'",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    ...(https ? ['upgrade-insecure-requests'] : []),
  ];
  return directives.join('; ');
}
