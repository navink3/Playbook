/**
 * Connection services (connection.view and connection.manage): the catalogue, and each
 * organisation's connections from creation (pending) through connecting (API key or OAuth 2 with
 * PKCE), testing, granting tools and disconnecting. Every one is a defineService service, so it is
 * validated, authorised, run as the actor under row-level security and audited. Credentials are
 * accepted as input, encrypted at once and never returned.
 */
import { randomUUID } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import {
  CONNECTOR_CATEGORIES,
  PlaybookError,
  validationError,
  type Actor,
  type Connection,
  type ConnectorCategory,
  type ConnectorDefinition,
  type Credentials,
  type PlaybookErrorShape,
  type ValidationIssue,
} from '@playbook/contracts';
import {
  defineService,
  returnAutomationsUsingConnection,
  type AccessResource,
  type Service,
  type ServiceOptions,
} from '@playbook/core';
import { schema, type Database, type Transaction } from '@playbook/db';
import { getDefinition, listDefinitions } from '../catalogue/catalogue.js';
import { seal, unseal } from '../credentials/keyring.js';
import { createCredentialStore } from '../credentials/store.js';
import { createConnectorEnvironment, type ConnectorEnvironment } from '../environment.js';
import {
  buildAuthorizeUrl,
  createPkcePair,
  exchangeAuthorisationCode,
  hashOAuthState,
  newOAuthState,
  oauthClient,
  usesPkce,
  type ExchangedTokens,
} from '../oauth/oauth.js';
import { readAccountValue, resolveBaseUrl } from '../runtime/http-operation.js';
import { testCredentials } from '../runtime/invoke.js';
import { safeError, secretsOf } from '../runtime/secrets.js';
import {
  CONNECTION_COLUMNS,
  connectionResource,
  loadConnectionRecord,
  organisationResource,
  toConnection,
  type ConnectionRecord,
} from './rows.js';

/** createConnection and connectConnection: the connection, and for OAuth where to sign in. */
export interface ConnectionCreated {
  connection: Connection;
  /** For OAuth connectors: send the person here to sign in to the app. */
  authorizeUrl?: string;
}

export interface ConnectionTestResult {
  ok: boolean;
  error?: PlaybookErrorShape;
  connection: Connection;
}

export interface AuthorisationCompleted {
  connection: Connection;
  /** The screen to send the person back to, as given when connecting. */
  redirectTo?: string;
}

export interface CreateConnectionInput {
  connectorId: string;
  name: string;
  /** For API key connectors: the field values. Encrypted at once and never returned. */
  credentials?: Record<string, string>;
  /** For OAuth connectors: a path in Playbook to return to after signing in. */
  redirectTo?: string;
  /**
   * For OAuth connectors that ask the person which account to connect (account fields "from
   * person", such as a shop name): those values. Kept with the connection; not secret.
   */
  account?: Record<string, string>;
}

export interface ConnectConnectionInput {
  connectionId: string;
  credentials?: Record<string, string>;
  redirectTo?: string;
  account?: Record<string, string>;
}

export interface UpdateConnectionInput {
  connectionId: string;
  name?: string;
  /** Replaces the tools automations may use. Empty means none. */
  grantedToolIds?: string[];
}

export interface CompleteAuthorisationInput {
  state: string;
  code?: string;
  error?: string;
  /**
   * Everything else the app added to the address it returned the person to, by name. Read only
   * for the account fields the definition says come "from callback" (a company id, for example).
   */
  params?: Record<string, string>;
}

export interface ConnectionServices {
  /** The app catalogue: the latest version of every connector definition. */
  listConnectors: Service<{ category?: ConnectorCategory }, ConnectorDefinition[]>;
  /**
   * One app's definition at a version, by default the latest; NOT_FOUND when there is none. A
   * connection's tools are those of the version it was made with (connectorVersion).
   */
  getConnectorDefinition: Service<{ connectorId: string; version?: number }, ConnectorDefinition>;
  /** The organisation's connections. */
  listConnections: Service<Record<string, never>, Connection[]>;
  /** One connection in the actor's organisation; NOT_FOUND for any other. */
  getConnection: Service<{ connectionId: string }, Connection>;
  /** Creates a pending connection; connects at once when credentials are given or none are needed, and starts OAuth. */
  createConnection: Service<CreateConnectionInput, ConnectionCreated>;
  /** Connects (or reconnects) a connection: stores API key credentials, or starts OAuth. */
  connectConnection: Service<ConnectConnectionInput, ConnectionCreated>;
  /** Checks the stored sign-in still works and records the result on the connection. */
  testConnection: Service<{ connectionId: string }, ConnectionTestResult>;
  /** Disconnects: deletes the stored credentials and every tool grant. */
  disconnectConnection: Service<{ connectionId: string }, Connection>;
  /** Renames a connection or replaces the tools it grants. */
  updateConnection: Service<UpdateConnectionInput, Connection>;
  /** Replaces the tools automations may use through a connection. */
  grantTools: Service<{ connectionId: string; toolIds: string[] }, Connection>;
  /** Finishes an OAuth sign-in from the app's return: the state is used once, then tokens are stored. */
  completeAuthorisation(
    db: Database,
    actor: Actor,
    input: CompleteAuthorisationInput,
  ): Promise<AuthorisationCompleted>;
}

