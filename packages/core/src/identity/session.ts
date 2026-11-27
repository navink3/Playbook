/**
 * Signing in and out, and who is asking. getActor() is how every server component, route and API
 * finds the C4 Actor for a request: the signed-in person and their active organisation, after
 * checking they really are a member of it.
 *
 * Inside a Next.js server action, Better Auth's nextCookies plugin sets and clears the session
 * cookie for sign-up, sign-in and sign-out.
 */
import { and, desc, eq, sql } from 'drizzle-orm';
import { isAPIError } from 'better-auth/api';
import { verifyJWT } from 'better-auth/crypto';
import { HubError, validationError, type Actor, type ValidationIssue } from '@hub/contracts';
import { schema, withActor, type Database } from '@hub/db';
import { inputSchema } from '../service/index.js';
import { composeEmail, sendEmail } from '../email/index.js';
import { emailVerificationRequired, identity } from './auth.js';
import { appDatabase } from './database.js';
import type { SignedInPerson } from './types.js';
import {
  allowAccountExistsEmail,
  allowConfirmingSignUp,
  allowResetEmail,
  beginSignInAttempt,
  clearSignInFailures,
  recordSignUpRefusal,
  signUpBlocked,
} from './attempts.js';
import { CLIENT_ADDRESS_HEADER, clientAddress } from './client-address.js';
import { SIGN_UP_BY_INVITATION, mayCreateAccount } from './sign-up-policy.js';

/** Anything a request's headers can be read from: a Request, Headers, or Next.js headers(). */
export type HeaderSource = Request | { get(name: string): string | null };

/**
 * The headers Better Auth is given: the session cookie and a few others, and the visitor's
 * address as core works it out (client-address.ts). X-Forwarded-For itself is never passed on.
 */
function toHeaders(source: HeaderSource): Headers {
  const from = source instanceof Request ? source.headers : source;
  const headers = new Headers();
  for (const name of ['cookie', 'user-agent', 'origin', 'host']) {
    const value = from.get(name);
    if (value) headers.set(name, value);
  }
  const address = clientAddress(from);
  if (address) headers.set(CLIENT_ADDRESS_HEADER, address);
  return headers;
}

/** "30 seconds", "2 minutes": how long to wait, rounded up to whole minutes past a minute. */
function waitWords(seconds: number): string {
  if (seconds < 60) return `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
}

/** Signing in with an address not yet confirmed: a new link has been sent (at most three an hour). */
export const EMAIL_NOT_CONFIRMED =
  'Confirm your email address first, with the link we emailed you. We send a new one when you sign in, up to three an hour, and each works for 24 hours.';

/** Confirming with a password other than the one the account was created with. */
export const WRONG_SIGN_UP_PASSWORD =
  'That is not the password this account was created with. If you created it more than once, use the latest password, or create the account again to choose a new one.';

/** Where a person lands after signing up or confirming their address: a path inside the Hub. */
export interface LandingOptions {
  /** A path inside the Hub, such as an invitation, kept through the confirmation link. */
  next?: string;
}

/** The result of signing up. */
export interface SignUpResult {
  /**
   * The new account, signed in at once (EMAIL_VERIFICATION off). Null when the address must be
   * confirmed first: then nobody is signed in, and the answer is the same whether or not the
   * address already had an account.
   */
  userId: string | null;
  /** A link to confirm the address has been sent, or its owner has been told it has an account. */
  checkEmail: boolean;
}

/** The answer for a sign-up whose email already has an account (security review S-14). */
export const SIGN_UP_REFUSED =
  'We could not create an account with this email address. If it is yours, sign in, or reset your password if you have forgotten it.';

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
const parseConfirmEmail = inputSchema<{ token: string; password?: string }>({
  type: 'object',
  required: ['token'],
  properties: {
    token: { type: 'string', minLength: 1, maxLength: 4096 },
    password: { type: 'string', maxLength: 128 },
  },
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
      return validationError([issue('/email', 'not-unique', SIGN_UP_REFUSED)]);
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
    case 'TOKEN_EXPIRED':
    case 'USER_NOT_FOUND':
      return validationError([
        issue('/token', 'invalid', 'This link has expired or was already used. Ask for a new one.'),
      ]);
    case 'EMAIL_NOT_VERIFIED':
      return new HubError('FORBIDDEN', { message: EMAIL_NOT_CONFIRMED });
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

/** Tells the owner of an address that someone tried to create a second account with it. */
async function sendAccountExistsEmail(email: string): Promise<void> {
  if (!(await allowAccountExistsEmail(email))) return;
  const appUrl = identity().options.appUrl;
  try {
    await sendEmail({
      to: email,
      subject: 'You already have an account on The Hub',
      ...composeEmail({
        heading: 'You already have an account',
        paragraphs: [
          `Someone tried to create an account on The Hub with ${email}, which already has one.`,
          'If it was you, sign in with the button below, or reset your password if you have forgotten it.',
        ],
        action: { label: 'Sign in', url: `${appUrl}/sign-in` },
        footer: 'If it was not you, you can ignore this email. Your account has not changed.',
      }),
    });
  } catch (error) {
    // The refusal stands without the email; the person can still sign in or reset.
    console.error(error);
  }
}

/** An address's account, read on the sign-in connection: whether it is confirmed and in use. */
interface ExistingAccount {
  id: string;
  confirmed: boolean;
  /** Belongs to an organisation: it has been used, so it is never replaced. */
  hasOrganisation: boolean;
}

async function existingAccount(email: string): Promise<ExistingAccount | null> {
  const { authDb } = identity();
  const [row] = await authDb
    .select({ id: schema.user.id, confirmed: schema.user.emailVerified })
    .from(schema.user)
    .where(eq(schema.user.email, email))
    .limit(1);
  if (!row) return null;
  const [membership] = await authDb
    .select({ id: schema.member.id })
    .from(schema.member)
    .where(eq(schema.member.userId, row.id))
    .limit(1);
  return { id: row.id, confirmed: row.confirmed, hasOrganisation: !!membership };
}

/**
 * Runs `work` holding a lock on one account, so confirming it and replacing its unconfirmed
 * sign-up never run at the same time: otherwise a sign-up could change the password between the
 * check and the confirmation. The lock is held on the sign-in connection and ends with `work`.
 */
async function withAccountLock<T>(userId: string, work: () => Promise<T>): Promise<T> {
  return identity().authDb.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtextextended(${`hub.account:${userId}`}, 0))`,
    );
    return work();
  });
}

