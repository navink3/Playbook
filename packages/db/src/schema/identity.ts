/**
 * People, organisations, groups, agents and tokens.
 * The first seven tables follow Better Auth's core and organization-plugin schema (WP-07).
 */
import {
  boolean,
  index,
  integer,
  numeric,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from 'drizzle-orm/pg-core';
import {
  actorKind,
  createdAt,
  groupKind,
  groupMemberStatus,
  id,
  orgRole,
  publisherStatus,
  ref,
  ts,
  updatedAt,
} from './_common.js';

export const user = pgTable('user', {
  id: id(),
  name: text('name').notNull(),
  email: text('email').notNull().unique(),
  emailVerified: boolean('email_verified').notNull().default(false),
  image: text('image'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const session = pgTable(
  'session',
  {
    id: id(),
    userId: ref('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    token: text('token').notNull().unique(),
    expiresAt: ts('expires_at').notNull(),
    ipAddress: text('ip_address'),
    userAgent: text('user_agent'),
    activeOrganizationId: ref('active_organization_id'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('session_user_idx').on(t.userId)],
);

export const account = pgTable(
  'account',
  {
    id: id(),
    userId: ref('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    accountId: text('account_id').notNull(),
    providerId: text('provider_id').notNull(),
    accessToken: text('access_token'),
    refreshToken: text('refresh_token'),
    idToken: text('id_token'),
    accessTokenExpiresAt: ts('access_token_expires_at'),
    refreshTokenExpiresAt: ts('refresh_token_expires_at'),
    scope: text('scope'),
    password: text('password'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('account_user_idx').on(t.userId)],
);

export const verification = pgTable('verification', {
  id: id(),
  identifier: text('identifier').notNull(),
  value: text('value').notNull(),
  expiresAt: ts('expires_at').notNull(),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

export const organization = pgTable('organization', {
  id: id(),
  name: text('name').notNull(),
  slug: text('slug').notNull().unique(),
  logo: text('logo'),
  metadata: text('metadata'),
  createdAt: createdAt(),
});

export const member = pgTable(
  'member',
  {
    id: id(),
    organizationId: ref('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    userId: ref('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: orgRole('role').notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('member_org_user_uq').on(t.organizationId, t.userId),
    index('member_user_idx').on(t.userId),
  ],
);

export const invitation = pgTable(
  'invitation',
  {
    id: id(),
    organizationId: ref('organization_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    email: text('email').notNull(),
    role: orgRole('role').notNull(),
    status: text('status').notNull().default('pending'),
    expiresAt: ts('expires_at').notNull(),
    inviterId: ref('inviter_id')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [
    index('invitation_org_idx').on(t.organizationId),
    index('invitation_email_idx').on(t.email),
  ],
);

/**
 * Settings the organisation edits itself, read and written by the organisation only (security
 * review S-13), since the row holds who paused its automations and when. Its directory fields
 * (industry, publisher text) are read by others through rls_organization_directory.
 */
export const organizationSettings = pgTable('organization_settings', {
  orgId: ref('org_id')
    .primaryKey()
    .references(() => organization.id, { onDelete: 'cascade' }),
  industryCode: text('industry_code'),
  publisherBio: text('publisher_bio'),
  /**
   * The organisation's pause switch for its automations (change request 027): while set, no live
   * run starts and runs under way stop before their next step. Each automation keeps its own
   * state, so turning it off leaves every automation as it was.
   */
  automationsPausedAt: ts('automations_paused_at'),
  automationsPausedBy: ref('automations_paused_by').references(() => user.id),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/**
 * Platform status of an organisation. Readable wherever the organisation is visible, so authors
 * can show as verified. Written only by operators; no organisation can change its own row.
 */
export const organizationPlatform = pgTable('organization_platform', {
  orgId: ref('org_id')
    .primaryKey()
    .references(() => organization.id, { onDelete: 'cascade' }),
  isOperator: boolean('is_operator').notNull().default(false),
  publisherStatus: publisherStatus('publisher_status').notNull().default('none'),
  publisherStatusReason: text('publisher_status_reason'),
  updatedBy: ref('updated_by').references(() => user.id),
  updatedAt: updatedAt(),
});

/** Usage limits. Readable only by the organisation itself; written only by operators. */
export const organizationLimits = pgTable('organization_limits', {
  orgId: ref('org_id')
    .primaryKey()
    .references(() => organization.id, { onDelete: 'cascade' }),
  aiMonthlyLimitUsd: numeric('ai_monthly_limit_usd', { precision: 12, scale: 4 }),
  automationRunsPerDay: integer('automation_runs_per_day'),
  updatedBy: ref('updated_by').references(() => user.id),
  updatedAt: updatedAt(),
});

export const groups = pgTable(
  'groups',
  {
    id: id(),
    ownerOrgId: ref('owner_org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    kind: groupKind('kind').notNull(),
    name: text('name').notNull(),
    description: text('description'),
    createdBy: ref('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
  },
  (t) => [index('groups_owner_idx').on(t.ownerOrgId)],
);

export const groupMembers = pgTable(
  'group_members',
  {
    groupId: ref('group_id')
      .notNull()
      .references(() => groups.id, { onDelete: 'cascade' }),
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    status: groupMemberStatus('status').notNull().default('invited'),
    invitedBy: ref('invited_by')
      .notNull()
      .references(() => user.id),
    invitedAt: createdAt(),
    respondedBy: ref('responded_by').references(() => user.id),
    respondedAt: ts('responded_at'),
  },
  (t) => [
    primaryKey({ columns: [t.groupId, t.orgId] }),
    index('group_members_org_idx').on(t.orgId),
  ],
);

export const agentAccounts = pgTable(
  'agent_accounts',
  {
    id: id(),
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    description: text('description'),
    /** Highest role the agent can act with. Never owner or admin. */
    roleCeiling: orgRole('role_ceiling').notNull().default('editor'),
    createdBy: ref('created_by')
      .notNull()
      .references(() => user.id),
    createdAt: createdAt(),
    disabledAt: ts('disabled_at'),
  },
  (t) => [index('agent_accounts_org_idx').on(t.orgId)],
);

export const accessTokens = pgTable(
  'access_tokens',
  {
    id: id(),
    orgId: ref('org_id')
      .notNull()
      .references(() => organization.id, { onDelete: 'cascade' }),
    holderKind: actorKind('holder_kind').notNull(),
    userId: ref('user_id').references(() => user.id, { onDelete: 'cascade' }),
    agentId: ref('agent_id').references(() => agentAccounts.id, { onDelete: 'cascade' }),
    /** For agent tokens: the person the agent acts for. */
    onBehalfOf: ref('on_behalf_of').references(() => user.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** SHA-256 of the token. The token itself is shown once and never stored. */
    tokenHash: text('token_hash').notNull().unique(),
    /** First characters of the token, to help people recognise it. */
    prefix: text('prefix').notNull(),
    scopes: text('scopes').array().notNull(),
    expiresAt: ts('expires_at'),
    lastUsedAt: ts('last_used_at'),
    revokedAt: ts('revoked_at'),
    createdAt: createdAt(),
  },
  (t) => [index('access_tokens_org_idx').on(t.orgId)],
);
