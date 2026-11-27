/**
 * Limits on sign-in, sign-up and password-reset attempts. Every sign-in goes through core's
 * signIn: Better Auth's own sign-in, sign-up and password endpoints are switched off for the web
 * (auth.ts, security review S-01).
 *
 * Wrong passwords slow sign-in down; they do not lock an account (S-15). The wait is counted for
 * an email address and network address together, so a stranger elsewhere who types wrong
 * passwords for someone's email does not make that person wait:
 *
 * - one address, one email: 5 wrong passwords in 15 minutes are free, then each further try must
 *   wait 30 seconds after the last wrong one, doubling each time, up to 15 minutes;
 * - one email from every address together: after 10 wrong passwords in 15 minutes the same
 *   growing wait applies, except from an address that has signed in to that account before
 *   (in the last 30 days), so guessing from many addresses is slowed while the person, at the
 *   address they usually use, is not;
 * - one address across every email: 30 wrong passwords in 15 minutes, then it must wait until
 *   the oldest is more than 15 minutes old (password spraying).
 *
 * A correct password clears the counts for that email; a password reset clears them too. An
 * address that is not known counts as one shared address (client-address.ts).
 *
 * Emails are limited too, so the Hub cannot be used to fill someone's inbox: three confirmation
 * links, three reset links and three "you already have an account" emails an hour to one address;
 * and, while EMAIL_VERIFICATION is required (each new account is sent a link), SIGN_UPS_PER_HOUR
 * new accounts an hour from one visitor's address (10 unless set; review after the plumbing,
 * progress and scan, finding 2).
 *
 * An attempt is counted before its password is checked and taken back if the password is right
 * (beginSignInAttempt), so attempts still being checked count too.
 *
 * Counts are kept in PostgreSQL (limit-store.ts, security review S-09), so they hold across
 * restarts and every web process shares them. Emails and addresses are stored only as hashes.
 */
import { addressKey } from './client-address.js';
import { setting } from './environment.js';
import {
  clearKey,
  clearScope,
  isKnownAddress,
  recentHits,
  recordHit,
  rememberAddress,
  removeHit,
  resetLimitStore,
} from './limit-store.js';

interface Rule {
  /** Attempts allowed within the window. */
  max: number;
  windowMs: number;
}

/** Wrong passwords for one email from one address before sign-in slows down: 5 in 15 minutes. */
export const SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS: Rule = { max: 5, windowMs: 15 * 60_000 };
/**
 * Wrong passwords for one email from every address together before sign-in slows down, for
 * addresses that have not signed in to the account before: 10 in 15 minutes.
 */
export const SIGN_IN_FAILURES_PER_EMAIL: Rule = { max: 10, windowMs: 15 * 60_000 };
/** Wrong passwords from one network address, across every email: 30 in 15 minutes. */
export const SIGN_IN_FAILURES_PER_ADDRESS: Rule = { max: 30, windowMs: 15 * 60_000 };
/** The wait after the free wrong passwords: 30 seconds, doubling each time, at most 15 minutes. */
export const SIGN_IN_SLOW_DOWN = { firstWaitMs: 30_000, maxWaitMs: 15 * 60_000 } as const;
/** How long an address that signed in to an account is remembered for it: 30 days. */
export const KNOWN_ADDRESS_LIFETIME_MS = 30 * 24 * 60 * 60_000;
/** Password reset emails to one address: 3 an hour. */
export const RESET_EMAILS_PER_EMAIL: Rule = { max: 3, windowMs: 60 * 60_000 };
/** Sign-ups refused from one network address because the email has an account: 10 an hour. */
export const SIGN_UP_REFUSALS_PER_ADDRESS: Rule = { max: 10, windowMs: 60 * 60_000 };
/** "You already have an account" emails to one address: 3 an hour. */
export const ACCOUNT_EXISTS_EMAILS_PER_EMAIL: Rule = { max: 3, windowMs: 60 * 60_000 };
/** Links to confirm an email address, sent to one address: 3 an hour. */
export const CONFIRMATION_EMAILS_PER_EMAIL: Rule = { max: 3, windowMs: 60 * 60_000 };
/** New accounts from one visitor's address in an hour while confirming, unless SIGN_UPS_PER_HOUR says. */
export const DEFAULT_SIGN_UPS_PER_HOUR = 10;

/**
 * SIGN_UPS_PER_HOUR as a number, or an error naming the setting: a whole number from 1 to
 * 100,000.
 */
export function signUpsPerHour(raw: string = setting('SIGN_UPS_PER_HOUR', '')): number {
  if (raw.trim() === '') return DEFAULT_SIGN_UPS_PER_HOUR;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1 || value > 100_000)
    throw new Error(
      `SIGN_UPS_PER_HOUR must be a whole number from 1 to 100000 (new accounts one visitor's address may create in an hour), not "${raw}".`,
    );
  return value;
}

