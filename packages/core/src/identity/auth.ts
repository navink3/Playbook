/**
 * Sign-in (Better Auth). The only code that connects through DATABASE_AUTH_URL (hub_auth), which
 * reaches the seven sign-in tables and nothing else. Email and password, UUID ids, and the
 * organization plugin with the five C7 roles; sessions carry activeOrganizationId.
 *
 * Better Auth's web endpoints at /api/auth are switched off except reading and ending a session
 * (WEB_AUTH_PATHS). Signing up and in, passwords, account changes and the organization plugin
 * all go through the core identity services, which limit attempts (attempts.ts), authorise with
 * the C7 matrix and write the audit log, and then call Better Auth on the server (security
 * review S-01). Better Auth reads the visitor's address only from CLIENT_ADDRESS_HEADER, which
 * core sets from client-address.ts and never takes from the visitor.
 */
import { randomUUID } from 'node:crypto';
import { betterAuth } from 'better-auth';
import { nextCookies } from 'better-auth/next-js';
import { createAccessControl } from 'better-auth/plugins/access';
import { getOrgAdapter, organization } from 'better-auth/plugins/organization';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type { ORG_ROLES } from '@hub/contracts';
import { poolSettings, schema, surviveConnectionErrors } from '@hub/db';
import { composeEmail, sendEmail } from '../email/index.js';
import { CLIENT_ADDRESS_HEADER, clientAddress } from './client-address.js';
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

/**
 * The only /api/auth paths answered over the web: reading the session and signing out. The
 * screens use neither (they call core on the server), but both are harmless and expected by
 * Better Auth's own clients. Everything else answers 404.
 */
export const WEB_AUTH_PATHS = ['/get-session', '/sign-out'] as const;

/** Every path of a Better Auth instance's endpoints. */
function endpointPaths(api: object): string[] {
  return Object.values(api as Record<string, { path?: unknown }>)
    .map((endpoint) => endpoint.path)
    .filter((path): path is string => typeof path === 'string');
}

function buildAuth(options: IdentityOptions, pool: pg.Pool, disabledPaths: string[]) {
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
    disabledPaths,
    advanced: {
      database: { generateId: () => randomUUID() },
      // Only the address core worked out (client-address.ts); never X-Forwarded-For as sent.
      ipAddress: { ipAddressHeaders: [CLIENT_ADDRESS_HEADER] },
    },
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
  const pool = new pg.Pool(poolSettings(options.authUrl, { max: 5 }));
  surviveConnectionErrors(pool, 'Sign-in database');
  // A first instance lists every endpoint's path, so all but WEB_AUTH_PATHS can be switched off,
  // including any a newer Better Auth adds.
  const allowed: readonly string[] = WEB_AUTH_PATHS;
  const disabled = endpointPaths(buildAuth(options, pool, []).api).filter(
    (path) => !allowed.includes(path),
  );
  current = {
    options,
    auth: buildAuth(options, pool, disabled),
    authDb: drizzle(pool, { schema }),
    pool,
  };
  return current;
}

/** The Better Auth instance (tests, and server-side calls from core). */
export function getAuth(): HubAuth {
  return identity().auth;
}

/**
 * Answers a request to /api/auth: only WEB_AUTH_PATHS, with the visitor's address set by core
 * (any CLIENT_ADDRESS_HEADER the visitor sent is replaced).
 */
export async function handleAuthRequest(request: Request): Promise<Response> {
  const headers = new Headers(request.headers);
  headers.delete(CLIENT_ADDRESS_HEADER);
  const address = clientAddress(request.headers);
  if (address) headers.set(CLIENT_ADDRESS_HEADER, address);
  const body = request.method === 'GET' || request.method === 'HEAD' ? null : await request.text();
  return identity().auth.handler(
    new Request(request.url, { method: request.method, headers, body }),
  );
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