/**
 * Replaces an unconfirmed sign-up's name and password with a new sign-up's, and emails a new
 * link (review after the plumbing, progress and scan, finding 1). So a sign-up by someone else
 * with your address never leaves their password on your account: signing up yourself replaces
 * it, and confirming needs the latest password. False when the account was confirmed meanwhile.
 */
async function replaceUnconfirmedSignUp(
  userId: string,
  input: SignUpInput,
  email: string,
  landing: LandingOptions,
): Promise<boolean> {
  const { auth, authDb } = identity();
  return withAccountLock(userId, async () => {
    const [row] = await authDb
      .select({ confirmed: schema.user.emailVerified })
      .from(schema.user)
      .where(eq(schema.user.id, userId))
      .limit(1);
    if (!row || row.confirmed) return false;
    const context = await auth.$context;
    await context.internalAdapter.updatePassword(
      userId,
      await context.password.hash(input.password),
    );
    await context.internalAdapter.updateUser(userId, { name: input.name.trim() });
    await auth.api.sendVerificationEmail({
      body: { email, ...(landing.next ? { callbackURL: landing.next } : {}) },
    });
    return true;
  });
}

/**
 * Creates an account with email and password.
 *
 * With EMAIL_VERIFICATION required (the setting's default), nobody is signed in: a link to
 * confirm the address is emailed, and the answer is "check your email" (checkEmail) whether or
 * not the address already has an account, so the form cannot be used to find out who has one
 * (security review S-14). A confirmed account, or one in use, is not changed; its owner is
 * emailed to say someone tried, and such attempts count towards the per-address limit. An
 * unconfirmed sign-up is replaced by the new one (its name and password) and a new link sent, so
 * whoever signed up last chooses the password the address is confirmed with. At most
 * SIGN_UPS_PER_HOUR sign-ups an hour come from one visitor's address.
 *
 * With it off, the person is signed in at once, and an address that already has an account is
 * refused with SIGN_UP_REFUSED, which does not say so outright, and its owner is emailed.
 *
 * With SIGN_UP=invited, an address with no invitation waiting and not listed in SIGN_UP_ALLOWED
 * is refused (FORBIDDEN, SIGN_UP_BY_INVITATION).
 */
