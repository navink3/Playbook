/**
 * The ConnectorRuntime (C6): the only way a tool is called. Each call, as one actor:
 * 1. the connection belongs to the actor's organisation (row-level security; NOT_FOUND
 *    otherwise) and is connected;
 * 2. the tool is granted (TOOL_NOT_PERMITTED);
 * 3. the input is validated against the tool's input fields before anything reaches the app;
 * 4. in test mode a write or consequential tool is not called: the call is simulated;
 * 5. the output is validated against the tool's output fields, and against the ontology type the
 *    tool imports, before it is returned for storing;
 * 6. the call is audited, and no error carries a credential.
 * Credentials are decrypted inside the call and dropped when it ends.
 */
import {
  HubError,
  type Actor,
  type Connection,
  type ConnectorDefinition,
  type ConnectorRuntime,
  type Credentials,
  type RiskClass,
  type ToolDefinition,
} from '@hub/contracts';
import { authorize, recordAudit, type AuditResult } from '@hub/core';
import { withActor, type Database, type Transaction } from '@hub/db';
import { loadRegistryInTransaction, type TypeRegistry } from '@hub/ontology';
import { getDefinition, listDefinitions } from '../catalogue/catalogue.js';
import { connectionResource, loadConnectionRecord, toConnection } from '../connections/rows.js';
import { createCredentialStore } from '../credentials/store.js';
import { createConnectorEnvironment, type ConnectorEnvironment } from '../environment.js';
import { assertValidFields, prepareImport, type PreparedImport } from '../validation/fields.js';
import { invokeTool } from './invoke.js';
import { safeError, secretsOf } from './secrets.js';

/** What a test-mode call to a write or consequential tool returns instead of calling the app. */
export interface SimulatedToolCall {
  simulated: true;
  toolId: string;
  risk: RiskClass;
  /** The validated input the live call would have sent. */
  input: Record<string, unknown>;
}

/** Whether a callTool result is a simulated (test-mode) call. */
export function isSimulatedToolCall(value: unknown): value is SimulatedToolCall {
  return (
    value !== null &&
    typeof value === 'object' &&
    (value as { simulated?: unknown }).simulated === true
  );
}

export interface CallToolOptions {
  signal?: AbortSignal;
  mode?: 'live' | 'test';
}

/** The detailed result of a tool call: the validated output, and the entries it imports. */
export interface ToolCallResult {
  output: unknown;
  simulated: boolean;
  /** Present for tools with `imports`: the output as entries of that type, already validated. */
  imported?: PreparedImport;
}

/** The runtime, plus a call that also returns what a tool imports. */
export interface HubConnectorRuntime extends ConnectorRuntime {
  readonly actor: Actor;
  callToolDetailed(
    orgId: string,
    connectionId: string,
    toolId: string,
    input: Record<string, unknown>,
    opts?: CallToolOptions,
  ): Promise<ToolCallResult>;
}

/** The action recorded in the audit log for a tool call. */
export const TOOL_CALL_AUDIT_ACTION = 'connection.call-tool';

const DENIAL_CODES = new Set(['NOT_FOUND', 'FORBIDDEN', 'AGENT_NOT_ALLOWED', 'TOOL_NOT_PERMITTED']);

interface Prepared {
  connection: Connection;
  definition: ConnectorDefinition;
  tool: ToolDefinition;
  credentials: Credentials;
  registry: TypeRegistry;
}

/**
 * The connector runtime for one actor. User and agent actors need connection.view on the
 * connection; system actors (the automation runner) are confined by row-level security to the
 * organisation they name. Whether the actor may run the automation that makes the call is decided
 * by the caller.
 */
