/**
 * C6 Connector interface. Definitions are data (connectors/definition.schema.json); connections are
 * per organisation; credentials are encrypted at rest and never returned by any API.
 */
import type { FieldDefinition } from './ontology.js';

export const CONTRACT_VERSION_CONNECTORS = '1.0.0';

export const RISK_CLASSES = ['read', 'write', 'consequential'] as const;
export type RiskClass = (typeof RISK_CLASSES)[number];

export const CONNECTOR_CATEGORIES = [
  'accounting',
  'erp',
  'crm',
  'hr',
  'banking',
  'inventory',
  'ecommerce',
  'communication',
  'documents',
  'data',
  'other',
] as const;
export type ConnectorCategory = (typeof CONNECTOR_CATEGORIES)[number];

export type ConnectorStatus = 'available' | 'not-yet-available';

export type ConnectorAuth =
  | {
      kind: 'oauth2';
      authorizeUrl: string;
      tokenUrl: string;
      scopes: string[];
      pkce?: boolean;
      clientIdSetting: string;
      clientSecretSetting: string;
    }
  | {
      kind: 'api-key';
      fields: { key: string; label: string; secret: boolean; description?: string }[];
      header?: { name: string; field: string; prefix?: string };
    }
  | { kind: 'none' };

export type ToolOperation =
  | {
      kind: 'http';
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      path: string;
      query?: Record<string, string>;
      body?: Record<string, unknown>;
      resultPath?: string;
    }
  | { kind: 'builtin'; handler: string };

export interface ToolDefinition {
  id: string;
  name: string;
  description: string;
  risk: RiskClass;
  input: { fields: FieldDefinition[] };
  output: { fields: FieldDefinition[] };
  imports?: string;
  operation: ToolOperation;
}

export interface ConnectorDefinition {
  id: string;
  version: number;
  name: string;
  category: ConnectorCategory;
  description: string;
  status: ConnectorStatus;
  website?: string;
  auth?: ConnectorAuth;
  baseUrl?: string;
  tools: ToolDefinition[];
}

export const CONNECTION_STATUSES = ['pending', 'connected', 'error', 'disconnected'] as const;
export type ConnectionStatus = (typeof CONNECTION_STATUSES)[number];

/** As returned by services and the API. Never includes credentials. */
export interface Connection {
  id: string;
  orgId: string;
  connectorId: string;
  connectorVersion: number;
  name: string;
  status: ConnectionStatus;
  /** Tools the organisation has allowed automations to use. Empty means none. */
  grantedToolIds: string[];
  lastTestedAt?: string;
  lastError?: { code: string; message: string };
  createdBy: string;
  createdAt: string;
}

/** Decrypted credentials, only ever held in memory inside the connector runtime. */
export type Credentials =
  | {
      kind: 'oauth2';
      accessToken: string;
      refreshToken?: string;
      expiresAt?: string;
      scope?: string;
    }
  | { kind: 'api-key'; values: Record<string, string> }
  | { kind: 'none' };

export interface CredentialStore {
  put(orgId: string, connectionId: string, credentials: Credentials): Promise<void>;
  get(orgId: string, connectionId: string): Promise<Credentials | null>;
  delete(orgId: string, connectionId: string): Promise<void>;
}

export interface ToolCallContext {
  orgId: string;
  connection: Connection;
  credentials: Credentials;
  signal: AbortSignal;
}

/** Implemented in code for `builtin` operations. Inputs are validated before and outputs after. */
export interface BuiltinToolHandler {
  handler: string;
  call(input: Record<string, unknown>, ctx: ToolCallContext): Promise<unknown>;
  test?(ctx: Omit<ToolCallContext, 'connection'> & { connection?: Connection }): Promise<void>;
}

/**
 * The connector runtime contract (WP-10). Every call: checks the connection belongs to the
 * caller's organisation and the tool is granted; validates input against the tool's input fields;
 * calls the tool; validates output against its output fields; never logs credentials.
 */
export interface ConnectorRuntime {
  listDefinitions(): Promise<ConnectorDefinition[]>;
  callTool(
    orgId: string,
    connectionId: string,
    toolId: string,
    input: Record<string, unknown>,
    opts?: { signal?: AbortSignal; mode?: 'live' | 'test' },
  ): Promise<unknown>;
  toolRisk(orgId: string, connectionId: string, toolId: string): Promise<RiskClass>;
}

/** Connector used by tests and the catalogue to prove the framework end to end. */
export const TEST_CONNECTOR_ID = 'hub-test';
