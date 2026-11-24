/**
 * C8 database access. Part of the contract: read-only for work packages.
 *
 * Every query the product makes runs inside withActor (or, for the few listed cases, withCrossOrg
 * or withTokenResolution). These open a transaction and set the session settings that row-level
 * security policies (WP-01) read. Outside them the application role sees no tenant rows at all.
 */
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import * as schema from '../schema/index.js';

export type Schema = typeof schema;
export type Database = NodePgDatabase<Schema>;
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Mirrors the C4 Actor. Services pass the authenticated actor; never build one from user input. */
export interface ActorContext {
  kind: 'user' | 'agent' | 'system';
  id: string;
  /** The organisation the actor is acting in. Empty only for withTokenResolution. */
  orgId: string;
  /** Required for agents: the person the agent acts for. */
  onBehalfOf?: string;
}

/** Transaction-local settings read by row-level security policies. */
export const SESSION_SETTINGS = {
  actorKind: 'hub.actor_kind',
  actorId: 'hub.actor_id',
  orgId: 'hub.org_id',
  onBehalfOf: 'hub.on_behalf_of',
  /** Set only by withCrossOrg and withTokenResolution. */
  crossOrgOperation: 'hub.cross_org_op',
  /** The one other organisation a cross-organisation operation may write to. */
  crossOrgTarget: 'hub.cross_org_target',
} as const;

type Write = 'insert' | 'update';

export interface CrossOrgOperation {
  description: string;
  /** Tables, and the kinds of write, the operation may make to rows of the target organisation. */
  writes: Record<string, readonly Write[]>;
  /** Tables it may read outside the actor's organisation, beyond what C7 already allows. */
  reads?: readonly string[];
}

/**
 * The only writes that may touch another organisation's rows. Row-level security allows each of
 * these only while its operation is set, only on the tables listed, and only for rows of the
 * single target organisation named when the operation started. Each use is audited.
 */
export const CROSS_ORG_OPERATIONS = {
  'contribution.deliver': {
    description:
      'A fork organisation delivers a knowledge-only contribution into the source repository: the contribution objects and commit, its contribution/<id> ref, and the change request.',
    writes: {
      objects: ['insert'],
      commits: ['insert'],
      refs: ['insert', 'update'],
      change_requests: ['insert', 'update'],
    },
  },
  'contribution.comment': {
    description: 'A contributor comments on their own contribution in the source organisation.',
    writes: { review_comments: ['insert'] },
  },
  'notification.deliver': {
    description:
      'Deliver a notification to people in another organisation (for example, "update available").',
    writes: { notifications: ['insert'] },
  },
  'group.invite': {
    description: 'A portfolio owner invites another organisation, creating its group_members row.',
    writes: { group_members: ['insert'] },
  },
  'group.update-membership': {
    description:
      'A portfolio owner removes a member organisation, or invites again one that declined, left or was removed.',
    writes: { group_members: ['update'] },
  },
  'token.resolve': {
    description:
      'Look up an access token by its hash before the request has an actor, and record its use.',
    writes: { access_tokens: ['update'] },
    reads: ['access_tokens', 'agent_accounts', 'member'],
  },
} as const satisfies Record<string, CrossOrgOperation>;

export type CrossOrgOperationName = keyof typeof CROSS_ORG_OPERATIONS;

/**
 * Keeps a process alive when the server closes one of a pool's connections (a database restart,
 * a network break). node-postgres reports that as an 'error' event, on the pool for a connection
 * waiting in it and on the connection itself while it is lent out; an 'error' event nobody
 * listens for ends the process. Here it is logged: the pool drops the dead connection and opens
 * a new one when it is next needed, and a query on a lost connection fails like any other.
 */
export function surviveConnectionErrors(pool: pg.Pool, label: string): void {
  const report = (error: Error) => {
    console.error(`${label}: a database connection was lost (${error.message}).`);
  };
  pool.on('error', report);
  pool.on('connect', (client) => {
    client.on('error', report);
  });
}

/**
 * Time limits on every connection of a pool, in milliseconds (review after Wave 9, finding 7):
 * without them one stuck statement, or a transaction left open, holds a connection for ever, and
 * ten of them stop the whole application.
 */
export const DATABASE_TIME_LIMITS = {
  /** The longest one statement may run before the server cancels it. */
  statementMs: 60_000,
  /** The longest a transaction may sit open with nothing happening before the server ends it. */
  idleInTransactionMs: 60_000,
  /** The longest to wait for a connection, from the pool or the server. */
  connectionMs: 30_000,
} as const;

export interface DatabaseOptions {
  /** The most connections the pool opens. Default 10. */
  max?: number;
  /** Replaces DATABASE_TIME_LIMITS.statementMs. */
  statementTimeoutMs?: number;
  /** Replaces DATABASE_TIME_LIMITS.idleInTransactionMs. */
  idleInTransactionTimeoutMs?: number;
  /** Replaces DATABASE_TIME_LIMITS.connectionMs. */
  connectionTimeoutMs?: number;
}

