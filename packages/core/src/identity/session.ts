/**
 * Signing in and out, and who is asking. getActor() is how every server component, route and API
 * finds the C4 Actor for a request: the signed-in person and their active organisation, after
 * checking they really are a member of it.
 *
 * Inside a Next.js server action, Better Auth's nextCookies plugin sets and clears the session
 * cookie for sign-up, sign-in and sign-out.
 */
import { and, eq } from 'drizzle-orm';
import { isAPIError } from 'better-auth/api';
import { HubError, validationError, type Actor, type ValidationIssue } from '@hub/contracts';
import { schema, withActor, type Database } from '@hub/db';
import { inputSchema } from '../service/index.js';
import { identity } from './auth.js';
import { appDatabase } from './database.js';
import type { SignedInPerson } from './types.js';
import {
  allowResetEmail,
  clientAddress,
  recordSignInFailure,
  recordSignInSuccess,
  signInBlocked,
} from './attempts.js';

/** Anything a request's headers can be read from: a Request, Headers, or Next.js headers(). */
export type HeaderSource = Request | { get(name: string): string | null };

function toHeaders(source: HeaderSource): Headers {
  const from = source instanceof Request ? source.headers : source;
  const headers = new Headers();
  for (const name of ['cookie', 'user-agent', 'x-forwarded-for', 'origin', 'host']) {
    const value = from.get(name);
    if (value) headers.set(name, value);
  }
  return headers;
}

/** The person signed in on this request, from their session, or null. */
export async function getSignedInPerson(source: HeaderSource): Promise<SignedInPerson | null> {
  const result = await identity().auth.api.getSession({ headers: toHeaders(source) });
  if (!result) return null;
  return {
    userId: result.user.id,
    name: result.user.name,
    email: result.user.email,
    sessionToken: result.session.token,
    activeOrganizationId: result.session.activeOrganizationId ?? null,
  };
}

/** Whether the person is a member of the organisation, checked as hub_app under row-level security. */
export async function isMemberOf(db: Database, userId: string, orgId: string): Promise<boolean> {
  return withActor(db, { kind: 'user', id: userId, orgId }, async (tx) => {
    const rows = await tx
      .select({ id: schema.member.id })
      .from(schema.member)
      .where(and(eq(schema.member.organizationId, orgId), eq(schema.member.userId, userId)))
      .limit(1);
    return rows.length > 0;
  });
}

/** The actor for a signed-in person working in an organisation, if they are a member of it. */
export async function actorFor(
  db: Database,
  person: Pick<SignedInPerson, 'userId' | 'activeOrganizationId'>,
): Promise<Actor | null> {
  const orgId = person.activeOrganizationId;
  if (!orgId) return null;
  if (!(await isMemberOf(db, person.userId, orgId))) return null;
  return { kind: 'user', id: person.userId, orgId };
}

/**
 * The C4 Actor for a request: the signed-in person and their active organisation, with the
 * membership verified. Null when nobody is signed in, no organisation is active, or the person
 * is no longer a member of it.
 */
export async function getActor(
  source: HeaderSource,
  db: Database = appDatabase(),
): Promise<Actor | null> {
  const person = await getSignedInPerson(source);
  return person ? actorFor(db, person) : null;
}

// ------------------------------------------------------------ signing in and out

interface SignUpInput {
  name: string;
  email: string;
  password: string;
}
interface SignInInput {
  email: string;
  password: string;
}

const email = { type: 'string', format: 'email', maxLength: 320 } as const;
const password = { type: 'string', minLength: 10, maxLength: 128 } as const;

const parseSignUp = inputSchema<SignUpInput>({
  type: 'object',
  required: ['name', 'email', 'password'],
  properties: { name: { type: 'string', minLength: 1, maxLength: 200 }, email, password },
  additionalProperties: false,
});
const parseSignIn = inputSchema<SignInInput>({
  type: 'object',
  required: ['email', 'password'],
  properties: { email, password: { type: 'string', minLength: 1, maxLength: 128 } },
  additionalProperties: false,
});
const parseResetRequest = inputSchema<{ email: string }>({
  type: 'object',
  required: ['email'],
  properties: { email },
  additionalProperties: false,
});
const parseReset = inputSchema<{ token: string; password: string }>({
  type: 'object',
  required: ['token', 'password'],
  properties: { token: { type: 'string', minLength: 1, maxLength: 500 }, password },
  additionalProperties: false,
});

function issue(field: string, code: ValidationIssue['code'], message: string): ValidationIssue {
  return { field, code, message };
}

