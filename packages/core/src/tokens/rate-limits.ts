/**
 * Request limits for the REST API: per access token, per signed-in person, and for failed token
 * sign-ins per network address (identity/client-address.ts; an unknown address is one shared
 * address, security review S-10). Like identity/attempts.ts, counts are kept in PostgreSQL
 * (identity/limit-store.ts, security review S-09), in fixed windows every web process shares.
 */
import { addressKey } from '../identity/client-address.js';
import { peekWindow, resetLimitStore, takeFromWindow } from '../identity/limit-store.js';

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

const decision = (waitMs: number): RateDecision =>
  waitMs > 0
    ? { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) }
    : { allowed: true, retryAfterSeconds: 0 };

/** Counts one request for a key under a rule; refused once the key has used its window. */
async function take(counter: string, rule: RateRule, key: string, now = Date.now()) {
  return decision(await takeFromWindow(counter, key, rule.max, rule.windowMs, now));
}

/** Counts one API request by an access token. */
export function takeTokenRequest(tokenId: string, now?: number): Promise<RateDecision> {
  return take('api-token', API_REQUESTS_PER_TOKEN, tokenId, now);
}

/** Counts one API request by a signed-in person using their session. */
export function takePersonRequest(userId: string, now?: number): Promise<RateDecision> {
  return take('api-person', API_REQUESTS_PER_PERSON, userId, now);
}

/**
 * Whether token sign-ins from this address must wait, after too many failures. Null, an address
 * that is not known, counts as one shared address.
 */
export async function tokenSignInsBlocked(
  address: string | null,
  now = Date.now(),
): Promise<RateDecision> {
  const rule = FAILED_TOKEN_SIGN_INS_PER_ADDRESS;
  return decision(
    await peekWindow('token-sign-in-failure', addressKey(address), rule.max, rule.windowMs, now),
  );
}

/** Counts one failed token sign-in from an address (null: the shared unknown address). */
export async function recordFailedTokenSignIn(address: string | null, now?: number): Promise<void> {
  await take('token-sign-in-failure', FAILED_TOKEN_SIGN_INS_PER_ADDRESS, addressKey(address), now);
}

/**
 * Forgets every count, these and the sign-in limits (identity/attempts.ts). Refused by the
 * database outside a test database. For tests only.
 */
export async function resetApiRateLimits(): Promise<void> {
  await resetLimitStore();
}