/** The node-postgres pool settings for a connection string: its size and time limits. */
export function poolSettings(url: string, opts: DatabaseOptions = {}): pg.PoolConfig {
  return {
    connectionString: url,
    max: opts.max ?? 10,
    statement_timeout: opts.statementTimeoutMs ?? DATABASE_TIME_LIMITS.statementMs,
    idle_in_transaction_session_timeout:
      opts.idleInTransactionTimeoutMs ?? DATABASE_TIME_LIMITS.idleInTransactionMs,
    connectionTimeoutMillis: opts.connectionTimeoutMs ?? DATABASE_TIME_LIMITS.connectionMs,
  };
}

export function createDatabase(
  url: string,
  opts: DatabaseOptions = {},
): { db: Database; pool: pg.Pool; close(): Promise<void> } {
  const pool = new pg.Pool(poolSettings(url, opts));
  surviveConnectionErrors(pool, 'Database');
  const db = drizzle(pool, { schema });
  return { db, pool, close: () => pool.end() };
}

function checkActor(actor: ActorContext, allowEmptyOrg = false): void {
  if (!actor.id) throw new Error('Actor id is required.');
  if (!allowEmptyOrg && !actor.orgId) throw new Error('Actor organisation is required.');
  if (actor.kind === 'agent' && !actor.onBehalfOf)
    throw new Error('An agent must act on behalf of a person.');
}

async function applySettings(
  tx: Transaction,
  actor: ActorContext,
  cross?: { operation: string; targetOrgId: string },
): Promise<void> {
  const values: [string, string][] = [
    [SESSION_SETTINGS.actorKind, actor.kind],
    [SESSION_SETTINGS.actorId, actor.id],
    [SESSION_SETTINGS.orgId, actor.orgId],
    [SESSION_SETTINGS.onBehalfOf, actor.onBehalfOf ?? ''],
    [SESSION_SETTINGS.crossOrgOperation, cross?.operation ?? ''],
    [SESSION_SETTINGS.crossOrgTarget, cross?.targetOrgId ?? ''],
  ];
  const client = (tx as unknown as { session: { client: pg.PoolClient } }).session.client;
  // One statement for all the settings: one round trip at the start of every transaction, not
  // six (review after Wave 9, finding 14).
  const calls = values.map((_, n) => `set_config($${2 * n + 1}, $${2 * n + 2}, true)`);
  await client.query(`select ${calls.join(', ')}`, values.flat());
}

/** Runs fn in a transaction as the actor. The way every service reads and writes. */
export async function withActor<T>(
  db: Database,
  actor: ActorContext,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  checkActor(actor);
  return db.transaction(async (tx) => {
    await applySettings(tx, actor);
    return fn(tx);
  });
}

/**
 * Runs fn as the actor, additionally allowed the writes of one cross-organisation operation into
 * one target organisation. Writes an audit row in the same transaction, so the write and its
 * record commit or fail together.
 */
export async function withCrossOrg<T>(
  db: Database,
  actor: ActorContext,
  operation: CrossOrgOperationName,
  target: { orgId: string; resourceKind: string; resourceId?: string },
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  checkActor(actor);
  if (!(operation in CROSS_ORG_OPERATIONS) || operation === 'token.resolve')
    throw new Error(`Unknown cross-organisation operation: ${operation}`);
  if (!target.orgId || target.orgId === actor.orgId)
    throw new Error('A cross-organisation operation needs a different target organisation.');
  return db.transaction(async (tx) => {
    await applySettings(tx, actor, { operation, targetOrgId: target.orgId });
    await tx.insert(schema.auditLog).values({
      orgId: actor.orgId,
      actorKind: actor.kind,
      actorId: actor.id,
      onBehalfOf: actor.onBehalfOf ?? null,
      action: `cross-org.${operation}`,
      resourceKind: target.resourceKind,
      resourceId: target.resourceId ?? null,
      result: 'allowed',
      details: { targetOrgId: target.orgId },
    });
    return fn(tx);
  });
}

/**
 * Resolves an access token before the request has an actor. Used only by the API sign-in
 * middleware (WP-21). Not audited per call; failed resolutions are audited by the caller.
 */
export async function withTokenResolution<T>(
  db: Database,
  fn: (tx: Transaction) => Promise<T>,
): Promise<T> {
  const actor: ActorContext = { kind: 'system', id: 'token-resolver', orgId: '' };
  checkActor(actor, true);
  return db.transaction(async (tx) => {
    await applySettings(tx, actor, { operation: 'token.resolve', targetOrgId: '' });
    return fn(tx);
  });
}