/** The counters, by name in the database. */
const COUNTERS = {
  signInPair: 'sign-in-email-and-address',
  signInEmail: 'sign-in-email',
  signInAddress: 'sign-in-address',
  resetEmail: 'reset-email',
  signUpRefusal: 'sign-up-refusal',
  accountExistsEmail: 'account-exists-email',
  confirmationEmail: 'confirmation-email',
  signUp: 'sign-up',
} as const;

function pairKey(email: string, address: string | null): string {
  return `${email}\n${addressKey(address)}`;
}

/** Milliseconds still to wait after `failures` wrong passwords, `free` of them without a wait. */
function waitAfter(failures: readonly number[], free: number, now: number): number {
  if (failures.length < free) return 0;
  const doublings = failures.length - free;
  const wait = Math.min(
    SIGN_IN_SLOW_DOWN.maxWaitMs,
    SIGN_IN_SLOW_DOWN.firstWaitMs * 2 ** Math.min(doublings, 20),
  );
  return Math.max(0, failures[failures.length - 1]! + wait - now);
}

/** The wait, in milliseconds, that these earlier failures put on a sign-in at `now`. */
function longestWait(
  pair: readonly number[],
  byEmail: readonly number[] | null,
  byAddress: readonly number[],
  now: number,
): number {
  const waits = [waitAfter(pair, SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS.max, now)];
  if (byEmail) waits.push(waitAfter(byEmail, SIGN_IN_FAILURES_PER_EMAIL.max, now));
  if (byAddress.length >= SIGN_IN_FAILURES_PER_ADDRESS.max)
    waits.push(byAddress[0]! + SIGN_IN_FAILURES_PER_ADDRESS.windowMs - now);
  return Math.max(...waits);
}

const seconds = (ms: number): number => (ms > 0 ? Math.ceil(ms / 1000) : 0);

/**
 * Whole seconds this sign-in must wait before its password is checked, or 0 when it may go
 * ahead.
 */
export async function signInWait(
  email: string,
  address: string | null,
  now = Date.now(),
): Promise<number> {
  const known = await isKnownAddress(email, addressKey(address), now);
  return seconds(
    longestWait(
      await recentHits(
        COUNTERS.signInPair,
        pairKey(email, address),
        now,
        SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS.windowMs,
      ),
      known
        ? null
        : await recentHits(COUNTERS.signInEmail, email, now, SIGN_IN_FAILURES_PER_EMAIL.windowMs),
      await recentHits(
        COUNTERS.signInAddress,
        addressKey(address),
        now,
        SIGN_IN_FAILURES_PER_ADDRESS.windowMs,
      ),
      now,
    ),
  );
}

/** Counts one wrong password; returns the failures counted before it for each of the three keys. */
async function countFailure(
  email: string,
  address: string | null,
  now: number,
): Promise<{ pair: number[]; byEmail: number[]; byAddress: number[] }> {
  const pair = await recordHit(
    COUNTERS.signInPair,
    pairKey(email, address),
    email,
    now,
    SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS.windowMs,
  );
  const byEmail = await recordHit(
    COUNTERS.signInEmail,
    email,
    null,
    now,
    SIGN_IN_FAILURES_PER_EMAIL.windowMs,
  );
  const byAddress = await recordHit(
    COUNTERS.signInAddress,
    addressKey(address),
    null,
    now,
    SIGN_IN_FAILURES_PER_ADDRESS.windowMs,
  );
  return { pair, byEmail, byAddress };
}

/** Takes back the failure counted at `now` for the three keys. */
async function uncountFailure(email: string, address: string | null, now: number): Promise<void> {
  await removeHit(COUNTERS.signInPair, pairKey(email, address), now);
  await removeHit(COUNTERS.signInEmail, email, now);
  await removeHit(COUNTERS.signInAddress, addressKey(address), now);
}

export async function recordSignInFailure(
  email: string,
  address: string | null,
  now = Date.now(),
): Promise<void> {
  await countFailure(email, address, now);
}

/** One sign-in attempt: refused with a wait, or let through and counted until its outcome is known. */
export interface SignInAttempt {
  /** Whole seconds to wait; above 0 the password is not checked and nothing was counted. */
  waitSeconds: number;
  /** The password was right: the email's counts are cleared and the address remembered. */
  succeeded(): Promise<void>;
  /** The check itself failed (not a wrong password): the attempt is not counted. */
  abandoned(): Promise<void>;
}

