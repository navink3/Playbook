/**
 * Sign-in (Better Auth). The only code that connects through DATABASE_AUTH_URL (hub_auth), which
 * reaches the seven sign-in tables and nothing else. Email and password, UUID ids, and the
 * organization plugin with the five C7 roles; sessions carry activeOrganizationId.
 *
 * The organization plugin's own web endpoints are switched off: every change to organisations,
 * members and invitations goes through the core identity services, which authorise with the C7
 * matrix and write the audit log, and then let Better Auth write the sign-in tables.
 */
import { randomUUID } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { nextCookies } from 'better-auth/next-js';
import { createAccessControl } from 'better-auth/plugins/access';
import { getOrgAdapter, organization } from 'better-auth/plugins/organization';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { ORG_ROLES } from '@hub/contracts';
import { schema } from '@hub/db';
import { composeEmail, sendEmail } from '../email/index.js';
import { requiredSetting, setting } from './environment.js';

export interface IdentityOptions {
  /** hub_auth connection string (DATABASE_AUTH_URL). */
  authUrl: string;
  /** Where the web app runs (APP_URL), for links in emails. */
  appUrl: string;
  /** Signs session cookies (AUTH_SECRET). */
  secret: string;
}

/** Invitations to join an organisation last a week. */
export const INVITATION_LIFETIME_SECONDS = 7 * 24 * 60 * 60;
/** Password reset links last an hour. */
export const PASSWORD_RESET_LIFETIME_SECONDS = 60 * 60;
/** Better Auth's cookie prefix. The proxy checks for `${prefix}.session_token`. */
export const SESSION_COOKIE_PREFIX = 'better-auth';

const statements = {
  organization: ['update', 'delete'],
  member: ['create', 'update', 'delete'],
  invitation: ['create', 'cancel'],
} as const;
const accessControl = createAccessControl(statements);

/**
 * The five C7 roles, mirrored from PERMISSION_MATRIX (org.update, org.delete, member.*). Better
 * Auth needs them to accept the role names; decisions are made by core with the C7 matrix.
 */
const roles = {
  owner: accessControl.newRole({
    organization: ['update', 'delete'],
    member: ['create', 'update', 'delete'],
    invitation: ['create', 'cancel'],
  }),
  admin: accessControl.newRole({
    organization: ['update'],
    member: ['create', 'update', 'delete'],
    invitation: ['create', 'cancel'],
  }),
  approver: accessControl.newRole({}),
  editor: accessControl.newRole({}),
  viewer: accessControl.newRole({}),
} satisfies Record<(typeof ORG_ROLES)[number], unknown>;

const organizationOptions = {
  ac: accessControl,
  roles,
  creatorRole: 'owner',
  allowUserToCreateOrganization: true,
  invitationExpiresIn: INVITATION_LIFETIME_SECONDS,
  cancelPendingInvitationsOnReInvite: true,
  schema: {
    organization: { fields: { createdAt: 'created_at' } },
    member: {
      fields: { organizationId: 'organization_id', userId: 'user_id', createdAt: 'created_at' },
    },
    invitation: {
      fields: {
        organizationId: 'organization_id',
        expiresAt: 'expires_at',
        inviterId: 'inviter_id',
        createdAt: 'created_at',
      },
    },
    session: { fields: { activeOrganizationId: 'active_organization_id' } },
  },
} as const;

function organizationPlugin() {
  return organization(organizationOptions);
}

/** Web paths of the organization plugin, all switched off (see the module comment). */
function organizationPaths(): string[] {
  const endpoints = organizationPlugin().endpoints as Record<string, { path?: string }>;
  return Object.values(endpoints)
    .map((endpoint) => endpoint.path)
    .filter((path): path is string => typeof path === 'string');
}

