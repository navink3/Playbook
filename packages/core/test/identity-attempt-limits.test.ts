/**
 * Review after Wave 3, finding 6: sign-in and password-reset attempts through core are limited.
 * Security review S-15: wrong passwords slow sign-in down for that email and address together,
 * so a stranger cannot lock a person out; S-14: sign-ups for an address that has an account.
 * Each test failed before its fix.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  ACCOUNT_EXISTS_EMAILS_PER_EMAIL,
  RESET_EMAILS_PER_EMAIL,
  SIGN_IN_FAILURES_PER_ADDRESS,
  SIGN_IN_FAILURES_PER_EMAIL,
  SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS,
  SIGN_IN_SLOW_DOWN,
  SIGN_UP_REFUSALS_PER_ADDRESS,
  SIGN_UP_REFUSED,
  requestPasswordReset,
  resetAttemptLimits,
  resetPassword,
  setTrustedProxyHops,
  signIn,
  signInWait,
  signUp,
} from '../src/index.js';
import { recordSignInFailure } from '../src/identity/attempts.js';
import { expectHubError } from './fixtures.js';
import { createIdentityHarness, emailTo, type IdentityHarness } from './identity-fixtures.js';

const PASSWORD = 'a long test password';
const MAILPIT_URL = process.env.MAILPIT_URL ?? 'http://localhost:8025';

let h: IdentityHarness;

beforeAll(async () => {
  h = await createIdentityHarness();
  // These tests stand behind one trusted proxy, so each X-Forwarded-For below is an address.
  setTrustedProxyHops(1);
});
afterAll(async () => {
  setTrustedProxyHops(undefined);
  await resetAttemptLimits();
  await h?.close();
});
beforeEach(() => resetAttemptLimits());

/** Headers as one proxy in front of the Hub sends them for a visitor at this address. */
const from = (address: string) => new Headers({ 'x-forwarded-for': address });

async function messagesTo(address: string): Promise<{ Subject: string }[]> {
  const search = await fetch(
    `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`,
  );
  return ((await search.json()) as { messages: { Subject: string }[] }).messages;
}

async function emailsTo(address: string): Promise<number> {
  return (await messagesTo(address)).length;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 1500));

