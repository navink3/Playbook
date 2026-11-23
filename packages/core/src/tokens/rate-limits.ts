/**
 * Request limits for the REST API: per access token, per signed-in person, and for failed token
 * sign-ins per network address (identity/client-address.ts; an unknown address is one shared
 * address, security review S-10). Like identity/attempts.ts, counts are kept in this process's
 * memory, which is right for one web process on one machine. A hosted deployment with several
 * processes needs a shared store (noted for WP-37).
 */
import { addressKey } from '../identity/client-address.js';

export interface RateRule {
  /** Requests allowed within one window. */
  max: number;
  windowMs: number;
}

/** Requests one access token may make: 600 a minute. */
export const API_REQUESTS_PER_TOKEN: RateRule = { max: 600, windowMs: 60_000 };
/** Requests one signed-in person may make with their session: 600 a minute. */
export const API_REQUESTS_PER_PERSON: RateRule = { max: 600, windowMs: 60_000 };
/** Failed token sign-ins from one network address: 30 in 15 minutes. */
export const FAILED_TOKEN_SIGN_INS_PER_ADDRESS: RateRule = { max: 30, windowMs: 15 * 60_000 };

/** The outcome of counting one request. */
export interface RateDecision {
  allowed: boolean;
  /** Whole seconds until the window starts again, when refused. */
  retryAfterSeconds: number;
}

/** A fixed-window counter per key. Windows that have ended are forgotten as keys are counted. */
class WindowCounter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(private readonly rule: RateRule) {}

  private current(key: string, now: number): { start: number; count: number } {
    const window = this.windows.get(key);
    if (window && now - window.start < this.rule.windowMs) return window;
    const fresh = { start: now, count: 0 };
    this.windows.set(key, fresh);
    if (this.windows.size > 10_000) this.sweep(now);
    return fresh;
  }

  private sweep(now: number): void {
    for (const [key, window] of this.windows)
      if (now - window.start >= this.rule.windowMs) this.windows.delete(key);
  }

  private retryAfter(window: { start: number }, now: number): number {
    return Math.max(1, Math.ceil((window.start + this.rule.windowMs - now) / 1000));
  }

  /** Counts one request; refused once the key has used its window. */
  take(key: string, now = Date.now()): RateDecision {
    const window = this.current(key, now);
    if (window.count >= this.rule.max)
      return { allowed: false, retryAfterSeconds: this.retryAfter(window, now) };
    window.count += 1;
    return { allowed: true, retryAfterSeconds: 0 };
  }

  /** Whether the key has used its window, without counting. */
  check(key: string, now = Date.now()): RateDecision {
    const window = this.windows.get(key);
    if (!window || now - window.start >= this.rule.windowMs || window.count < this.rule.max)
      return { allowed: true, retryAfterSeconds: 0 };
    return { allowed: false, retryAfterSeconds: this.retryAfter(window, now) };
  }

  clear(): void {
    this.windows.clear();
  }
}

const byToken = new WindowCounter(API_REQUESTS_PER_TOKEN);
const byPerson = new WindowCounter(API_REQUESTS_PER_PERSON);
const failedByAddress = new WindowCounter(FAILED_TOKEN_SIGN_INS_PER_ADDRESS);

/** Counts one API request by an access token. */
export function takeTokenRequest(tokenId: string, now?: number): RateDecision {
  return byToken.take(tokenId, now);
}

/** Counts one API request by a signed-in person using their session. */
export function takePersonRequest(userId: string, now?: number): RateDecision {
  return byPerson.take(userId, now);
}

/**
 * Whether token sign-ins from this address must wait, after too many failures. Null, an address
 * that is not known, counts as one shared address.
 */
export function tokenSignInsBlocked(address: string | null, now?: number): RateDecision {
  return failedByAddress.check(addressKey(address), now);
}

/** Counts one failed token sign-in from an address (null: the shared unknown address). */
export function recordFailedTokenSignIn(address: string | null, now?: number): void {
  failedByAddress.take(addressKey(address), now);
}

/** Forgets every API request count. For tests only. */
export function resetApiRateLimits(): void {
  byToken.clear();
  byPerson.clear();
  failedByAddress.clear();
}
