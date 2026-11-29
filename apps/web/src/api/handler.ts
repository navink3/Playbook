/**
 * The REST API under /api/v1: one handler for every operation. For each request it
 *
 * 1. finds the operation in the OpenAPI document (unknown paths are NOT_FOUND);
 * 2. works out who is calling: a bearer access token (resolved by core/tokens), or the person's
 *    session cookie; a token that is not valid is UNAUTHENTICATED;
 * 3. applies the request limits per token and per person (RATE_LIMITED, with Retry-After);
 * 4. checks the path, query and body against the document (VALIDATION_FAILED naming each field);
 * 5. calls the operation's mapping in src/api/areas, which calls one core service with the
 *    actor and, for tokens, the token's scopes;
 * 6. returns the documented status and body, or the standard error shape.
 *
 * Routes add nothing to this. Every rule lives in the core services.
 */
import {
  ERROR_CODES,
  PlaybookError,
  validationError,
  type PlaybookErrorShape,
  type ValidationIssue,
} from '@playbook/contracts';
import {
  actorFor,
  appDatabase,
  clientAddress,
  getSignedInPerson,
  identity,
  recordFailedTokenSignIn,
  requireTokenScope,
  resolveAccessToken,
  takePersonRequest,
  takeTokenRequest,
  tokenSignInsBlocked,
} from '@playbook/core';
import { MAPPED_OPERATIONS } from './areas';
import { apiDocument, matchOperation, type ApiOperation } from './openapi';
import type {
  ApiCaller,
  ApiContext,
  ApiDatabase,
  OperationHandler,
  OperationMap,
  UploadedFile,
} from './types';
import { checkJsonBody, checkParameters } from './validation';
import { conform } from './wire';

/** Where the API is served. */
export const API_BASE_PATH = '/api/v1';

export interface ApiOptions {
  /** The hub_app database. Defaults to appDatabase(); tests pass their own. */
  db?: ApiDatabase;
  /** The mappings to dispatch to. Defaults to every mapping file. */
  handlers?: OperationMap;
  /**
   * The MCP server calling on an outside AI tool's behalf: operations that answer outside AI tools
   * differently say so in their mapping. Server-side only.
   */
  outsideTool?: boolean;
}

const NO_STORE = { 'cache-control': 'no-store' };

/**
 * The largest request bodies the API reads, in bytes: 1 MB of JSON, and for a file upload just over
 * the largest file core accepts (documents, 25 MB). Anything larger is refused before it is read
 * into memory.
 */
export const API_BODY_LIMITS = {
  jsonBytes: 1024 * 1024,
  uploadBytes: 26 * 1024 * 1024,
} as const;

function megabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function tooLarge(maxBytes: number): PlaybookError {
  return new PlaybookError('FILE_TOO_LARGE', {
    message: `This request is too large. The most this address reads is ${megabytes(maxBytes)}.`,
  });
}

/**
 * The request's body, read a piece at a time and never past the limit: refused by the size it
 * declares, and again while reading, since the declared size can be missing or wrong.
 */
async function readLimited(request: Request, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(request.headers.get('content-length') ?? '');
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge(maxBytes);
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const pieces: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw tooLarge(maxBytes);
    }
    pieces.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const piece of pieces) {
    bytes.set(piece, offset);
    offset += piece.byteLength;
  }
  return bytes;
}

const TOKEN_REFUSED =
  'This access token is not valid. It may have expired or been revoked. Create a new one in Settings, AI tools and access.';
const NO_ORGANISATION = 'You are not working in an organisation yet. Create or join one first.';
const NOT_MAPPED = 'This part of the API is not available yet.';

class RateLimited extends PlaybookError {
  constructor(readonly retryAfterSeconds: number) {
    super('RATE_LIMITED');
  }
}

function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...NO_STORE, ...headers },
  });
}

/** Applies a mapping's service-to-request field paths to an error's issues. */
function remapFields(error: PlaybookError, fields: OperationHandler['fields']): PlaybookError {
  if (!fields || fields.length === 0) return error;
  const map = (field: string): string => {
    for (const [from, to] of fields)
      if (field.startsWith(from)) return to + field.slice(from.length);
    return field;
  };
  const issues = error.details?.issues?.map((i: ValidationIssue) => ({
    ...i,
    field: map(i.field),
  }));
  return new PlaybookError(error.code, {
    message: error.message,
    ...(error.field !== undefined ? { field: map(error.field) } : {}),
    ...(error.details !== undefined
      ? { details: { ...error.details, ...(issues ? { issues } : {}) } }
      : {}),
    cause: error.cause,
  });
}

