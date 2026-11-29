/**
 * What a mapping file declares for each API operation, and what its handler is given. A handler
 * only turns the request into one core service call (or a few reads to fill in an API shape) and
 * its result into the API response. Authorisation, validation and auditing stay in the service.
 */
import type { Actor, TokenScope } from '@playbook/contracts';
import type { appDatabase, SignedInPerson, TokenCaller } from '@playbook/core';
import type { ApiOperation } from './openapi';

export type ApiDatabase = ReturnType<typeof appDatabase>;

/** Who is calling. */
export type ApiCaller =
  | { kind: 'token'; token: TokenCaller }
  | {
      kind: 'session';
      person: SignedInPerson;
      /** Null when the person has no organisation to act in yet. */
      actor: Actor | null;
    }
  | { kind: 'anonymous' };

/** An uploaded file from a multipart body. */
export interface UploadedFile {
  name: string;
  bytes: Uint8Array;
}

export interface ApiContext {
  db: ApiDatabase;
  operation: ApiOperation;
  caller: ApiCaller;
  /** The actor services are called with. Present unless the handler is for a person or public. */
  actor: Actor;
  /** Pass to every service call: the token's scopes, or nothing for a session. */
  options: { tokenScopes?: readonly TokenScope[] };
  /** Path parameters, checked and typed by the API document. */
  path: Record<string, unknown>;
  /** Query parameters, checked and typed by the API document. */
  query: Record<string, unknown>;
  /** The JSON body, checked against the API document; or the text fields of a multipart body. */
  body: Record<string, unknown>;
  /** The file of a multipart body. */
  file?: UploadedFile;
  request: Request;
  /**
   * Set only by the MCP server, which calls the API on an outside AI tool's behalf; never read from
   * the request, so a caller cannot set it.
   */
  outsideTool?: boolean;
}

/** A handler's result: the response body (shaped by the documented schema), or a full Response. */
export type HandlerResult = unknown;

export interface OperationHandler {
  /**
   * actor (default): a signed-in person working in an organisation, or an access token.
   * person: a signed-in person or token, even with no organisation (getMe, createOrganisation).
   * public: no sign-in (the document's `security: []`), though a session is read if present.
   */
  caller?: 'actor' | 'person' | 'public';
  /**
   * For calls that are not a permission matrix action: the token scope they need. Services built
   * with defineService check scopes themselves from options.tokenScopes.
   */
  scope?: TokenScope;
  /**
   * Service input paths and the request paths they correspond to, applied in order to every
   * validation issue: [['/entry/', '/']] turns /entry/data/name into /data/name.
   */
  fields?: readonly (readonly [string, string])[];
  handle(context: ApiContext): Promise<HandlerResult>;
}

/** One mapping file: handlers by operationId. */
export type OperationMap = Record<string, OperationHandler>;

/** A mapping file, typed. */
export function operations<T extends OperationMap>(map: T): T {
  return map;
}