type ConnectionResource = ReturnType<typeof connectionResource>;
type OrganisationResource = AccessResource;
type OAuthStateRow = typeof schema.oauthStates.$inferSelect;

const UUID_SCHEMA = { type: 'string', format: 'uuid' } as const;
const NAME_SCHEMA = { type: 'string', minLength: 1, maxLength: 80 } as const;
const CREDENTIALS_SCHEMA = {
  type: 'object',
  maxProperties: 10,
  additionalProperties: { type: 'string', maxLength: 4000 },
} as const;
const ACCOUNT_SCHEMA = {
  type: 'object',
  maxProperties: 10,
  additionalProperties: { type: 'string', maxLength: 500 },
} as const;
/** A path inside Playbook: no scheme, no host, no backslashes. */
const REDIRECT_SCHEMA = {
  type: 'string',
  maxLength: 500,
  pattern: '^/(?![/\\\\])[^\\s\\\\]*$',
} as const;
const CONNECTION_ID_INPUT = {
  type: 'object',
  additionalProperties: false,
  required: ['connectionId'],
  properties: { connectionId: UUID_SCHEMA },
} as const;

function notConnectable(): PlaybookError {
  return new PlaybookError('CONNECTOR_NOT_AVAILABLE');
}

/** Checks API key values against the definition's fields; every field must be given. */
function apiKeyValues(
  auth: Extract<NonNullable<ConnectorDefinition['auth']>, { kind: 'api-key' }>,
  given: Record<string, string>,
): Record<string, string> {
  const issues: ValidationIssue[] = [];
  const known = new Map(auth.fields.map((f) => [f.key, f]));
  for (const field of auth.fields) {
    const value = given[field.key];
    if (typeof value !== 'string' || value.trim() === '')
      issues.push({
        field: `/credentials/${field.key}`,
        code: 'required',
        message: `${field.label}: This is required.`,
      });
  }
  for (const key of Object.keys(given))
    if (!known.has(key))
      issues.push({
        field: `/credentials/${key}`,
        code: 'unknown-field',
        message: `Access details (${key}): This is not something this app asks for.`,
      });
  if (issues.length > 0) throw validationError(issues);
  return Object.fromEntries(auth.fields.map((f) => [f.key, given[f.key]!.trim()]));
}

/**
 * The API key credentials a connect call carries, checked against the definition: undefined
 * when the app does not sign in with a key. VALIDATION_FAILED when the key fields are missing.
 */
function keyCredentials(
  definition: ConnectorDefinition,
  given: Record<string, string> | undefined,
): Credentials | undefined {
  const auth = definition.auth;
  if (auth?.kind !== 'api-key') return undefined;
  if (!given)
    throw validationError([
      { field: '/credentials', code: 'required', message: 'Access details: This is required.' },
    ]);
  return { kind: 'api-key', values: apiKeyValues(auth, given) };
}

/** An account value as it may be kept: some text on one line, not too long. */
function usableAccountValue(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return undefined;
  const text = String(value).trim();
  // eslint-disable-next-line no-control-regex
  if (text === '' || text.length > 500 || /[\u0000-\u001f\u007f]/.test(text)) return undefined;
  return text;
}

/**
 * The account values the person gives when connecting an OAuth app, checked against the
 * definition's "from person" fields: each is required, and nothing else is accepted.
 */
function personAccount(
  definition: ConnectorDefinition,
  given: Record<string, string> | undefined,
): Record<string, string> {
  // Only an app the person signs in to (OAuth) asks for these; any other app knows of no field.
  const fields =
    definition.auth?.kind === 'oauth2'
      ? (definition.account?.fields ?? []).filter((f) => f.from === 'person')
      : [];
  const issues: ValidationIssue[] = [];
  const out: Record<string, string> = {};
  for (const field of fields) {
    const value = usableAccountValue(given?.[field.key]);
    if (value === undefined)
      issues.push({
        field: `/account/${field.key}`,
        code: given?.[field.key]?.trim() ? 'invalid' : 'required',
        message: `${field.label}: ${given?.[field.key]?.trim() ? 'This cannot be used as it is.' : 'This is required.'}`,
      });
    else out[field.key] = value;
  }
  const known = new Set(fields.map((f) => f.key));
  for (const key of Object.keys(given ?? {}))
    if (!known.has(key))
      issues.push({
        field: `/account/${key}`,
        code: 'unknown-field',
        message: `Account details (${key}): This is not something this app asks for.`,
      });
  if (issues.length > 0) throw validationError(issues);
  return out;
}

