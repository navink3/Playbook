/**
 * The MCP server for one request (MCP tools): the tools the caller's token may use, each calling
 * its one REST operation through the API handler with the caller's own token. Before a tool that
 * names a repository or the Company Brain, core/exchange checks the publisher's switch "allow
 * export and outside AI tools" (checkOutsideToolAccess); a refusal is the tool's answer.
 */
import { PlaybookError, type PlaybookErrorShape } from '@playbook/contracts';
import { checkOutsideToolAccess, type TokenCaller } from '@playbook/core';
import {
  McpServer,
  type CallToolResult,
  type StandardSchemaWithJSON,
} from '@modelcontextprotocol/server';
import { handleApiRequest } from '../api';
import type { ApiDatabase } from '../api/types';
import { mcpTools, toolAllowed, toolRequest, type McpTool } from './tools';

/** What a request's tools need: who is calling and how to reach the API as them. */
export interface McpSession {
  db: ApiDatabase;
  caller: TokenCaller;
  /** The bearer token, sent with each tool's API request. */
  secret: string;
  /** Playbook's own address, for the API requests. */
  origin: string;
  /** The caller's network address, passed on for the request limits. */
  forwardedFor: string | null;
}

export const SERVER_NAME = 'the-hub';
export const SERVER_VERSION = '1.0.0';

export const SERVER_INSTRUCTIONS = [
  'Playbook holds typed, versioned business playbooks and each company’s Company Brain.',
  'You act with the permissions of the person whose access token you hold, in their organisation only.',
  'To change a repository: create_draft, then put_draft_entry for each entry (checked against its entry type: use get_entry_type first), then save_version, then propose_change.',
  'Nothing reaches the main version until a person reviews and accepts the change request. You cannot publish, accept, review, release or approve.',
  'Outside the owning organisation you see releases only. Repositories whose author has turned off outside AI tools are refused.',
].join(' ');

/** Tools that read the Company Brain of the organisation in their path. */
const BRAIN_TOOLS = new Set(['getBrain', 'listMissingInformation']);

/** Accepts any object; the REST API checks the arguments against the operation. */
function argumentsSchema(
  jsonSchema: Record<string, unknown>,
): StandardSchemaWithJSON<Record<string, unknown>, Record<string, unknown>> {
  return {
    '~standard': {
      version: 1,
      vendor: 'the-hub',
      validate: (value: unknown) =>
        typeof value === 'object' && value !== null && !Array.isArray(value)
          ? { value: value as Record<string, unknown> }
          : { issues: [{ message: 'The arguments must be an object.' }] },
      jsonSchema: { input: () => jsonSchema, output: () => jsonSchema },
    },
  };
}

function errorResult(error: PlaybookErrorShape): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(error) }], isError: true };
}

/** The switch, for tools that name a repository or read the Company Brain. */
async function checkSwitch(
  session: McpSession,
  tool: McpTool,
  args: Record<string, unknown>,
): Promise<void> {
  const options = { tokenScopes: session.caller.scopes };
  if (tool.pathParameters.includes('repositoryId'))
    await checkOutsideToolAccess(
      session.db,
      session.caller.actor,
      { repositoryId: args.repositoryId },
      options,
    );
  else if (BRAIN_TOOLS.has(tool.operationId)) {
    const actor = session.caller.actor;
    try {
      await checkOutsideToolAccess(session.db, actor, { brainOf: args.orgId }, options);
    } catch (error) {
      // The organisation's own Company Brain is started on first use, with the switch on: there
      // is nothing to refuse yet, and the read itself starts it or answers NOT_FOUND.
      const notStarted =
        error instanceof PlaybookError && error.code === 'NOT_FOUND' && args.orgId === actor.orgId;
      if (!notStarted) throw error;
    }
  }
}

/** Runs one tool: the switch, then its REST operation as the caller. */
export async function callTool(
  session: McpSession,
  tool: McpTool,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  try {
    await checkSwitch(session, tool, args);
  } catch (error) {
    if (error instanceof PlaybookError) return errorResult(error.toJSON());
    throw error;
  }
  const { method, path, body } = toolRequest(tool, args);
  const headers = new Headers({ authorization: `Bearer ${session.secret}` });
  if (session.forwardedFor) headers.set('x-forwarded-for', session.forwardedFor);
  if (body !== undefined) headers.set('content-type', 'application/json');
  const response = await handleApiRequest(
    new Request(`${session.origin}/api/v1${path}`, {
      method,
      headers,
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    // The operation answers as for an outside AI tool.
    { db: session.db, outsideTool: true },
  );
  const text = await response.text();
  if (!response.ok) {
    try {
      return errorResult(JSON.parse(text) as PlaybookErrorShape);
    } catch {
      return errorResult({ code: 'INTERNAL', message: 'Something went wrong on our side.' });
    }
  }
  if (response.status === 204 || text === '') return { content: [{ type: 'text', text: 'Done.' }] };
  const result = JSON.parse(text) as unknown;
  return {
    content: [{ type: 'text', text }],
    ...(result && typeof result === 'object' && !Array.isArray(result)
      ? { structuredContent: result as Record<string, unknown> }
      : {}),
  };
}

/** A server holding the tools this caller's token may use. */
export function createPlaybookMcpServer(session: McpSession): McpServer {
  const server = new McpServer(
    { name: SERVER_NAME, version: SERVER_VERSION },
    { instructions: SERVER_INSTRUCTIONS },
  );
  for (const tool of mcpTools()) {
    if (!toolAllowed(tool, session.caller.scopes)) continue;
    server.registerTool(
      tool.name,
      {
        description: tool.description,
        inputSchema: argumentsSchema(tool.inputSchema),
        annotations: {
          readOnlyHint: tool.access === 'read',
          destructiveHint: false,
          openWorldHint: false,
        },
      },
      (args) => callTool(session, tool, args),
    );
  }
  return server;
}
