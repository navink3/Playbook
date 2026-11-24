/**
 * Security review S-08, the fuller policy: every screen is sent with a content security policy
 * whose nonce is new on each request, so only the scripts Next.js puts on the page run. The
 * browser tests (tests/e2e/identity.spec.ts) check the same on real pages, with no script refused.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { NextRequest } from 'next/server';
import { contentSecurityPolicy, newNonce } from './content-security-policy';
import { NONCE_HEADER, proxy } from './proxy';

const directives = (policy: string) =>
  Object.fromEntries(
    policy.split(';').map((d) => {
      const [name, ...values] = d.trim().split(/\s+/);
      return [name, values.join(' ')];
    }),
  );

describe('security review S-08: the content security policy', () => {
  it('runs only scripts carrying the nonce, and loads, sends and frames nothing elsewhere', () => {
    const policy = directives(
      contentSecurityPolicy({ nonce: 'abc123', development: false, https: false }),
    );
    expect(policy).toEqual({
      'default-src': "'self'",
      'script-src': "'self' 'nonce-abc123' 'strict-dynamic'",
      'style-src': "'self' 'unsafe-inline'",
      'img-src': "'self' blob: data:",
      'font-src': "'self'",
      'connect-src': "'self'",
      'object-src': "'none'",
      'base-uri': "'self'",
      'form-action': "'self'",
      'frame-ancestors': "'none'",
    });
    expect(policy['script-src']).not.toContain('unsafe-inline');
    expect(policy['script-src']).not.toContain('unsafe-eval');
  });

  it('allows eval only in development, and upgrades addresses only over HTTPS', () => {
    const development = directives(
      contentSecurityPolicy({ nonce: 'n', development: true, https: false }),
    );
    expect(development['script-src']).toContain("'unsafe-eval'");
    expect(development['upgrade-insecure-requests']).toBeUndefined();
    const hosted = directives(
      contentSecurityPolicy({ nonce: 'n', development: false, https: true }),
    );
    expect(hosted['upgrade-insecure-requests']).toBe('');
  });

  it('makes a different nonce of 128 random bits every time', () => {
    const nonces = new Set(Array.from({ length: 50 }, newNonce));
    expect(nonces.size).toBe(50);
    for (const nonce of nonces) expect(atob(nonce)).toHaveLength(16);
  });
});

describe('security review S-08: the proxy sends it with every screen', () => {
  const saved = process.env.APP_URL;
  afterEach(() => {
    if (saved === undefined) delete process.env.APP_URL;
    else process.env.APP_URL = saved;
  });

  it('gives each screen request its own nonce, for the page and for the browser', () => {
    process.env.APP_URL = 'http://localhost:3000';
    const policies = ['/sign-in', '/sign-up'].map((path) => {
      const response = proxy(new NextRequest(`http://localhost:3000${path}`));
      const policy = response.headers.get('content-security-policy')!;
      const nonce = /'nonce-([^']+)'/.exec(policy)![1]!;
      // Next.js reads the request's policy to put the nonce on its scripts; the page can read it.
      expect(response.headers.get('x-middleware-request-content-security-policy')).toBe(policy);
      expect(response.headers.get(`x-middleware-request-${NONCE_HEADER}`)).toBe(nonce);
      return policy;
    });
    expect(policies[0]).not.toBe(policies[1]);
  });

  it('a signed-in screen gets the policy; a signed-out visitor is sent to sign in', () => {
    process.env.APP_URL = 'https://hub.example.com';
    const signedIn = proxy(
      new NextRequest('https://hub.example.com/automations', {
        headers: { cookie: '__Secure-better-auth.session_token=anything' },
      }),
    );
    expect(signedIn.headers.get('content-security-policy')).toContain('upgrade-insecure-requests');
    const signedOut = proxy(new NextRequest('https://hub.example.com/automations'));
    expect(signedOut.status).toBe(307);
    expect(signedOut.headers.get('location')).toBe(
      'https://hub.example.com/sign-in?next=%2Fautomations',
    );
  });
});
