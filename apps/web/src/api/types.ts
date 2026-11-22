/**
 * What a mapping file declares for each C9 operation, and what its handler is given. A handler
 * only turns the request into one core service call (or a few reads to fill in a C9 shape) and
 * its result into the C9 response. Authorisation, validation and auditing stay in the service.
 */
import type { Actor, TokenScope } from '@hub/contracts';
import type { appDatabase, SignedInPerson, TokenCaller } from '@hub/core';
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
  /** Path parameters, checked and typed by the C9 document. */
  path: Record<string, unknown>;
  /** Query parameters, checked and typed by the C9 document. */
  query: Record<string, unknown>;
  /** The JSON body, checked against the C9 document; or the text fields of a multipart body. */
  body: Record<string, unknown>;
  /** The file of a multipart body. */
  file?: UploadedFile;
  request: Request;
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
   * For calls that are not a C7 matrix action: the token scope they need. Services built with
   * defineService check scopes themselves from options.tokenScopes.
   */
  scope?: TokenScope;
  /**
   * Service input paths and the request paths they correspond to, applied in order to every
   * validation issue: [['/entry/', '/']] turns /entry/data/name into /data/name.
   */
  fields?: readonly (readonly [string, string])[];
  /**
   * Path or query parameters whose documented `format` is wrong and is not applied (the value is
   * still checked by the service). Each use names its change request.
   */
  formatNotApplied?: readonly string[];
  handle(context: ApiContext): Promise<HandlerResult>;
}

/** One mapping file: handlers by C9 operationId. */
export type OperationMap = Record<string, OperationHandler>;

/** A mapping file, typed. */
export function operations<T extends OperationMap>(map: T): T {
  return map;
}
