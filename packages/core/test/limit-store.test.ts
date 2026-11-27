/**
 * Security review S-09 (change request 047): the limits on sign-in attempts, emails and API use
 * are counted in PostgreSQL, so a restart forgets nothing and every web process shares them.
 * A "web process" here is a fresh sign-in connection on the same database, as a second process
 * or a restarted one has.
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import {
  API_REQUESTS_PER_TOKEN,
  SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS,
  resetAttemptLimits,
  signInWait,
  takeTokenRequest,
} from '../src/index.js';
import { closeIdentity, configureIdentity } from '../src/identity/auth.js';
import { beginSignInAttempt, recordSignInFailure } from '../src/identity/attempts.js';
import { sweepLimits } from '../src/identity/limit-store.js';
import { createHarness, type Harness } from './fixtures.js';

let h: Harness;
const secret = randomBytes(32).toString('base64');

/** Starts a "web process": a new sign-in connection to the same database, with the same settings. */
function startProcess(): void {
  configureIdentity({ authUrl: h.tdb.authUrl, appUrl: 'http://localhost:3000', secret });
}

beforeAll(async () => {
  h = await createHarness();
  startProcess();
});
afterAll(async () => {
  await resetAttemptLimits();
  await closeIdentity();
  await h?.close();
});
beforeEach(() => resetAttemptLimits());

describe('S-09: limits are kept in the database', () => {
  it('a restarted web process still makes a guessed account wait', async () => {
    const email = `restart-${Date.now()}@example.test`;
    const address = '203.0.113.90';
    const now = Date.now();
    for (let i = 0; i < SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS.max; i += 1)
      await recordSignInFailure(email, address, now + i);
    expect(await signInWait(email, address, now + 10)).toBeGreaterThan(0);
    // The process restarts: a new connection, nothing in memory.
    await closeIdentity();
    startProcess();
    expect(await signInWait(email, address, now + 10)).toBeGreaterThan(0);
  });

  it('two web processes count together: guesses spread across them are all counted', async () => {
    const email = `spread-${Date.now()}@example.test`;
    const address = '203.0.113.91';
    const now = Date.now();
    // Process A takes three wrong passwords, process B the other two.
    for (let i = 0; i < 3; i += 1) await recordSignInFailure(email, address, now + i);
    startProcess();
    for (let i = 3; i < SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS.max; i += 1)
      await recordSignInFailure(email, address, now + i);
    expect(await signInWait(email, address, now + 10)).toBeGreaterThan(0);
  });

  it('two web processes share one API limit per token', async () => {
    const tokenId = `token-${Date.now()}`;
    const now = Date.now();
    for (let i = 0; i < API_REQUESTS_PER_TOKEN.max / 2; i += 1)
      expect((await takeTokenRequest(tokenId, now)).allowed).toBe(true);
    startProcess();
    for (let i = API_REQUESTS_PER_TOKEN.max / 2; i < API_REQUESTS_PER_TOKEN.max; i += 1)
      expect((await takeTokenRequest(tokenId, now)).allowed).toBe(true);
    const refused = await takeTokenRequest(tokenId, now + 1);
    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterSeconds).toBeGreaterThan(0);
    // The next window starts afresh.
    expect((await takeTokenRequest(tokenId, now + API_REQUESTS_PER_TOKEN.windowMs)).allowed).toBe(
      true,
    );
  });

  it('attempts sent at the same moment are counted one after another: only the free ones get through', async () => {
    const email = `together-${Date.now()}@example.test`;
    const address = '203.0.113.92';
    const now = Date.now();
    // Twice the free attempts at once, over several connections of the pool.
    const attempts = await Promise.all(
      Array.from({ length: 2 * SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS.max }, () =>
        beginSignInAttempt(email, address, now),
      ),
    );
    expect(attempts.filter((a) => a.waitSeconds === 0)).toHaveLength(
      SIGN_IN_FAILURES_PER_EMAIL_AND_ADDRESS.max,
    );
  });

  it('the database holds no email or address in clear, and the app cannot read the counts', async () => {
    const email = `private-${Date.now()}@example.test`;
    const address = '203.0.113.93';
    await recordSignInFailure(email, address);
    const owner = new pg.Client({ connectionString: h.tdb.ownerUrl });
    await owner.connect();
    try {
      const { rows } = await owner.query<{ row: string }>(
        `select row_to_json(h)::text as row from hub_limits.hits h`,
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const { row } of rows) {
        expect(row).not.toContain(email);
        expect(row).not.toContain(address);
      }
    } finally {
      await owner.end();
    }
    // hub_app and hub_auth may call the functions, never read or change the tables.
    for (const url of [h.tdb.appUrl, h.tdb.authUrl]) {
      const client = new pg.Client({ connectionString: url });
      await client.connect();
      try {
        await expect(client.query('select * from hub_limits.hits')).rejects.toThrow(
          /permission denied/,
        );
        await expect(client.query('delete from hub_limits.windows')).rejects.toThrow(
          /permission denied/,
        );
      } finally {
        await client.end();
      }
    }
  });

  it('expired counts are swept away', async () => {
    const email = `expired-${Date.now()}@example.test`;
    const long = Date.now() - 2 * 60 * 60_000;
    await recordSignInFailure(email, '203.0.113.94', long);
    expect(await sweepLimits()).toBeGreaterThanOrEqual(3);
    const owner = new pg.Client({ connectionString: h.tdb.ownerUrl });
    await owner.connect();
    try {
      const { rows } = await owner.query<{ n: string }>(
        'select count(*) as n from hub_limits.hits where expires_ms <= $1',
        [Date.now()],
      );
      expect(Number(rows[0]!.n)).toBe(0);
    } finally {
      await owner.end();
    }
  });
});
