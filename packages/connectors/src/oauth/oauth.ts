/**
 * Generic OAuth 2 authorisation code sign-in with PKCE (RFC 6749, RFC 7636). No provider is
 * configured: the client id and secret come from the connector settings named after the app,
 * CONNECTOR_<APP_ID>_CLIENT_ID and _CLIENT_SECRET (S-02). The token address is always checked:
 * no app, the built-in test app included, may exchange a code with a local or private address.
 */
import { createHash, randomBytes } from 'node:crypto';
import { HubError, type ConnectorAuth, type Credentials } from '@hub/contracts';
import { usesOwnConnectorSettings } from '@hub/core';
import type { ConnectorEnvironment } from '../environment.js';
import { checkOutgoingUrl } from '../network/address-guard.js';

export type OAuth2Auth = Extract<ConnectorAuth, { kind: 'oauth2' }>;

function base64url(bytes: Buffer): string {
  return bytes.toString('base64url');
}

/** A new random state value, sent to the app and returned with the person. */
export function newOAuthState(): string {
  return base64url(randomBytes(32));
}

/** How a state is stored: its SHA-256, so a copy of the table cannot finish anyone's sign-in. */
export function hashOAuthState(state: string): string {
  return base64url(createHash('sha256').update(state, 'utf8').digest());
}

/** A PKCE code verifier and its S256 challenge. */
export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32));
  return { verifier, challenge: base64url(createHash('sha256').update(verifier).digest()) };
}

/** Whether the definition uses PKCE. It does unless it says pkce: false. */
export function usesPkce(auth: OAuth2Auth): boolean {
  return auth.pkce !== false;
}

/**
 * The client id and secret from the settings the definition names, or CONNECTOR_NOT_AVAILABLE.
 * The names are checked again here: a definition naming any setting but the two called after its
 * own app id (however it was stored) gets nothing.
 */
export function oauthClient(
  connectorId: string,
  auth: OAuth2Auth,
  env: ConnectorEnvironment,
): { clientId: string; clientSecret: string } {
  const own = usesOwnConnectorSettings(connectorId, auth);
  const clientId = own ? env.setting(auth.clientIdSetting) : undefined;
  const clientSecret = own ? env.setting(auth.clientSecretSetting) : undefined;
  if (!clientId || !clientSecret)
    throw new HubError('CONNECTOR_NOT_AVAILABLE', {
      message: 'This app has not been set up on this Hub yet, so it cannot be connected.',
    });
  return { clientId, clientSecret };
}

/** The address to send the person to, to sign in to the app. */
export function buildAuthorizeUrl(
  auth: OAuth2Auth,
  params: { clientId: string; redirectUri: string; state: string; challenge?: string },
): string {
  const url = new URL(auth.authorizeUrl);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', params.clientId);
  url.searchParams.set('redirect_uri', params.redirectUri);
  if (auth.scopes.length > 0) url.searchParams.set('scope', auth.scopes.join(' '));
  // Extra fixed values the app asks for (access_type=offline). The schema keeps them off the
  // names set here, and they are added first so none can replace one.
  for (const [name, value] of Object.entries(auth.authorizeParams ?? {}))
    if (!url.searchParams.has(name)) url.searchParams.set(name, value);
  url.searchParams.set('state', params.state);
  if (params.challenge) {
    url.searchParams.set('code_challenge', params.challenge);
    url.searchParams.set('code_challenge_method', 'S256');
  }
  return url.toString();
}

function signInFailed(): HubError {
  return new HubError('CONNECTION_FAILED', {
    message: 'Signing in to the app did not work. Try connecting again.',
  });
}

type OAuthCredentials = Extract<Credentials, { kind: 'oauth2' }>;

/** A token request's reply: null when it could not be sent or read. */
interface TokenReply {
  status: number;
  body: Record<string, unknown> | null;
}

/**
 * Sends a request to the definition's token address, with the client id and secret in the form
 * or as HTTP Basic authentication (clientAuth). Only https on a public host is called.
 */
