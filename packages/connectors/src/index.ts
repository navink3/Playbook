/** @hub/connectors: Connector framework and runtime. WP-10. */
import { createConnectionServices } from './connections/services.js';

// ------------------------------------------------------------ catalogue (C6 rule 1)
export {
  /** Loads connector definitions (by default the contract catalogue) into connector_definitions, idempotently, as hub_owner. */
  seedCatalogue,
  /** The latest version of every connector definition in the table, available first. */
  listDefinitions,
  /** One connector definition by id: the given version, or the latest; null when there is none. */
  getDefinition,
  /** Every reason a connector definition is not valid against C6, as validation issues. */
  checkConnectorDefinition,
  /** checkConnectorDefinition, throwing VALIDATION_FAILED listing every issue. */
  assertValidConnectorDefinition,
  type CatalogueSeedSummary,
} from './catalogue/catalogue.js';

// ------------------------------------------------------------ connection services (C6 rule 4)
export {
  /** Creates the connection services over a connector environment (tests pass their own). */
  createConnectionServices,
  type AuthorisationCompleted,
  type CompleteAuthorisationInput,
  type ConnectConnectionInput,
  type ConnectionCreated,
  type ConnectionServices,
  type ConnectionTestResult,
  type CreateConnectionInput,
  type UpdateConnectionInput,
} from './connections/services.js';

/** The connection services over the default environment (process.env, the built-in test app). */
export const connectionServices = createConnectionServices();
/** The app catalogue: the latest version of every connector definition (connection.view). */
export const listConnectors = connectionServices.listConnectors;
/** One app's definition at a version, by default the latest; a connection's tools are its version's (connection.view). */
export const getConnectorDefinition = connectionServices.getConnectorDefinition;
/** The organisation's connections, never with credentials (connection.view). */
export const listConnections = connectionServices.listConnections;
/** One connection of the actor's organisation; NOT_FOUND for any other (connection.view). */
export const getConnection = connectionServices.getConnection;
/** Creates a pending connection; connects at once with credentials, and starts OAuth (connection.manage). */
export const createConnection = connectionServices.createConnection;
/** Connects or reconnects: stores API key credentials, or returns where to sign in (connection.manage). */
export const connectConnection = connectionServices.connectConnection;
/** Checks the stored sign-in works and records the result (connection.manage). */
export const testConnection = connectionServices.testConnection;
/** Deletes the stored credentials and every grant; the connection stays, disconnected (connection.manage). */
export const disconnectConnection = connectionServices.disconnectConnection;
/** Renames a connection or replaces its granted tools (connection.manage). */
export const updateConnection = connectionServices.updateConnection;
/** Replaces the tools automations may use through a connection (connection.manage). */
export const grantTools = connectionServices.grantTools;
/** Finishes an OAuth sign-in: uses the state once, exchanges the code with PKCE, stores tokens. */
export const completeAuthorisation = connectionServices.completeAuthorisation;

// ------------------------------------------------------------ connections: shape
export {
  /** The C6 Connection from a connection row; never includes credentials. */
  toConnection,
} from './connections/rows.js';

// ------------------------------------------------------------ credentials (C6 rule 5)
export {
  /** A keyring of AES-256-GCM keys: the current key encrypts, previous keys only decrypt. */
  createKeyring,
  /** The keyring from CREDENTIALS_ENCRYPTION_KEY and CREDENTIALS_ENCRYPTION_PREVIOUS_KEYS. */
  keyringFromEnvironment,
  /** Decodes and checks a 32-byte base64 encryption key. */
  parseEncryptionKey,
  /** The key id stored beside ciphertext, derived from the key. */
  keyIdOf,
  type EncryptedValue,
  type Keyring,
} from './credentials/keyring.js';
export {
  /** A CredentialStore over the caller's transaction: encrypted into the connection row. */
  createCredentialStore,
  /** Re-encrypts with the current key every credential an older key wrote, in the actor's organisation. */
  reencryptCredentials,
} from './credentials/store.js';
export {
  /** Re-encrypts every organisation's credentials as its system actor, audits it, and reports what still uses an old key (S-11). */
  rotateCredentialKeys,
  /** The system actor the re-encryption runs as in each organisation. */
  REENCRYPT_ACTOR_ID,
  /** The audit action recorded for a re-encryption, per organisation and platform-wide. */
  REENCRYPT_AUDIT_ACTION,
  type CredentialRotationResult,
} from './credentials/rotation.js';