export async function signUp(
  raw: unknown,
  source: HeaderSource = new Headers(),
  landing: LandingOptions = {},
): Promise<SignUpResult> {
  const input = parseSignUp(raw);
  const email = input.email.toLowerCase();
  const headers = toHeaders(source);
  const address = clientAddress(source instanceof Request ? source.headers : source);
  if (await signUpBlocked(address))
    throw new HubError('RATE_LIMITED', {
      message: 'Too many attempts to create an account. Wait an hour and try again.',
    });
  // SIGN_UP=invited: only an invited or listed address may create an account. Refusals count
  // towards the same hourly limit, so the answer cannot be used to find who has been invited.
  if (!(await mayCreateAccount(email))) {
    await recordSignUpRefusal(address);
    throw new HubError('FORBIDDEN', { message: SIGN_UP_BY_INVITATION });
  }
  const confirming = emailVerificationRequired();
  // Each one sends an email, so one visitor cannot have the Hub write to any number of
  // addresses (review after the plumbing, progress and scan, finding 2).
  if (confirming && !(await allowConfirmingSignUp(address)))
    throw new HubError('RATE_LIMITED', {
      message: 'Too many attempts to create an account. Wait an hour and try again.',
    });
  const existing = confirming ? await existingAccount(email) : null;
  if (existing) {
    if (
      !existing.confirmed &&
      !existing.hasOrganisation &&
      (await replaceUnconfirmedSignUp(existing.id, input, email, landing))
    )
      return { userId: null, checkEmail: true };
    await recordSignUpRefusal(address);
    await sendAccountExistsEmail(email);
    // Takes about as long as creating an account does, so the time cannot tell them apart.
    await (await identity().auth.$context).password.hash(input.password);
    return { userId: null, checkEmail: true };
  }
  try {
    const result = await identity().auth.api.signUpEmail({
      body: {
        name: input.name.trim(),
        email,
        password: input.password,
        ...(landing.next ? { callbackURL: landing.next } : {}),
      },
      headers,
    });
    return confirming
      ? { userId: null, checkEmail: true }
      : { userId: result.user.id, checkEmail: false };
  } catch (error) {
    const mapped = fromAuthError(error);
    if (mapped.details?.issues?.some((i) => i.code === 'not-unique')) {
      await recordSignUpRefusal(address);
      await sendAccountExistsEmail(email);
    }
    throw mapped;
  }
}

/** Signs a person in with email and password, in their first organisation. */
export async function signIn(
  raw: unknown,
  source: HeaderSource = new Headers(),
  landing: LandingOptions = {},
): Promise<{ userId: string; sessionToken: string }> {
  const input = parseSignIn(raw);
  const email = input.email.toLowerCase();
  const headers = toHeaders(source);
  const address = clientAddress(source instanceof Request ? source.headers : source);
  // Counted before the password is checked, so guesses sent together cannot all get through
  // (review after Wave 9, finding 3); taken back below unless the password was wrong.
  const attempt = await beginSignInAttempt(email, address);
  if (attempt.waitSeconds > 0)
    throw new HubError('RATE_LIMITED', {
      message: `Too many wrong passwords. Wait ${waitWords(attempt.waitSeconds)} and try again, or reset your password.`,
      details: { retryAfterSeconds: attempt.waitSeconds },
    });
  try {
    const result = await identity().auth.api.signInEmail({
      body: {
        email,
        password: input.password,
        // Where the new confirmation link leads, for an address not yet confirmed.
        ...(landing.next ? { callbackURL: landing.next } : {}),
      },
      headers,
    });
    await attempt.succeeded();
    await startInFirstOrganisation(result.user.id, result.token);
    return { userId: result.user.id, sessionToken: result.token };
  } catch (error) {
    const mapped = fromAuthError(error);
    if (mapped.code !== 'UNAUTHENTICATED') await attempt.abandoned();
    throw mapped;
  }
}

/**
 * The account a confirmation link is for, or null when the link was changed, has expired or is
 * not a link at all. Checked with the sign-in library's own signature check before anything else,
 * so a changed link is refused as a link and never asks for a password.
 */
async function confirmationUserId(token: string): Promise<string | null> {
  const payload = await verifyJWT(token, identity().options.secret);
  return typeof payload?.userId === 'string' ? payload.userId : null;
}

/** The result of confirming an email address. */
export interface ConfirmEmailResult {
  /** The account confirmed. */
  userId: string;
  /** Signed in by confirming; false when the address had already been confirmed. */
  signedIn: boolean;
  /** The person already belongs to an organisation (their first is now active). */
  hasOrganisation: boolean;
}

