/**
 * The web app's REST and MCP entry points, for the cross-surface isolation tests. Requests go
 * through handleApiRequest and handleMcpRequest exactly as the /api/v1 and /mcp routes send them,
 * on the REST API's own test harness (apps/web/src/api/testing/harness.ts): a fresh database with
 * platform data and the app catalogue, organisations with one member per role, and access tokens.
 * apps/web is built with bundler module resolution and is not a package with an entry point, so
 * the files are loaded by path at run time (vitest resolves them as the web app's own tests do)
 * and their shapes are declared here. Nothing here changes the web app.
 */
import { join } from 'node:path';
import type pg from 'pg';
import type { Actor, OrgRole, TokenScope } from '@playbook/contracts';
import type { Database } from '@playbook/db';
import type { TestDatabase } from '@playbook/db/testing';

export type Person = Actor & { kind: 'user'; name: string; email: string };

export interface Organisation {
  id: string;
  slug: string;
  name: string;
  owner: Person;
  admin: Person;
  approver: Person;
  editor: Person;
  viewer: Person;
}

export interface CallOptions {
  token?: string;
  cookie?: string;
  body?: unknown;
  form?: FormData;
  headers?: Record<string, string>;
}

export interface ApiResult {
  status: number;
  body: unknown;
  headers: Headers;
  text: string;
}

/** The REST API's test harness (apps/web/src/api/testing/harness.ts). */
export interface ApiHarness {
  tdb: TestDatabase;
  owner: pg.Pool;
  db: Database;
  organisation(opts?: { operator?: boolean; name?: string }): Promise<Organisation>;
  member(orgId: string, role: OrgRole, name?: string): Promise<Person>;
  token(person: Actor, scopes?: TokenScope[], agentId?: string): Promise<string>;
  agent(organisation: Organisation, ceiling?: 'editor' | 'viewer'): Promise<string>;
  call(method: string, path: string, options?: CallOptions): Promise<ApiResult>;
  close(): Promise<void>;
}

const source = (path: string) =>
  join(import.meta.dirname, '..', '..', '..', 'apps', 'web', 'src', path);

/** A new REST API harness on its own test database. */
export async function createApiHarness(): Promise<ApiHarness> {
  const module = (await import(/* @vite-ignore */ source('api/testing/harness.ts'))) as {
    createApiHarness(): Promise<ApiHarness>;
  };
  return module.createApiHarness();
}

type McpHandler = (request: Request, options: { db: Database }) => Promise<Response>;
let mcpHandler: McpHandler | undefined;

async function handleMcpRequest(request: Request, db: Database): Promise<Response> {
  if (!mcpHandler) {
    const module = (await import(/* @vite-ignore */ source('mcp/handler.ts'))) as {
      handleMcpRequest: McpHandler;
    };
    mcpHandler = module.handleMcpRequest;
  }
  return mcpHandler(request, { db });
}

export interface ToolResult {
  content: { type: string; text: string }[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

let rpcId = 0;

/** One JSON-RPC message to /mcp, as an MCP tool sends it; the JSON-RPC answer and its raw text. */
export async function mcp(
  db: Database,
  token: string,
  method: string,
  params: Record<string, unknown> = {},
): Promise<{ status: number; body: Record<string, unknown>; text: string }> {
  const request = new Request('http://localhost:3000/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': '2025-06-18',
      authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: (rpcId += 1), method, params }),
  });
  const response = await handleMcpRequest(request, db);
  const raw = await response.text();
  const data = (response.headers.get('content-type') ?? '').includes('text/event-stream')
    ? raw
        .split('\n')
        .filter((line) => line.startsWith('data:'))
        .map((line) => line.slice(5).trim())
        .join('')
    : raw;
  return {
    status: response.status,
    body: data ? (JSON.parse(data) as Record<string, unknown>) : {},
    text: raw,
  };
}

/** Calls one MCP tool; the tool's result (an error result is returned, not thrown). */
export async function callTool(
  db: Database,
  token: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ result: ToolResult; text: string }> {
  const { status, body, text } = await mcp(db, token, 'tools/call', { name, arguments: args });
  if (status !== 200 || body.error)
    throw new Error(`${name}: ${status} ${JSON.stringify(body.error ?? body)}`);
  return { result: body.result as ToolResult, text };
}

/** The standard error code of a refused tool call, or undefined when it succeeded. */
export function toolErrorCode(result: ToolResult): string | undefined {
  if (!result.isError) return undefined;
  try {
    return (JSON.parse(result.content[0]!.text) as { code?: string }).code;
  } catch {
    return 'UNREADABLE';
  }
}
