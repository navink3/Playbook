/** Calling one tool, and checking a connection's sign-in works, through builtin handlers or http. */
import {
  PlaybookError,
  type BuiltinToolHandler,
  type Connection,
  type ConnectorDefinition,
  type Credentials,
  type ToolDefinition,
} from '@playbook/contracts';
import type { ConnectorEnvironment } from '../environment.js';
import { callHttpTool } from './http-operation.js';

function handlerFor(env: ConnectorEnvironment, name: string): BuiltinToolHandler {
  const handler = env.handlers.get(name);
  if (!handler)
    throw new PlaybookError('CONNECTION_FAILED', {
      message: 'This app is not fully set up on this Playbook yet.',
    });
  return handler;
}

/** Calls a tool with input that has already been validated. The result is not yet validated. */
export async function invokeTool(
  definition: ConnectorDefinition,
  tool: ToolDefinition,
  connection: Connection,
  credentials: Credentials,
  input: Record<string, unknown>,
  env: ConnectorEnvironment,
  signal: AbortSignal,
): Promise<unknown> {
  const operation = tool.operation;
  if (operation.kind === 'builtin')
    return handlerFor(env, operation.handler).call(structuredClone(input), {
      orgId: connection.orgId,
      connection,
      credentials,
      signal,
    });
  return callHttpTool(definition, { ...tool, operation }, input, credentials, env, signal);
}

/**
 * Checks that the credentials work: runs the test of every builtin handler the connector's tools
 * use. Http-only connectors have no declared check; for them, signing in is the check. Throws
 * CONNECTION_FAILED (or the handler's error) when the app refuses.
 */
export async function testCredentials(
  definition: ConnectorDefinition,
  credentials: Credentials,
  env: ConnectorEnvironment,
  orgId: string,
  connection?: Connection,
): Promise<void> {
  const names = new Set<string>();
  for (const tool of definition.tools)
    if (tool.operation.kind === 'builtin') names.add(tool.operation.handler);
  const signal = AbortSignal.timeout(env.callTimeoutMs);
  for (const name of names) {
    const handler = handlerFor(env, name);
    await handler.test?.({ orgId, credentials, signal, ...(connection ? { connection } : {}) });
  }
}