/**
 * Checks the password an unconfirmed account was created with, counted like a sign-in: a wrong
 * one stays counted towards the sign-in limits, so links cannot be used to guess passwords.
 */
async function checkSignUpPassword(
  userId: string,
  email: string,
  password: string | undefined,
  address: string | null,
): Promise<void> {
  if (!password)
    throw validationError([
      issue('/password', 'required', 'Enter the password you chose when you created the account.'),
    ]);
  const attempt = await beginSignInAttempt(email, address);
  if (attempt.waitSeconds > 0)
    throw new HubError('RATE_LIMITED', {
      message: `Too many wrong passwords. Wait ${waitWords(attempt.waitSeconds)} and try again.`,
      details: { retryAfterSeconds: attempt.waitSeconds },
    });
  let right: boolean;
  try {
    const context = await identity().auth.$context;
    const account = await context.internalAdapter.findCredentialAccount(userId);
    right =
      !!account?.password && (await context.password.verify({ hash: account.password, password }));
  } catch (error) {
    await attempt.abandoned();
    throw fromAuthError(error);
  }
  if (!right) throw validationError([issue('/password', 'invalid', WRONG_SIGN_UP_PASSWORD)]);
  await attempt.succeeded();
}

/**
 * Confirms an email address from the link emailed at sign-up (EMAIL_VERIFICATION required) and
 * signs the person in, in their first organisation if they have one. The password the account was
 * created with must be given too (review after the plumbing, progress and scan, finding 1): the
 * mailbox alone does not confirm an account someone else may have created with that address and
 * a password of their own. A wrong password is VALIDATION_FAILED at /password and counts towards
 * the sign-in limits. A link that has expired, was changed or is for an account that no longer
 * exists is VALIDATION_FAILED at /token. A link for an address already confirmed signs nobody in,
 * needs no password, and so cannot be used to sign in again.
 */
export async function confirmEmail(
  raw: unknown,
  source: HeaderSource = new Headers(),
): Promise<ConfirmEmailResult> {
  const input = parseConfirmEmail(raw);
  const userId = await confirmationUserId(input.token);
  if (!userId)
    throw validationError([
      issue('/token', 'invalid', 'This link has expired or was already used. Ask for a new one.'),
    ]);
  const { auth, authDb } = identity();
  const address = clientAddress(source instanceof Request ? source.headers : source);
  // Held until confirmed, so a sign-up cannot replace the password between the check and the
  // confirmation.
  const signedIn = await withAccountLock(userId, async () => {
    const [before] = await authDb
      .select({ verified: schema.user.emailVerified, email: schema.user.email })
      .from(schema.user)
      .where(eq(schema.user.id, userId))
      .limit(1);
    if (before && !before.verified)
      await checkSignUpPassword(userId, before.email.toLowerCase(), input.password, address);
    try {
      await auth.api.verifyEmail({ query: { token: input.token }, headers: toHeaders(source) });
    } catch (error) {
      throw fromAuthError(error);
    }
    return !!before && !before.verified;
  });
  let hasOrganisation = false;
  if (signedIn) {
    const [latest] = await authDb
      .select({ token: schema.session.token })
      .from(schema.session)
      .where(eq(schema.session.userId, userId))
      .orderBy(desc(schema.session.createdAt))
      .limit(1);
    if (latest) await startInFirstOrganisation(userId, latest.token);
    const [membership] = await authDb
      .select({ orgId: schema.member.organizationId })
      .from(schema.member)
      .where(eq(schema.member.userId, userId))
      .limit(1);
    hasOrganisation = !!membership;
  }
  return { userId, signedIn, hasOrganisation };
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
  if (!(await allowResetEmail(email))) return;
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
  const email = await resetTokenEmail(input.token);
  try {
    await identity().auth.api.resetPassword({
      body: { token: input.token, newPassword: input.password },
    });
  } catch (error) {
    throw fromAuthError(error);
  }
  // A new password ends any wait from wrong ones (security review S-15).
  if (email) await clearSignInFailures(email);
}

/** The email address of the account a reset link is for, or null when the link is not valid. */
async function resetTokenEmail(token: string): Promise<string | null> {
  try {
    const store = (await identity().auth.$context).internalAdapter;
    const verification = await store.findVerificationValue(`reset-password:${token}`);
    if (!verification) return null;
    const user = await store.findUserById(verification.value);
    return user?.email.toLowerCase() ?? null;
  } catch {
    return null;
  }
}
