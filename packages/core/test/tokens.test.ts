/**
 * core/tokens: access tokens and AI agent accounts, against real PostgreSQL as hub_app. Tokens
 * through the REST API are tested in apps/web/src/api.
 */
import { randomBytes } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Actor } from '@playbook/contracts';
import { withActor } from '@playbook/db';
import {
  createAgent,
  createToken,
  disableAgent,
  flushUnknownTokenRecords,
  hashTokenSecret,
  listAgents,
  listTokens,
  resolveAccessToken,
  revokeToken,
  TOKEN_RESOLVER_ACTOR_ID,
} from '../src/index.js';
import { createHarness, expectPlaybookError, type Harness } from './fixtures.js';

let h: Harness;
let orgId: string;
let otherOrgId: string;
let owner: Actor;
let editor: Actor;
let viewer: Actor;
let outsider: Actor;

beforeAll(async () => {
  h = await createHarness();
  orgId = await h.createOrganisation();
  otherOrgId = await h.createOrganisation();
  owner = await h.createMember(orgId, 'owner');
  editor = await h.createMember(orgId, 'editor');
  viewer = await h.createMember(orgId, 'viewer');
  outsider = await h.createMember(otherOrgId, 'owner');
});

afterAll(async () => {
  await h.close();
});

describe('core/tokens', () => {
  it('creates a personal token whose secret is stored only as its hash, and resolves it', async () => {
    const created = await createToken(h.db, editor, {
      organizationId: orgId,
      name: 'Reporting script',
      scopes: ['write', 'read'],
    });
    expect(created.secret).toMatch(/^hub_[A-Za-z0-9_-]{43}$/);
    expect(created.token).toMatchObject({
      name: 'Reporting script',
      holderKind: 'user',
      userId: editor.id,
      scopes: ['read', 'write'],
      prefix: created.secret.slice(0, 12),
    });
    const stored = await h.owner.query(
      `select token_hash, prefix from access_tokens where id = $1`,
      [created.token.id],
    );
    expect(stored.rows[0].token_hash).toBe(hashTokenSecret(created.secret));
    const all = JSON.stringify((await h.owner.query(`select * from access_tokens`)).rows);
    expect(all).not.toContain(created.secret);

    const resolved = await resolveAccessToken(h.db, created.secret);
    expect(resolved).toEqual({
      ok: true,
      caller: {
        tokenId: created.token.id,
        actor: { kind: 'user', id: editor.id, orgId },
        scopes: ['read', 'write'],
        holderKind: 'user',
        userId: editor.id,
      },
    });
    const used = await h.owner.query(`select last_used_at from access_tokens where id = $1`, [
      created.token.id,
    ]);
    expect(used.rows[0].last_used_at).not.toBeNull();
  });

  it('refuses malformed, unknown, revoked and expired tokens, and audits refusals in the organisation', async () => {
    expect(await resolveAccessToken(h.db, 'not a token')).toEqual({
      ok: false,
      reason: 'malformed',
    });
    expect(await resolveAccessToken(h.db, `hub_${'A'.repeat(43)}`)).toEqual({
      ok: false,
      reason: 'unknown',
    });

    const created = await createToken(h.db, viewer, {
      organizationId: orgId,
      name: 'Short lived',
      scopes: ['read'],
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    });
    const later = new Date(Date.now() + 120_000);
    expect(await resolveAccessToken(h.db, created.secret, { now: later })).toMatchObject({
      ok: false,
      reason: 'expired',
    });
    await revokeToken(h.db, viewer, { organizationId: orgId, tokenId: created.token.id });
    expect(await resolveAccessToken(h.db, created.secret)).toMatchObject({
      ok: false,
      reason: 'revoked',
    });
    const audit = await h.auditRows({ action: 'token.use' });
    expect(audit.filter((r) => r.resource_id === created.token.id)).toEqual([
      expect.objectContaining({
        org_id: orgId,
        actor_kind: 'system',
        actor_id: TOKEN_RESOLVER_ACTOR_ID,
        result: 'denied',
        details: { reason: 'expired' },
      }),
      expect.objectContaining({ result: 'denied', details: { reason: 'revoked' } }),
    ]);
  });

  it('a secret that matches no token is recorded in the platform audit log, which only operators read', async () => {
    const secret = `hub_${randomBytes(32).toString('base64url')}`;
    expect(await resolveAccessToken(h.db, secret, { address: '192.0.2.18' })).toEqual({
      ok: false,
      reason: 'unknown',
    });
    // Unknown tokens are counted per address for a minute, then written.
    await flushUnknownTokenRecords();
    const prefix = secret.slice(0, 12);
    const rows = (await h.auditRows({ action: 'token.use' })).filter(
      (r) => (r.details as { prefix?: string }).prefix === prefix,
    );
    expect(rows).toEqual([
      expect.objectContaining({
        org_id: null,
        actor_kind: 'system',
        actor_id: TOKEN_RESOLVER_ACTOR_ID,
        resource_id: null,
        result: 'denied',
        details: { reason: 'unknown', prefix, count: 1, address: '192.0.2.18' },
      }),
    ]);
    // Nothing of the secret beyond its prefix is kept.
    expect(JSON.stringify(rows)).not.toContain(secret.slice(12));
    // A malformed secret names no token and is not recorded.
    const count = (await h.auditRows({ action: 'token.use' })).length;
    await resolveAccessToken(h.db, 'hub_short');
    await flushUnknownTokenRecords();
    expect((await h.auditRows({ action: 'token.use' })).length).toBe(count);

    // Operators read the row; a company's owner does not.
    const operatorOrg = await h.createOrganisation({ operator: true });
    const operator = await h.createMember(operatorOrg, 'owner');
    const platform = (actor: Actor) =>
      withActor(h.db, actor, async (tx) =>
        (
          await tx.execute<{ prefix: string }>(
            sql`select details->>'prefix' as prefix from audit_log where org_id is null`,
          )
        ).rows.map((r) => r.prefix),
      );
    expect(await platform(operator)).toContain(prefix);
    expect(await platform(owner)).toEqual([]);
  });

  it('refuses an expiry in the past and an unknown agent, listing every problem', async () => {
    const error = await expectPlaybookError(
      createToken(h.db, editor, {
        organizationId: orgId,
        name: 'Bad',
        scopes: ['read', 'admin'],
        agentId: '00000000-0000-4000-8000-000000000000',
        expiresAt: '2020-01-01T00:00:00Z',
      }),
      'VALIDATION_FAILED',
    );
    expect(error.details?.issues?.map((i) => i.field)).toEqual([
      '/agentId',
      '/scopes/1',
      '/expiresAt',
    ]);
  });

  it('agent accounts: owners and admins create and disable them; agent tokens act for the person and never hold admin', async () => {
    await expectPlaybookError(
      createAgent(h.db, editor, { organizationId: orgId, name: 'Not mine to make' }),
      'FORBIDDEN',
    );
    const agent = await createAgent(h.db, owner, {
      organizationId: orgId,
      name: 'Coding assistant',
      description: 'Drafts playbooks',
    });
    expect(agent).toMatchObject({
      name: 'Coding assistant',
      roleCeiling: 'editor',
      createdBy: owner.id,
    });
    expect((await listAgents(h.db, viewer, { organizationId: orgId })).map((a) => a.id)).toContain(
      agent.id,
    );

    const refused = await expectPlaybookError(
      createToken(h.db, editor, {
        organizationId: orgId,
        name: 'Agent with admin',
        scopes: ['read', 'admin'],
        agentId: agent.id,
      }),
      'VALIDATION_FAILED',
    );
    expect(refused.details?.issues?.[0]).toMatchObject({
      field: '/scopes/1',
      code: 'not-an-option',
    });

    const created = await createToken(h.db, editor, {
      organizationId: orgId,
      name: 'Coding assistant for me',
      scopes: ['read', 'write'],
      agentId: agent.id,
    });
    expect(created.token).toMatchObject({
      holderKind: 'agent',
      agentId: agent.id,
      userId: editor.id,
    });
    const resolved = await resolveAccessToken(h.db, created.secret);
    expect(resolved).toMatchObject({
      ok: true,
      caller: { actor: { kind: 'agent', id: agent.id, orgId, onBehalfOf: editor.id } },
    });

    const agentActor: Actor = { kind: 'agent', id: agent.id, orgId, onBehalfOf: editor.id };
    await expectPlaybookError(
      createToken(h.db, agentActor, { organizationId: orgId, name: 'Mine', scopes: ['read'] }),
      'AGENT_NOT_ALLOWED',
    );

    const disabled = await disableAgent(h.db, owner, { organizationId: orgId, agentId: agent.id });
    expect(disabled.revokedTokens).toBe(1);
    expect(disabled.agent.disabledAt).toBeDefined();
    expect(await resolveAccessToken(h.db, created.secret)).toMatchObject({
      ok: false,
      reason: 'revoked',
    });
  });

  it('people see and revoke their own tokens; owners see and revoke everyone’s; other organisations see nothing', async () => {
    const mine = await createToken(h.db, viewer, {
      organizationId: orgId,
      name: 'Viewer token',
      scopes: ['read'],
    });
    const editors = await createToken(h.db, editor, {
      organizationId: orgId,
      name: 'Editor token',
      scopes: ['read'],
    });
    const viewerList = await listTokens(h.db, viewer, { organizationId: orgId });
    expect(viewerList.map((t) => t.id)).toContain(mine.token.id);
    expect(viewerList.map((t) => t.id)).not.toContain(editors.token.id);
    const ownerList = await listTokens(h.db, owner, { organizationId: orgId });
    expect(ownerList.map((t) => t.id)).toEqual(
      expect.arrayContaining([mine.token.id, editors.token.id]),
    );

    await expectPlaybookError(
      revokeToken(h.db, viewer, { organizationId: orgId, tokenId: editors.token.id }),
      'NOT_FOUND',
    );
    await expectPlaybookError(listTokens(h.db, outsider, { organizationId: orgId }), 'NOT_FOUND');
    await expectPlaybookError(
      revokeToken(h.db, outsider, { organizationId: orgId, tokenId: mine.token.id }),
      'NOT_FOUND',
    );
    await expectPlaybookError(listAgents(h.db, outsider, { organizationId: orgId }), 'NOT_FOUND');
    await revokeToken(h.db, owner, { organizationId: orgId, tokenId: editors.token.id });
    expect(await resolveAccessToken(h.db, editors.secret)).toMatchObject({ reason: 'revoked' });
  });

  it('a token stops working when its person leaves the organisation', async () => {
    const leaver = await h.createMember(orgId, 'editor');
    const created = await createToken(h.db, leaver, {
      organizationId: orgId,
      name: 'Leaving soon',
      scopes: ['read'],
    });
    await h.owner.query(`delete from member where organization_id = $1 and user_id = $2`, [
      orgId,
      leaver.id,
    ]);
    expect(await resolveAccessToken(h.db, created.secret)).toMatchObject({
      ok: false,
      reason: 'not-a-member',
    });
  });
});