/** The standard error response for anything thrown. Unexpected failures are logged and shown plainly. */
export function errorResponse(thrown: unknown): Response {
  const error =
    thrown instanceof PlaybookError ? thrown : new PlaybookError('INTERNAL', { cause: thrown });
  if (error.code === 'INTERNAL') console.error(thrown);
  const body: PlaybookErrorShape = error.toJSON();
  const headers: Record<string, string> =
    error instanceof RateLimited ? { 'retry-after': String(error.retryAfterSeconds) } : {};
  return json(ERROR_CODES[error.code].status, body, headers);
}

/** The OpenAPI document itself, at /api/v1, /api/v1/openapi.yaml and /api/v1/openapi.json. */
function documentResponse(path: string): Response {
  const { text, document } = apiDocument();
  if (path === '/openapi.json')
    return json(200, document, { 'cache-control': 'public, max-age=300' });
  return new Response(text, {
    status: 200,
    headers: {
      'content-type': 'application/yaml; charset=utf-8',
      'cache-control': 'public, max-age=300',
    },
  });
}

async function identify(
  request: Request,
  db: ApiDatabase,
  operation: ApiOperation,
  pathParameters: Record<string, string>,
): Promise<ApiCaller> {
  const authorization = request.headers.get('authorization');
  if (authorization !== null && !operation.public) {
    // One rule for the visitor's address everywhere; unknown is shared.
    const address = clientAddress(request.headers);
    const blocked = await tokenSignInsBlocked(address);
    if (!blocked.allowed) throw new RateLimited(blocked.retryAfterSeconds);
    const bearer = /^Bearer\s+(\S+)\s*$/i.exec(authorization);
    const resolution = bearer ? await resolveAccessToken(db, bearer[1]!, { address }) : null;
    if (!resolution?.ok) {
      await recordFailedTokenSignIn(address);
      throw new PlaybookError('UNAUTHENTICATED', { message: TOKEN_REFUSED });
    }
    return { kind: 'token', token: resolution.caller };
  }
  const person = await getSignedInPerson(request);
  if (!person) return { kind: 'anonymous' };
  // A person may act in any organisation they belong to that the path names; otherwise in the
  // one their session is working in.
  const named = pathParameters.orgId;
  const actor =
    (named ? await actorFor(db, { userId: person.userId, activeOrganizationId: named }) : null) ??
    (await actorFor(db, person));
  return { kind: 'session', person, actor };
}

async function takeRequest(caller: ApiCaller): Promise<void> {
  const decision =
    caller.kind === 'token'
      ? await takeTokenRequest(caller.token.tokenId)
      : caller.kind === 'session'
        ? await takePersonRequest(caller.person.userId)
        : { allowed: true, retryAfterSeconds: 0 };
  if (!decision.allowed) throw new RateLimited(decision.retryAfterSeconds);
}

