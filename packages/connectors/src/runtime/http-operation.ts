/**
 * The generic runtime for `http` tool operations: a declared web request to the connector's own
 * address, built from the validated input and the connection's account values. Placeholders are
 * written `{fieldKey}` for the input and `{account.key}` for the account:
 * - in the path, each is replaced by the value, URL-encoded;
 * - in query, header and body values, a value that is exactly one placeholder becomes the value
 *   as it is (left out when there is none), and other text has each placeholder replaced.
 * With no declared body, POST, PUT and PATCH send the whole input. Bodies are JSON unless the
 * operation says `form`.
 *
 * The address is the definition's baseUrl, or its baseUrlTemplate filled in from the account
 * values and then checked: https, and a host the definition names in baseUrlHosts. Every request
 * goes to a public https address, for every app (S-02). The built-in test app is no exception:
 * its own tools are builtin and run inside the Hub, so it never needs a local address, and a new
 * version of it with web tools gets the same checks as any other app.
 *
 * A list is read page by page when the operation declares `paging` (change request 041), and an
 * app that says "slow down" (429, or 503 to a read) is waited for and asked again.
 */
import {
  HubError,
  validationError,
  type ConnectorDefinition,
  type Credentials,
  type ToolDefinition,
  type ToolOperation,
  type ToolPaging,
} from '@hub/contracts';
import type { ConnectorEnvironment } from '../environment.js';
import { checkOutgoingUrl } from '../network/address-guard.js';
import type { HttpRequest, HttpResponse } from '../network/transport.js';

type HttpOperation = Extract<ToolOperation, { kind: 'http' }>;

const PLACEHOLDER = /\{(account\.)?([a-zA-Z][a-zA-Z0-9]*)\}/g;
const EXACT_PLACEHOLDER = /^\{(account\.)?([a-zA-Z][a-zA-Z0-9]*)\}$/;

/** Pages read for one call unless the operation says otherwise, and the most items kept. */
export const DEFAULT_MAX_PAGES = 10;
export const MAX_PAGED_ITEMS = 10_000;

/** How often an app that says "slow down" is asked again, and the longest single wait. */
export const RATE_LIMIT_RETRIES = 3;
export const MAX_RATE_LIMIT_WAIT_MS = 20_000;

/** What placeholders are filled from: the tool's input and the connection's account values. */
interface Values {
  input: Record<string, unknown>;
  account: Record<string, string>;
}

function text(value: unknown): string {
  return typeof value === 'string' ? value : JSON.stringify(value);
}

function valueOf(values: Values, account: string | undefined, key: string): unknown {
  return account ? values.account[key] : values.input[key];
}

function missing(account: string | undefined, key: string): HubError {
  if (account)
    return new HubError('CONNECTION_FAILED', {
      message: 'This connection does not say which account it is for. Connect it again.',
    });
  return validationError([{ field: `/${key}`, code: 'required', message: 'This is required.' }]);
}

function interpolate(template: string, values: Values, encode: boolean): string {
  return template.replace(PLACEHOLDER, (_, account: string | undefined, key: string) => {
    const value = valueOf(values, account, key);
    if (value === undefined) throw missing(account, key);
    if (!encode) return text(value);
    const segment = encodeURIComponent(text(value));
    // "." and ".." survive encoding and are resolved by URL parsing, so a value could move the
    // call to another address on the app. An empty value would join two segments.
    if (segment === '' || segment === '.' || segment === '..')
      throw account
        ? missing(account, key)
        : validationError([
            {
              field: `/${key}`,
              code: 'invalid',
              message: 'This value cannot be used in an address.',
            },
          ]);
    return segment;
  });
}

function substitute(value: unknown, values: Values): unknown {
  if (typeof value === 'string') {
    const exact = EXACT_PLACEHOLDER.exec(value);
    if (exact) return valueOf(values, exact[1], exact[2]!);
    return interpolate(value, values, false);
  }
  if (Array.isArray(value))
    return value.map((v) => substitute(v, values)).filter((v) => v !== undefined);
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const replaced = substitute(v, values);
      if (replaced !== undefined) out[k] = replaced;
    }
    return out;
  }
  return value;
}

