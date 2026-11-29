/**
 * The MCP endpoint at /mcp (streamable HTTP, stateless): MCP tools connect
 * with an access token, exactly as programs use the REST API. For each request it
 *
 * 1. refuses another site's pages (an Origin that is not Playbook's own);
 * 2. signs the caller in with `Authorization: Bearer <token>` (core/tokens), under the same
 *    limit on failed sign-ins per network address; anything else is 401;
 * 3. counts the request against the token's request limit, unless it calls a tool (each tool
 *    call is counted by the REST API it goes through);
 * 4. hands the request to the MCP SDK's handler, with a server holding the tools the token may
 *    use (server.ts).
 *
 * Every rule a tool meets is in the REST API and the core services it calls.
 */
import { PlaybookError, ERROR_CODES, type PlaybookErrorShape } from '@playbook/contracts';
import {
  appDatabase,
  clientAddress,
  recordFailedTokenSignIn,
  resolveAccessToken,
  takeTokenRequest,
  tokenSignInsBlocked,
} from '@playbook/core';
import {
  DEFAULT_MAX_REQUEST_BODY_SIZE,
  createMcpHandler,
  readRequestBody,
  type McpHttpHandler,
} from '@modelcontextprotocol/server';
import type { ApiDatabase } from '../api/types';
import { createPlaybookMcpServer, type McpSession } from './server';

/** Where the MCP server is served. */
export const MCP_PATH = '/mcp';

export interface McpOptions {
  /** The hub_app database. Defaults to appDatabase(); tests pass their own. */
  db?: ApiDatabase;
}

const TOKEN_NEEDED =
  'Connect with an access token: send Authorization: Bearer followed by a token from Settings, AI tools and access.';
const TOKEN_REFUSED =
  'This access token is not valid. It may have expired or been revoked. Create a new one in Settings, AI tools and access.';

let handler: McpHttpHandler | undefined;

/** The SDK's handler, made once: each request gets a fresh server for its own caller. */
function sdkHandler(): McpHttpHandler {
  handler ??= createMcpHandler(
    (context) => createPlaybookMcpServer(context.authInfo!.extra!.session as McpSession),
    {
      onerror: (error) => console.error('MCP:', error.message),
    },
  );
  return handler;
}

function refusal(
  status: number,
  error: PlaybookErrorShape,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(error), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  });
}

function challenge(message: string, invalid: boolean): Response {
  return refusal(
    401,
    { code: 'UNAUTHENTICATED', message },
    {
      'www-authenticate': `Bearer realm="Playbook"${invalid ? ', error="invalid_token"' : ''}`,
    },
  );
}

/** Playbook's own address: APP_URL when set, otherwise the request's. */
function ownOrigin(request: Request): string {
  const configured = process.env.APP_URL;
  try {
    if (configured) return new URL(configured).origin;
  } catch {
    // Falls back to the request's own origin.
  }
  return new URL(request.url).origin;
}

/** Whether a JSON-RPC body (one message or a batch) calls a tool. */
function callsTool(text: string): boolean {
  try {
    const parsed = JSON.parse(text) as unknown;
    const messages = Array.isArray(parsed) ? parsed : [parsed];
    return messages.some(
      (m) =>
        typeof m === 'object' && m !== null && (m as { method?: unknown }).method === 'tools/call',
    );
  } catch {
    return false;
  }
}

/** Answers one request to /mcp. */
export async function handleMcpRequest(
  request: Request,
  options: McpOptions = {},
): Promise<Response> {
  try {
    const origin = request.headers.get('origin');
    const own = ownOrigin(request);
    if (origin && origin !== own && origin !== new URL(request.url).origin)
      return refusal(403, {
        code: 'FORBIDDEN',
        message: 'The MCP server takes requests from programs, not from other websites.',
      });

    const authorization = request.headers.get('authorization');
    if (!authorization) return challenge(TOKEN_NEEDED, false);
    // One rule for the visitor's address everywhere; unknown is shared.
    const address = clientAddress(request.headers);
    const blocked = await tokenSignInsBlocked(address);
    if (!blocked.allowed)
      return refusal(429, new PlaybookError('RATE_LIMITED').toJSON(), {
        'retry-after': String(blocked.retryAfterSeconds),
      });
    const db = options.db ?? appDatabase();
    const bearer = /^Bearer\s+(\S+)\s*$/i.exec(authorization);
    const resolution = bearer ? await resolveAccessToken(db, bearer[1]!, { address }) : null;
    if (!resolution?.ok) {
      await recordFailedTokenSignIn(address);
      return challenge(TOKEN_REFUSED, true);
    }
    const caller = resolution.caller;

    // Read the body once, within the SDK's own limit, to see whether it calls a tool.
    let forward = request;
    let toolCall = false;
    if (request.method === 'POST') {
      const read = await readRequestBody(request, DEFAULT_MAX_REQUEST_BODY_SIZE);
      if (read.tooLarge)
        return refusal(
          413,
          new PlaybookError('FILE_TOO_LARGE', { message: 'This request is too large.' }).toJSON(),
        );
      toolCall = callsTool(read.text);
      const headers = new Headers(request.headers);
      headers.delete('content-length');
      forward = new Request(request.url, { method: 'POST', headers, body: read.text });
    }
    if (!toolCall) {
      const decision = await takeTokenRequest(caller.tokenId);
      if (!decision.allowed)
        return refusal(429, new PlaybookError('RATE_LIMITED').toJSON(), {
          'retry-after': String(decision.retryAfterSeconds),
        });
    }

    const session: McpSession = {
      db,
      caller,
      secret: bearer![1]!,
      origin: new URL(request.url).origin,
      forwardedFor: request.headers.get('x-forwarded-for'),
    };
    return await sdkHandler().fetch(forward, {
      authInfo: {
        token: session.secret,
        clientId: caller.tokenId,
        scopes: [...caller.scopes],
        extra: { session },
      },
    });
  } catch (error) {
    const hub =
      error instanceof PlaybookError ? error : new PlaybookError('INTERNAL', { cause: error });
    if (hub.code === 'INTERNAL') console.error(error);
    return refusal(ERROR_CODES[hub.code].status, hub.toJSON());
  }
}
