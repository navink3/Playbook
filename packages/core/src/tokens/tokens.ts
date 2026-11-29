/**
 * Access tokens and AI agent accounts (token scopes, agents-ceiling, Access). A token lets a
 * program or an AI tool act through the API as a person, or as an AI agent working for a person, in
 * one organisation and within its scopes. Tokens are hashed at rest and can be revoked; disabling
 * an agent revokes its tokens.
 *
 * Who may do what:
 * - Everyone in the organisation manages their own tokens (token.manage-own), including tokens
 *   for an AI agent that then works for them. Owners and admins (agent.manage) also see and
 *   revoke everyone's tokens, for example when someone leaves.
 * - Owners and admins create and disable AI agents (agent.manage). Everyone sees the list.
 * - AI agents can do none of this (AGENT_FORBIDDEN).
 */
import { and, asc, desc, eq, isNull, or } from 'drizzle-orm';
import {
  AGENT_TOKEN_SCOPES,
  PlaybookError,
  TOKEN_SCOPES,
  validationError,
  type Actor,
  type OrgRole,
  type TokenScope,
  type ValidationIssue,
} from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import { can, type AccessResource } from '../access/index.js';
import { defineService } from '../service/index.js';
import { hashTokenSecret, newTokenSecret, tokenPrefixOf } from './secret.js';

type TokenRow = typeof schema.accessTokens.$inferSelect;
type AgentRow = typeof schema.agentAccounts.$inferSelect;

/** An access token as people see it. The secret is never stored or shown again. */
export interface AccessToken {
  id: string;
  name: string;
  /** The first characters of the secret, to recognise it. */
  prefix: string;
  scopes: TokenScope[];
  /** user: acts as the person. agent: an AI agent acting for the person. */
  holderKind: 'user' | 'agent';
  /** For agent tokens: the AI agent. */
  agentId?: string;
  /** The person behind the token: its holder, or the person the agent acts for. */
  userId: string;
  expiresAt?: string;
  lastUsedAt?: string;
  createdAt: string;
}

/** A new token and its secret. The secret is shown this once. */
export interface CreatedToken {
  token: AccessToken;
  secret: string;
}

/** An AI agent account: works for a named person, never above its role ceiling. */
export interface AgentAccount {
  id: string;
  name: string;
  description?: string;
  roleCeiling: OrgRole;
  createdBy: string;
  createdAt: string;
  disabledAt?: string;
}

/** The roles an AI agent can be given as its ceiling (AgentCreate). */
export const AGENT_ROLE_CEILINGS = ['editor', 'viewer'] as const;
/** The longest name a token or an AI agent may have. */
export const MAX_ACCESS_NAME_LENGTH = 100;

export interface CreateTokenInput {
  organizationId: string;
  name: string;
  scopes: TokenScope[];
  /** Makes a token for this AI agent, working for the person creating it. */
  agentId?: string;
  /** When the token stops working. Left out, it works until it is revoked. */
  expiresAt?: string;
}

export interface CreateAgentInput {
  organizationId: string;
  name: string;
  description?: string;
  roleCeiling?: (typeof AGENT_ROLE_CEILINGS)[number];
}

interface OrganisationAccessResource extends AccessResource {
  kind: 'organization';
  orgId: string;
}

interface TokenResource extends AccessResource {
  kind: 'token';
  orgId: string;
  row: TokenRow;
}

interface AgentResource extends AccessResource {
  kind: 'agent';
  orgId: string;
  row: AgentRow;
}

const UUID = { type: 'string', format: 'uuid' } as const;
const ORGANISATION_ID = { type: 'string', minLength: 1, maxLength: 100 } as const;
const NAME = { type: 'string', minLength: 1, maxLength: MAX_ACCESS_NAME_LENGTH, pattern: '\\S' };

function iso(value: string): string {
  return new Date(value).toISOString();
}

