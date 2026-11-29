/**
 * The ConnectorRuntime: the only way a tool is called. Each call, as one actor:
 * 1. the connection belongs to the actor's organisation (row-level security; NOT_FOUND
 *    otherwise) and is connected;
 * 2. the tool is granted (TOOL_NOT_PERMITTED);
 * 3. the input is validated against the tool's input fields before anything reaches the app;
 * 4. in test mode a write or consequential tool is not called: the call is simulated;
 * 5. the output is validated against the tool's output fields, and against the ontology type the
 *    tool imports, before it is returned for storing;
 * 6. the call is audited, and no error carries a credential.
 * Credentials are decrypted inside the call and dropped when it ends.
 *
 * An OAuth sign-in that has run out, or is about to, is renewed with its refresh token before the
 * call, and once more if the app refuses it. One renewal happens at a time for a connection: apps
 * replace the refresh token each time it is used, so two at once would end the sign-in.
 */
import {
  PlaybookError,
  type Actor,
  type Connection,
  type ConnectorDefinition,
  type ConnectorRuntime,
  type Credentials,
  type RiskClass,
  type ToolDefinition,
} from '@playbook/contracts';
import { authorize, recordAudit, type AuditResult } from '@playbook/core';
import { and, eq } from 'drizzle-orm';
import { schema, withActor, type Database, type Transaction } from '@playbook/db';
import { loadRegistryInTransaction, type TypeRegistry } from '@playbook/ontology';
import { getDefinition, listDefinitions } from '../catalogue/catalogue.js';
import { connectionResource, loadConnectionRecord, toConnection } from '../connections/rows.js';
import { createCredentialStore } from '../credentials/store.js';
import { createConnectorEnvironment, type ConnectorEnvironment } from '../environment.js';
import { SIGN_IN_ENDED, needsRenewal, renewTokens } from '../oauth/oauth.js';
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
export interface PlaybookConnectorRuntime extends ConnectorRuntime {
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
/** The action recorded when an OAuth sign-in is renewed, or cannot be. */
export const RENEW_SIGN_IN_AUDIT_ACTION = 'connection.renew-sign-in';

type OAuthCredentials = Extract<Credentials, { kind: 'oauth2' }>;

/** Whether an error is the app refusing the sign-in it was sent (401). */
function signInRefused(error: unknown): boolean {
  return (
    error instanceof PlaybookError &&
    error.code === 'CONNECTION_FAILED' &&
    (error.details as { status?: unknown } | undefined)?.status === 401
  );
}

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
}): PlaybookConnectorRuntime {
  const { db, actor } = opts;
  const env = opts.environment ?? createConnectorEnvironment();

  async function loadTool(tx: Transaction, connectionId: string, toolId: string) {
    const record = await loadConnectionRecord(tx, connectionId);
    if (!record) throw new PlaybookError('NOT_FOUND');
    if (actor.kind !== 'system')
      await authorize(tx, actor, 'connection.view', connectionResource(record));
    const definition = await getDefinition(tx, record.connectorId, record.connectorVersion);
    const tool = definition?.tools.find((t) => t.id === toolId);
    if (!definition || !tool) throw new PlaybookError('NOT_FOUND');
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
        throw new PlaybookError('CONNECTION_FAILED', {
          message: 'This app is not connected. Connect it again before using it.',
        });
      if (!record.grantedToolIds.includes(tool.id)) throw new PlaybookError('TOOL_NOT_PERMITTED');
      const registry = await loadRegistryInTransaction(tx);
      assertValidFields(registry, tool.input.fields, input);
      const credentials: Credentials | null =
        (definition.auth?.kind ?? 'none') === 'none'
          ? { kind: 'none' }
          : await createCredentialStore(tx, env.keyring).get(record.orgId, record.id);
      if (!credentials)
        throw new PlaybookError('CONNECTION_FAILED', {
          message: 'This app is not connected. Connect it again before using it.',
        });
      return { connection: toConnection(record), definition, tool, credentials, registry };
    });
  }

  /**
   * Renews a connection's OAuth sign-in and stores the new tokens, holding the connection's row
   * so only one renewal runs at a time. `seen` is the sign-in the caller read: when the stored
   * one is already different, another call renewed it, and that one is returned. When the app
   * says the sign-in has ended, the connection is marked as needing to be connected again.
   */
  async function renew(
    prepared: Prepared,
    seen: OAuthCredentials,
    force: boolean,
  ): Promise<Credentials> {
    const { connection, definition } = prepared;
    const auth = definition.auth;
    if (auth?.kind !== 'oauth2') return seen;
    const result = await withActor(
      db,
      actor,
      async (tx): Promise<{ credentials: Credentials } | { error: PlaybookError }> => {
        const c = schema.connections;
        const mine = and(eq(c.id, connection.id), eq(c.orgId, connection.orgId));
        const [locked] = await tx.select({ id: c.id }).from(c).where(mine).for('update');
        if (!locked) throw new PlaybookError('NOT_FOUND');
        const store = createCredentialStore(tx, env.keyring);
        const current = await store.get(connection.orgId, connection.id);
        if (!current || current.kind !== 'oauth2')
          return {
            error: new PlaybookError('CONNECTION_FAILED', {
              message: 'This app is not connected. Connect it again before using it.',
            }),
          };
        if (current.accessToken !== seen.accessToken) return { credentials: current };
        if (!force && !needsRenewal(current, env.now())) return { credentials: current };
        const record = (outcome: AuditResult, details: Record<string, unknown> = {}) =>
          recordAudit(tx, {
            actor,
            action: RENEW_SIGN_IN_AUDIT_ACTION,
            resourceKind: 'connection',
            resourceId: connection.id,
            result: outcome,
            details,
          });
        try {
          const next = await renewTokens(definition.id, auth, current, env);
          await store.put(connection.orgId, connection.id, next);
          await record('allowed');
          return { credentials: next };
        } catch (thrown) {
          const error = safeError(thrown, secretsOf(current));
          const ended =
            (error.details as { reason?: unknown } | undefined)?.reason === SIGN_IN_ENDED;
          if (ended)
            await tx
              .update(c)
              .set({
                status: 'error',
                lastError: { code: error.code, message: error.message },
                updatedAt: env.now().toISOString(),
              })
              .where(mine);
          await record('failed', { code: error.code, ended });
          return { error };
        }
      },
    );
    if ('error' in result) throw result.error;
    return result.credentials;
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
      if (orgId !== actor.orgId) throw new PlaybookError('NOT_FOUND');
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
      const signal = AbortSignal.any(signals);
      if (credentials.kind === 'oauth2' && needsRenewal(credentials, env.now()))
        credentials = await renew(prepared, credentials, false);
      const invoke = (using: Credentials) =>
        invokeTool(prepared.definition, tool, prepared.connection, using, input, env, signal);
      let output: unknown;
      try {
        output = await invoke(credentials);
      } catch (refused) {
        // The app no longer accepts the sign-in (it ran out early, or was replaced elsewhere):
        // renew it once and ask again.
        if (!signInRefused(refused) || credentials.kind !== 'oauth2' || !credentials.refreshToken)
          throw refused;
        credentials = await renew(prepared, credentials, true);
        output = await invoke(credentials);
      }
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
      if (orgId !== actor.orgId) throw new PlaybookError('NOT_FOUND');
      return withActor(
        db,
        actor,
        async (tx) => (await loadTool(tx, connectionId, toolId)).tool.risk,
      );
    },
  };
}
