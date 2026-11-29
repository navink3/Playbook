/**
 * Which app actions an organisation can use in automations: its connections, each with the
 * Connector definition version it was made with and the tools granted to automations.
 */
import {
  PlaybookError,
  type Actor,
  type Connection,
  type ConnectorDefinition,
  type RiskClass,
  type ToolDefinition,
} from '@playbook/contracts';
import { withActor, type Database } from '@playbook/db';

/** What looking up an app action on a connection found. Only `usable` may run. */
export type ToolLookup =
  | {
      status: 'usable';
      connection: Connection;
      definition: ConnectorDefinition;
      tool: ToolDefinition;
    }
  /** The organisation has no such connection, or the actor may not see it. */
  | { status: 'no-connection' }
  /** The connection is not connected, or its app is not available. */
  | {
      status: 'not-connected';
      connection: Connection;
      definition?: ConnectorDefinition;
      tool?: ToolDefinition;
    }
  /** The connection's app has no such action. */
  | { status: 'no-tool'; connection: Connection; definition: ConnectorDefinition }
  /** The action exists but has not been allowed for automations. */
  | {
      status: 'not-granted';
      connection: Connection;
      definition: ConnectorDefinition;
      tool: ToolDefinition;
    };

/** The organisation's app actions, as a spec is checked against them. */
export interface ToolAccess {
  find(connectionId: string, toolId: string): ToolLookup;
}

/** The risk of a tool, where it can be found; unknown tools count as consequential. */
export function toolRiskOf(
  access: ToolAccess | undefined,
  connectionId: string,
  toolId: string,
): RiskClass {
  const found = access?.find(connectionId, toolId);
  return found && 'tool' in found && found.tool ? found.tool.risk : 'consequential';
}

/** A ToolAccess over connections and the definition versions they were made with. */
export function createToolAccess(
  connections: readonly Connection[],
  definitions: readonly ConnectorDefinition[],
): ToolAccess {
  const byId = new Map(connections.map((c) => [c.id, c]));
  const byVersion = new Map(definitions.map((d) => [`${d.id}@${d.version}`, d]));
  return {
    find(connectionId, toolId) {
      const connection = byId.get(connectionId);
      if (!connection) return { status: 'no-connection' };
      const definition = byVersion.get(`${connection.connectorId}@${connection.connectorVersion}`);
      const tool = definition?.tools.find((t) => t.id === toolId);
      if (!definition || definition.status !== 'available' || connection.status !== 'connected')
        return {
          status: 'not-connected',
          connection,
          ...(definition ? { definition } : {}),
          ...(tool ? { tool } : {}),
        };
      if (!tool) return { status: 'no-tool', connection, definition };
      if (!connection.grantedToolIds.includes(tool.id))
        return { status: 'not-granted', connection, definition, tool };
      return { status: 'usable', connection, definition, tool };
    },
  };
}

/** No connections at all: every app action is an error. */
export const NO_TOOLS: ToolAccess = createToolAccess([], []);

/**
 * The app actions the actor's organisation can use, read as the actor through the connector
 * services (connection.view). An actor who may not see connections sees none. The connector
 * package is loaded only here, so @playbook/core can depend on this package without a cycle at load.
 */
export async function loadToolAccess(db: Database, actor: Actor): Promise<ToolAccess> {
  const connectors = await import('@playbook/connectors');
  let connections: Connection[];
  try {
    connections = await connectors.listConnections(db, actor, {});
  } catch (error) {
    if (
      error instanceof PlaybookError &&
      ['FORBIDDEN', 'NOT_FOUND', 'AGENT_NOT_ALLOWED'].includes(error.code)
    )
      return NO_TOOLS;
    throw error;
  }
  const wanted = new Map<string, { id: string; version: number }>();
  for (const c of connections)
    wanted.set(`${c.connectorId}@${c.connectorVersion}`, {
      id: c.connectorId,
      version: c.connectorVersion,
    });
  const definitions = await withActor(db, actor, async (tx) => {
    const found: ConnectorDefinition[] = [];
    for (const { id, version } of wanted.values()) {
      const definition = await connectors.getDefinition(tx, id, version);
      if (definition) found.push(definition);
    }
    return found;
  });
  return createToolAccess(connections, definitions);
}
