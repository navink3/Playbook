/**
 * What the connected-app screens need on the server beyond a single service call. Everything goes
 * through @playbook/connectors services.
 */
import {
  PlaybookError,
  type Actor,
  type Connection,
  type ConnectorDefinition,
} from '@playbook/contracts';
import { getConnectorDefinition } from '@playbook/connectors';
import { appDatabase } from '@playbook/core';

/**
 * The app's definition at the version the connection was made with (its connectorVersion), whose
 * tools are the ones the connection offers, even after a newer version of the app is published.
 * Undefined when there is none.
 */
export async function connectionDefinition(
  actor: Actor,
  connection: Pick<Connection, 'connectorId' | 'connectorVersion'>,
): Promise<ConnectorDefinition | undefined> {
  try {
    return await getConnectorDefinition(appDatabase(), actor, {
      connectorId: connection.connectorId,
      version: connection.connectorVersion,
    });
  } catch (error) {
    if (error instanceof PlaybookError && error.code === 'NOT_FOUND') return undefined;
    throw error;
  }
}