function toToken(row: TokenRow): AccessToken {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scopes: TOKEN_SCOPES.filter((s) => row.scopes.includes(s)),
    holderKind: row.holderKind === 'agent' ? 'agent' : 'user',
    ...(row.agentId ? { agentId: row.agentId } : {}),
    userId: (row.holderKind === 'agent' ? row.onBehalfOf : row.userId) ?? '',
    ...(row.expiresAt ? { expiresAt: iso(row.expiresAt) } : {}),
    ...(row.lastUsedAt ? { lastUsedAt: iso(row.lastUsedAt) } : {}),
    createdAt: iso(row.createdAt),
  };
}

function toAgent(row: AgentRow): AgentAccount {
  return {
    id: row.id,
    name: row.name,
    ...(row.description ? { description: row.description } : {}),
    roleCeiling: row.roleCeiling,
    createdBy: row.createdBy,
    createdAt: iso(row.createdAt),
    ...(row.disabledAt ? { disabledAt: iso(row.disabledAt) } : {}),
  };
}

/** The person behind an actor: the person, or for an agent the person it acts for. */
function personOf(actor: Actor): string {
  if (actor.kind === 'user') return actor.id;
  if (actor.kind === 'agent' && actor.onBehalfOf) return actor.onBehalfOf;
  throw new PlaybookError('FORBIDDEN');
}

/**
 * The actor's own organisation, read through row-level security. Tokens and agents live inside
 * one organisation, so any other organisation is NOT_FOUND.
 */
async function ownOrganisation(
  tx: Transaction,
  actor: Actor,
  organizationId: string,
): Promise<OrganisationAccessResource | null> {
  if (organizationId !== actor.orgId) return null;
  const [row] = await tx
    .select({ id: schema.organization.id })
    .from(schema.organization)
    .where(eq(schema.organization.id, organizationId))
    .limit(1);
  return row ? { kind: 'organization', id: row.id, orgId: row.id } : null;
}

/** Whether the actor may see and revoke everyone's tokens: owners and admins (agent.manage). */
async function managesEveryonesTokens(
  tx: Transaction,
  actor: Actor,
  resource: AccessResource,
): Promise<boolean> {
  return (await can(tx, actor, 'agent.manage', resource)).allowed;
}

function ownTokenCondition(person: string) {
  const t = schema.accessTokens;
  return or(
    and(eq(t.holderKind, 'user'), eq(t.userId, person)),
    and(eq(t.holderKind, 'agent'), eq(t.onBehalfOf, person)),
  );
}

async function enabledAgent(
  tx: Transaction,
  orgId: string,
  agentId: string,
): Promise<AgentRow | null> {
  const a = schema.agentAccounts;
  const [row] = await tx
    .select()
    .from(a)
    .where(and(eq(a.id, agentId), eq(a.orgId, orgId), isNull(a.disabledAt)))
    .limit(1);
  return row ?? null;
}

// ------------------------------------------------------------ tokens

/**
 * Creates an access token for the person, or for an AI agent working for the person. The secret
 * is returned once and only its hash is stored. An agent's token never holds the admin scope.
 */
export const createToken = defineService<
  CreateTokenInput,
  OrganisationAccessResource,
  CreatedToken