async function askForTokens(
  connectorId: string,
  auth: OAuth2Auth,
  grant: Record<string, string>,
  env: ConnectorEnvironment,
): Promise<TokenReply | null> {
  const { clientId, clientSecret } = oauthClient(connectorId, auth, env);
  const url = new URL(auth.tokenUrl);
  await checkOutgoingUrl(url, { allowLocal: false, lookup: env.lookup });

  const form = new URLSearchParams(grant);
  const headers: Record<string, string> = {
    accept: 'application/json',
    'content-type': 'application/x-www-form-urlencoded',
  };
  if (auth.clientAuth === 'basic')
    headers.authorization = `Basic ${Buffer.from(
      `${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`,
      'utf8',
    ).toString('base64')}`;
  else {
    form.set('client_id', clientId);
    form.set('client_secret', clientSecret);
  }

  let response;
  try {
    response = await env.transport({
      url,
      method: 'POST',
      headers,
      body: form.toString(),
      signal: AbortSignal.timeout(env.callTimeoutMs),
      allowLocal: false,
    });
  } catch {
    return null;
  }
  try {
    const body = JSON.parse(response.body) as unknown;
    return {
      status: response.status,
      body: body && typeof body === 'object' ? (body as Record<string, unknown>) : null,
    };
  } catch {
    return { status: response.status, body: null };
  }
}

/** The credentials in a token reply, or null when it holds no usable access token. */
function tokensFrom(body: Record<string, unknown>, now: Date): OAuthCredentials | null {
  const accessToken = body.access_token;
  const tokenType = body.token_type;
  if (typeof accessToken !== 'string' || accessToken.length === 0) return null;
  if (tokenType !== undefined && String(tokenType).toLowerCase() !== 'bearer') return null;
  const credentials: OAuthCredentials = { kind: 'oauth2', accessToken };
  if (typeof body.refresh_token === 'string' && body.refresh_token)
    credentials.refreshToken = body.refresh_token;
  if (typeof body.scope === 'string') credentials.scope = body.scope;
  const expiresIn = Number(body.expires_in);
  if (Number.isFinite(expiresIn) && expiresIn > 0)
    credentials.expiresAt = new Date(now.getTime() + expiresIn * 1000).toISOString();
  return credentials;
}

/** The tokens from a sign-in, with the fields of the app's reply the definition asks for. */
export interface ExchangedTokens {
  credentials: OAuthCredentials;
  /** Text and number fields of the token reply, by name (for account values read "from token"). */
  fields: Record<string, string>;
}

/**
 * Exchanges an authorisation code for tokens at the definition's token address. Only https on a
 * public host is called. The app's reply is never included in an error.
 */
export async function exchangeAuthorisationCode(
  connectorId: string,
  auth: OAuth2Auth,
  params: { code: string; verifier?: string; redirectUri: string },
  env: ConnectorEnvironment,
): Promise<ExchangedTokens> {
  const grant: Record<string, string> = {
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.redirectUri,
  };
  if (params.verifier) grant.code_verifier = params.verifier;
  const reply = await askForTokens(connectorId, auth, grant, env);
  if (!reply?.body || reply.status < 200 || reply.status >= 300) throw signInFailed();
  const credentials = tokensFrom(reply.body, env.now());
  if (!credentials) throw signInFailed();
  const fields: Record<string, string> = {};
  for (const [name, value] of Object.entries(reply.body))
    if (typeof value === 'string' || typeof value === 'number') fields[name] = String(value);
  return { credentials, fields };
}

/** How long before a sign-in runs out it is renewed, so a call never starts with one about to. */
export const RENEW_BEFORE_EXPIRY_MS = 60 * 1000;

/** Whether an OAuth sign-in has run out, or is about to, and can be renewed. */
export function needsRenewal(credentials: Credentials, now: Date): boolean {
  if (credentials.kind !== 'oauth2' || !credentials.refreshToken || !credentials.expiresAt)
    return false;
  return new Date(credentials.expiresAt).getTime() - now.getTime() <= RENEW_BEFORE_EXPIRY_MS;
}

/** What `details.reason` says when the app has ended a sign-in for good. */
export const SIGN_IN_ENDED = 'sign-in-ended';

/**
 * Renews an OAuth sign-in with its refresh token (RFC 6749 section 6). The new credentials keep
 * the account values, and the old refresh token when the app sends no new one. When the app says
 * the refresh token is no longer good (`invalid_grant`: it was withdrawn, or has run out),
 * CONNECTION_FAILED with details.reason SIGN_IN_ENDED: the person has to connect the app again.
 * Any other failure (the app could not be reached, or refused the Hub's own client id and secret)
 * is CONNECTION_FAILED without it, and can be tried again.
 */
export async function renewTokens(
  connectorId: string,
  auth: OAuth2Auth,
  credentials: OAuthCredentials,
  env: ConnectorEnvironment,
): Promise<OAuthCredentials> {
  const ended = () =>
    new HubError('CONNECTION_FAILED', {
      message: 'The sign-in to this app has ended. Connect it again.',
      details: { reason: SIGN_IN_ENDED },
    });
  if (!credentials.refreshToken) throw ended();
  const reply = await askForTokens(
    connectorId,
    auth,
    { grant_type: 'refresh_token', refresh_token: credentials.refreshToken },
    env,
  );
  const unreachable = () =>
    new HubError('CONNECTION_FAILED', {
      message: 'The sign-in to this app could not be renewed just now. Try again shortly.',
    });
  if (!reply) throw unreachable();
  // Only the app saying the refresh token itself is no longer good ends the sign-in. Any other
  // refusal, such as invalid_client when the Hub's own client secret is wrong for a while, is
  // the Hub's to put right, and the company's sign-in still stands (review after the plumbing,
  // progress and scan, finding 5).
  if (reply.body?.error === 'invalid_grant') throw ended();
  if (!reply.body || reply.status < 200 || reply.status >= 300) throw unreachable();
  const renewed = tokensFrom(reply.body, env.now());
  if (!renewed) throw unreachable();
  return {
    ...renewed,
    refreshToken: renewed.refreshToken ?? credentials.refreshToken,
    ...(renewed.scope === undefined && credentials.scope !== undefined
      ? { scope: credentials.scope }
      : {}),
    ...(credentials.account ? { account: credentials.account } : {}),
  };
}