function buildAuth(options: IdentityOptions, pool: pg.Pool) {
  return betterAuth({
    appName: 'The Hub',
    baseURL: options.appUrl,
    secret: options.secret,
    database: pool,
    telemetry: { enabled: false },
    // Limits direct requests to /api/auth (its defaults: 3 sign-in or sign-up attempts per 10
    // seconds, 3 reset emails a minute). On by default only in production; the Hub wants it
    // everywhere. Attempts through core's own functions are limited in attempts.ts.
    rateLimit: { enabled: true },
    trustedOrigins: [options.appUrl],
    disabledPaths: organizationPaths(),
    advanced: { database: { generateId: () => randomUUID() } },
    emailAndPassword: {
      enabled: true,
      autoSignIn: true,
      minPasswordLength: 10,
      resetPasswordTokenExpiresIn: PASSWORD_RESET_LIFETIME_SECONDS,
      revokeSessionsOnPasswordReset: true,
      async sendResetPassword({ user, token }) {
        const url = `${options.appUrl}/reset-password?token=${encodeURIComponent(token)}`;
        await sendEmail({
          to: user.email,
          subject: 'Reset your password for The Hub',
          ...composeEmail({
            heading: 'Reset your password',
            paragraphs: [
              `Someone asked to reset the password for ${user.email} on The Hub.`,
              'Choose a new password with the button below. The link works for one hour.',
            ],
            action: { label: 'Choose a new password', url },
            footer: 'If you did not ask for this, you can ignore this email.',
          }),
        });
      },
    },
    user: {
      fields: { emailVerified: 'email_verified', createdAt: 'created_at', updatedAt: 'updated_at' },
    },
    session: {
      fields: {
        userId: 'user_id',
        expiresAt: 'expires_at',
        ipAddress: 'ip_address',
        userAgent: 'user_agent',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    account: {
      fields: {
        userId: 'user_id',
        accountId: 'account_id',
        providerId: 'provider_id',
        accessToken: 'access_token',
        refreshToken: 'refresh_token',
        idToken: 'id_token',
        accessTokenExpiresAt: 'access_token_expires_at',
        refreshTokenExpiresAt: 'refresh_token_expires_at',
        createdAt: 'created_at',
        updatedAt: 'updated_at',
      },
    },
    verification: {
      fields: { expiresAt: 'expires_at', createdAt: 'created_at', updatedAt: 'updated_at' },
    },
    // nextCookies must be last: it sets cookies when sign-in runs inside a Next.js server action.
    plugins: [organizationPlugin(), nextCookies()],
  });
}

export type HubAuth = ReturnType<typeof buildAuth>;

/** Better Auth and the sign-in connection, created once per configuration. */
export interface Identity {
  options: IdentityOptions;
  auth: HubAuth;
  /** Reads of the sign-in tables (emails, invitations), on the same hub_auth connection. */
  authDb: NodePgDatabase<typeof schema>;
  pool: pg.Pool;
}

let configured: IdentityOptions | undefined;
let current: Identity | undefined;

/** The settings from DATABASE_AUTH_URL, APP_URL and AUTH_SECRET. */
export function identityOptionsFromEnvironment(): IdentityOptions {
  return {
    authUrl: requiredSetting('DATABASE_AUTH_URL'),
    appUrl: setting('APP_URL', 'http://localhost:3000').replace(/\/$/, ''),
    secret: requiredSetting('AUTH_SECRET'),
  };
}

/**
 * Sets the sign-in connection and settings, replacing any earlier ones. Tests call this with
 * their own database; the web app relies on the environment.
 */
export function configureIdentity(options: IdentityOptions): Identity {
  const previous = current;
  configured = options;
  current = undefined;
  if (previous) void previous.pool.end();
  return identity();
}

/** The configured identity: Better Auth, its connection and settings. */
export function identity(): Identity {
  if (current) return current;
  const options = configured ?? identityOptionsFromEnvironment();
  const pool = new pg.Pool({ connectionString: options.authUrl, max: 5 });
  current = { options, auth: buildAuth(options, pool), authDb: drizzle(pool, { schema }), pool };
  return current;
}

/** The Better Auth instance, for the web route that serves /api/auth. */
export function getAuth(): HubAuth {
  return identity().auth;
}

/** Closes the sign-in connection (tests). */
export async function closeIdentity(): Promise<void> {
  const previous = current;
  current = undefined;
  if (previous) await previous.pool.end();
}

/** Better Auth's organisation store, which writes organization, member and invitation. */
export async function organizationStore() {
  const context = await identity().auth.$context;
  // Better Auth types the context by its exact options; the adapter accepts any options.
  return getOrgAdapter(
    context as unknown as Parameters<typeof getOrgAdapter>[0],
    organizationOptions,
  );
}

/** Better Auth's internal store, which writes sessions and users. */
export async function authStore() {
  return (await identity().auth.$context).internalAdapter;
}