>({
  action: 'token.manage-own',
  resourceKind: 'token',
  input: {
    type: 'object',
    required: ['organizationId', 'name', 'scopes'],
    additionalProperties: false,
    properties: {
      organizationId: ORGANISATION_ID,
      name: NAME,
      scopes: {
        type: 'array',
        minItems: 1,
        maxItems: TOKEN_SCOPES.length,
        uniqueItems: true,
        items: { enum: [...TOKEN_SCOPES] },
      },
      agentId: UUID,
      expiresAt: { type: 'string', format: 'date-time' },
    },
  },
  load: (tx, input, actor) => ownOrganisation(tx, actor, input.organizationId),
  act: async ({ tx, actor, input, resource }) => {
    const issues: ValidationIssue[] = [];
    const person = personOf(actor);
    let agent: AgentRow | null = null;
    if (input.agentId !== undefined) {
      agent = await enabledAgent(tx, resource.orgId, input.agentId);
      if (!agent)
        issues.push({
          field: '/agentId',
          code: 'invalid-reference',
          message: 'This AI agent does not exist in your organisation, or has been turned off.',
        });
      input.scopes.forEach((scope, i) => {
        if (!AGENT_TOKEN_SCOPES.includes(scope))
          issues.push({
            field: `/scopes/${i}`,
            code: 'not-an-option',
            message: 'An AI agent cannot be given the admin scope.',
          });
      });
    }
    if (input.expiresAt !== undefined && new Date(input.expiresAt).getTime() <= Date.now())
      issues.push({
        field: '/expiresAt',
        code: 'out-of-range',
        message: 'Choose a date in the future.',
      });
    if (issues.length > 0) throw validationError(issues);

    const secret = newTokenSecret();
    const [row] = await tx
      .insert(schema.accessTokens)
      .values({
        orgId: resource.orgId,
        holderKind: agent ? 'agent' : 'user',
        userId: agent ? null : person,
        agentId: agent?.id ?? null,
        onBehalfOf: agent ? person : null,
        name: input.name.trim(),
        tokenHash: hashTokenSecret(secret),
        prefix: tokenPrefixOf(secret),
        scopes: TOKEN_SCOPES.filter((s) => input.scopes.includes(s)),
        expiresAt: input.expiresAt ? new Date(input.expiresAt).toISOString() : null,
      })
      .returning();
    return { token: toToken(row!), secret };
  },
  auditDetails: (out) => ({
    tokenId: out.token.id,
    holderKind: out.token.holderKind,
    ...(out.token.agentId ? { agentId: out.token.agentId } : {}),
    scopes: out.token.scopes,
  }),
});

/**
 * The organisation's access tokens that have not been revoked, newest first: the person's own,
 * or for owners and admins everyone's.
 */
export const listTokens = defineService<
  { organizationId: string },
  OrganisationAccessResource,
  AccessToken[]
>({
  action: 'token.manage-own',
  resourceKind: 'token',
  input: {
    type: 'object',
    required: ['organizationId'],
    additionalProperties: false,
    properties: { organizationId: ORGANISATION_ID },
  },
  load: (tx, input, actor) => ownOrganisation(tx, actor, input.organizationId),
  act: async ({ tx, actor, resource }) => {
    const t = schema.accessTokens;
    const everyone = await managesEveryonesTokens(tx, actor, resource);
    const rows = await tx
      .select()
      .from(t)
      .where(
        and(
          eq(t.orgId, resource.orgId),
          isNull(t.revokedAt),
          ...(everyone ? [] : [ownTokenCondition(personOf(actor))]),
        ),
      )
      .orderBy(desc(t.createdAt), asc(t.id));
    return rows.map(toToken);
  },
});

/**
 * Revokes an access token at once. People revoke their own; owners and admins anyone's. A token
 * someone else holds, for anyone else, is NOT_FOUND, as is one already revoked.
 */
export const revokeToken = defineService<
  { organizationId: string; tokenId: string },
  TokenResource,
  AccessToken
>({
  action: 'token.manage-own',
  input: {
    type: 'object',
    required: ['organizationId', 'tokenId'],
    additionalProperties: false,
    properties: { organizationId: ORGANISATION_ID, tokenId: { type: 'string', maxLength: 100 } },
  },
  load: async (tx, input, actor) => {
    if (input.organizationId !== actor.orgId) return null;
    const t = schema.accessTokens;
    const [row] = await tx
      .select()
      .from(t)
      .where(and(eq(t.id, input.tokenId), eq(t.orgId, input.organizationId), isNull(t.revokedAt)))
      .limit(1);
    if (!row) return null;
    const owner = (row.holderKind === 'agent' ? row.onBehalfOf : row.userId) ?? undefined;
    return {
      kind: 'token',
      id: row.id,
      orgId: row.orgId,
      ...(owner ? { ownedBy: owner } : {}),
      row,
    };
  },
  act: async ({ tx, actor, resource }) => {
    const own = resource.ownedBy !== undefined && resource.ownedBy === personOf(actor);
    if (!own && !(await managesEveryonesTokens(tx, actor, resource)))
      throw new PlaybookError('NOT_FOUND', { cause: { reason: 'Another person’s access token.' } });
    const [row] = await tx
      .update(schema.accessTokens)
      .set({ revokedAt: new Date().toISOString() })
      .where(eq(schema.accessTokens.id, resource.id))
      .returning();
    return toToken(row!);
  },
  auditDetails: (out) => ({ tokenId: out.id, holderKind: out.holderKind }),
});

