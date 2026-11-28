/**
 * Security review S-01, fixed: password guessing is held back. The sign-in library's own web
 * endpoints for signing up and in and for passwords answer 404, so every sign-in goes through
 * core's limits; and the visitor's address is read by one rule (TRUSTED_PROXY_HOPS), so a made-up
 * X-Forwarded-For, or none, does not escape the per-address limit.
 *
 * These were the proofs of the weakness; each now tests the fixed behaviour and failed before it.
 * Runs on a test database of its own: npx vitest run --config scripts/readiness.vitest.config.ts
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  SIGN_IN_FAILURES_PER_ADDRESS,
  SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS,
  WEB_AUTH_PATHS,
  clientAddress,
  handleAuthRequest,
  resetAttemptLimits,
  setTrustedProxyHops,
  signIn,
} from '@hub/core';
import { expectHubError } from '../../packages/core/test/fixtures.js';
import {
  TEST_APP_URL,
  createIdentityHarness,
  type IdentityHarness,
} from '../../packages/core/test/identity-fixtures.js';

const PASSWORD = 'a long test password';
let h: IdentityHarness;
let address = 0;

/** A new documentation-range address each time: what anyone can put in the header. */
function nextAddress(): string {
  address += 1;
  return `198.51.100.${address % 250}`;
}

/** Calls a path of the sign-in library over the web, as any program on the internet can. */
async function direct(
  path: string,
  body: Record<string, unknown> | null,
  forwardedFor?: string,
  through: 'route' | 'library' = 'route',
): Promise<number> {
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    origin: TEST_APP_URL,
  };
  if (forwardedFor) headers['x-forwarded-for'] = forwardedFor;
  const request = new Request(`${TEST_APP_URL}/api/auth${path}`, {
    method: body ? 'POST' : 'GET',
    headers,
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const response =
    through === 'route' ? await handleAuthRequest(request) : await h.identity.auth.handler(request);
  return response.status;
}

/** Wrong passwords for several people through the screens' path, until one is refused. */
async function spray(headers: () => Headers): Promise<{ tries: number; refused: boolean }> {
  const people = [];
  for (let i = 0; i < 8; i += 1) people.push(await h.signUpPerson(`Sprayed ${i}`));
  let tries = 0;
  for (const person of people)
    for (let i = 0; i < SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS.max - 1; i += 1) {
      try {
        await signIn({ email: person.email, password: `wrong ${i}` }, headers());
      } catch (error) {
        if ((error as { code?: string }).code === 'RATE_LIMITED') return { tries, refused: true };
      }
      tries += 1;
    }
  return { tries, refused: false };
}

beforeAll(async () => {
  h = await createIdentityHarness();
});
afterAll(async () => {
  setTrustedProxyHops(undefined);
  await resetAttemptLimits();
  await h?.close();
});
beforeEach(async () => {
  setTrustedProxyHops(0);
  await resetAttemptLimits();
});

describe('S-01 password guessing', () => {
  it('S-01 fixed: the sign-in library answers only session reads and sign-out over the web', async () => {
    const person = await h.signUpPerson('Direct target');
    const signInBody = { email: person.email, password: PASSWORD };
    // Signing in directly is not possible at all, even with the right password, by either door.
    expect(await direct('/sign-in/email', signInBody, nextAddress())).toBe(404);
    expect(await direct('/sign-in/email', signInBody, nextAddress(), 'library')).toBe(404);
    // Nor signing up, passwords or account changes, which would skip core's limits and audit.
    for (const [path, body] of [
      ['/sign-up/email', { name: 'New', email: h.uniqueEmail(), password: PASSWORD }],
      ['/request-password-reset', { email: person.email, redirectTo: '/reset-password' }],
      ['/reset-password', { token: 'x', newPassword: 'a new long password' }],
      ['/change-password', { currentPassword: PASSWORD, newPassword: 'a new long password' }],
      ['/update-user', { name: 'Renamed outside core' }],
      ['/change-email', { newEmail: h.uniqueEmail() }],
      ['/delete-user', {}],
      ['/organization/create', { name: 'Elsewhere', slug: 'elsewhere' }],
    ] as const)
      expect(await direct(path, body), path).toBe(404);
    // What is left: reading the session (none here) and signing out.
    expect([...WEB_AUTH_PATHS].sort()).toEqual(['/get-session', '/sign-out']);
    expect(await direct('/get-session', null)).toBe(200);
    // Core's path still signs the person in.
    expect((await signIn(signInBody)).userId).toBe(person.userId);
  });

  it('S-01 fixed: changing X-Forwarded-For does not dodge the per-address limit of the screens', async () => {
    const result = await spray(() => new Headers({ 'x-forwarded-for': nextAddress() }));
    // With no trusted proxy, every made-up header is the same shared address, so it is limited.
    expect(result).toEqual({ tries: SIGN_IN_FAILURES_PER_ADDRESS.max, refused: true });
  });

  it('S-01 fixed: with no forwarding header at all, the shared address is limited', async () => {
    const result = await spray(() => new Headers());
    expect(result).toEqual({ tries: SIGN_IN_FAILURES_PER_ADDRESS.max, refused: true });
  });

  it('S-01 fixed: behind a trusted proxy only the address it added counts, not what the visitor wrote', async () => {
    setTrustedProxyHops(1);
    const result = await spray(
      () => new Headers({ 'x-forwarded-for': `${nextAddress()}, 203.0.113.77` }),
    );
    expect(result).toEqual({ tries: SIGN_IN_FAILURES_PER_ADDRESS.max, refused: true });
    // The rule itself: N hops take the N-th address from the right; anything else is unknown.
    const chain = new Headers({ 'x-forwarded-for': '10.9.9.9, 198.51.100.4, 203.0.113.5' });
    expect(clientAddress(chain, 0)).toBeNull();
    expect(clientAddress(chain, 1)).toBe('203.0.113.5');
    expect(clientAddress(chain, 2)).toBe('198.51.100.4');
    expect(clientAddress(new Headers(), 1)).toBeNull();
    expect(clientAddress(new Headers({ 'x-forwarded-for': 'not an address' }), 1)).toBeNull();
    // Another visitor behind the same proxy is not held up.
    const other = await h.signUpPerson('Elsewhere');
    expect(
      (
        await signIn(
          { email: other.email, password: PASSWORD },
          new Headers({ 'x-forwarded-for': '203.0.113.78' }),
        )
      ).userId,
    ).toBe(other.userId);
    await expectHubError(
      signIn(
        { email: other.email, password: PASSWORD },
        new Headers({ 'x-forwarded-for': '192.0.2.1, 203.0.113.77' }),
      ),
      'RATE_LIMITED',
    );
  });
});
