/**
 * Where the limits in attempts.ts and tokens/rate-limits.ts are counted: PostgreSQL's hub_limits
 * schema (security review S-09, change request 047), so they hold across restarts and across
 * several web processes. Reached on the sign-in connection (hub_auth), which may only call the
 * schema's functions. Keys are HMAC-SHA-256 hashes of the email or address, keyed by AUTH_SECRET,
 * so the database never holds either in clear.
 */
import { createHmac } from 'node:crypto';
import { sql } from 'drizzle-orm';
import type { Database } from '@hub/db';
import { identity } from './auth.js';

/** A hash of a key for the limits tables. */
export function limitKey(value: string): string {
  return createHmac('sha256', `hub-limits:${identity().options.secret}`)
    .update(value)
    .digest('hex');
}

async function call<T>(text: string, values: unknown[]): Promise<T | undefined> {
  const result = await identity().pool.query<{ value: T }>(text, values);
  return result.rows[0]?.value;
}

const toNumbers = (values: readonly (string | number)[] | undefined): number[] =>
  (values ?? []).map(Number);

/**
 * Counts one attempt for a key at `atMs` and returns the attempts counted before it still inside
 * the window, oldest first. Attempts for one key are counted one after another.
 */
export async function recordHit(
  counter: string,
  key: string,
  scope: string | null,
  atMs: number,
  windowMs: number,
): Promise<number[]> {
  return toNumbers(
    await call<string[]>(
      'select hub_limits.record_hit($1, $2, $3, $4::bigint, $5::bigint) as value',
      [counter, limitKey(key), scope === null ? null : limitKey(scope), atMs, windowMs],
    ),
  );
}

/** The attempts for a key still inside the window at `nowMs`, oldest first. */
export async function recentHits(
  counter: string,
  key: string,
  nowMs: number,
  windowMs: number,
): Promise<number[]> {
  return toNumbers(
    await call<string[]>('select hub_limits.recent_hits($1, $2, $3::bigint, $4::bigint) as value', [
      counter,
      limitKey(key),
      nowMs,
      windowMs,
    ]),
  );
}

/** Takes back the attempt counted for a key at `atMs`. */
export async function removeHit(counter: string, key: string, atMs: number): Promise<void> {
  await call('select hub_limits.remove_hit($1, $2, $3::bigint) as value', [
    counter,
    limitKey(key),
    atMs,
  ]);
}

/** Forgets every attempt counted for a key. */
export async function clearKey(counter: string, key: string): Promise<void> {
  await call('select hub_limits.clear_hits($1, $2, null) as value', [counter, limitKey(key)]);
}

/** Forgets every attempt counted under a scope (every key recorded with it). */
export async function clearScope(counter: string, scope: string): Promise<void> {
  await call('select hub_limits.clear_hits($1, null, $2) as value', [counter, limitKey(scope)]);
}

/** Counts one request in the key's fixed window: 0 when allowed, else milliseconds to wait. */
export async function takeFromWindow(
  counter: string,
  key: string,
  max: number,
  windowMs: number,
  nowMs: number,
): Promise<number> {
  return Number(
    await call<string>('select hub_limits.take($1, $2, $3, $4::bigint, $5::bigint) as value', [
      counter,
      limitKey(key),
      max,
      windowMs,
      nowMs,
    ]),
  );
}

/** Whether the key has used its fixed window, without counting: 0, or milliseconds to wait. */
export async function peekWindow(
  counter: string,
  key: string,
  max: number,
  windowMs: number,
  nowMs: number,
): Promise<number> {
  return Number(
    await call<string>('select hub_limits.peek($1, $2, $3, $4::bigint, $5::bigint) as value', [
      counter,
      limitKey(key),
      max,
      windowMs,
      nowMs,
    ]),
  );
}

/** Whether an address has signed in to an account (by email) and is still remembered for it. */
export async function isKnownAddress(
  email: string,
  address: string,
  nowMs: number,
): Promise<boolean> {
  return (
    (await call<boolean>('select hub_limits.known_address($1, $2, $3::bigint) as value', [
      limitKey(email),
      limitKey(address),
      nowMs,
    ])) === true
  );
}

/** Remembers that an address signed in to an account, for `lifetimeMs`. */
export async function rememberAddress(
  email: string,
  address: string,
  nowMs: number,
  lifetimeMs: number,
): Promise<void> {
  await call('select hub_limits.remember_address($1, $2, $3::bigint, $4::bigint) as value', [
    limitKey(email),
    limitKey(address),
    nowMs,
    lifetimeMs,
  ]);
}

/**
 * Better Auth's rateLimit.customStorage: its own limiter (on the two paths it still answers) is
 * counted in the same fixed windows, so every web process shares it too. `window` is in seconds.
 */
export const authRateLimitStorage = {
  async consume(
    key: string,
    rule: { window: number; max: number },
  ): Promise<{ allowed: boolean; retryAfter: number | null }> {
    const waitMs = await takeFromWindow(
      'sign-in-library',
      key,
      Math.max(1, rule.max),
      Math.max(1, rule.window) * 1000,
      Date.now(),
    );
    return waitMs > 0
      ? { allowed: false, retryAfter: Math.ceil(waitMs / 1000) }
      : { allowed: true, retryAfter: null };
  },
};

/** Removes every count that has expired by `nowMs`; returns how many rows went. */
export async function sweepLimits(nowMs = Date.now(), db?: Database): Promise<number> {
  // The worker sweeps on its own connection (hub_app), which may call the function too.
  if (db) {
    const result = await db.execute<{ value: string }>(
      sql`select hub_limits.sweep(${nowMs}::bigint) as value`,
    );
    return Number(result.rows[0]?.value ?? 0);
  }
  return Number(await call<string>('select hub_limits.sweep($1::bigint) as value', [nowMs]));
}

/** Forgets every count. Refused by the database outside a test database. For tests only. */
export async function resetLimitStore(): Promise<void> {
  await call('select hub_limits.reset_for_tests() as value', []);
}