/** What is kept, encrypted, while the person is away signing in to the app. */
interface PendingSignIn {
  verifier?: string;
  account?: Record<string, string>;
}

/**
 * A pending sign-in as stored text. Only a PKCE verifier (letters, digits, "-" and "_") is kept
 * as it is, as before account values existed; anything more is JSON, which starts with "{".
 */
function pendingText(pending: PendingSignIn): string | undefined {
  const hasAccount = pending.account && Object.keys(pending.account).length > 0;
  if (!hasAccount) return pending.verifier;
  return JSON.stringify(pending);
}

function pendingFrom(text: string): PendingSignIn {
  if (!text.startsWith('{')) return { verifier: text };
  const parsed = JSON.parse(text) as PendingSignIn;
  return {
    ...(typeof parsed.verifier === 'string' ? { verifier: parsed.verifier } : {}),
    ...(parsed.account && typeof parsed.account === 'object' ? { account: parsed.account } : {}),
  };
}

/** What happened when the app was asked, outside any database transaction. */
interface CheckOutcome {
  tested?: Credentials;
  failure?: { code: PlaybookError['code']; message: string };
}

/** A service made of several steps, presented as one (action recorded for callers). */
function composed<I, O>(
  action: Service<I, O>['action'],
  run: (db: Database, actor: Actor, input: unknown, options?: ServiceOptions) => Promise<O>,
): Service<I, O> {
  return Object.assign(run, { action, writesContent: false }) as Service<I, O>;
}