/**
 * Starts one sign-in attempt. It is counted as a wrong password at once, before the password is
 * checked, and the count is taken back when the password turns out right (or the check itself
 * fails). So attempts under way count towards the limits, and guesses sent at the same moment
 * cannot all get through before any of them is counted (review after Wave 9, finding 3): the
 * database counts attempts for one key one after another, and each sees those before it. A wrong
 * password needs no further call: the attempt simply stays counted.
 */
export async function beginSignInAttempt(
  email: string,
  address: string | null,
  now = Date.now(),
): Promise<SignInAttempt> {
  const known = await isKnownAddress(email, addressKey(address), now);
  const earlier = await countFailure(email, address, now);
  const waitSeconds = seconds(
    longestWait(earlier.pair, known ? null : earlier.byEmail, earlier.byAddress, now),
  );
  if (waitSeconds > 0) {
    // Refused before the password was checked: this attempt does not count.
    await uncountFailure(email, address, now);
    return { waitSeconds, succeeded: async () => undefined, abandoned: async () => undefined };
  }
  let settled = false;
  return {
    waitSeconds: 0,
    async succeeded() {
      if (settled) return;
      settled = true;
      // The address's count is across every email, so only this attempt is taken back from it.
      await removeHit(COUNTERS.signInAddress, addressKey(address), now);
      await recordSignInSuccess(email, address);
    },
    async abandoned() {
      if (settled) return;
      settled = true;
      await uncountFailure(email, address, now);
    },
  };
}

/** A correct password: the email's counts are cleared and the address is remembered for it. */
export async function recordSignInSuccess(
  email: string,
  address: string | null,
  now = Date.now(),
): Promise<void> {
  await clearSignInFailures(email);
  await rememberAddress(email, addressKey(address), now, KNOWN_ADDRESS_LIFETIME_MS);
}

/** Forgets the wrong passwords counted for an email, from every address (a password reset). */
export async function clearSignInFailures(email: string): Promise<void> {
  await clearScope(COUNTERS.signInPair, email);
  await clearKey(COUNTERS.signInEmail, email);
}

/**
 * Counts one attempt for a key under a rule, unless the key has used them all in the window:
 * true when counted, false when refused (and then nothing is counted).
 */
async function allowAndCount(
  counter: string,
  rule: Rule,
  key: string,
  now = Date.now(),
): Promise<boolean> {
  const earlier = await recordHit(counter, key, null, now, rule.windowMs);
  if (earlier.length < rule.max) return true;
  await removeHit(counter, key, now);
  return false;
}

/** Counts a reset request; false when this address has had its reset emails for the hour. */
export function allowResetEmail(email: string): Promise<boolean> {
  return allowAndCount(COUNTERS.resetEmail, RESET_EMAILS_PER_EMAIL, email);
}

/** Whether sign-ups from this address must wait, after too many for addresses with accounts. */
export async function signUpBlocked(address: string | null): Promise<boolean> {
  const recent = await recentHits(
    COUNTERS.signUpRefusal,
    addressKey(address),
    Date.now(),
    SIGN_UP_REFUSALS_PER_ADDRESS.windowMs,
  );
  return recent.length >= SIGN_UP_REFUSALS_PER_ADDRESS.max;
}

/** Counts a sign-up refused because the email has an account. */
export async function recordSignUpRefusal(address: string | null): Promise<void> {
  await recordHit(
    COUNTERS.signUpRefusal,
    addressKey(address),
    null,
    Date.now(),
    SIGN_UP_REFUSALS_PER_ADDRESS.windowMs,
  );
}

/** Counts an "already have an account" email; false when this address has had its share. */
export function allowAccountExistsEmail(email: string): Promise<boolean> {
  return allowAndCount(COUNTERS.accountExistsEmail, ACCOUNT_EXISTS_EMAILS_PER_EMAIL, email);
}

/** Counts a confirmation link; false when this address has had its links for the hour. */
export function allowConfirmationEmail(email: string): Promise<boolean> {
  return allowAndCount(
    COUNTERS.confirmationEmail,
    CONFIRMATION_EMAILS_PER_EMAIL,
    email.toLowerCase(),
  );
}

/**
 * Counts a sign-up that will send a confirmation link; false when this visitor's address has
 * made SIGN_UPS_PER_HOUR in the last hour.
 */
export function allowConfirmingSignUp(address: string | null): Promise<boolean> {
  return allowAndCount(
    COUNTERS.signUp,
    { max: signUpsPerHour(), windowMs: 60 * 60_000 },
    addressKey(address),
  );
}

/**
 * Forgets every count, these and the API's (tokens/rate-limits.ts). Refused by the database
 * outside a test database. For tests only.
 */
export async function resetAttemptLimits(): Promise<void> {
  await resetLimitStore();
}