describe('review finding 6 and security review S-15: sign-in and reset attempts are limited', () => {
  it('after 5 wrong passwords from one address, even the right one must wait there', async () => {
    const person = await h.signUpPerson('Guessed');
    const here = from('203.0.113.20');
    for (let i = 0; i < SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS.max; i += 1)
      await expectHubError(
        signIn({ email: person.email, password: `wrong ${i}` }, here),
        'UNAUTHENTICATED',
      );
    const blocked = await expectHubError(
      signIn({ email: person.email, password: PASSWORD }, here),
      'RATE_LIMITED',
    );
    expect(blocked.message).toContain('Wait 30 seconds');
    // A wait, not a lockout: it lets up after 30 seconds.
    const now = Date.now();
    expect(await signInWait(person.email, '203.0.113.20', now)).toBeLessThanOrEqual(30);
    expect(await signInWait(person.email, '203.0.113.20', now + 31_000)).toBe(0);
    // Other people are not affected.
    const other = await h.signUpPerson('Unaffected');
    expect((await signIn({ email: other.email, password: PASSWORD }, here)).userId).toBe(
      other.userId,
    );
  });

  it('S-15: the wait grows from 30 seconds, doubling, and never passes 15 minutes', async () => {
    const email = `slowed-${Date.now()}@example.test`;
    const address = '203.0.113.21';
    const t0 = Date.now();
    const waits: number[] = [];
    for (let i = 0; i < 12; i += 1) {
      await recordSignInFailure(email, address, t0 + i);
      waits.push(await signInWait(email, address, t0 + i));
    }
    const free = SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS.max;
    expect(waits.slice(0, free - 1)).toEqual([0, 0, 0, 0].slice(0, free - 1));
    expect(waits.slice(free - 1, free + 5)).toEqual([30, 60, 120, 240, 480, 900]);
    expect(Math.max(...waits)).toBe(SIGN_IN_SLOW_DOWN.maxWaitMs / 1000);
  });

  it('S-15: a stranger typing wrong passwords for someone does not keep them out', async () => {
    const person = await h.signUpPerson('Targeted');
    // The person signs in from home once, so that address is known for the account.
    const home = from('192.0.2.10');
    expect((await signIn({ email: person.email, password: PASSWORD }, home)).userId).toBe(
      person.userId,
    );
    // A stranger elsewhere types wrong passwords, first from one address, then from many.
    for (let i = 0; i < SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS.max + 3; i += 1)
      await signIn({ email: person.email, password: `guess ${i}` }, from('198.51.100.1')).catch(
        () => undefined,
      );
    for (let i = 0; i < SIGN_IN_FAILURES_PER_EMAIL.max * 2; i += 1)
      await signIn(
        { email: person.email, password: `spread ${i}` },
        from(`198.51.100.${10 + i}`),
      ).catch(() => undefined);
    // The stranger's address must wait, and so must any new address now the account is being
    // guessed at from many...
    await expectHubError(
      signIn({ email: person.email, password: PASSWORD }, from('198.51.100.1')),
      'RATE_LIMITED',
    );
    await expectHubError(
      signIn({ email: person.email, password: PASSWORD }, from('198.51.100.200')),
      'RATE_LIMITED',
    );
    // ...but the person, at the address they signed in from before, gets in straight away.
    expect((await signIn({ email: person.email, password: PASSWORD }, home)).userId).toBe(
      person.userId,
    );
  });

  it('review finding 3: wrong passwords sent at the same moment are limited like ones sent in turn', async () => {
    const person = await h.signUpPerson('Burst');
    const here = from('203.0.113.77');
    const outcomes = await Promise.all(
      Array.from({ length: 60 }, (_, i) =>
        signIn({ email: person.email, password: `wrong guess ${i}` }, here).then(
          () => 'signed in',
          (error: { code?: string }) => error.code ?? 'error',
        ),
      ),
    );
    const checked = outcomes.filter((o) => o === 'UNAUTHENTICATED').length;
    const refused = outcomes.filter((o) => o === 'RATE_LIMITED').length;
    // Only the free allowance had its password checked; the rest were refused unchecked.
    expect(checked).toBe(SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS.max);
    expect(refused).toBe(60 - SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS.max);
    // And the right password must now wait there too.
    await expectHubError(signIn({ email: person.email, password: PASSWORD }, here), 'RATE_LIMITED');
  });

  it('review finding 3: right passwords are never left counted as wrong ones', async () => {
    const person = await h.signUpPerson('Steady');
    const here = from('203.0.113.78');
    // Several sign-ins at once (two tabs, a script): all get in.
    const together = await Promise.all(
      Array.from({ length: 3 }, () => signIn({ email: person.email, password: PASSWORD }, here)),
    );
    expect(together.map((r) => r.userId)).toEqual([person.userId, person.userId, person.userId]);
    // Many more in turn than any limit: none is refused, and nothing is left counted.
    for (let i = 0; i < SIGN_IN_FAILURES_PER_ADDRESS.max + 5; i += 1)
      expect((await signIn({ email: person.email, password: PASSWORD }, here)).userId).toBe(
        person.userId,
      );
    expect(await signInWait(person.email, '203.0.113.78')).toBe(0);
    expect(await signInWait('someone-else@example.test', '203.0.113.78')).toBe(0);
  });

  it('a correct sign-in clears the count of wrong passwords', async () => {
    const person = await h.signUpPerson('Clumsy');
    const here = from('203.0.113.22');
    for (let round = 0; round < 3; round += 1) {
      for (let i = 0; i < SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS.max - 1; i += 1)
        await expectHubError(
          signIn({ email: person.email, password: `wrong ${i}` }, here),
          'UNAUTHENTICATED',
        );
      expect((await signIn({ email: person.email, password: PASSWORD }, here)).userId).toBe(
        person.userId,
      );
    }
  });

  it('S-15: a password reset ends the wait', async () => {
    const person = await h.signUpPerson('Reset after guessing');
    const here = from('203.0.113.23');
    for (let i = 0; i < SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS.max + 1; i += 1)
      await signIn({ email: person.email, password: `wrong ${i}` }, here).catch(() => undefined);
    await expectHubError(signIn({ email: person.email, password: PASSWORD }, here), 'RATE_LIMITED');
    await requestPasswordReset({ email: person.email });
    const email = await emailTo(person.email);
    const token = /reset-password\?token=([^\s"&]+)/.exec(email.text)?.[1];
    await resetPassword({ token: decodeURIComponent(token!), password: 'a brand new password' });
    expect(
      (await signIn({ email: person.email, password: 'a brand new password' }, here)).userId,
    ).toBe(person.userId);
  });

  it('one network address cannot try passwords across many accounts', async () => {
    const headers = from('203.0.113.9');
    const people = [];
    for (let i = 0; i < 8; i += 1) people.push(await h.signUpPerson(`Target ${i}`));
    let tries = 0;
    outer: for (const person of people)
      for (let i = 0; i < SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS.max - 1; i += 1) {
        if (tries === SIGN_IN_FAILURES_PER_ADDRESS.max) break outer;
        await expectHubError(
          signIn({ email: person.email, password: `wrong ${i}` }, headers),
          'UNAUTHENTICATED',
        );
        tries += 1;
      }
    expect(tries).toBe(SIGN_IN_FAILURES_PER_ADDRESS.max);
    await expectHubError(
      signIn({ email: people[6]!.email, password: PASSWORD }, headers),
      'RATE_LIMITED',
    );
    // The same person from another address is not blocked by it.
    expect(
      (await signIn({ email: people[6]!.email, password: PASSWORD }, from('192.0.2.77'))).userId,
    ).toBe(people[6]!.userId);
  });

  it('sends at most 3 reset emails an hour to one address, answering the same way', async () => {
    const person = await h.signUpPerson('Flooded');
    for (let i = 0; i < RESET_EMAILS_PER_EMAIL.max + 3; i += 1)
      await requestPasswordReset({ email: person.email });
    await settle();
    expect(await emailsTo(person.email)).toBe(RESET_EMAILS_PER_EMAIL.max);
  });
});

describe('security review S-14: sign-up for an address that has an account', () => {
  it('does not say outright that the address has an account, emails its owner, and is limited per address', async () => {
    const person = await h.signUpPerson('Already here');
    const here = from('203.0.113.30');
    const again = () =>
      signUp({ name: 'Someone', email: person.email, password: 'another long password' }, here);
    const refused = await expectHubError(again(), 'VALIDATION_FAILED');
    expect(refused.details?.issues?.[0]).toMatchObject({
      field: '/email',
      message: SIGN_UP_REFUSED,
    });
    expect(SIGN_UP_REFUSED).not.toMatch(/already exists|has an account/i);
    // The owner of the address hears about it, at most a few times an hour.
    for (let i = 0; i < ACCOUNT_EXISTS_EMAILS_PER_EMAIL.max + 2; i += 1)
      await signUp(
        { name: 'Someone', email: person.email, password: 'another long password' },
        from(`203.0.113.${40 + i}`),
      ).catch(() => undefined);
    await settle();
    expect(
      (await messagesTo(person.email)).filter(
        (m) => m.Subject === 'You already have an account on The Hub',
      ),
    ).toHaveLength(ACCOUNT_EXISTS_EMAILS_PER_EMAIL.max);
    // One address is refused only so many times an hour, which slows checking a list of emails.
    for (let i = 1; i < SIGN_UP_REFUSALS_PER_ADDRESS.max; i += 1)
      await expectHubError(again(), 'VALIDATION_FAILED');
    await expectHubError(
      signUp({ name: 'New', email: h.uniqueEmail('new'), password: 'another long password' }, here),
      'RATE_LIMITED',
    );
  });
});