// ------------------------------------------------------------ environment
export {
  /** The keys, handlers, settings, OAuth return address and network the connector code uses. */
  createConnectorEnvironment,
  /** A map of builtin tool handlers by name; refuses duplicate names. */
  createHandlerRegistry,
  /** The completeOAuth route, relative to APP_URL. */
  OAUTH_CALLBACK_PATH,
  /** How long an OAuth sign-in may take before its state expires. */
  DEFAULT_OAUTH_STATE_TTL_MS,
  /** Longest a single tool call may take. */
  DEFAULT_CALL_TIMEOUT_MS,
  type ConnectorEnvironment,
  type ConnectorEnvironmentOptions,
} from './environment.js';

// ------------------------------------------------------------ runtime (C6 rule 6)
export {
  /** The ConnectorRuntime for one actor: org, grant and validation checks around every tool call. */
  createConnectorRuntime,
  /** Whether a callTool result is a simulated test-mode call to a write or consequential tool. */
  isSimulatedToolCall,
  /** The audit log action recorded for each tool call. */
  TOOL_CALL_AUDIT_ACTION,
  /** The audit log action recorded when an OAuth sign-in is renewed, or cannot be. */
  RENEW_SIGN_IN_AUDIT_ACTION,
  type CallToolOptions,
  type HubConnectorRuntime,
  type SimulatedToolCall,
  type ToolCallResult,
} from './runtime/runtime.js';
export {
  /** Builds the web request an http tool sends; refuses addresses that are not allowed. */
  buildHttpRequest,
  /** The connection's account values: an OAuth sign-in's, or a key's non-secret fields. */
  accountValues,
  /** The address an app's requests go to for a connection: fixed, or its template checked. */
  resolveBaseUrl,
  /** Sends a request, waiting and asking again when the app says to slow down. */
  sendPatiently,
  /** Pages read for one call unless the operation says otherwise. */
  DEFAULT_MAX_PAGES,
  /** The most items one paged call keeps. */
  MAX_PAGED_ITEMS,
} from './runtime/http-operation.js';
export {
  /** Whether an OAuth sign-in has run out, or is about to, and can be renewed. */
  needsRenewal,
  /** Renews an OAuth sign-in with its refresh token. */
  renewTokens,
  /** details.reason of the error when the app has ended a sign-in for good. */
  SIGN_IN_ENDED,
} from './oauth/oauth.js';
export {
  /** Replaces every credential value in a text. */
  hideSecrets,
  /** An error as it may leave the runtime: secrets hidden, original cause dropped. */
  safeError,
  /** The credential values worth hiding. */
  secretsOf,
} from './runtime/secrets.js';

// ------------------------------------------------------------ incoming data (C6 rule 7)
export {
  /** Every issue with data against a tool's input or output fields, through the ontology. */
  validateFields,
  /** validateFields, throwing VALIDATION_FAILED listing every issue. */
  assertValidFields,
  /** Checks a tool's output against the type it imports, ready to store; VALIDATION_FAILED otherwise. */
  prepareImport,
  type PreparedImport,
} from './validation/fields.js';

// ------------------------------------------------------------ OAuth 2 with PKCE
export {
  /** The authorisation address the person is sent to, with state and the S256 challenge. */
  buildAuthorizeUrl,
  /** A PKCE code verifier and its S256 challenge. */
  createPkcePair,
  /** Exchanges an authorisation code for tokens at the definition's token address. */
  exchangeAuthorisationCode,
  /** How an OAuth state is stored: its SHA-256. */
  hashOAuthState,
  /** A new random OAuth state value. */
  newOAuthState,
  type OAuth2Auth,
} from './oauth/oauth.js';

// ------------------------------------------------------------ network
export {
  /** Throws CONNECTION_FAILED unless a URL is https on a public host. */
  checkOutgoingUrl,
  /** Whether an IP address is private, loopback, link-local or otherwise not public. */
  isNonPublicAddress,
  type AddressLookup,
  type OutgoingUrlPolicy,
} from './network/address-guard.js';
export {
  /** The default transport: node:https, connection-time address checks, no redirects, capped size. */
  defaultTransport,
  /** Largest response body read from an app. */
  MAX_RESPONSE_BYTES,
  type HttpRequest,
  type HttpResponse,
  type HttpTransport,
} from './network/transport.js';

// ------------------------------------------------------------ the built-in test app
export {
  /** A new in-memory test app with its list-records and create-record handlers. */
  createHubTestApp,
  /** The test app the default environment uses. */
  hubTestApp,
  /** Shortest access key the test app accepts. */
  HUB_TEST_MIN_KEY_LENGTH,
  type HubTestApp,
  type HubTestRecord,
} from './hub-test/hub-test.js';