/** Creates the connection services over a connector environment. */
export function createConnectionServices(
  env: ConnectorEnvironment = createConnectorEnvironment(),
): ConnectionServices {
  const now = () => env.now().toISOString();

  async function setState(
    tx: Transaction,
    record: ConnectionRecord,
    values: Partial<{
      status: Connection['status'];
      lastTestedAt: string | null;
      lastError: { code: string; message: string } | null;
      grantedToolIds: string[];
      name: string;
    }>,
  ): Promise<Connection> {
    const [row] = await tx
      .update(schema.connections)
      .set({ ...values, updatedAt: now() })
      .where(and(eq(schema.connections.id, record.id), eq(schema.connections.orgId, record.orgId)))
      .returning(CONNECTION_COLUMNS);
    if (!row) throw new PlaybookError('NOT_FOUND');
    return toConnection(row);
  }

  async function definitionOf(
    tx: Transaction,
    record: ConnectionRecord,
  ): Promise<ConnectorDefinition> {
    const definition = await getDefinition(tx, record.connectorId, record.connectorVersion);
    if (!definition)
      throw new PlaybookError('INTERNAL', {
        message: 'The app for this connection is missing from the catalogue.',
      });
    return definition;
  }

  async function storedCredentials(
    tx: Transaction,
    record: ConnectionRecord,
    definition: ConnectorDefinition,
  ): Promise<Credentials | null> {
    if ((definition.auth?.kind ?? 'none') === 'none') return { kind: 'none' };
    return createCredentialStore(tx, env.keyring).get(record.orgId, record.id);
  }

  /**
   * Connects with the definition's sign-in method, inside the transaction. Never calls the app:
   * API key credentials arrive already checked (tested), from a step outside the transaction.
   */
  async function connectWith(
    tx: Transaction,
    record: ConnectionRecord,
    definition: ConnectorDefinition,
    credentialInput: Record<string, string> | undefined,
    redirectTo: string | undefined,
    tested?: Credentials,
    accountInput?: Record<string, string>,
  ): Promise<ConnectionCreated> {
    if (definition.status !== 'available') throw notConnectable();
    const auth = definition.auth ?? { kind: 'none' as const };
    const account = personAccount(definition, accountInput);

    if (auth.kind === 'api-key') {
      if (!tested)
        throw new PlaybookError('INTERNAL', { message: 'The access key was not checked.' });
      await createCredentialStore(tx, env.keyring).put(record.orgId, record.id, tested);
      return {
        connection: await setState(tx, record, {
          status: 'connected',
          lastTestedAt: now(),
          lastError: null,
        }),
      };
    }

    if (credentialInput && Object.keys(credentialInput).length > 0)
      throw validationError([
        {
          field: '/credentials',
          code: 'unknown-field',
          message:
            auth.kind === 'oauth2'
              ? 'Access details: This app is connected by signing in to it, not with a key.'
              : 'Access details: This app needs no access details.',
        },
      ]);

    if (auth.kind === 'none')
      return {
        connection: await setState(tx, record, {
          status: 'connected',
          lastTestedAt: now(),
          lastError: null,
        }),
      };

    const { clientId } = oauthClient(record.connectorId, auth, env);
    const state = newOAuthState();
    const stateHash = hashOAuthState(state);
    const pkce = usesPkce(auth) ? createPkcePair() : undefined;
    const pending = pendingText({ ...(pkce ? { verifier: pkce.verifier } : {}), account });
    const issuedAt = env.now();
    await tx
      .delete(schema.oauthStates)
      .where(
        and(
          eq(schema.oauthStates.orgId, record.orgId),
          lt(schema.oauthStates.expiresAt, issuedAt.toISOString()),
        ),
      );
    await tx.insert(schema.oauthStates).values({
      state: stateHash,
      orgId: record.orgId,
      connectionId: record.id,
      codeVerifierCiphertext:
        pending !== undefined
          ? seal(
              env.keyring,
              Buffer.from(pending, 'utf8'),
              `hub.oauth-state:${record.orgId}:${stateHash}`,
            )
          : null,
      redirectTo: redirectTo ?? null,
      expiresAt: new Date(issuedAt.getTime() + env.oauthStateTtlMs).toISOString(),
    });
    return {
      connection: toConnection(record),
      authorizeUrl: buildAuthorizeUrl(auth, {
        clientId,
        redirectUri: env.redirectUri,
        state,
        ...(pkce ? { challenge: pkce.challenge } : {}),
      }),
    };
  }

  /** Asks the app whether the credentials work. Holds no database connection while it waits. */
  async function checkOutside(
    definition: ConnectorDefinition,
    credentials: Credentials | undefined,
    connection: Connection,
  ): Promise<CheckOutcome> {
    if (!credentials) return {};
    try {
      await testCredentials(definition, credentials, env, connection.orgId, connection);
      return { tested: credentials };
    } catch (thrown) {
      const error = safeError(thrown, secretsOf(credentials));
      return { failure: { code: error.code, message: error.message } };
    }
  }

  const loadConnection = async (tx: Transaction, input: { connectionId: string }) => {
    const record = await loadConnectionRecord(tx, input.connectionId);
    return record ? connectionResource(record) : null;
  };
  const loadOrganisation = async (_tx: Transaction, _input: unknown, actor: Actor) =>
    organisationResource(actor.orgId);

  const listConnectors = defineService<
    { category?: ConnectorCategory },
    OrganisationResource,
    ConnectorDefinition[]
  >({
    action: 'connection.view',
    input: {
      type: 'object',
      additionalProperties: false,
      properties: { category: { enum: [...CONNECTOR_CATEGORIES] } },
    },
    resourceKind: 'connector',
    load: loadOrganisation,
    act: async ({ tx, input }) => {
      const all = await listDefinitions(tx);
      return input.category ? all.filter((d) => d.category === input.category) : all;
    },
    auditDetails: (out) => ({ count: out.length }),
  });

  const getConnectorDefinition = defineService<
    { connectorId: string; version?: number },
    OrganisationResource,
    ConnectorDefinition
  >({
    action: 'connection.view',
    input: {
      type: 'object',
      additionalProperties: false,
      required: ['connectorId'],
      properties: {
        connectorId: { type: 'string', pattern: '^[a-z][a-z0-9-]*$', maxLength: 64 },
        version: { type: 'integer', minimum: 1 },
      },
    },
    resourceKind: 'connector',
    load: loadOrganisation,
    act: async ({ tx, input }) => {
      const definition = await getDefinition(tx, input.connectorId, input.version);
      if (!definition) throw new PlaybookError('NOT_FOUND');
      return definition;
    },
    auditDetails: (out) => ({ connectorId: out.id, version: out.version }),
  });

  const listConnections = defineService<Record<string, never>, OrganisationResource, Connection[]>({
    action: 'connection.view',
    input: { type: 'object', additionalProperties: false, properties: {} },
    resourceKind: 'connection',
    load: loadOrganisation,
    act: async ({ tx, actor }) => {
      const rows = await tx
        .select(CONNECTION_COLUMNS)
        .from(schema.connections)
        .where(eq(schema.connections.orgId, actor.orgId))
        .orderBy(schema.connections.createdAt, schema.connections.id);
      return rows.map(toConnection);
    },
    auditDetails: (out) => ({ count: out.length }),
  });

  const getConnection = defineService<{ connectionId: string }, ConnectionResource, Connection>({
    action: 'connection.view',
    input: CONNECTION_ID_INPUT,
    load: loadConnection,
    act: async ({ resource }) => toConnection(resource.record),
  });

  const CREATE_INPUT = {
    type: 'object',
    additionalProperties: false,
    required: ['connectorId', 'name'],
    properties: {
      connectorId: { type: 'string', pattern: '^[a-z][a-z0-9-]*$', maxLength: 64 },
      name: NAME_SCHEMA,
      credentials: CREDENTIALS_SCHEMA,
      redirectTo: REDIRECT_SCHEMA,
      account: ACCOUNT_SCHEMA,
    },
  } as const;

  interface PreparedCreate {
    input: CreateConnectionInput;
    definition: ConnectorDefinition;
    credentials?: Credentials;
  }

  /** Step 1 of createConnection: checks the input and the app. Writes nothing. */
  const prepareCreate = defineService<CreateConnectionInput, OrganisationResource, PreparedCreate>({
    action: 'connection.manage',
    input: CREATE_INPUT,
    resourceKind: 'connection',
    load: loadOrganisation,
    act: async ({ tx, input }) => {
      const definition = await getDefinition(tx, input.connectorId);
      if (!definition) throw new PlaybookError('NOT_FOUND');
      if (definition.status !== 'available') throw notConnectable();
      const credentials = input.credentials
        ? keyCredentials(definition, input.credentials)
        : undefined;
      return { input, definition, ...(credentials ? { credentials } : {}) };
    },
    auditDetails: () => ({ step: 'prepare' }),
  });

  interface CreateStep extends CheckOutcome {
    input: CreateConnectionInput;
    connectionId: string;
  }

  /** Step 3 of createConnection: stores the connection, or records why the key was refused. */
  const insertConnection = defineService<CreateStep, OrganisationResource, ConnectionCreated>({
    action: 'connection.manage',
    input: (raw: unknown) => raw as CreateStep,
    resourceKind: 'connection',
    load: loadOrganisation,
    act: async ({ tx, actor, input: step }) => {
      // A refused key creates nothing; the failure is audited.
      if (step.failure)
        throw new PlaybookError(step.failure.code, { message: step.failure.message });
      const input = step.input;
      const definition = await getDefinition(tx, input.connectorId);
      if (!definition) throw new PlaybookError('NOT_FOUND');
      if (definition.status !== 'available') throw notConnectable();
      const [row] = await tx
        .insert(schema.connections)
        .values({
          id: step.connectionId,
          orgId: actor.orgId,
          connectorId: definition.id,
          connectorVersion: definition.version,
          name: input.name.trim(),
          status: 'pending',
          createdBy: actor.id,
        })
        .returning(CONNECTION_COLUMNS);
      const record = row!;
      const auth = definition.auth?.kind ?? 'none';
      if (auth === 'api-key' && !input.credentials) return { connection: toConnection(record) };
      return connectWith(
        tx,
        record,
        definition,
        input.credentials,
        input.redirectTo,
        step.tested,
        input.account,
      );
    },
    auditDetails: (out) => ({
      connectionId: out.connection.id,
      connectorId: out.connection.connectorId,
    }),
  });

  /** Creates a connection; an access key is checked with the app outside any transaction. */
  const createConnection = composed<CreateConnectionInput, ConnectionCreated>(
    'connection.manage',
    async (db, actor, raw, options) => {
      const prepared = await prepareCreate(db, actor, raw, options);
      const connectionId = randomUUID();
      const outcome = await checkOutside(prepared.definition, prepared.credentials, {
        id: connectionId,
        orgId: actor.orgId,
        connectorId: prepared.definition.id,
        connectorVersion: prepared.definition.version,
        name: prepared.input.name.trim(),
        status: 'pending',
        grantedToolIds: [],
        createdBy: actor.id,
        createdAt: now(),
      });
      return insertConnection(
        db,
        actor,
        { input: prepared.input, connectionId, ...outcome },
        options,
      );
    },
  );

  interface PreparedConnect {
    input: ConnectConnectionInput;
    record: ConnectionRecord;
    definition: ConnectorDefinition;
    credentials?: Credentials;
  }

  const CONNECT_INPUT = {
    type: 'object',
    additionalProperties: false,
    required: ['connectionId'],
    properties: {
      connectionId: UUID_SCHEMA,
      credentials: CREDENTIALS_SCHEMA,
      redirectTo: REDIRECT_SCHEMA,
      account: ACCOUNT_SCHEMA,
    },
  } as const;

  /** Step 1 of connectConnection: checks the input and the app. Writes nothing. */
  const prepareConnect = defineService<ConnectConnectionInput, ConnectionResource, PreparedConnect>(
    {
      action: 'connection.manage',
      input: CONNECT_INPUT,
      load: loadConnection,
      act: async ({ tx, input, resource }) => {
        const definition = await definitionOf(tx, resource.record);
        if (definition.status !== 'available') throw notConnectable();
        const credentials = keyCredentials(definition, input.credentials);
        return {
          input,
          record: resource.record,
          definition,
          ...(credentials ? { credentials } : {}),
        };
      },
      auditDetails: () => ({ step: 'prepare' }),
    },
  );

  interface ConnectStep extends CheckOutcome {
    input: ConnectConnectionInput;
  }

  /** Step 3 of connectConnection: stores the checked key, or starts OAuth. */
  const finishConnect = defineService<ConnectStep, ConnectionResource, ConnectionCreated>({
    action: 'connection.manage',
    input: (raw: unknown) => raw as ConnectStep,
    load: (tx, step) => loadConnection(tx, step.input),
    act: async ({ tx, input: step, resource }) => {
      // A refused key changes nothing on the connection; the failure is audited.
      if (step.failure)
        throw new PlaybookError(step.failure.code, { message: step.failure.message });
      const definition = await definitionOf(tx, resource.record);
      return connectWith(
        tx,
        resource.record,
        definition,
        step.input.credentials,
        step.input.redirectTo,
        step.tested,
        step.input.account,
      );
    },
  });

  /** Connects (or reconnects); an access key is checked with the app outside any transaction. */
  const connectConnection = composed<ConnectConnectionInput, ConnectionCreated>(
    'connection.manage',
    async (db, actor, raw, options) => {
      const prepared = await prepareConnect(db, actor, raw, options);
      const outcome = await checkOutside(
        prepared.definition,
        prepared.credentials,
        toConnection(prepared.record),
      );
      return finishConnect(db, actor, { input: prepared.input, ...outcome }, options);
    },
  );

  interface PreparedTest {
    record: ConnectionRecord;
    definition?: ConnectorDefinition;
    credentials?: Credentials;
  }

  /** Step 1 of testConnection: reads the connection and its stored sign-in. Writes nothing. */
  const prepareTest = defineService<{ connectionId: string }, ConnectionResource, PreparedTest>({
    action: 'connection.manage',
    input: CONNECTION_ID_INPUT,
    load: loadConnection,
    act: async ({ tx, resource }) => {
      const record = resource.record;
      if (record.status === 'pending' || record.status === 'disconnected') return { record };
      const definition = await definitionOf(tx, record);
      const credentials = await storedCredentials(tx, record, definition);
      return { record, definition, ...(credentials ? { credentials } : {}) };
    },
    auditDetails: () => ({ step: 'prepare' }),
  });

  interface TestStep extends CheckOutcome {
    connectionId: string;
  }

  /** Step 3 of testConnection: records the result on the connection. */
  const recordTest = defineService<TestStep, ConnectionResource, ConnectionTestResult>({
    action: 'connection.manage',
    input: (raw: unknown) => raw as TestStep,
    load: (tx, step) => loadConnection(tx, step),
    act: async ({ tx, input: step, resource }) => {
      const status = resource.record.status;
      // Disconnected while the app was being asked: the result no longer applies.
      if (status === 'pending' || status === 'disconnected')
        return {
          ok: false,
          error: { code: 'CONNECTION_FAILED', message: 'This app is not connected yet.' },
          connection: toConnection(resource.record),
        };
      if (step.failure) {
        const connection = await setState(tx, resource.record, {
          status: 'error',
          lastTestedAt: now(),
          lastError: step.failure,
        });
        return { ok: false, error: step.failure, connection };
      }
      const connection = await setState(tx, resource.record, {
        status: 'connected',
        lastTestedAt: now(),
        lastError: null,
      });
      return { ok: true, connection };
    },
    auditDetails: (out) => ({ ok: out.ok }),
  });

  /** Checks the stored sign-in still works, asking the app outside any transaction. */
  const testConnection = composed<{ connectionId: string }, ConnectionTestResult>(
    'connection.manage',
    async (db, actor, raw, options) => {
      const prepared = await prepareTest(db, actor, raw, options);
      if (!prepared.definition || !prepared.credentials)
        return {
          ok: false,
          error: { code: 'CONNECTION_FAILED', message: 'This app is not connected yet.' },
          connection: toConnection(prepared.record),
        };
      const outcome = await checkOutside(
        prepared.definition,
        prepared.credentials,
        toConnection(prepared.record),
      );
      return recordTest(db, actor, { connectionId: prepared.record.id, ...outcome }, options);
    },
  );

  const disconnectConnection = defineService<
    { connectionId: string },
    ConnectionResource,
    Connection
  >({
    action: 'connection.manage',
    input: CONNECTION_ID_INPUT,
    load: loadConnection,
    act: async ({ tx, actor, resource }) => {
      const record = resource.record;
      await createCredentialStore(tx, env.keyring).delete(record.orgId, record.id);
      await tx.delete(schema.oauthStates).where(eq(schema.oauthStates.connectionId, record.id));
      // Lifecycle rule 3: automations using it need approval again.
      await returnAutomationsUsingConnection(tx, actor, { connectionId: record.id });
      return setState(tx, record, { status: 'disconnected', grantedToolIds: [], lastError: null });
    },
  });

  async function applyUpdate(
    tx: Transaction,
    actor: Actor,
    record: ConnectionRecord,
    input: { name?: string; grantedToolIds?: string[] },
    field: string,
  ): Promise<Connection> {
    const values: { name?: string; grantedToolIds?: string[] } = {};
    if (input.name !== undefined) values.name = input.name.trim();
    if (input.grantedToolIds !== undefined) {
      const definition = await definitionOf(tx, record);
      const offered = new Set(definition.tools.map((t) => t.id));
      const issues: ValidationIssue[] = [];
      input.grantedToolIds.forEach((toolId, i) => {
        if (!offered.has(toolId))
          issues.push({
            field: `/${field}/${i}`,
            code: 'not-an-option',
            message: `Allowed tools (item ${i + 1}): This is not one of the tools this app offers.`,
          });
      });
      if (issues.length > 0) throw validationError(issues);
      values.grantedToolIds = [...input.grantedToolIds];
      // Lifecycle rule 3: automations using a tool whose permission is withdrawn need approval
      // again.
      const kept = new Set(values.grantedToolIds);
      const withdrawn = (record.grantedToolIds ?? []).filter((toolId) => !kept.has(toolId));
      if (withdrawn.length > 0)
        await returnAutomationsUsingConnection(tx, actor, {
          connectionId: record.id,
          toolIds: withdrawn,
        });
    }
    if (Object.keys(values).length === 0) return toConnection(record);
    return setState(tx, record, values);
  }

  const TOOL_IDS_SCHEMA = {
    type: 'array',
    maxItems: 100,
    uniqueItems: true,
    items: { type: 'string', minLength: 1, maxLength: 64 },
  } as const;

  const updateConnection = defineService<UpdateConnectionInput, ConnectionResource, Connection>({
    action: 'connection.manage',
    input: {
      type: 'object',
      additionalProperties: false,
      required: ['connectionId'],
      properties: { connectionId: UUID_SCHEMA, name: NAME_SCHEMA, grantedToolIds: TOOL_IDS_SCHEMA },
    },
    load: loadConnection,
    act: async ({ tx, actor, input, resource }) =>
      applyUpdate(tx, actor, resource.record, input, 'grantedToolIds'),
    auditDetails: (out) => ({ grantedToolIds: out.grantedToolIds }),
  });

  const grantTools = defineService<
    { connectionId: string; toolIds: string[] },
    ConnectionResource,
    Connection
  >({
    action: 'connection.manage',
    input: {
      type: 'object',
      additionalProperties: false,
      required: ['connectionId', 'toolIds'],
      properties: { connectionId: UUID_SCHEMA, toolIds: TOOL_IDS_SCHEMA },
    },
    load: loadConnection,
    act: async ({ tx, actor, input, resource }) =>
      applyUpdate(tx, actor, resource.record, { grantedToolIds: input.toolIds }, 'toolIds'),
    auditDetails: (out) => ({ grantedToolIds: out.grantedToolIds }),
  });

  // --------------------------------------------------------------------- OAuth return

  interface UsedState {
    record: ConnectionRecord;
    definition: ConnectorDefinition;
    verifier?: string;
    /** The account values the person gave when they started connecting. */
    account?: Record<string, string>;
    redirectTo?: string;
  }

  /** Uses the state once: deleted and committed before anything else happens. */
  const consumeState = defineService<
    CompleteAuthorisationInput,
    ConnectionResource & { stateRow: OAuthStateRow },
    UsedState
  >({
    action: 'connection.manage',
    input: {
      type: 'object',
      additionalProperties: false,
      required: ['state'],
      properties: {
        state: { type: 'string', minLength: 1, maxLength: 512 },
        code: { type: 'string', minLength: 1, maxLength: 4096 },
        error: { type: 'string', maxLength: 500 },
        params: {
          type: 'object',
          maxProperties: 30,
          additionalProperties: { type: 'string', maxLength: 2000 },
        },
      },
    },
    resourceKind: 'connection',
    load: async (tx, input) => {
      const [row] = await tx
        .select()
        .from(schema.oauthStates)
        .where(eq(schema.oauthStates.state, hashOAuthState(input.state)));
      if (!row) return null;
      const record = await loadConnectionRecord(tx, row.connectionId);
      return record ? { ...connectionResource(record), stateRow: row } : null;
    },
    act: async ({ tx, resource }) => {
      const row = resource.stateRow;
      if (new Date(row.expiresAt).getTime() <= env.now().getTime())
        throw validationError([
          {
            field: '/state',
            code: 'invalid',
            message: 'This sign-in has expired. Start connecting again.',
          },
        ]);
      const deleted = await tx
        .delete(schema.oauthStates)
        .where(eq(schema.oauthStates.state, row.state))
        .returning({ state: schema.oauthStates.state });
      if (deleted.length === 0) throw new PlaybookError('NOT_FOUND');
      const definition = await definitionOf(tx, resource.record);
      const pending = row.codeVerifierCiphertext
        ? pendingFrom(
            unseal(
              env.keyring,
              row.codeVerifierCiphertext,
              `hub.oauth-state:${row.orgId}:${row.state}`,
            ).toString('utf8'),
          )
        : {};
      return {
        record: resource.record,
        definition,
        ...(pending.verifier ? { verifier: pending.verifier } : {}),
        ...(pending.account ? { account: pending.account } : {}),
        ...(row.redirectTo ? { redirectTo: row.redirectTo } : {}),
      };
    },
    auditDetails: () => ({ step: 'oauth-return' }),
  });

  interface Outcome {
    connectionId: string;
    credentials?: Credentials;
    failure?: { code: PlaybookError['code']; message: string };
  }

  /** Records the sign-in's outcome on the connection: tokens stored, or the error. */
  const finishAuthorisation = defineService<Outcome, ConnectionResource, Connection>({
    action: 'connection.manage',
    input: (raw: unknown) => raw as Outcome,
    load: loadConnection,
    act: async ({ tx, input, resource }) => {
      const record = resource.record;
      if (input.credentials) {
        await createCredentialStore(tx, env.keyring).put(
          record.orgId,
          record.id,
          input.credentials,
        );
        return setState(tx, record, { status: 'connected', lastTestedAt: now(), lastError: null });
      }
      return setState(tx, record, { status: 'error', lastError: input.failure ?? null });
    },
    auditDetails: (_out, { input }) => ({ outcome: input.credentials ? 'connected' : 'failed' }),
  });

  /**
   * The sign-in with the connection's account values (ConnectorDefinition.account), each from
   * where its field says: what the person typed when connecting, the address the app returned
   * them to, the app's token reply, or a question put to the app straight away. A value the app
   * did not give is CONNECTION_FAILED: a connection that does not know its account cannot be
   * used. The address the values lead to is checked before anything is stored.
   */
  async function withAccount(
    used: UsedState,
    exchanged: ExchangedTokens,
    params: Record<string, string>,
  ): Promise<Extract<Credentials, { kind: 'oauth2' }>> {
    const fields = used.definition.account?.fields ?? [];
    const account: Record<string, string> = {};
    const unknown = () =>
      new PlaybookError('CONNECTION_FAILED', {
        message: 'The app did not say which account was connected. Try connecting again.',
      });
    for (const field of fields) {
      let value: unknown;
      if (field.from === 'person') value = used.account?.[field.key];
      else if (field.from === 'callback') value = params[field.name ?? field.key];
      else if (field.from === 'token') value = exchanged.fields[field.name ?? field.key];
      else if (field.lookup)
        value = await readAccountValue(
          used.definition,
          field.lookup,
          { ...exchanged.credentials, account: { ...account } },
          env,
        );
      const usable = usableAccountValue(value);
      if (usable === undefined) throw unknown();
      account[field.key] = usable;
    }
    const credentials = {
      ...exchanged.credentials,
      ...(fields.length > 0 ? { account } : {}),
    };
    // A template address is worked out now, so a value leading anywhere but the app's own hosts
    // ends the sign-in here, not at the first tool call.
    if (used.definition.baseUrlTemplate) resolveBaseUrl(used.definition, account);
    return credentials;
  }

  async function completeAuthorisation(
    db: Database,
    actor: Actor,
    input: CompleteAuthorisationInput,
  ): Promise<AuthorisationCompleted> {
    const used = await consumeState(db, actor, input);
    const auth = used.definition.auth;
    let outcome: Outcome;
    if (used.definition.status !== 'available' || auth?.kind !== 'oauth2') {
      outcome = {
        connectionId: used.record.id,
        failure: { code: 'CONNECTOR_NOT_AVAILABLE', message: notConnectable().message },
      };
    } else if (input.error || !input.code) {
      outcome = {
        connectionId: used.record.id,
        failure: {
          code: 'CONNECTION_FAILED',
          message: 'Signing in to the app was cancelled or refused. Try connecting again.',
        },
      };
    } else {
      let credentials: Credentials | undefined;
      try {
        const exchanged = await exchangeAuthorisationCode(
          used.definition.id,
          auth,
          {
            code: input.code,
            redirectUri: env.redirectUri,
            ...(used.verifier ? { verifier: used.verifier } : {}),
          },
          env,
        );
        credentials = exchanged.credentials;
        credentials = await withAccount(used, exchanged, input.params ?? {});
        await testCredentials(
          used.definition,
          credentials,
          env,
          used.record.orgId,
          toConnection(used.record),
        );
        outcome = { connectionId: used.record.id, credentials };
      } catch (thrown) {
        const error = safeError(thrown, secretsOf(credentials));
        outcome = {
          connectionId: used.record.id,
          failure: { code: error.code, message: error.message },
        };
      }
    }
    const connection = await finishAuthorisation(db, actor, outcome);
    if (outcome.failure)
      throw new PlaybookError(outcome.failure.code, { message: outcome.failure.message });
    return { connection, ...(used.redirectTo ? { redirectTo: used.redirectTo } : {}) };
  }

  return {
    listConnectors,
    getConnectorDefinition,
    listConnections,
    getConnection,
    createConnection,
    connectConnection,
    testConnection,
    disconnectConnection,
    updateConnection,
    grantTools,
    completeAuthorisation,
  };
}
