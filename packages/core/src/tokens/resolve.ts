/**
 * Resolving a bearer token into an actor, before the request has one. The lookup runs inside
 * withTokenResolution (C8), the only way to read access_tokens without an organisation. It checks
 * the token is known, not revoked or expired, that its person is still a member, and for an AI
 * agent that the agent is still enabled. The caller then acts through withActor with the actor
 * and scopes returned here, so every service still decides with C7 and row-level security.
 *
 * A refused token whose organisation is known is audited afterwards in that organisation, as the
 * system actor `token-resolver`. A secret that matches no token has no organisation: it is
 * recorded as one platform-level audit row (no organisation, readable by operators) through the
 * database helper rls_audit_unknown_token, the only platform audit write hub_app can make
 * (change request 018). A malformed secret is not recorded: it names no token at all.
 */
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import { TOKEN_SCOPES, type Actor, type TokenScope } from '@hub/contracts';
import { schema, withActor, withTokenResolution, type Database } from '@hub/db';
import { recordAudit } from '../audit/index.js';
import { hashTokenSecret, looksLikeTokenSecret, tokenPrefixOf } from './secret.js';

/** The system actor that records refused tokens. */
export const TOKEN_RESOLVER_ACTOR_ID = 'token-resolver';
/** How often a token's last use is written, at most. */
export const LAST_USED_PRECISION_MS = 60_000;

/** Why a token was refused. Recorded in the audit log; never shown beyond "not valid". */
export const TOKEN_REFUSALS = [
  'malformed',
  'unknown',
  'revoked',
  'expired',
  'not-a-member',
  'agent-disabled',
] as const;
export type TokenRefusal = (typeof TOKEN_REFUSALS)[number];

/** Who a valid token acts as. */
export interface TokenCaller {
  tokenId: string;
  /** The actor every service is called with: the person, or the agent and its person. */
  actor: Actor;
  /** Pass to every service as tokenScopes. */
  scopes: TokenScope[];
  holderKind: 'user' | 'agent';
  /** The person behind the token. */
  userId: string;
}

export type TokenResolution =
  | { ok: true; caller: TokenCaller }
  | { ok: false; reason: TokenRefusal; tokenId?: string; orgId?: string };

interface Lookup {
  resolution: TokenResolution;
}

async function lookUp(db: Database, secret: string, now: Date): Promise<Lookup> {
  return withTokenResolution(db, async (tx) => {
    const t = schema.accessTokens;
    const [row] = await tx
      .select()
      .from(t)
      .where(eq(t.tokenHash, hashTokenSecret(secret)))
      .limit(1);
    if (!row) return { resolution: { ok: false, reason: 'unknown' } };
    const refuse = (reason: TokenRefusal): Lookup => ({
      resolution: { ok: false, reason, tokenId: row.id, orgId: row.orgId },
    });
    if (row.revokedAt) return refuse('revoked');
    if (row.expiresAt && new Date(row.expiresAt).getTime() <= now.getTime())
      return refuse('expired');

    const person = row.holderKind === 'agent' ? row.onBehalfOf : row.userId;
    if (!person) return refuse('not-a-member');
    const m = schema.member;
    const [membership] = await tx
      .select({ id: m.id })
      .from(m)
      .where(and(eq(m.organizationId, row.orgId), eq(m.userId, person)))
      .limit(1);
    if (!membership) return refuse('not-a-member');

    let actor: Actor = { kind: 'user', id: person, orgId: row.orgId };
    if (row.holderKind === 'agent') {
      const a = schema.agentAccounts;
      const [agent] = row.agentId
        ? await tx
            .select({ id: a.id })
            .from(a)
            .where(and(eq(a.id, row.agentId), eq(a.orgId, row.orgId), isNull(a.disabledAt)))
            .limit(1)
        : [];
      if (!agent) return refuse('agent-disabled');
      actor = { kind: 'agent', id: agent.id, orgId: row.orgId, onBehalfOf: person };
    }

    const stale = new Date(now.getTime() - LAST_USED_PRECISION_MS).toISOString();
    await tx
      .update(t)
      .set({ lastUsedAt: now.toISOString() })
      .where(and(eq(t.id, row.id), or(isNull(t.lastUsedAt), lt(t.lastUsedAt, stale))));

    return {
      resolution: {
        ok: true,
        caller: {
          tokenId: row.id,
          actor,
          scopes: TOKEN_SCOPES.filter((s) => row.scopes.includes(s)),
          holderKind: row.holderKind === 'agent' ? 'agent' : 'user',
          userId: person,
        },
      },
    };
  });
}

/**
 * Resolves a bearer token's secret. Refused tokens whose organisation is known are written to
 * that organisation's audit log as denied `token.use`, in a separate transaction; a secret that
 * matches no token is written to the platform audit log (operators only).
 */
export async function resolveAccessToken(
  db: Database,
  secret: string,
  options: { now?: Date } = {},
): Promise<TokenResolution> {
  if (!looksLikeTokenSecret(secret)) return { ok: false, reason: 'malformed' };
  const { resolution } = await lookUp(db, secret, options.now ?? new Date());
  if (!resolution.ok && resolution.reason === 'unknown') {
    try {
      await withTokenResolution(db, (tx) =>
        tx.execute(
          sql`select public.rls_audit_unknown_token(${hashTokenSecret(secret)}, ${tokenPrefixOf(secret)})`,
        ),
      );
    } catch {
      // A token with this secret was made meanwhile; the refusal stands without a record.
    }
  }
  if (!resolution.ok && resolution.orgId && resolution.tokenId) {
    const actor: Actor = { kind: 'system', id: TOKEN_RESOLVER_ACTOR_ID, orgId: resolution.orgId };
    try {
      await withActor(db, actor, (tx) =>
        recordAudit(tx, {
          actor,
          action: 'token.use',
          resourceKind: 'token',
          resourceId: resolution.tokenId,
          result: 'denied',
          details: { reason: resolution.reason },
        }),
      );
    } catch {
      // The organisation is gone (its tokens with it); there is nowhere to record the refusal.
    }
  }
  return resolution;
}