export function createConnectorRuntime(opts: {
  db: Database;
  actor: Actor;
  environment?: ConnectorEnvironment;
}): HubConnectorRuntime {
  const { db, actor } = opts;
  const env = opts.environment ?? createConnectorEnvironment();

  async function loadTool(tx: Transaction, connectionId: string, toolId: string) {
    const record = await loadConnectionRecord(tx, connectionId);
    if (!record) throw new HubError('NOT_FOUND');
    if (actor.kind !== 'system')
      await authorize(tx, actor, 'connection.view', connectionResource(record));
    const definition = await getDefinition(tx, record.connectorId, record.connectorVersion);
    const tool = definition?.tools.find((t) => t.id === toolId);
    if (!definition || !tool) throw new HubError('NOT_FOUND');
    return { record, definition, tool };
  }

  async function audit(
    connectionId: string,
    result: AuditResult,
    details: Record<string, unknown>,
  ): Promise<void> {
    await withActor(db, actor, (tx) =>
      recordAudit(tx, {
        actor,
        action: TOOL_CALL_AUDIT_ACTION,
        resourceKind: 'connection',
        resourceId: connectionId,
        result,
        details,
      }),
    );
  }

  async function prepare(
    connectionId: string,
    toolId: string,
    input: Record<string, unknown>,
  ): Promise<Prepared> {
    return withActor(db, actor, async (tx) => {
      const { record, definition, tool } = await loadTool(tx, connectionId, toolId);
      if (record.status !== 'connected')
        throw new HubError('CONNECTION_FAILED', {
          message: 'This app is not connected. Connect it again before using it.',
        });
      if (!record.grantedToolIds.includes(tool.id)) throw new HubError('TOOL_NOT_PERMITTED');
      const registry = await loadRegistryInTransaction(tx);
      assertValidFields(registry, tool.input.fields, input);
      const credentials: Credentials | null =
        (definition.auth?.kind ?? 'none') === 'none'
          ? { kind: 'none' }
          : await createCredentialStore(tx, env.keyring).get(record.orgId, record.id);
      if (!credentials)
        throw new HubError('CONNECTION_FAILED', {
          message: 'This app is not connected. Connect it again before using it.',
        });
      return { connection: toConnection(record), definition, tool, credentials, registry };
    });
  }

  async function callToolDetailed(
    orgId: string,
    connectionId: string,
    toolId: string,
    input: Record<string, unknown>,
    options: CallToolOptions = {},
  ): Promise<ToolCallResult> {
    const mode = options.mode ?? 'live';
    let credentials: Credentials | undefined;
    let risk: RiskClass | undefined;
    try {
      if (orgId !== actor.orgId) throw new HubError('NOT_FOUND');
      const prepared = await prepare(connectionId, toolId, input);
      credentials = prepared.credentials;
      const { tool } = prepared;
      risk = tool.risk;

      if (mode === 'test' && tool.risk !== 'read') {
        const simulated: SimulatedToolCall = {
          simulated: true,
          toolId: tool.id,
          risk: tool.risk,
          input: structuredClone(input),
        };
        await audit(connectionId, 'allowed', { toolId, risk, mode, simulated: true });
        return { output: simulated, simulated: true };
      }

      const signals = [AbortSignal.timeout(env.callTimeoutMs)];
      if (options.signal) signals.push(options.signal);
      const output = await invokeTool(
        prepared.definition,
        tool,
        prepared.connection,
        prepared.credentials,
        input,
        env,
        AbortSignal.any(signals),
      );
      assertValidFields(prepared.registry, tool.output.fields, output);
      const imported = tool.imports
        ? await prepareImport(prepared.registry, tool, output)
        : undefined;
      await audit(connectionId, 'allowed', { toolId, risk, mode, simulated: false });
      return { output, simulated: false, ...(imported ? { imported } : {}) };
    } catch (thrown) {
      const error = safeError(thrown, secretsOf(credentials));
      try {
        await audit(connectionId, DENIAL_CODES.has(error.code) ? 'denied' : 'failed', {
          toolId,
          mode,
          code: error.code,
          ...(risk ? { risk } : {}),
        });
      } catch {
        // The actor could not be recorded (not a member of the organisation it names). The caller
        // still gets the original error.
      }
      throw error;
    }
  }

  return {
    actor,
    listDefinitions: () => withActor(db, actor, (tx) => listDefinitions(tx)),
    async callTool(orgId, connectionId, toolId, input, options) {
      return (await callToolDetailed(orgId, connectionId, toolId, input, options)).output;
    },
    callToolDetailed,
    async toolRisk(orgId, connectionId, toolId) {
      if (orgId !== actor.orgId) throw new HubError('NOT_FOUND');
      return withActor(
        db,
        actor,
        async (tx) => (await loadTool(tx, connectionId, toolId)).tool.risk,
      );
    },
  };
}