/**
 * The connection's account values: what an OAuth sign-in recorded, or, for an app signed in to
 * with a key, the key's non-secret fields.
 */
export function accountValues(
  definition: ConnectorDefinition,
  credentials: Credentials,
): Record<string, string> {
  if (credentials.kind === 'oauth2') return credentials.account ?? {};
  if (credentials.kind === 'api-key' && definition.auth?.kind === 'api-key') {
    const open = definition.auth.fields.filter((f) => !f.secret).map((f) => f.key);
    return Object.fromEntries(
      open.flatMap((key) => {
        const value = credentials.values[key];
        return value === undefined ? [] : [[key, value] as const];
      }),
    );
  }
  return {};
}

function hostAllowed(hostname: string, hosts: readonly string[]): boolean {
  const host = hostname.toLowerCase();
  return hosts.some((allowed) =>
    allowed.startsWith('.')
      ? host.endsWith(allowed) && host.length > allowed.length
      : host === allowed,
  );
}

/**
 * The address an app's requests go to for this connection: baseUrl, or baseUrlTemplate with the
 * account values, which must make an https address with no sign-in, on a host in baseUrlHosts.
 * CONNECTION_FAILED otherwise: an account value never chooses where a sign-in is sent.
 */
export function resolveBaseUrl(
  definition: ConnectorDefinition,
  account: Record<string, string>,
): URL {
  if (definition.baseUrl) return new URL(definition.baseUrl);
  if (!definition.baseUrlTemplate) throw new HubError('CONNECTION_FAILED');
  const refused = () =>
    new HubError('CONNECTION_FAILED', {
      message: 'This connection’s account details do not give an address the app allows.',
    });
  let url: URL;
  try {
    url = new URL(interpolate(definition.baseUrlTemplate, { input: {}, account }, false));
  } catch (error) {
    if (error instanceof HubError) throw error;
    throw refused();
  }
  if (
    url.protocol !== 'https:' ||
    url.username !== '' ||
    url.password !== '' ||
    url.port !== '' ||
    !hostAllowed(url.hostname, definition.baseUrlHosts ?? [])
  )
    throw refused();
  url.search = '';
  url.hash = '';
  return url;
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

/** Headers the definition and the operation declare. A value with a line break is refused. */
function declaredHeaders(
  definition: ConnectorDefinition,
  operation: HttpOperation,
  values: Values,
): Record<string, string> {
  const out: Record<string, string> = {};
  const add = (headers: Record<string, string> | undefined, from: Values) => {
    for (const [name, template] of Object.entries(headers ?? {})) {
      const value = substitute(template, from);
      if (value === undefined) continue;
      const header = text(value);
      // eslint-disable-next-line no-control-regex
      if (/[\u0000-\u001f\u007f]/.test(header))
        throw validationError([
          { field: '', code: 'invalid', message: 'A value cannot be sent to the app as it is.' },
        ]);
      out[name.toLowerCase()] = header;
    }
  };
  add(definition.headers, { input: {}, account: values.account });
  add(operation.headers, values);
  return out;
}

/** A form body: each top-level value as text, lists repeated, nested values as JSON. */
function formBody(body: unknown): string {
  const form = new URLSearchParams();
  if (body && typeof body === 'object' && !Array.isArray(body))
    for (const [name, value] of Object.entries(body)) {
      if (value === undefined || value === null) continue;
      if (Array.isArray(value)) for (const item of value) form.append(name, text(item));
      else form.append(name, text(value));
    }
  return form.toString();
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
  const values: Values = { input, account: accountValues(definition, credentials) };
  const base = resolveBaseUrl(definition, values.account);
  const url = new URL(base.toString());
  url.pathname = `${base.pathname.replace(/\/$/, '')}${interpolate(operation.path, values, true)}`;
  if (url.origin !== base.origin) throw new HubError('CONNECTION_FAILED');
  for (const [name, template] of Object.entries(operation.query ?? {})) {
    const value = substitute(template, values);
    if (value !== undefined) url.searchParams.set(name, text(value));
  }

  await checkOutgoingUrl(url, { allowLocal: false, lookup: env.lookup });

  const headers: Record<string, string> = {
    accept: 'application/json',
    ...declaredHeaders(definition, operation, values),
    // The sign-in last: nothing declared can replace it.
    ...authHeaders(definition, credentials),
  };
  let content: unknown;
  if (operation.body !== undefined) content = substitute(operation.body, values);
  else if (['POST', 'PUT', 'PATCH'].includes(operation.method)) content = input;
  let body: string | undefined;
  if (content !== undefined) {
    const form = operation.bodyEncoding === 'form';
    body = form ? formBody(content) : JSON.stringify(content);
    headers['content-type'] = form ? 'application/x-www-form-urlencoded' : 'application/json';
  }

  return {
    url,
    method: operation.method,
    headers,
    ...(body !== undefined ? { body } : {}),
    signal,
    allowLocal: false,
  };
}

/**
 * The field names of a path. Only an object's own fields are ever followed or written, never
 * JavaScript's own object machinery: the definition schema refuses those names too (change
 * request 044; review after the plumbing, progress and scan, finding 6).
 */
function pathKeys(path: string): string[] {
  return path.split('.').filter(Boolean);
}

function ownField(value: unknown, key: string): unknown {
  if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return undefined;
  return (value as Record<string, unknown>)[key];
}

function pick(value: unknown, path: string | undefined): unknown {
  if (!path) return value;
  let current = value;
  for (const key of pathKeys(path)) {
    current = ownField(current, key);
    if (current === undefined) return undefined;
  }
  return current;
}

/** How long an app asks the Hub to wait (Retry-After: seconds or a date), in milliseconds. */
function retryAfterMs(response: HttpResponse, now: Date): number | undefined {
  const raw = response.headers['retry-after']?.trim();
  if (!raw) return undefined;
  if (/^\d+(\.\d+)?$/.test(raw)) return Number(raw) * 1000;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now.getTime());
}

