/** Reading connection rows through row-level security, and the Connection shape services return. */
import { eq } from 'drizzle-orm';
import { PATTERNS, type Connection } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import type { AccessResource } from '@playbook/core';

export type ConnectionRow = typeof schema.connections.$inferSelect;

/** The columns a connection is read with. Never the credential columns. */
export const CONNECTION_COLUMNS = {
  id: schema.connections.id,
  orgId: schema.connections.orgId,
  connectorId: schema.connections.connectorId,
  connectorVersion: schema.connections.connectorVersion,
  name: schema.connections.name,
  status: schema.connections.status,
  grantedToolIds: schema.connections.grantedToolIds,
  lastTestedAt: schema.connections.lastTestedAt,
  lastError: schema.connections.lastError,
  createdBy: schema.connections.createdBy,
  createdAt: schema.connections.createdAt,
} as const;

export type ConnectionRecord = Pick<ConnectionRow, keyof typeof CONNECTION_COLUMNS>;

const UUID = new RegExp(PATTERNS.uuid);

function iso(value: string): string {
  return new Date(value).toISOString();
}

/** The Connection, as services and the API return it. */
export function toConnection(row: ConnectionRecord): Connection {
  return {
    id: row.id,
    orgId: row.orgId,
    connectorId: row.connectorId,
    connectorVersion: row.connectorVersion,
    name: row.name,
    status: row.status,
    grantedToolIds: [...row.grantedToolIds],
    ...(row.lastTestedAt ? { lastTestedAt: iso(row.lastTestedAt) } : {}),
    ...(row.lastError
      ? { lastError: { code: row.lastError.code, message: row.lastError.message } }
      : {}),
    createdBy: row.createdBy,
    createdAt: iso(row.createdAt),
  };
}

/** A connection the actor can see, or null. Row-level security hides other organisations'. */
export async function loadConnectionRecord(
  tx: Transaction,
  connectionId: string,
): Promise<ConnectionRecord | null> {
  if (!UUID.test(connectionId)) return null;
  const [row] = await tx
    .select(CONNECTION_COLUMNS)
    .from(schema.connections)
    .where(eq(schema.connections.id, connectionId));
  return row ?? null;
}

/** The access resource for a connection. */
export function connectionResource(
  row: ConnectionRecord,
): AccessResource & { record: ConnectionRecord } {
  return {
    kind: 'connection',
    id: row.id,
    orgId: row.orgId,
    createdBy: row.createdBy,
    record: row,
  };
}

/** The actor's own organisation, as the resource for organisation-wide connection actions. */
export function organisationResource(orgId: string): AccessResource {
  return { kind: 'organization', id: orgId, orgId };
}
