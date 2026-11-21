/**
 * Review after Wave 3, finding 6: sign-in and password-reset attempts through core are limited.
 * Each test failed before the fix.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  RESET_EMAILS_PER_EMAIL,
  SIGN_IN_FAILURES_PER_ADDRESS,
  SIGN_IN_FAILURES_PER_EMAIL,
  requestPasswordReset,
  resetAttemptLimits,
  signIn,
} from '../src/index.js';
import { expectHubError } from './fixtures.js';
import { createIdentityHarness, type IdentityHarness } from './identity-fixtures.js';

const PASSWORD = 'a long test password';
const MAILPIT_URL = process.env.MAILPIT_URL ?? 'http://localhost:8025';

let h: IdentityHarness;

beforeAll(async () => {
  h = await createIdentityHarness();
});
afterAll(async () => {
  resetAttemptLimits();
  await h?.close();
});
beforeEach(() => resetAttemptLimits());

async function emailsTo(address: string): Promise<number> {
  const search = await fetch(
    `${MAILPIT_URL}/api/v1/search?query=${encodeURIComponent(`to:"${address}"`)}`,
  );
  return ((await search.json()) as { messages: unknown[] }).messages.length;
}

describe('review finding 6: sign-in and reset attempts are limited', () => {
  it('after 5 wrong passwords, even the right one must wait', async () => {
    const person = await h.signUpPerson('Guessed');
    for (let i = 0; i < SIGN_IN_FAILURES_PER_EMAIL.max; i += 1)
      await expectHubError(
        signIn({ email: person.email, password: `wrong ${i}` }),
        'UNAUTHENTICATED',
      );
    const blocked = await expectHubError(
      signIn({ email: person.email, password: PASSWORD }),
      'RATE_LIMITED',
    );
    expect(blocked.message).toContain('Wait 15 minutes');
    // Other people are not affected.
    const other = await h.signUpPerson('Unaffected');
    expect((await signIn({ email: other.email, password: PASSWORD })).userId).toBe(other.userId);
  });

  it('a correct sign-in clears the count of wrong passwords', async () => {
    const person = await h.signUpPerson('Clumsy');
    for (let round = 0; round < 3; round += 1) {
      for (let i = 0; i < SIGN_IN_FAILURES_PER_EMAIL.max - 1; i += 1)
        await expectHubError(
          signIn({ email: person.email, password: `wrong ${i}` }),
          'UNAUTHENTICATED',
        );
      expect((await signIn({ email: person.email, password: PASSWORD })).userId).toBe(
        person.userId,
      );
    }
  });

  it('one network address cannot try passwords across many accounts', async () => {
    const headers = new Headers({ 'x-forwarded-for': '203.0.113.9' });
    const people = [];
    for (let i = 0; i < 8; i += 1) people.push(await h.signUpPerson(`Target ${i}`));
    let tries = 0;
    outer: for (const person of people)
      for (let i = 0; i < SIGN_IN_FAILURES_PER_EMAIL.max - 1; i += 1) {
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
    expect((await signIn({ email: people[6]!.email, password: PASSWORD })).userId).toBe(
      people[6]!.userId,
    );
  });

  it('sends at most 3 reset emails an hour to one address, answering the same way', async () => {
    const person = await h.signUpPerson('Flooded');
    for (let i = 0; i < RESET_EMAILS_PER_EMAIL.max + 3; i += 1)
      await requestPasswordReset({ email: person.email });
    await new Promise((resolve) => setTimeout(resolve, 1500));
    expect(await emailsTo(person.email)).toBe(RESET_EMAILS_PER_EMAIL.max);
  });
});
