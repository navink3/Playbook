/**
 * Email verification at sign-up (EMAIL_VERIFICATION required): signing up answers "check your
 * email" whether or not the address has an account, nobody can sign in before confirming, and the
 * emailed link, with the password the account was created with, confirms the address and signs the
 * person in once. A sign-up by someone else with your address never leaves their password on it,
 * and confirmation emails are limited (each of those tests failed before its fix). Runs against
 * real PostgreSQL and the shared Mailpit, each address unique to this run.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { schema } from '@playbook/db';
import {
  CONFIRMATION_EMAILS_PER_EMAIL,
  EMAIL_NOT_CONFIRMED,
  WRONG_SIGN_UP_PASSWORD,
  confirmEmail,
  emailVerificationMode,
  resetAttemptLimits,
  setTrustedProxyHops,
  signIn,
  signUp,
  startupProblems,
} from '../src/index.js';
import { expectPlaybookError } from './fixtures.js';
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
  await resetAttemptLimits();
  await h?.close();
});
beforeEach(() => resetAttemptLimits());

const from = (address: string) => new Headers({ 'x-forwarded-for': address });

interface Mail {
  Subject: string;
  Text: string;
}

/** The emails to one address, after waiting a moment for any still on their way. */
async function settledMailTo(address: string): Promise<Mail[]> {
  await new Promise((resolve) => setTimeout(resolve, 1500));
  const search = await fetch(
    `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`,
  );
  const { messages } = (await search.json()) as { messages: { ID: string; Subject: string }[] };
  return messages.reverse().map((m) => ({ Subject: m.Subject, Text: '' }));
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
    const refused = await expectPlaybookError(
      signIn({ email, password: PASSWORD }, from('203.0.113.60')),
      'FORBIDDEN',
    );
    expect(refused.message).toBe(EMAIL_NOT_CONFIRMED);
    const [first, second] = await mailTo(email, 2);
    expect(first!.Subject).toBe('Confirm your email address for Playbook');
    expect(second!.Subject).toBe('Confirm your email address for Playbook');
    // A wrong password is still just a wrong password, and sends nothing.
    await expectPlaybookError(
      signIn({ email, password: 'not the password' }, from('203.0.113.61')),
      'UNAUTHENTICATED',
    );

    // The link opens Playbook's own page, keeping where the person was going.
    const link = linkIn(first!);
    expect(link.url.pathname).toBe('/verify-email');
    expect(link.next).toBe('/invitations/0f0e0d0c-0000-4000-8000-000000000001');
    const confirmed = await confirmEmail({ token: link.token, password: PASSWORD });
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
    await confirmEmail({ token: linkIn((await mailTo(email))[0]!).token, password: PASSWORD });
    const again = await signUp(
      { name: 'Someone else', email, password: 'another long password' },
      from('203.0.113.71'),
    );
    expect(again).toEqual({ userId: null, checkEmail: true });
    const mail = await mailTo(email, 2);
    expect(mail.map((m) => m.Subject)).toEqual([
      'Confirm your email address for Playbook',
      'You already have an account on Playbook',
    ]);
    // The confirmed account is as it was: its own password, not the second one.
    await expectPlaybookError(
      signIn({ email, password: 'another long password' }, from('203.0.113.70')),
      'UNAUTHENTICATED',
    );
    expect((await signIn({ email, password: PASSWORD }, from('203.0.113.70'))).userId).toBeTruthy();
  });

  it('an account someone else created with your address never becomes theirs when you confirm it', async () => {
    const email = h.uniqueEmail('owner');
    const theirs = 'the other person password';
    // Someone else signs up first, with the owner's address and a password of their own.
    await signUp({ name: 'Not The Owner', email, password: theirs }, from('203.0.113.90'));
    const [first] = await mailTo(email);

    // The link alone confirms nothing; the owner's own password is not the account's.
    const refused = await expectPlaybookError(
      confirmEmail({ token: linkIn(first!).token }, from('203.0.113.91')),
      'VALIDATION_FAILED',
    );
    expect(refused.details?.issues?.[0]).toMatchObject({ field: '/password' });
    const wrong = await expectPlaybookError(
      confirmEmail({ token: linkIn(first!).token, password: PASSWORD }, from('203.0.113.91')),
      'VALIDATION_FAILED',
    );
    expect(wrong.details?.issues?.[0]).toMatchObject({
      field: '/password',
      message: WRONG_SIGN_UP_PASSWORD,
    });

    // The owner signs up themselves: that replaces the earlier, unconfirmed sign-up and sends a
    // new link. Any link now needs the owner's password, and the other one is refused.
    expect(
      await signUp({ name: 'The Owner', email, password: PASSWORD }, from('203.0.113.91')),
    ).toEqual({ userId: null, checkEmail: true });
    const [, second] = await mailTo(email, 2);
    expect(second!.Subject).toBe('Confirm your email address for Playbook');
    await expectPlaybookError(
      confirmEmail({ token: linkIn(second!).token, password: theirs }, from('203.0.113.90')),
      'VALIDATION_FAILED',
    );
    const confirmed = await confirmEmail(
      { token: linkIn(second!).token, password: PASSWORD },
      from('203.0.113.91'),
    );
    expect(confirmed).toMatchObject({ signedIn: true });

    // Only the owner's password signs in; the name is the owner's.
    await expectPlaybookError(
      signIn({ email, password: theirs }, from('203.0.113.90')),
      'UNAUTHENTICATED',
    );
    const signedIn = await signIn({ email, password: PASSWORD }, from('203.0.113.91'));
    const [row] = await h.identity.authDb
      .select({ name: schema.user.name })
      .from(schema.user)
      .where(eq(schema.user.id, signedIn.userId));
    expect(row?.name).toBe('The Owner');
  });

  it('wrong passwords on the confirmation page count towards the sign-in limits', async () => {
    const email = h.uniqueEmail('guess');
    await signUp({ name: 'Gus Guess', email, password: PASSWORD }, from('203.0.113.95'));
    const { token } = linkIn((await mailTo(email))[0]!);
    for (let i = 0; i < 5; i += 1)
      await expectPlaybookError(
        confirmEmail({ token, password: `guess number ${i}` }, from('203.0.113.96')),
        'VALIDATION_FAILED',
      );
    await expectPlaybookError(
      confirmEmail({ token, password: PASSWORD }, from('203.0.113.96')),
      'RATE_LIMITED',
    );
    // The person, from their own address, is not held up.
    expect(await confirmEmail({ token, password: PASSWORD }, from('203.0.113.95'))).toMatchObject({
      signedIn: true,
    });
  });

  it('sends at most three confirmation links an hour to one address, however they are asked for', async () => {
    const email = h.uniqueEmail('flood');
    await signUp({ name: 'Flo Flood', email, password: PASSWORD }, from('203.0.113.100'));
    for (let i = 0; i < 10; i += 1)
      await expectPlaybookError(
        signIn({ email, password: PASSWORD }, from(`203.0.113.${101 + i}`)),
        'FORBIDDEN',
      );
    for (let i = 0; i < 3; i += 1)
      await signUp({ name: 'Flo Flood', email, password: PASSWORD }, from('203.0.113.120'));
    const mail = await settledMailTo(email);
    expect(
      mail.filter((m) => m.Subject === 'Confirm your email address for Playbook'),
    ).toHaveLength(CONFIRMATION_EMAILS_PER_EMAIL.max);
  });

  it('limits new sign-ups from one visitor address to SIGN_UPS_PER_HOUR', async () => {
    const before = process.env.SIGN_UPS_PER_HOUR;
    process.env.SIGN_UPS_PER_HOUR = '3';
    try {
      for (let i = 0; i < 3; i += 1)
        await signUp(
          { name: 'Many', email: h.uniqueEmail(`many-${i}`), password: PASSWORD },
          from('203.0.113.130'),
        );
      const refused = await expectPlaybookError(
        signUp(
          { name: 'Many', email: h.uniqueEmail('many-3'), password: PASSWORD },
          from('203.0.113.130'),
        ),
        'RATE_LIMITED',
      );
      expect(refused.message).toMatch(/Wait an hour/);
      // Another visitor is not affected.
      expect(
        await signUp(
          { name: 'Other', email: h.uniqueEmail('other'), password: PASSWORD },
          from('203.0.113.131'),
        ),
      ).toEqual({ userId: null, checkEmail: true });
    } finally {
      if (before === undefined) delete process.env.SIGN_UPS_PER_HOUR;
      else process.env.SIGN_UPS_PER_HOUR = before;
    }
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
      const error = await expectPlaybookError(confirmEmail({ token: bad }), 'VALIDATION_FAILED');
      expect(error.details?.issues?.[0]).toMatchObject({ field: '/token' });
    }
    await expectPlaybookError(confirmEmail({}), 'VALIDATION_FAILED');
    // Still unconfirmed.
    await expectPlaybookError(
      signIn({ email, password: PASSWORD }, from('203.0.113.80')),
      'FORBIDDEN',
    );
  });

  it('reads EMAIL_VERIFICATION, required unless set to off, and refuses to start with anything else', () => {
    expect(emailVerificationMode('required')).toBe('required');
    expect(emailVerificationMode(' Off ')).toBe('off');
    expect(() => emailVerificationMode('sometimes')).toThrow(/EMAIL_VERIFICATION/);
    expect(startupProblems({ EMAIL_VERIFICATION: 'sometimes' })[0]).toContain('EMAIL_VERIFICATION');
    expect(startupProblems({ EMAIL_VERIFICATION: 'off' })).toEqual([]);
    expect(startupProblems({})).toEqual([]);
    expect(startupProblems({ SIGN_UPS_PER_HOUR: 'lots' })[0]).toContain('SIGN_UPS_PER_HOUR');
    expect(startupProblems({ SIGN_UPS_PER_HOUR: '0' })[0]).toContain('SIGN_UPS_PER_HOUR');
    expect(startupProblems({ SIGN_UPS_PER_HOUR: '50' })).toEqual([]);
  });
});
