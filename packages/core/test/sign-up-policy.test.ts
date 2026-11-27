/**
 * The owner's decision after the review of Wave 9: who may create an account. Open by default,
 * as the plan says; with SIGN_UP=invited only an address with an invitation waiting, or one
 * listed in SIGN_UP_ALLOWED, may. Against real PostgreSQL; invitation emails go to Mailpit.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  SIGN_UP_BY_INVITATION,
  inviteMember,
  isListedForSignUp,
  resetAttemptLimits,
  signIn,
  signUp,
  signUpMode,
} from '../src/index.js';
import { expectHubError } from './fixtures.js';
import { createIdentityHarness, type IdentityHarness } from './identity-fixtures.js';

const PASSWORD = 'a long test password';
const NAMES = ['SIGN_UP', 'SIGN_UP_ALLOWED'] as const;
const saved = Object.fromEntries(NAMES.map((name) => [name, process.env[name]]));

let h: IdentityHarness;

beforeAll(async () => {
  h = await createIdentityHarness();
});
afterAll(async () => {
  await resetAttemptLimits();
  await h?.close();
});
afterEach(async () => {
  for (const name of NAMES)
    if (saved[name] === undefined) delete process.env[name];
    else process.env[name] = saved[name];
  await resetAttemptLimits();
});

const newPerson = (label: string) => ({
  name: `Person ${label}`,
  email: h.uniqueEmail(label),
  password: PASSWORD,
});

describe('who may create an account (SIGN_UP)', () => {
  it('is open unless the setting says invited, and refuses a value it does not know', () => {
    expect(signUpMode('')).toBe('open');
    expect(signUpMode('open')).toBe('open');
    expect(signUpMode(' Invited ')).toBe('invited');
    expect(() => signUpMode('closed')).toThrow(/SIGN_UP must be "open" or "invited"/);
  });

  it('SIGN_UP_ALLOWED lists whole addresses and "@domain" entries, whatever their case', () => {
    const list = 'founder@partner.example, @Design-Partner.example ,';
    expect(isListedForSignUp('Founder@Partner.example', list)).toBe(true);
    expect(isListedForSignUp('anyone@design-partner.example', list)).toBe(true);
    expect(isListedForSignUp('other@partner.example', list)).toBe(false);
    expect(isListedForSignUp('someone@notdesign-partner.example', list)).toBe(false);
    expect(isListedForSignUp('founder@partner.example', '')).toBe(false);
  });

  it('open (the default): anyone may create an account', async () => {
    delete process.env.SIGN_UP;
    const created = await signUp(newPerson('open'));
    expect(created.userId).toBeTruthy();
  });

  it('invited: an address with no invitation is refused in plain words, and no account is made', async () => {
    process.env.SIGN_UP = 'invited';
    const stranger = newPerson('stranger');
    const refused = await expectHubError(signUp(stranger), 'FORBIDDEN');
    expect(refused.message).toBe(SIGN_UP_BY_INVITATION);
    // No account exists: the same address and password cannot sign in.
    await expectHubError(signIn({ email: stranger.email, password: PASSWORD }), 'UNAUTHENTICATED');
  });

  it('invited: an address with an invitation waiting may create its account, in any case of letters', async () => {
    const { orgId, owner } = await h.createOwnedOrganisation('Invite Only Trading');
    const invitee = newPerson('invitee');
    await inviteMember(h.db, owner, {
      organizationId: orgId,
      email: invitee.email,
      role: 'editor',
    });
    process.env.SIGN_UP = 'invited';
    const created = await signUp({ ...invitee, email: invitee.email.toUpperCase() });
    expect(created.userId).toBeTruthy();
  });

  it('invited: a listed address or domain may create an account without an invitation', async () => {
    process.env.SIGN_UP = 'invited';
    const founder = newPerson('founder');
    process.env.SIGN_UP_ALLOWED = `someone-else@example.org, ${founder.email}`;
    expect((await signUp(founder)).userId).toBeTruthy();
    process.env.SIGN_UP_ALLOWED = '@example.test';
    expect((await signUp(newPerson('domain'))).userId).toBeTruthy();
  });

  it('invited: people who already have accounts still sign in', async () => {
    const existing = await h.signUpPerson('Already Here');
    process.env.SIGN_UP = 'invited';
    expect((await signIn({ email: existing.email, password: PASSWORD })).userId).toBe(
      existing.userId,
    );
  });

  it('invited: refusals are limited like other refused sign-ups, so invitations cannot be searched for', async () => {
    process.env.SIGN_UP = 'invited';
    let limited = false;
    for (let i = 0; i < 12 && !limited; i += 1) {
      try {
        await signUp(newPerson(`probe${i}`));
      } catch (error) {
        limited = (error as { code?: string }).code === 'RATE_LIMITED';
      }
    }
    expect(limited).toBe(true);
  });
});
