/**
 * Security review proofs that need little set-up:
 *   S-05 the sign-in "next" address can still lead to another site;
 *   S-07 the migration role can switch off the audit log's guards and rewrite it (still true of
 *        the database; fixed by detecting it: the hourly copies and `npm run audit:verify`,
 *        packages/core/test/audit-copies.test.ts and scripts/tests/audit-verify.test.ts);
 *   S-10 anyone can add permanent rows to the platform audit log;
 *   S-13 (fixed) another organisation cannot read who paused an organisation's automations;
 *   S-17 (fixed) IPv6 forms of private addresses are refused by the connector address check.
 *
 * Each test shows the weakness as it is today and FAILS once the fix is applied; invert it then.
 * Runs on a test database of its own: npx vitest run --config scripts/readiness.vitest.config.ts
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { isNonPublicAddress } from '@hub/connectors';
import {
  closeIdentity,
  configureIdentity,
  FAILED_TOKEN_SIGN_INS_PER_ADDRESS,
  flushUnknownTokenRecords,
  newTokenSecret,
  recordFailedTokenSignIn,
  resetApiRateLimits,
  resolveAccessToken,
  tokenSignInsBlocked,
} from '@hub/core';
import { schema, withActor } from '@hub/db';
import { safeNext } from '../../apps/web/src/features/identity/form-state.js';
import { createHarness, type Harness } from '../../packages/core/test/fixtures.js';

let h: Harness;

beforeAll(async () => {
  h = await createHarness();
  // The limits are counted on the sign-in connection: this test database's, never the shared one.
  configureIdentity({
    authUrl: h.tdb.authUrl,
    appUrl: 'http://localhost:3000',
    secret: randomBytes(32).toString('base64'),
  });
});
afterAll(async () => {
  await resetApiRateLimits();
  await closeIdentity();
  await h?.close();
});

describe('S-05 sign-in next address', () => {
  it('S-05 fixed: a dot segment can no longer turn an address on the site into one for another site', () => {
    for (const crafted of ['/.//evil.example', '/..//evil.example', '/%2e//evil.example/x']) {
      expect(safeNext(crafted)).toBe('/');
      expect(new URL(safeNext(crafted), 'https://hub.example.com').host).toBe('hub.example.com');
    }
    // Ordinary paths still come through.
    expect(safeNext('/settings/audit?since=2026-11-01')).toBe('/settings/audit?since=2026-11-01');
  });
});

describe('S-07 audit log and the migration role', () => {
  it('S-07 still reproduces in the database (the fix detects it): hub_owner can drop the append-only guards and delete audit rows', async () => {
    const orgId = await h.createOrganisation({ name: 'WP-37 Audited Ltd' });
    await h.owner.query(
      `insert into audit_log (org_id, actor_kind, actor_id, action, resource_kind, result, details)
       values ($1, 'system', 'wp37', 'repo.view', 'repository', 'allowed', '{}')`,
      [orgId],
    );
    // The guards refuse the delete, even for the table's owner...
    await expect(h.owner.query(`delete from audit_log where org_id = $1`, [orgId])).rejects.toThrow(
      /append-only/,
    );
    // ...but the role that owns the table, which runs every migration, simply turns them off.
    await h.owner.query('drop trigger audit_log_append_only on audit_log');
    const removed = await h.owner.query(`delete from audit_log where org_id = $1`, [orgId]);
    expect(removed.rowCount).toBe(1);
  });
});

describe('S-10 unknown access tokens', () => {
  it('S-10 fixed: unknown tokens are limited when no address is known, and make one counted row per address a minute', async () => {
    await resetApiRateLimits();
    await flushUnknownTokenRecords();
    const before = (await h.auditRows({ action: 'token.use' })).length;
    let refused = 0;
    for (let i = 0; i < 40; i += 1) {
      if (!(await tokenSignInsBlocked(null)).allowed) {
        refused += 1;
        continue;
      }
      const result = await resolveAccessToken(h.db, newTokenSecret(), { address: null });
      expect(result.ok).toBe(false);
      await recordFailedTokenSignIn(null);
    }
    // The shared unknown address is held to the per-address limit...
    expect(refused).toBe(40 - FAILED_TOKEN_SIGN_INS_PER_ADDRESS.max);
    // ...and the platform audit log gains one row for it, with the count, not one per request.
    await flushUnknownTokenRecords();
    const added = (await h.auditRows({ action: 'token.use' })).slice(before);
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({
      org_id: null,
      result: 'denied',
      details: {
        reason: 'unknown',
        count: FAILED_TOKEN_SIGN_INS_PER_ADDRESS.max,
        address: 'unknown',
      },
    });
    // Another address gets its own row.
    await resolveAccessToken(h.db, newTokenSecret(), { address: '203.0.113.61' });
    await resolveAccessToken(h.db, newTokenSecret(), { address: '203.0.113.61' });
    await flushUnknownTokenRecords();
    const next = (await h.auditRows({ action: 'token.use' })).slice(before + 1);
    expect(next.map((r) => r.details)).toEqual([
      expect.objectContaining({ count: 2, address: '203.0.113.61' }),
    ]);
    await resetApiRateLimits();
  });
});

describe('S-13 organisation settings', () => {
  it('S-13 fixed: an organisation in the same portfolio cannot read who paused the automations, but still sees the directory fields', async () => {
    const owner = await h.createOrganisation({ name: 'WP-37 Portfolio Owner' });
    const member = await h.createOrganisation({ name: 'WP-37 Portfolio Member' });
    const ownerPerson = await h.createMember(owner, 'owner');
    const outsider = await h.createMember(member, 'viewer');
    const groupId = randomUUID();
    await h.owner.query(
      `insert into groups (id, owner_org_id, kind, name, created_by) values ($1, $2, 'portfolio', 'WP-37 fund', $3)`,
      [groupId, owner, ownerPerson.id],
    );
    await h.owner.query(
      `insert into group_members (group_id, org_id, status, invited_by) values ($1, $2, 'active', $3)`,
      [groupId, member, ownerPerson.id],
    );
    await h.owner.query(
      `insert into organization_settings (org_id, publisher_bio, automations_paused_at, automations_paused_by)
       values ($1, 'WP-37 publisher text', now(), $2)`,
      [owner, ownerPerson.id],
    );
    const seen = await withActor(h.db, outsider, (tx) =>
      tx
        .select()
        .from(schema.organizationSettings)
        .where(eq(schema.organizationSettings.orgId, owner)),
    );
    expect(seen).toEqual([]);
    // The directory fields are still there for it, and nothing else.
    const directory = await withActor(h.db, outsider, (tx) =>
      tx.execute(sql`select * from public.rls_organization_directory(${owner})`),
    );
    expect(directory.rows).toEqual([
      { industry_code: null, publisher_bio: 'WP-37 publisher text' },
    ]);
    // The organisation itself reads its own switch.
    const own = await withActor(h.db, ownerPerson, (tx) =>
      tx
        .select()
        .from(schema.organizationSettings)
        .where(eq(schema.organizationSettings.orgId, owner)),
    );
    expect(own[0]!.automationsPausedBy).toBe(ownerPerson.id);
  });
});

describe('S-17 connector address check', () => {
  it('S-17 fixed: 6to4, local NAT64, Teredo and written-out forms of private addresses are refused', () => {
    // 2002:7f00:0001:: carries 127.0.0.1; 2002:c0a8:0101:: carries 192.168.1.1;
    // 64:ff9b:1::a00:1 is a local-use NAT64 form of 10.0.0.1; 2001:0:… is Teredo;
    // the last two are 127.0.0.1 mapped, written out in full.
    for (const address of [
      '2002:7f00:1::',
      '2002:c0a8:101::1',
      '64:ff9b:1::a00:1',
      '2001:0:4136:e378:8000:63bf:3fff:fdd2',
      '0:0:0:0:0:ffff:7f00:1',
      '::ffff:0:127.0.0.1',
    ])
      expect(isNonPublicAddress(address), address).toBe(true);
    // The plain forms are refused, as before.
    for (const address of ['127.0.0.1', '192.168.1.1', '::ffff:10.0.0.1'])
      expect(isNonPublicAddress(address)).toBe(true);
    // A 6to4 address carrying a public address is public.
    expect(isNonPublicAddress('2002:5db8:d70e::1')).toBe(false);
  });
});
