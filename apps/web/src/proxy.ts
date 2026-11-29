/**
 * Runs before every screen. Sends signed-out visitors to /sign-in for every screen not marked
 * public in the screen map (SCREENS). It only checks that a session cookie is present; each screen
 * then resolves the real session and actor through @playbook/core, so a forged or expired cookie still
 * gets nothing. Every screen it lets through is sent with the content security policy, with a fresh
 * nonce that Next.js puts on its own scripts (content-security-policy.ts).
 */
import { NextResponse, type NextRequest } from 'next/server';
import { SESSION_COOKIES, isPublicPath } from './features/identity/public-paths';
import { contentSecurityPolicy, newNonce } from './content-security-policy';

/** The header the nonce is passed to the page in, as Next.js's guide names it. */
export const NONCE_HEADER = 'x-nonce';

/** Lets the request through with this request's policy, for Next.js and for the browser. */
function withPolicy(request: NextRequest): NextResponse {
  const nonce = newNonce();
  const policy = contentSecurityPolicy({
    nonce,
    development: process.env.NODE_ENV === 'development',
    https: (process.env.APP_URL ?? '').startsWith('https://'),
  });
  const headers = new Headers(request.headers);
  headers.set(NONCE_HEADER, nonce);
  headers.set('content-security-policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (isPublicPath(pathname)) return withPolicy(request);
  if (SESSION_COOKIES.some((name) => request.cookies.get(name)?.value)) return withPolicy(request);
  const signIn = new URL('/sign-in', request.url);
  if (pathname !== '/') signIn.searchParams.set('next', `${pathname}${search}`);
  return NextResponse.redirect(signIn);
}

export const config = {
  // Every screen. Not the API or the MCP endpoint (each answers for itself, with tokens), the
  // framework's files, or the development-only component gallery.
  matcher: ['/((?!api/|mcp$|mcp/|_next/|favicon\\.ico|dev/).*)'],
};
