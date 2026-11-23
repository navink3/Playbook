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

/**
 * Exchanges an authorisation code for tokens at the definition's token address. Only https on a
 * public host is called. The app's reply is never included in an error.
 */
export async function exchangeAuthorisationCode(
  connectorId: string,
  auth: OAuth2Auth,
  params: { code: string; verifier?: string; redirectUri: string },
  env: ConnectorEnvironment,
): Promise<Extract<Credentials, { kind: 'oauth2' }>> {
  const { clientId, clientSecret } = oauthClient(connectorId, auth, env);
  const url = new URL(auth.tokenUrl);
  await checkOutgoingUrl(url, { allowLocal: false, lookup: env.lookup });

  const form = new URLSearchParams({
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.redirectUri,
    client_id: clientId,
    client_secret: clientSecret,
  });
  if (params.verifier) form.set('code_verifier', params.verifier);

  let response;
  try {
    response = await env.transport({
      url,
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: form.toString(),
      signal: AbortSignal.timeout(env.callTimeoutMs),
      allowLocal: false,
    });
  } catch {
    throw signInFailed();
  }
  if (response.status < 200 || response.status >= 300) throw signInFailed();

  let body: Record<string, unknown>;
  try {
    body = JSON.parse(response.body) as Record<string, unknown>;
  } catch {
    throw signInFailed();
  }
  const accessToken = body.access_token;
  const tokenType = body.token_type;
  if (typeof accessToken !== 'string' || accessToken.length === 0) throw signInFailed();
  if (tokenType !== undefined && String(tokenType).toLowerCase() !== 'bearer') throw signInFailed();

  const credentials: Extract<Credentials, { kind: 'oauth2' }> = { kind: 'oauth2', accessToken };
  if (typeof body.refresh_token === 'string') credentials.refreshToken = body.refresh_token;
  if (typeof body.scope === 'string') credentials.scope = body.scope;
  const expiresIn = Number(body.expires_in);
  if (Number.isFinite(expiresIn) && expiresIn > 0)
    credentials.expiresAt = new Date(env.now().getTime() + expiresIn * 1000).toISOString();
  return credentials;
}