/**
 * Sends a request, waiting and asking again when the app says to slow down: 429 for any request
 * (it was not carried out), 503 for a read only. Waits as long as the app asks (Retry-After), or
 * 1, 2 then 4 seconds, never longer than MAX_RATE_LIMIT_WAIT_MS at a time and never past the
 * call's own time limit. After RATE_LIMIT_RETRIES tries the last reply is returned.
 */
export async function sendPatiently(
  request: HttpRequest,
  env: ConnectorEnvironment,
): Promise<HttpResponse> {
  for (let attempt = 0; ; attempt += 1) {
    const response = await env.transport(request);
    const slowDown =
      response.status === 429 || (response.status === 503 && request.method === 'GET');
    if (!slowDown || attempt >= RATE_LIMIT_RETRIES) return response;
    const asked = retryAfterMs(response, env.now());
    if (asked !== undefined && asked > MAX_RATE_LIMIT_WAIT_MS) return response;
    await env.wait(asked ?? 1000 * 2 ** attempt, request.signal);
  }
}

function failure(response: HttpResponse): HubError {
  if (response.status === 401 || response.status === 403)
    return new HubError('CONNECTION_FAILED', {
      message: 'The app did not accept the stored sign-in. Connect it again.',
      details: { status: response.status },
    });
  if (response.status === 429)
    return new HubError('CONNECTION_FAILED', {
      message: 'The app is limiting how often it can be asked. Try again in a few minutes.',
      details: { status: response.status },
    });
  return new HubError('CONNECTION_FAILED', { details: { status: response.status } });
}

function parse(response: HttpResponse): unknown {
  if (response.status < 200 || response.status >= 300) throw failure(response);
  if (response.body.trim() === '') return {};
  try {
    return JSON.parse(response.body) as unknown;
  } catch {
    throw new HubError('CONNECTION_FAILED', {
      message: 'The app sent a reply the Hub cannot read.',
    });
  }
}