/** Turns a Better Auth refusal into a plain-language HubError. */
function fromAuthError(error: unknown): HubError {
  if (error instanceof HubError) return error;
  if (!isAPIError(error)) return new HubError('INTERNAL', { cause: error });
  const code = (error.body as { code?: string } | undefined)?.code;
  switch (code) {
    case 'USER_ALREADY_EXISTS':
    case 'USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL':
      return validationError([
        issue('/email', 'not-unique', 'An account with this email address already exists.'),
      ]);
    case 'INVALID_EMAIL':
      return validationError([issue('/email', 'invalid-format', 'Enter a valid email address.')]);
    case 'PASSWORD_TOO_SHORT':
      return validationError([
        issue('/password', 'too-short', 'Use at least 10 characters for your password.'),
      ]);
    case 'PASSWORD_TOO_LONG':
      return validationError([issue('/password', 'too-long', 'This password is too long.')]);
    case 'INVALID_EMAIL_OR_PASSWORD':
    case 'INVALID_PASSWORD':
      return new HubError('UNAUTHENTICATED', {
        message: 'The email address or password is not right.',
      });
    case 'INVALID_TOKEN':
      return validationError([
        issue('/token', 'invalid', 'This link has expired or was already used. Ask for a new one.'),
      ]);
    default:
      if (error.status === 'TOO_MANY_REQUESTS') return new HubError('RATE_LIMITED');
      return new HubError('INTERNAL', { cause: error });
  }
}

/** Remembers the person's first organisation on a new session, so they land in it. */
async function startInFirstOrganisation(userId: string, sessionToken: string): Promise<void> {
  const { authDb, auth } = identity();
  const [first] = await authDb
    .select({ orgId: schema.member.organizationId })
    .from(schema.member)
    .where(eq(schema.member.userId, userId))
    .orderBy(schema.member.createdAt)
    .limit(1);
  if (!first) return;
  const context = await auth.$context;
  await context.internalAdapter.updateSession(sessionToken, { activeOrganizationId: first.orgId });
}

/** Creates an account with email and password and signs the person in. */
export async function signUp(
  raw: unknown,
  source: HeaderSource = new Headers(),
): Promise<{ userId: string }> {
  const input = parseSignUp(raw);
  try {
    const result = await identity().auth.api.signUpEmail({
      body: { name: input.name.trim(), email: input.email.toLowerCase(), password: input.password },
      headers: toHeaders(source),
    });
    return { userId: result.user.id };
  } catch (error) {
    throw fromAuthError(error);
  }
}

/** Signs a person in with email and password, in their first organisation. */
export async function signIn(
  raw: unknown,
  source: HeaderSource = new Headers(),
): Promise<{ userId: string; sessionToken: string }> {
  const input = parseSignIn(raw);
  const email = input.email.toLowerCase();
  const headers = toHeaders(source);
  const address = clientAddress(headers);
  if (signInBlocked(email, address))
    throw new HubError('RATE_LIMITED', {
      message: 'Too many sign-in attempts. Wait 15 minutes, or reset your password.',
    });
  try {
    const result = await identity().auth.api.signInEmail({
      body: { email, password: input.password },
      headers,
    });
    recordSignInSuccess(email);
    await startInFirstOrganisation(result.user.id, result.token);
    return { userId: result.user.id, sessionToken: result.token };
  } catch (error) {
    const mapped = fromAuthError(error);
    if (mapped.code === 'UNAUTHENTICATED') recordSignInFailure(email, address);
    throw mapped;
  }
}

/** Signs the person on this request out. */
export async function signOut(source: HeaderSource): Promise<void> {
  try {
    await identity().auth.api.signOut({ headers: toHeaders(source) });
  } catch (error) {
    throw fromAuthError(error);
  }
}

/**
 * Emails a password reset link if an account exists. Says nothing either way, so nobody can
 * find out which addresses have accounts.
 */
export async function requestPasswordReset(raw: unknown): Promise<void> {
  const input = parseResetRequest(raw);
  const email = input.email.toLowerCase();
  // Over the hourly limit, send nothing but answer as usual, so the reply does not reveal
  // whether the address has an account and an inbox cannot be flooded.
  if (!allowResetEmail(email)) return;
  try {
    await identity().auth.api.requestPasswordReset({
      body: { email, redirectTo: '/reset-password' },
    });
  } catch (error) {
    throw fromAuthError(error);
  }
}

/** Sets a new password from a reset link's token. Signs the person out everywhere. */
export async function resetPassword(raw: unknown): Promise<void> {
  const input = parseReset(raw);
  try {
    await identity().auth.api.resetPassword({
      body: { token: input.token, newPassword: input.password },
    });
  } catch (error) {
    throw fromAuthError(error);
  }
}