// ------------------------------------------------------------ AI agents

/** Creates an AI agent account. Its role ceiling is editor (the default) or viewer. */
export const createAgent = defineService<
  CreateAgentInput,
  OrganisationAccessResource,
  AgentAccount
>({
  action: 'agent.manage',
  resourceKind: 'agent',
  input: {
    type: 'object',
    required: ['organizationId', 'name'],
    additionalProperties: false,
    properties: {
      organizationId: ORGANISATION_ID,
      name: NAME,
      description: { type: 'string', maxLength: 500 },
      roleCeiling: { enum: [...AGENT_ROLE_CEILINGS] },
    },
  },
  load: (tx, input, actor) => ownOrganisation(tx, actor, input.organizationId),
  act: async ({ tx, actor, input, resource }) => {
    const [row] = await tx
      .insert(schema.agentAccounts)
      .values({
        orgId: resource.orgId,
        name: input.name.trim(),
        description: input.description?.trim() || null,
        roleCeiling: input.roleCeiling ?? 'editor',
        createdBy: personOf(actor),
      })
      .returning();
    return toAgent(row!);
  },
  auditDetails: (out) => ({ agentId: out.id, roleCeiling: out.roleCeiling }),
});

/** The organisation's AI agents, by name, including those turned off. */
export const listAgents = defineService<
  { organizationId: string },
  OrganisationAccessResource,
  AgentAccount[]
>({
  action: 'member.view',
  resourceKind: 'agent',
  input: {
    type: 'object',
    required: ['organizationId'],
    additionalProperties: false,
    properties: { organizationId: ORGANISATION_ID },
  },
  load: (tx, input, actor) => ownOrganisation(tx, actor, input.organizationId),
  act: async ({ tx, resource }) => {
    const a = schema.agentAccounts;
    const rows = await tx
      .select()
      .from(a)
      .where(eq(a.orgId, resource.orgId))
      .orderBy(asc(a.name), asc(a.id));
    return rows.map(toAgent);
  },
});

/** Turns an AI agent off and revokes every one of its tokens. Doing it again changes nothing. */
export const disableAgent = defineService<
  { organizationId: string; agentId: string },
  AgentResource,
  { agent: AgentAccount; revokedTokens: number }
>({
  action: 'agent.manage',
  input: {
    type: 'object',
    required: ['organizationId', 'agentId'],
    additionalProperties: false,
    properties: { organizationId: ORGANISATION_ID, agentId: { type: 'string', maxLength: 100 } },
  },
  load: async (tx, input, actor) => {
    if (input.organizationId !== actor.orgId) return null;
    const a = schema.agentAccounts;
    const [row] = await tx
      .select()
      .from(a)
      .where(and(eq(a.id, input.agentId), eq(a.orgId, input.organizationId)))
      .limit(1);
    return row ? { kind: 'agent', id: row.id, orgId: row.orgId, row } : null;
  },
  act: async ({ tx, resource }) => {
    const now = new Date().toISOString();
    const a = schema.agentAccounts;
    const [row] = resource.row.disabledAt
      ? [resource.row]
      : await tx.update(a).set({ disabledAt: now }).where(eq(a.id, resource.id)).returning();
    const t = schema.accessTokens;
    const revoked = await tx
      .update(t)
      .set({ revokedAt: now })
      .where(and(eq(t.agentId, resource.id), isNull(t.revokedAt)))
      .returning({ id: t.id });
    return { agent: toAgent(row!), revokedTokens: revoked.length };
  },
  auditDetails: (out) => ({ agentId: out.agent.id, revokedTokens: out.revokedTokens }),
});