/** The address a Link header names as rel="next", if it is on the same origin as the request. */
function nextLink(response: HttpResponse, current: URL): URL | undefined {
  const header = response.headers.link;
  if (!header) return undefined;
  for (const part of header.split(',')) {
    const match = /<([^>]+)>\s*;(.*)/.exec(part.trim());
    if (!match || !/rel\s*=\s*"?next"?/i.test(match[2]!)) continue;
    try {
      const next = new URL(match[1]!, current);
      return next.origin === current.origin ? next : undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function tooMuch(pages: number): HubError {
  return new HubError('CONNECTION_FAILED', {
    message: `The app has more than the Hub reads in one go (${pages} pages). Ask for less at a time.`,
    details: { reason: 'too-many-pages', pages },
  });
}

/**
 * Reads every page of a list. Returns the first page's reply with every page's items at
 * itemsPath. Never a part: more pages than allowed, or more items than MAX_PAGED_ITEMS, fails.
 */
async function readPages(
  first: HttpRequest,
  paging: ToolPaging,
  env: ConnectorEnvironment,
): Promise<unknown> {
  const maxPages = paging.maxPages ?? DEFAULT_MAX_PAGES;
  const badList = () =>
    new HubError('CONNECTION_FAILED', { message: 'The app sent a reply the Hub cannot read.' });
  const itemsOf = (reply: unknown): unknown[] => {
    const items = pick(reply, paging.itemsPath);
    if (items === undefined || items === null) return [];
    if (!Array.isArray(items)) throw badList();
    return items;
  };

  let request = first;
  let whole: unknown;
  const all: unknown[] = [];
  let page = paging.kind === 'page' ? (paging.firstPage ?? 1) : 0;
  if (paging.kind === 'page') {
    const url = new URL(request.url);
    url.searchParams.set(paging.pageParam, String(page));
    request = { ...request, url };
  }
  for (let read = 1; ; read += 1) {
    const response = await sendPatiently(request, env);
    const reply = parse(response);
    const items = itemsOf(reply);
    if (read === 1) whole = reply;
    all.push(...items);
    if (all.length > MAX_PAGED_ITEMS) throw tooMuch(read);

    const url = new URL(request.url);
    let next: URL | undefined;
    if (paging.kind === 'cursor') {
      const cursor = pick(reply, paging.cursorPath);
      if (cursor !== undefined && cursor !== null && cursor !== '' && cursor !== false) {
        url.searchParams.set(paging.cursorParam, text(cursor));
        next = url;
      }
    } else if (paging.kind === 'page') {
      if (items.length > 0) {
        page += 1;
        url.searchParams.set(paging.pageParam, String(page));
        next = url;
      }
    } else if (paging.kind === 'offset') {
      if (items.length > 0) {
        url.searchParams.set(paging.offsetParam, String(all.length));
        next = url;
      }
    } else next = nextLink(response, url);

    if (!next) break;
    if (read >= maxPages) throw tooMuch(maxPages);
    await checkOutgoingUrl(next, { allowLocal: false, lookup: env.lookup });
    request = { ...request, url: next };
  }

  // Put every page's items where the first page had its own.
  const keys = pathKeys(paging.itemsPath);
  if (keys.length === 0) return all;
  if (whole === null || typeof whole !== 'object') throw badList();
  let holder = whole as Record<string, unknown>;
  for (const key of keys.slice(0, -1)) {
    const inner = ownField(holder, key);
    if (inner === null || typeof inner !== 'object') throw badList();
    holder = inner as Record<string, unknown>;
  }
  // The first page's items were read from this own field, so it is one.
  if (!Object.hasOwn(holder, keys.at(-1)!)) throw badList();
  holder[keys.at(-1)!] = all;
  return whole;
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
  const paging = tool.operation.paging;
  const reply =
    paging && tool.operation.method === 'GET'
      ? await readPages(request, paging, env)
      : parse(await sendPatiently(request, env));
  return pick(reply, tool.operation.resultPath);
}

/**
 * Asks the app, straight after sign-in, for an account value the definition says to look up: a
 * GET to `path` on the app's own address, the value read at `resultPath` of the reply.
 */
export async function readAccountValue(
  definition: ConnectorDefinition,
  lookup: { path: string; resultPath: string },
  credentials: Credentials,
  env: ConnectorEnvironment,
): Promise<unknown> {
  const request = await buildHttpRequest(
    definition,
    { kind: 'http', method: 'GET', path: lookup.path },
    {},
    credentials,
    env,
    AbortSignal.timeout(env.callTimeoutMs),
  );
  return pick(parse(await sendPatiently(request, env)), lookup.resultPath);
}
