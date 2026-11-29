/**
 * defineService: the single door. Every core service is declared with it, so each call validates
 * its input, runs inside withActor as the actor, loads the resource through row-level security,
 * authorises with can(), acts, checks provenance for content writes, and appends an audit row in
 * the same transaction. A denial or failure rolls everything back and is then audited in a separate
 * transaction, so the record survives.
 *
 * Events emitted during act are held until the transaction commits, then handed to the delivery
 * handler that core/notifications registers. A rolled-back call delivers nothing, and a failed
 * delivery never undoes the action or reaches the caller.
 */
import { randomUUID } from 'node:crypto';
import {
  PlaybookError,
  validationError,
  type Action,
  type Actor,
  type EntryProvenance,
  type EventName,
  type PlaybookEvent,
  type RepositoryKind,
} from '@playbook/contracts';
import {
  withActor,
  withCrossOrg,
  type CrossOrgOperationName,
  type Database,
  type Transaction,
} from '@playbook/db';
import {
  accessError,
  can,
  type AccessDecision,
  type AccessResource,
  type CanOptions,
} from '../access/index.js';
import { recordAudit, type AuditResult } from '../audit/index.js';
import { checkProvenance } from '../provenance/index.js';
import { toParser, type InputParser, type InputSchema } from './input.js';

export interface ServiceContext<I, R extends AccessResource> {
  tx: Transaction;
  actor: Actor;
  input: I;
  /** The resource load returned, already authorised. */
  resource: R;
  decision: AccessDecision;
  /**
   * Emits an API event. It is delivered only after the transaction commits; nothing is delivered if
   * the call fails. Returns the event as it will be delivered.
   */
  emit<N extends EventName>(event: EmittedEvent<N>): PlaybookEvent<N>;
}

/** An event as a service emits it: id and time are filled in, the organisation defaults. */
export interface EmittedEvent<N extends EventName = EventName> {
  name: N;
  subject: PlaybookEvent['subject'];
  payload?: PlaybookEvent['payload'];
  /** The organisation the event belongs to. Defaults to the resource's, else the actor's. */
  orgId?: string;
}

/**
 * Delivers events after the action that emitted them committed. Registered once by
 * core/notifications. It must not throw: a failed delivery is audited by the handler.
 */
export type EventDelivery = (db: Database, actor: Actor, events: PlaybookEvent[]) => Promise<void>;

let eventDelivery: EventDelivery | null = null;

/** Registers the handler that delivers committed events (core/notifications), or clears it. */
export function setEventDelivery(handler: EventDelivery | null): void {
  eventDelivery = handler;
}

/** Hands committed events to the registered handler. Never throws; an escape is audited. */
async function deliverCommitted(
  db: Database,
  actor: Actor,
  events: PlaybookEvent[],
): Promise<void> {
  if (events.length === 0 || !eventDelivery) return;
  try {
    await eventDelivery(db, actor, events);
  } catch (error) {
    // The handler audits its own failures; this records anything that escaped it.
    try {
      await withActor(db, actor, (tx) =>
        recordAudit(tx, {
          actor,
          action: 'notification.deliver',
          resourceKind: events[0]!.subject.kind,
          resourceId: events[0]!.subject.id,
          result: 'failed',
          details: {
            code: error instanceof PlaybookError ? error.code : 'INTERNAL',
            events: events.map((e) => e.name),
          },
        }),
      );
    } catch {
      // Nothing more can be recorded; the action itself has already been saved.
    }
  }
}

/** What a content write changed, and the provenance it carries for each change. */
export interface ContentChanges {
  repositoryKind: RepositoryKind;
  /** Every entry added or changed. Each needs exactly one provenance record. */
  changedEntryIds: readonly string[];
  records: readonly EntryProvenance[];
}

/** A write into another organisation, through one of CROSS_ORG_OPERATIONS (@playbook/db). */
export interface CrossOrgPlan {
  operation: Exclude<CrossOrgOperationName, 'token.resolve'>;
  target: { orgId: string; resourceKind: string; resourceId?: string };
}

export interface ServiceDefinition<I, R extends AccessResource, O> {
  /** The permission action the service takes. */
  action: Action;
  /** A JSON Schema for the input, or a parse function that throws VALIDATION_FAILED. */
  input: InputParser<I> | InputSchema;
  /** Loads the resource as the actor. Return null when it cannot be found (NOT_FOUND). */
  load(tx: Transaction, input: I, actor: Actor): Promise<R | null | undefined>;
  act(context: ServiceContext<I, R>): Promise<O>;
  /**
   * Declares the service as writing content. Returns what the call changed and its provenance;
   * checked with checkProvenance, and a missing or incomplete record fails the whole call.
   */
  provenance?: (output: O, context: ServiceContext<I, R>) => ContentChanges | null | undefined;
  /** Kind recorded in the audit log when no resource was loaded. Defaults to the action's prefix. */
  resourceKind?: string;
  /** Extra audit details for an allowed call: ids and counts only, never content. */
  auditDetails?: (output: O, context: ServiceContext<I, R>) => Record<string, unknown>;
  /**
   * For a service that writes into another organisation: the operation and target, worked out
   * from the input before the transaction opens (null when this call writes nothing there).
   * The call then runs in withCrossOrg instead of withActor, so the write, the operation's own
   * audit row and the service's audit row commit or fail together, on one connection. Never
   * open withCrossOrg inside act.
   */
  crossOrg?: (input: I, actor: Actor, db: Database) => Promise<CrossOrgPlan | null>;
}

