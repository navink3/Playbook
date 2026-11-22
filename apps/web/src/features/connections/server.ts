/**
 * What the connected-app screens need on the server beyond a single service call. Everything goes
 * through @hub/connectors services.
 */
import { HubError, type Actor, type Connection, type ConnectorDefinition } from '@hub/contracts';
import { getConnectorDefinition } from '@hub/connectors';
import { appDatabase } from '@hub/core';

/**
 * The app's definition at the version the connection was made with (its connectorVersion), whose
 * tools are the ones the connection offers, even after a newer version of the app is published
 * (change request 020 F). Undefined when there is none.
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
    if (error instanceof HubError && error.code === 'NOT_FOUND') return undefined;
    throw error;
  }
}
