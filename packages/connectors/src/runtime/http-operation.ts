/**
 * The generic runtime for `http` tool operations: a declared web request to the connector's own
 * base URL, built from the validated input. Placeholders are written `{fieldKey}`:
 * - in the path, each is replaced by the input value, URL-encoded;
 * - in query and body values, a value that is exactly `{fieldKey}` becomes the input value as it
 *   is (left out when the input has none), and other text has each placeholder replaced.
 * With no declared body, POST, PUT and PATCH send the whole input as JSON.
 *
 * Every request goes to a public https address, for every app (S-02). The built-in test app is no
 * exception: its own tools are builtin and run inside the Hub, so it never needs a local address,
 * and a new version of it with web tools gets the same checks as any other app.
 */
import {
  HubError,
  validationError,
  type ConnectorDefinition,
  type Credentials,
  type ToolDefinition,
  type ToolOperation,
} from '@hub/contracts';
import type { ConnectorEnvironment } from '../environment.js';
import { checkOutgoingUrl } from '../network/address-guard.js';
import type { HttpRequest } from '../network/transport.js';

type HttpOperation = Extract<ToolOperation, { kind: 'http' }>;

const PLACEHOLDER = /\{([a-zA-Z][a-zA-Z0-9]*)\}/g;
const EXACT_PLACEHOLDER = /^\{([a-zA-Z][a-zA-Z0-9]*)\}$/;

function text(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function interpolate(template: string, input: Record<string, unknown>, encode: boolean): string {
  return template.replace(PLACEHOLDER, (_, key: string) => {
    const value = input[key];
    if (value === undefined)
      throw validationError([{ field: `/${key}`, code: 'required', message: 'This is required.' }]);
    if (!encode) return text(value);
    const segment = encodeURIComponent(text(value));
    // "." and ".." survive encoding and are resolved by URL parsing, so an input could move the
    // call to another address on the app. An empty value would join two segments.
    if (segment === '' || segment === '.' || segment === '..')
      throw validationError([
        { field: `/${key}`, code: 'invalid', message: 'This value cannot be used in an address.' },
      ]);
    return segment;
  });
}

function substitute(value: unknown, input: Record<string, unknown>): unknown {
  if (typeof value === 'string') {
    const exact = EXACT_PLACEHOLDER.exec(value);
    if (exact) return input[exact[1]!];
    return interpolate(value, input, false);
  }
  if (Array.isArray(value))
    return value.map((v) => substitute(v, input)).filter((v) => v !== undefined);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const replaced = substitute(v, input);
      if (replaced !== undefined) out[k] = replaced;
    }
    return out;
  }
  return value;
}

function authHeaders(
  definition: ConnectorDefinition,
  credentials: Credentials,
): Record<string, string> {
  const auth = definition.auth;
  if (credentials.kind === 'oauth2') return { authorization: `Bearer ${credentials.accessToken}` };
  if (credentials.kind === 'api-key' && auth?.kind === 'api-key' && auth.header) {
    const value = credentials.values[auth.header.field];
    if (!value) throw new HubError('CONNECTION_FAILED');
    return { [auth.header.name.toLowerCase()]: `${auth.header.prefix ?? ''}${value}` };
  }
  return {};
}

/** The request an http tool sends. Throws CONNECTION_FAILED for an address that is not allowed. */
export async function buildHttpRequest(
  definition: ConnectorDefinition,
  operation: HttpOperation,
  input: Record<string, unknown>,
  credentials: Credentials,
  env: ConnectorEnvironment,
  signal: AbortSignal,
): Promise<HttpRequest> {
  if (!definition.baseUrl) throw new HubError('CONNECTION_FAILED');
  const base = new URL(definition.baseUrl);
  const url = new URL(base.toString());
  url.pathname = `${base.pathname.replace(/\/$/, '')}${interpolate(operation.path, input, true)}`;
  if (url.origin !== base.origin) throw new HubError('CONNECTION_FAILED');
  for (const [name, template] of Object.entries(operation.query ?? {})) {
    const value = substitute(template, input);
    if (value !== undefined) url.searchParams.set(name, text(value));
  }

  await checkOutgoingUrl(url, { allowLocal: false, lookup: env.lookup });

  const headers: Record<string, string> = {
    accept: 'application/json',
    ...authHeaders(definition, credentials),
  };
  let body: string | undefined;
  if (operation.body !== undefined) body = JSON.stringify(substitute(operation.body, input));
  else if (['POST', 'PUT', 'PATCH'].includes(operation.method)) body = JSON.stringify(input);
  if (body !== undefined) headers['content-type'] = 'application/json';

  return {
    url,
    method: operation.method,
    headers,
    ...(body !== undefined ? { body } : {}),
    signal,
    allowLocal: false,
  };
}

function pick(value: unknown, path: string | undefined): unknown {
  if (!path) return value;
  let current = value;
  for (const key of path.split('.').filter(Boolean)) {
    if (current === null || typeof current !== 'object') return undefined;
    current = (current as Record<string, unknown>)[key];
  }
  return current;
}

/** Sends an http tool's request and returns its result (at resultPath, if given). */
export async function callHttpTool(
  definition: ConnectorDefinition,
  tool: ToolDefinition & { operation: HttpOperation },
  input: Record<string, unknown>,
  credentials: Credentials,
  env: ConnectorEnvironment,
  signal: AbortSignal,
): Promise<unknown> {
  const request = await buildHttpRequest(
    definition,
    tool.operation,
    input,
    credentials,
    env,
    signal,
  );
  const response = await env.transport(request);
  if (response.status === 401 || response.status === 403)
    throw new HubError('CONNECTION_FAILED', {
      message: 'The app did not accept the stored sign-in. Connect it again.',
      details: { status: response.status },
    });
  if (response.status < 200 || response.status >= 300)
    throw new HubError('CONNECTION_FAILED', { details: { status: response.status } });
  if (response.body.trim() === '') return pick({}, tool.operation.resultPath);
  let parsed: unknown;
  try {
    parsed = JSON.parse(response.body);
  } catch {
    throw new HubError('CONNECTION_FAILED', {
      message: 'The app sent a reply the Hub cannot read.',
    });
  }
  return pick(parsed, tool.operation.resultPath);
}