export type ServiceOptions = CanOptions;

/** A service: call it with the database, the authenticated actor and the raw input. */
export interface Service<I, O> {
  (db: Database, actor: Actor, input: unknown, options?: ServiceOptions): Promise<O>;
  readonly action: Action;
  readonly writesContent: boolean;
  /** Type-level only: the parsed input. */
  readonly inputType?: I;
}

const DENIAL_CODES = new Set([
  'NOT_FOUND',
  'FORBIDDEN',
  'AGENT_NOT_ALLOWED',
  'SELF_APPROVAL_NOT_ALLOWED',
]);

function reasonOf(error: PlaybookError): string | undefined {
  const cause = error.cause as { reason?: unknown } | undefined;
  return typeof cause?.reason === 'string' ? cause.reason : undefined;
}

function asPlaybookError(error: unknown): PlaybookError {
  if (error instanceof PlaybookError) return error;
  return new PlaybookError('INTERNAL', { cause: error });
}

function parseInput<I>(parse: InputParser<I>, raw: unknown): I {
  try {
    return parse(raw);
  } catch (error) {
    if (error instanceof PlaybookError) throw error;
    throw validationError([{ field: '', code: 'invalid', message: 'This is not valid.' }]);
  }
}

/** Declares a core service. See the module comment for what every call does. */
export function defineService<I, R extends AccessResource, O>(
  definition: ServiceDefinition<I, R, O>,
): Service<I, O> {
  const parse = toParser<I>(definition.input);
  const defaultKind = definition.resourceKind ?? definition.action.split('.')[0]!;

  const service = async (
    db: Database,
    actor: Actor,
    raw: unknown,
    options: ServiceOptions = {},
  ): Promise<O> => {
    let audited: { kind: string; id: string | null } = { kind: defaultKind, id: null };
    let pending: PlaybookEvent[] = [];
    let output: O;
    try {
      const input = parseInput(parse, raw);
      const plan = definition.crossOrg ? await definition.crossOrg(input, actor, db) : null;
      const run = <T>(fn: (tx: Transaction) => Promise<T>): Promise<T> =>
        plan ? withCrossOrg(db, actor, plan.operation, plan.target, fn) : withActor(db, actor, fn);
      output = await run(async (tx) => {
        pending = [];
        const resource = await definition.load(tx, input, actor);
        if (resource) audited = { kind: resource.kind, id: resource.id };
        const decision = await can(tx, actor, definition.action, resource, options);
        if (!decision.allowed || !resource) throw accessError(decision);

        const emit = <N extends EventName>(event: EmittedEvent<N>): PlaybookEvent<N> => {
          const full: PlaybookEvent<N> = {
            id: randomUUID(),
            name: event.name,
            orgId: event.orgId ?? resource.orgId ?? actor.orgId,
            occurredAt: new Date().toISOString(),
            subject: { ...event.subject },
            payload: { ...(event.payload ?? {}) },
          };
          pending.push(full);
          return full;
        };
        const context: ServiceContext<I, R> = { tx, actor, input, resource, decision, emit };
        const output = await definition.act(context);

        if (definition.provenance) {
          const changes = definition.provenance(output, context);
          if (!changes)
            throw validationError([
              {
                field: '/provenance',
                code: 'required',
                message: 'Every entry added or changed needs its provenance.',
              },
            ]);
          checkProvenance(changes.repositoryKind, changes.records, {
            changedEntryIds: changes.changedEntryIds,
          });
        }

        await recordAudit(tx, {
          actor,
          action: definition.action,
          resourceKind: audited.kind,
          resourceId: audited.id,
          result: 'allowed',
          details: {
            principal: decision.principal?.principal,
            actingAs: decision.principal?.actingAs,
            ...(definition.auditDetails?.(output, context) ?? {}),
          },
        });
        return output;
      });
    } catch (thrown) {
      const error = asPlaybookError(thrown);
      const result: AuditResult = DENIAL_CODES.has(error.code) ? 'denied' : 'failed';
      const reason = reasonOf(error);
      try {
        // The failed transaction has rolled back; record the denial or failure on its own.
        await withActor(db, actor, (tx) =>
          recordAudit(tx, {
            actor,
            action: definition.action,
            resourceKind: audited.kind,
            resourceId: audited.id,
            result,
            details: { code: error.code, ...(reason ? { reason } : {}) },
          }),
        );
      } catch (auditFailure) {
        // The actor could not be recorded (for example, it is not a member of its organisation).
        // The caller still gets the original error, with the audit failure kept as its cause.
        throw new PlaybookError(error.code, {
          message: error.message,
          ...(error.field !== undefined ? { field: error.field } : {}),
          ...(error.details !== undefined ? { details: error.details } : {}),
          cause: { original: error.cause, auditFailure },
        });
      }
      throw error;
    }
    // Committed: deliver what the call emitted. Delivery never fails the call.
    await deliverCommitted(db, actor, pending);
    return output;
  };

  return Object.assign(service, {
    action: definition.action,
    writesContent: definition.provenance !== undefined,
  }) as Service<I, O>;
}
