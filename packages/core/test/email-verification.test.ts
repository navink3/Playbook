/**
 * Email verification at sign-up (EMAIL_VERIFICATION required, security review S-14 in full):
 * signing up answers "check your email" whether or not the address has an account, nobody can
 * sign in before confirming, and the emailed link confirms the address and signs the person in
 * once. Runs against real PostgreSQL and the shared Mailpit, each address unique to this run.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EMAIL_NOT_CONFIRMED,
  confirmEmail,
  emailVerificationMode,
  resetAttemptLimits,
  setTrustedProxyHops,
  signIn,
  signUp,
  startupProblems,
} from '../src/index.js';
import { expectHubError } from './fixtures.js';
import { TEST_APP_URL, createIdentityHarness, type IdentityHarness } from './identity-fixtures.js';

const PASSWORD = 'a long test password';
const MAILPIT_URL = process.env.MAILPIT_URL ?? 'http://localhost:8025';

let h: IdentityHarness;

beforeAll(async () => {
  h = await createIdentityHarness({ emailVerification: 'required' });
  setTrustedProxyHops(1);
});
afterAll(async () => {
  setTrustedProxyHops(undefined);
  resetAttemptLimits();
  await h?.close();
});
beforeEach(() => resetAttemptLimits());

const from = (address: string) => new Headers({ 'x-forwarded-for': address });

interface Mail {
  Subject: string;
  Text: string;
}

/** The emails to one address, oldest first, waiting until there are at least `count`. */
async function mailTo(address: string, count = 1): Promise<Mail[]> {
  const deadline = Date.now() + 10_000;
  for (;;) {
    const search = await fetch(
      `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`,
    );
    const { messages } = (await search.json()) as { messages: { ID: string }[] };
    if (messages.length >= count) {
      const full = await Promise.all(
        messages.map(
          async (m) =>
            (await (await fetch(`${MAILPIT_URL}/api/v1/message/${m.ID}`)).json()) as Mail,
        ),
      );
      return full.reverse();
    }
    if (Date.now() > deadline) throw new Error(`Fewer than ${count} emails for ${address}`);
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/** The confirmation link's token and next, from an email. */
function linkIn(mail: Mail): { url: URL; token: string; next: string | null } {
  const href = new RegExp(`${TEST_APP_URL}/verify-email\\?\\S+`).exec(mail.Text)?.[0];
  expect(href, mail.Text).toBeTruthy();
  const url = new URL(href!);
  return { url, token: url.searchParams.get('token')!, next: url.searchParams.get('next') };
}

describe('email verification at sign-up', () => {
  it('a new account confirms its address from the emailed link before it can sign in', async () => {
    const email = h.uniqueEmail('confirm');
    const result = await signUp(
      { name: 'Cora Confirm', email, password: PASSWORD },
      from('203.0.113.60'),
      { next: '/invitations/0f0e0d0c-0000-4000-8000-000000000001' },
    );
    expect(result).toEqual({ userId: null, checkEmail: true });

    // Not yet: signing in says to confirm first, and sends a new link.
    const refused = await expectHubError(
      signIn({ email, password: PASSWORD }, from('203.0.113.60')),
      'FORBIDDEN',
    );
    expect(refused.message).toBe(EMAIL_NOT_CONFIRMED);
    const [first, second] = await mailTo(email, 2);
    expect(first!.Subject).toBe('Confirm your email address for The Hub');
    expect(second!.Subject).toBe('Confirm your email address for The Hub');
    // A wrong password is still just a wrong password, and sends nothing.
    await expectHubError(
      signIn({ email, password: 'not the password' }, from('203.0.113.61')),
      'UNAUTHENTICATED',
    );

    // The link opens the Hub's own page, keeping where the person was going.
    const link = linkIn(first!);
    expect(link.url.pathname).toBe('/verify-email');
    expect(link.next).toBe('/invitations/0f0e0d0c-0000-4000-8000-000000000001');
    const confirmed = await confirmEmail({ token: link.token });
    expect(confirmed).toMatchObject({ signedIn: true, hasOrganisation: false });
    expect(confirmed.userId).toBeTruthy();

    // Now they can sign in; the link (or the newer one) never signs anyone in again.
    expect((await signIn({ email, password: PASSWORD }, from('203.0.113.60'))).userId).toBe(
      confirmed.userId,
    );
    expect(await confirmEmail({ token: link.token })).toMatchObject({ signedIn: false });
    expect(await confirmEmail({ token: linkIn(second!).token })).toMatchObject({
      signedIn: false,
    });
  });

  it('answers the same for an address that has an account, and tells its owner instead', async () => {
    const email = h.uniqueEmail('taken');
    await signUp({ name: 'Taken', email, password: PASSWORD }, from('203.0.113.70'));
    const again = await signUp(
      { name: 'Someone else', email, password: 'another long password' },
      from('203.0.113.71'),
    );
    expect(again).toEqual({ userId: null, checkEmail: true });
    const mail = await mailTo(email, 2);
    expect(mail.map((m) => m.Subject)).toEqual([
      'Confirm your email address for The Hub',
      'You already have an account on The Hub',
    ]);
    // The account is as it was: its own password, not the second one, once confirmed.
    await confirmEmail({ token: linkIn(mail[0]!).token });
    await expectHubError(
      signIn({ email, password: 'another long password' }, from('203.0.113.70')),
      'UNAUTHENTICATED',
    );
    expect((await signIn({ email, password: PASSWORD }, from('203.0.113.70'))).userId).toBeTruthy();
  });

  it('refuses a link that was changed, cut short or is not a link at all', async () => {
    const email = h.uniqueEmail('tampered');
    await signUp({ name: 'Tam Pered', email, password: PASSWORD }, from('203.0.113.80'));
    const { token } = linkIn((await mailTo(email))[0]!);
    const [head, body, signature] = token.split('.');
    for (const bad of [
      `${head}.${body}.${signature!.slice(0, -4)}AAAA`,
      `${head}.${body}`,
      'not-a-link',
    ]) {
      const error = await expectHubError(confirmEmail({ token: bad }), 'VALIDATION_FAILED');
      expect(error.details?.issues?.[0]).toMatchObject({ field: '/token' });
    }
    await expectHubError(confirmEmail({}), 'VALIDATION_FAILED');
    // Still unconfirmed.
    await expectHubError(signIn({ email, password: PASSWORD }, from('203.0.113.80')), 'FORBIDDEN');
  });

  it('reads EMAIL_VERIFICATION, required unless set to off, and refuses to start with anything else', () => {
    expect(emailVerificationMode('required')).toBe('required');
    expect(emailVerificationMode(' Off ')).toBe('off');
    expect(() => emailVerificationMode('sometimes')).toThrow(/EMAIL_VERIFICATION/);
    expect(startupProblems({ EMAIL_VERIFICATION: 'sometimes' })[0]).toContain('EMAIL_VERIFICATION');
    expect(startupProblems({ EMAIL_VERIFICATION: 'off' })).toEqual([]);
    expect(startupProblems({})).toEqual([]);
  });
});
