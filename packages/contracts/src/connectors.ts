/**
 * C6 Connector interface. Definitions are data (connectors/definition.schema.json); connections are
 * per organisation; credentials are encrypted at rest and never returned by any API.
 */
import type { FieldDefinition } from './ontology.js';

/**
 * 1.1.0 (change request 041): what real apps need beyond a first sign-in. OAuth sign-ins are
 * renewed with the refresh token; `clientAuth` and `authorizeParams`; per-account values
 * (`account`), usable as `{account.key}` in addresses, headers, queries and bodies;
 * `baseUrlTemplate` with `baseUrlHosts`; request `headers`; form-encoded bodies; paging.
 */
export const CONTRACT_VERSION_CONNECTORS = '1.1.1';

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
      /**
       * How the client id and secret are sent to the token address: in the form ("body", the
       * default) or as HTTP Basic authentication ("basic"), as some apps require.
       */
      clientAuth?: 'body' | 'basic';
      /** Extra fixed values on the sign-in address, such as access_type=offline. */
      authorizeParams?: Record<string, string>;
    }
  | {
      kind: 'api-key';
      fields: { key: string; label: string; secret: boolean; description?: string }[];
      header?: { name: string; field: string; prefix?: string };
    }
  | { kind: 'none' };

/**
 * A value the Hub keeps for one connection, for apps that need to know which account was
 * connected: a company id in the address, a tenant in a header, a shop name in the host.
 * - "person": typed by the person when connecting;
 * - "callback": a value the app adds to the address it returns the person to (`name`);
 * - "token": a field of the app's reply when it issues tokens (`name`);
 * - "lookup": read from the app straight after sign-in, with a GET to `lookup.path`.
 * For apps signed in to with a key, the key's own non-secret fields are the account values.
 */
export interface AccountField {
  key: string;
  label: string;
  description?: string;
  from: 'person' | 'callback' | 'token' | 'lookup';
  /** The callback parameter or token field to read; the key when left out. */
  name?: string;
  /** For "lookup": where to ask, and where in the reply the value is ("0.tenantId"). */
  lookup?: { path: string; resultPath: string };
}

/**
 * Reading every page of a list. The items of each page are found at `itemsPath` in the reply, and
 * the tool's result is the first page's reply with every page's items at that place.
 * - "cursor": the reply names the next page at `cursorPath`; it is sent back as `cursorParam`;
 * - "page": `pageParam` counts up from `firstPage` (1) until a page has no items;
 * - "offset": `offsetParam` moves on by the number of items read until a page has none;
 * - "link": the reply's Link header names the next address (rel="next").
 * At most `maxPages` pages are read (10 unless given); more than that fails, never a part.
 */
export type ToolPaging =
  | {
      kind: 'cursor';
      itemsPath: string;
      cursorPath: string;
      cursorParam: string;
      maxPages?: number;
    }
  | { kind: 'page'; itemsPath: string; pageParam: string; firstPage?: number; maxPages?: number }
  | { kind: 'offset'; itemsPath: string; offsetParam: string; maxPages?: number }
  | { kind: 'link'; itemsPath: string; maxPages?: number };

export type ToolOperation =
  | {
      kind: 'http';
      method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
      path: string;
      query?: Record<string, string>;
      /** Extra request headers; values may use `{field}` and `{account.key}`. */
      headers?: Record<string, string>;
      body?: Record<string, unknown>;
      /** How the body is sent: JSON (the default) or a form, as some apps require. */
      bodyEncoding?: 'json' | 'form';
      resultPath?: string;
      paging?: ToolPaging;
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
  /**
   * In place of baseUrl when the address differs per account: "https://{account.shop}.example.com"
   * or "{account.instanceUrl}". The address it makes must be https on a host named in baseUrlHosts.
   */
  baseUrlTemplate?: string;
  /** Hosts a baseUrlTemplate may lead to: an exact host, or a suffix starting with a dot. */
  baseUrlHosts?: string[];
  /** Values kept per connection (OAuth apps). */
  account?: { fields: AccountField[] };
  /** Headers sent with every web request of this app; values may use `{account.key}`. */
  headers?: Record<string, string>;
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
      /** The connection's account values (ConnectorDefinition.account). Not secret. */
      account?: Record<string, string>;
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
