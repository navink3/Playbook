/**
 * Limits on sign-in and password-reset attempts made through core (the screens' server actions
 * and, later, the API). Better Auth's own limiter covers only requests to its HTTP handler.
 *
 * Counts are kept in this process's memory, which is right for one web process on one machine.
 * A hosted deployment with several processes needs a shared store (noted for WP-37).
 */

interface Rule {
  /** Attempts allowed within the window. */
  max: number;
  windowMs: number;
}

/** Wrong passwords for one email address: 5 in 15 minutes. A correct sign-in clears the count. */
export const SIGN_IN_FAILURES_PER_EMAIL: Rule = { max: 5, windowMs: 15 * 60_000 };
/** Wrong passwords from one network address, across every email: 30 in 15 minutes. */
export const SIGN_IN_FAILURES_PER_ADDRESS: Rule = { max: 30, windowMs: 15 * 60_000 };
/** Password reset emails to one address: 3 an hour. */
export const RESET_EMAILS_PER_EMAIL: Rule = { max: 3, windowMs: 60 * 60_000 };

class AttemptCounter {
  private readonly hits = new Map<string, number[]>();

  constructor(private readonly rule: Rule) {}

  private recent(key: string, now: number): number[] {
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
    this.hits.set(key, [...this.recent(key, now), now]);
  }

  clear(key: string): void {
    this.hits.delete(key);
  }

  clearAll(): void {
    this.hits.clear();
  }
}

const signInByEmail = new AttemptCounter(SIGN_IN_FAILURES_PER_EMAIL);
const signInByAddress = new AttemptCounter(SIGN_IN_FAILURES_PER_ADDRESS);
const resetByEmail = new AttemptCounter(RESET_EMAILS_PER_EMAIL);

/** The client's network address from the request headers, or null when it is not known. */
export function clientAddress(headers: Headers): string | null {
  const forwarded = headers.get('x-forwarded-for')?.split(',')[0]?.trim();
  return forwarded || null;
}

/** Whether a sign-in for this email, from this address, must wait. */
export function signInBlocked(email: string, address: string | null): boolean {
  return signInByEmail.exhausted(email) || (address !== null && signInByAddress.exhausted(address));
}

export function recordSignInFailure(email: string, address: string | null): void {
  signInByEmail.record(email);
  if (address !== null) signInByAddress.record(address);
}

export function recordSignInSuccess(email: string): void {
  signInByEmail.clear(email);
}

/** Counts a reset request; false when this address has had its reset emails for the hour. */
export function allowResetEmail(email: string): boolean {
  if (resetByEmail.exhausted(email)) return false;
  resetByEmail.record(email);
  return true;
}

/** Forgets every count. For tests only. */
export function resetAttemptLimits(): void {
  signInByEmail.clearAll();
  signInByAddress.clearAll();
  resetByEmail.clearAll();
}
