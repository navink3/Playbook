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
 * Counts are kept in this process's memory, which is right for one web process on one machine
 * (S-09). A hosted deployment with several processes needs a shared store.
 */
import { addressKey } from './client-address.js';
import { setting } from './environment.js';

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

const MAX_KEYS = 50_000;

class AttemptCounter {
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly rule: Rule) {}

  /** The attempts still inside the window, oldest first. */
  recent(key: string, now = Date.now()): number[] {
    const kept = (this.hits.get(key) ?? []).filter((t) => now - t < this.rule.windowMs);
    if (kept.length > 0) this.hits.set(key, kept);
    else this.hits.delete(key);
    return kept;
  }

  /** Whether the key has used up its attempts in the current window. */
  exhausted(key: string, now = Date.now()): boolean {
    return this.recent(key, now).length >= this.rule.max;
  }

  record(key: string, now = Date.now()): void {
    if (this.hits.size >= MAX_KEYS) this.sweep(now);
    this.hits.set(key, [...this.recent(key, now), now]);
  }

  /** Takes back one attempt counted at that moment (one let through that was not a failure). */
  remove(key: string, at: number): void {
    const hits = this.hits.get(key);
    const index = hits?.indexOf(at) ?? -1;
    if (!hits || index < 0) return;
    const kept = [...hits.slice(0, index), ...hits.slice(index + 1)];
    if (kept.length > 0) this.hits.set(key, kept);
    else this.hits.delete(key);
  }

  private sweep(now: number): void {
    for (const key of [...this.hits.keys()]) this.recent(key, now);
  }

  clear(key: string): void {
    this.hits.delete(key);
  }

  /** Forgets every key the test accepts, such as all pairs for one email. */
  clearWhere(test: (key: string) => boolean): void {
    for (const key of [...this.hits.keys()]) if (test(key)) this.hits.delete(key);
  }

  clearAll(): void {
    this.hits.clear();
  }
}

const signInByPair = new AttemptCounter(SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS);
const signInByEmail = new AttemptCounter(SIGN_IN_FAILURES_PER_EMAIL);
const signInByAddress = new AttemptCounter(SIGN_IN_FAILURES_PER_ADDRESS);
const resetByEmail = new AttemptCounter(RESET_EMAILS_PER_EMAIL);
const signUpRefusalsByAddress = new AttemptCounter(SIGN_UP_REFUSALS_PER_ADDRESS);
const accountExistsByEmail = new AttemptCounter(ACCOUNT_EXISTS_EMAILS_PER_EMAIL);
const confirmationsByEmail = new AttemptCounter(CONFIRMATION_EMAILS_PER_EMAIL);
let signUpsByAddress: { max: number; counter: AttemptCounter } | undefined;

/** The sign-up counter, made again if SIGN_UPS_PER_HOUR has changed (tests change it). */
function signUpCounter(): AttemptCounter {
  const max = signUpsPerHour();
  if (signUpsByAddress?.max !== max)
    signUpsByAddress = { max, counter: new AttemptCounter({ max, windowMs: 60 * 60_000 }) };
  return signUpsByAddress.counter;
}
/** For each email, the addresses that signed in to it and when they last did. */
const knownAddresses = new Map<string, Map<string, number>>();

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

function isKnownAddress(email: string, address: string | null, now: number): boolean {
  const seen = knownAddresses.get(email)?.get(addressKey(address));
  return seen !== undefined && now - seen < KNOWN_ADDRESS_LIFETIME_MS;
}

/**
 * Whole seconds this sign-in must wait before its password is checked, or 0 when it may go
 * ahead.
 */
export function signInWait(email: string, address: string | null, now = Date.now()): number {
  const waits = [
    waitAfter(
      signInByPair.recent(pairKey(email, address), now),
      SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS.max,
      now,
    ),
  ];
  if (!isKnownAddress(email, address, now))
    waits.push(waitAfter(signInByEmail.recent(email, now), SIGN_IN_FAILURES_PER_EMAIL.max, now));
  const fromAddress = signInByAddress.recent(addressKey(address), now);
  if (fromAddress.length >= SIGN_IN_FAILURES_PER_ADDRESS.max)
    waits.push(fromAddress[0]! + SIGN_IN_FAILURES_PER_ADDRESS.windowMs - now);
  const longest = Math.max(...waits);
  return longest > 0 ? Math.ceil(longest / 1000) : 0;
}