/** The origin of a header's address, or null when it is missing or not an address. */
function originOf(value: string | null): string | null {
  if (!value || value === 'null') return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/**
 * Session requests that change something must come from Playbook's own pages: their Origin, or
 * failing that their Referer, must be APP_URL's. A request with neither is refused, and request.url
 * is not used, since behind a proxy it may hold an internal address.
 */
function checkOrigin(request: Request, caller: ApiCaller): void {
  if (caller.kind !== 'session' || request.method === 'GET') return;
  const own = new URL(identity().options.appUrl).origin;
  const from = originOf(request.headers.get('origin')) ?? originOf(request.headers.get('referer'));
  if (from !== own)
    throw new PlaybookError('FORBIDDEN', {
      message:
        'Requests signed in with a session must come from Playbook itself. Use an access token.',
    });
}

async function readBody(
  request: Request,
  operation: ApiOperation,
): Promise<{ body: Record<string, unknown>; file?: UploadedFile }> {
  if (!operation.body) return { body: {} };
  if (operation.body.contentType === 'multipart/form-data') {
    const upload = await readLimited(request, API_BODY_LIMITS.uploadBytes);
    let form: FormData;
    try {
      form = await new Request(request.url, {
        method: 'POST',
        headers: { 'content-type': request.headers.get('content-type') ?? '' },
        body: Buffer.from(upload),
      }).formData();
    } catch {
      throw validationError([
        { field: '/file', code: 'required', message: 'Send the file as multipart form data.' },
      ]);
    }
    const body: Record<string, unknown> = {};
    let file: UploadedFile | undefined;
    for (const [key, value] of form.entries()) {
      if (key === 'file' && typeof value !== 'string')
        file = { name: value.name, bytes: new Uint8Array(await value.arrayBuffer()) };
      else if (typeof value === 'string') body[key] = value;
    }
    if (!file)
      throw validationError([
        { field: '/file', code: 'required', message: 'This is required. Choose a file to upload.' },
      ]);
    return { body, file };
  }
  const text = new TextDecoder().decode(await readLimited(request, API_BODY_LIMITS.jsonBytes));
  if (text.trim() === '') {
    if (operation.body.required && !acceptsEmpty(operation))
      throw validationError([
        { field: '', code: 'required', message: 'This request needs a body.' },
      ]);
    checkJsonBody(operation, {});
    return { body: {} };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw validationError([
      { field: '', code: 'invalid-format', message: 'The request body could not be read.' },
    ]);
  }
  checkJsonBody(operation, parsed);
  return { body: (parsed ?? {}) as Record<string, unknown> };
}

/** A body whose schema requires nothing may be left out (acceptChangeRequest with no resolutions). */
function acceptsEmpty(operation: ApiOperation): boolean {
  const schema = operation.body?.schema as { $ref?: string; required?: unknown[] } | undefined;
  if (!schema) return true;
  const resolved = schema.$ref
    ? (apiDocument().document.components.schemas[schema.$ref.split('/').pop()!] as {
        required?: unknown[];
      })
    : schema;
  return !resolved?.required || resolved.required.length === 0;
}

function successResponse(operation: ApiOperation, result: unknown): Response {
  if (result instanceof Response) return result;
  if (operation.successStatus === 204)
    return new Response(null, { status: 204, headers: NO_STORE });
  return json(operation.successStatus, conform(result, operation.success?.schema) ?? {});
}

/** Answers one request to /api/v1. */
export async function handleApiRequest(
  request: Request,
  options: ApiOptions = {},
): Promise<Response> {
  const url = new URL(request.url);
  const path =
    url.pathname.slice(url.pathname.indexOf(API_BASE_PATH) + API_BASE_PATH.length) || '/';
  if (request.method === 'GET' && ['/', '/openapi.yaml', '/openapi.json'].includes(path))
    return documentResponse(path);

  try {
    const match = matchOperation(request.method, path.replace(/\/$/, '') || '/');
    if (!match.operation)
      throw new PlaybookError('NOT_FOUND', {
        ...(match.pathKnown ? { message: 'This address does not take that kind of request.' } : {}),
      });
    const { operation, pathParameters } = match;
    const handler = (options.handlers ?? MAPPED_OPERATIONS)[operation.operationId];
    const db = options.db ?? appDatabase();

    const caller = await identify(request, db, operation, pathParameters);
    await takeRequest(caller);
    const need = handler?.caller ?? (operation.public ? 'public' : 'actor');
    if (need !== 'public' && caller.kind === 'anonymous')
      throw new PlaybookError('UNAUTHENTICATED');
    if (!handler) throw new PlaybookError('NOT_FOUND', { message: NOT_MAPPED });
    checkOrigin(request, caller);

    const actor =
      caller.kind === 'token'
        ? caller.token.actor
        : caller.kind === 'session'
          ? caller.actor
          : null;
    if (need === 'actor' && !actor)
      throw new PlaybookError('NOT_FOUND', { message: NO_ORGANISATION });
    const tokenScopes = caller.kind === 'token' ? caller.token.scopes : undefined;
    if (handler.scope)
      await requireTokenScope(
        db,
        actor,
        handler.scope,
        `api.${operation.operationId}`,
        tokenScopes,
      );

    const parameters = checkParameters(operation, pathParameters, url.searchParams);
    const { body, file } = await readBody(request, operation);
    const context: ApiContext = {
      db,
      operation,
      caller,
      actor: actor ?? { kind: 'user', id: '', orgId: '' },
      options: tokenScopes ? { tokenScopes } : {},
      path: parameters.path,
      query: parameters.query,
      body,
      ...(file ? { file } : {}),
      request,
      ...(options.outsideTool ? { outsideTool: true } : {}),
    };
    let result: unknown;
    try {
      result = await handler.handle(context);
    } catch (error) {
      throw error instanceof PlaybookError ? remapFields(error, handler.fields) : error;
    }
    return successResponse(operation, result);
  } catch (error) {
    return errorResponse(error);
  }
}
