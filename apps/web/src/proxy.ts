/**
 * Sends signed-out visitors to /sign-in for every screen not marked public in C10 (SCREENS).
 * It only checks that a session cookie is present; each screen then resolves the real session
 * and actor through @hub/core, so a forged or expired cookie still gets nothing.
 */
import { NextResponse, type NextRequest } from 'next/server';
import { SESSION_COOKIES, isPublicPath } from './features/identity/public-paths';

export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  if (isPublicPath(pathname)) return NextResponse.next();
  if (SESSION_COOKIES.some((name) => request.cookies.get(name)?.value)) return NextResponse.next();
  const signIn = new URL('/sign-in', request.url);
  if (pathname !== '/') signIn.searchParams.set('next', `${pathname}${search}`);
  return NextResponse.redirect(signIn);
}

export const config = {
  // Every screen. Not the API or the MCP endpoint (each answers for itself, with tokens), the
  // framework's files, or the development-only component gallery.
  matcher: ['/((?!api/|mcp$|mcp/|_next/|favicon\\.ico|dev/).*)'],
};