export function recordSignInFailure(email: string, address: string | null, now = Date.now()): void {
  signInByPair.record(pairKey(email, address), now);
  signInByEmail.record(email, now);
  signInByAddress.record(addressKey(address), now);
}

/** One sign-in attempt: refused with a wait, or let through and counted until its outcome is known. */
export interface SignInAttempt {
  /** Whole seconds to wait; above 0 the password is not checked and nothing was counted. */
  waitSeconds: number;
  /** The password was right: the email's counts are cleared and the address remembered. */
  succeeded(): void;
  /** The check itself failed (not a wrong password): the attempt is not counted. */
  abandoned(): void;
}

/**
 * Starts one sign-in attempt. It is counted as a wrong password at once, before the password is
 * checked, and the count is taken back when the password turns out right (or the check itself
 * fails). So attempts under way count towards the limits, and guesses sent at the same moment
 * cannot all get through before any of them is counted (review after Wave 9, finding 3). A wrong
 * password needs no further call: the attempt simply stays counted.
 */
export function beginSignInAttempt(
  email: string,
  address: string | null,
  now = Date.now(),
): SignInAttempt {
  const waitSeconds = signInWait(email, address, now);
  if (waitSeconds > 0)
    return { waitSeconds, succeeded: () => undefined, abandoned: () => undefined };
  recordSignInFailure(email, address, now);
  let settled = false;
  return {
    waitSeconds: 0,
    succeeded() {
      if (settled) return;
      settled = true;
      // The address's count is across every email, so only this attempt is taken back from it.
      signInByAddress.remove(addressKey(address), now);
      recordSignInSuccess(email, address);
    },
    abandoned() {
      if (settled) return;
      settled = true;
      signInByPair.remove(pairKey(email, address), now);
      signInByEmail.remove(email, now);
      signInByAddress.remove(addressKey(address), now);
    },
  };
}

/** A correct password: the email's counts are cleared and the address is remembered for it. */
export function recordSignInSuccess(email: string, address: string | null, now = Date.now()): void {
  clearSignInFailures(email);
  if (knownAddresses.size >= MAX_KEYS) knownAddresses.clear();
  const addresses = knownAddresses.get(email) ?? new Map<string, number>();
  addresses.set(addressKey(address), now);
  knownAddresses.set(email, addresses);
}

/** Forgets the wrong passwords counted for an email, from every address (a password reset). */
export function clearSignInFailures(email: string): void {
  signInByPair.clearWhere((key) => key.startsWith(`${email}\n`));
  signInByEmail.clear(email);
}

/** Counts a reset request; false when this address has had its reset emails for the hour. */
export function allowResetEmail(email: string): boolean {
  if (resetByEmail.exhausted(email)) return false;
  resetByEmail.record(email);
  return true;
}

/** Whether sign-ups from this address must wait, after too many for addresses with accounts. */
export function signUpBlocked(address: string | null): boolean {
  return signUpRefusalsByAddress.exhausted(addressKey(address));
}

/** Counts a sign-up refused because the email has an account. */
export function recordSignUpRefusal(address: string | null): void {
  signUpRefusalsByAddress.record(addressKey(address));
}

/** Counts an "already have an account" email; false when this address has had its share. */
export function allowAccountExistsEmail(email: string): boolean {
  if (accountExistsByEmail.exhausted(email)) return false;
  accountExistsByEmail.record(email);
  return true;
}

/** Counts a confirmation link; false when this address has had its links for the hour. */
export function allowConfirmationEmail(email: string): boolean {
  const key = email.toLowerCase();
  if (confirmationsByEmail.exhausted(key)) return false;
  confirmationsByEmail.record(key);
  return true;
}

/**
 * Counts a sign-up that will send a confirmation link; false when this visitor's address has
 * made SIGN_UPS_PER_HOUR in the last hour.
 */
export function allowConfirmingSignUp(address: string | null): boolean {
  const counter = signUpCounter();
  if (counter.exhausted(addressKey(address))) return false;
  counter.record(addressKey(address));
  return true;
}

/** Forgets every count. For tests only. */
export function resetAttemptLimits(): void {
  signInByPair.clearAll();
  signInByEmail.clearAll();
  signInByAddress.clearAll();
  resetByEmail.clearAll();
  signUpRefusalsByAddress.clearAll();
  accountExistsByEmail.clearAll();
  confirmationsByEmail.clearAll();
  signUpsByAddress = undefined;
  knownAddresses.clear();
}
