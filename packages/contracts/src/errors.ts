/**
 * Errors. One shape everywhere: services throw PlaybookError; the API, MCP and screens show it. Messages
 * are plain language, written for an executive, and never contain another organisation's data.
 */

export const CONTRACT_VERSION_ERRORS = '1.0.0';

export const ERROR_CODES = {
  UNAUTHENTICATED: { status: 401, message: 'Please sign in to continue.' },
  NOT_FOUND: { status: 404, message: 'We could not find that.' },
  FORBIDDEN: { status: 403, message: 'You do not have permission to do that.' },
  VALIDATION_FAILED: { status: 422, message: 'Some information is missing or not valid.' },
  CONFLICT_STALE: {
    status: 409,
    message: 'Someone else changed this while you were working. Reload to see their changes.',
  },
  MERGE_CONFLICTS: {
    status: 409,
    message: 'Some changes overlap. Choose which version to keep for each one.',
  },
  REVIEW_REQUIRED: {
    status: 409,
    message: 'Changes to this repository need a reviewed change request.',
  },
  APPROVALS_MISSING: {
    status: 409,
    message: 'This change request needs approval before it can be accepted.',
  },
  SELF_APPROVAL_NOT_ALLOWED: { status: 403, message: 'You cannot approve your own change.' },
  AGENT_NOT_ALLOWED: { status: 403, message: 'An AI agent cannot do this. A person must.' },
  RELEASE_IMMUTABLE: {
    status: 409,
    message: 'A release cannot be changed. Publish a new release instead.',
  },
  RELEASE_VERSION_NOT_HIGHER: {
    status: 422,
    message: 'The release number must be higher than the last release.',
  },
  VISIBILITY_NOT_ALLOWED: {
    status: 422,
    message: 'This repository cannot be shared or made public.',
  },
  SINGLETON_EXISTS: { status: 409, message: 'This repository can only have one of these.' },
  TYPE_NOT_ALLOWED_HERE: { status: 422, message: 'This kind of entry cannot be used here.' },
  LICENCE_NOT_ACCEPTED: { status: 422, message: 'Accept the licence to continue.' },
  SOURCE_ACCESS_REVOKED: {
    status: 409,
    message: 'You no longer have access to the original, so updates are not available.',
  },
  CONTRIBUTIONS_NOT_ACCEPTED: {
    status: 409,
    message: 'This repository does not accept contributions.',
  },
  CONTRIBUTION_CONTAINS_PRIVATE: {
    status: 422,
    message: 'This contribution includes your company information. Remove it before sending.',
  },
  EXPORT_DISABLED: {
    status: 403,
    message: 'The author has turned off export and outside AI tool access for this repository.',
  },
  FILE_TOO_LARGE: { status: 413, message: 'This file is too large.' },
  FILE_TYPE_NOT_ALLOWED: { status: 415, message: 'This type of file is not supported.' },
  CONNECTOR_NOT_AVAILABLE: { status: 409, message: 'This app is not available to connect yet.' },
  CONNECTION_FAILED: {
    status: 502,
    message: 'We could not connect to the app. Check the details and try again.',
  },
  TOOL_NOT_PERMITTED: { status: 403, message: 'This connection has not been allowed to do that.' },
  AUTOMATION_INVALID: {
    status: 422,
    message: 'This automation has problems that need fixing first.',
  },
  AUTOMATION_NOT_APPROVED: {
    status: 409,
    message: 'This automation cannot run until it is approved.',
  },
  AUTOMATION_PAUSED: { status: 409, message: 'This automation is paused.' },
  TEST_RUN_REQUIRED: { status: 409, message: 'Run a test before asking for approval.' },
  LIMIT_REACHED: { status: 429, message: 'A usage limit has been reached.' },
  AI_NOT_CONNECTED: {
    status: 503,
    message: 'AI is not connected yet. You can continue without it.',
  },
  AI_LIMIT_REACHED: {
    status: 429,
    message: 'Your organisation has reached its AI usage limit for this month.',
  },
  AI_OUTPUT_INVALID: {
    status: 502,
    message: 'The AI did not produce a usable result. Nothing was changed.',
  },
  RATE_LIMITED: { status: 429, message: 'Too many requests. Please wait a moment.' },
  INTERNAL: { status: 500, message: 'Something went wrong on our side. Nothing was changed.' },
} as const satisfies Record<string, { status: number; message: string }>;

export type ErrorCode = keyof typeof ERROR_CODES;

/** Codes for individual problems inside VALIDATION_FAILED. */
export const ISSUE_CODES = {
  required: 'This is required.',
  'wrong-type': 'This is the wrong kind of value.',
  'unknown-unit': 'This unit is not recognised.',
  'unit-mismatch': 'This unit cannot be used here.',
  'too-long': 'This is too long.',
  'too-short': 'This is too short.',
  'out-of-range': 'This value is outside the allowed range.',
  'not-an-option': 'This is not one of the options.',
  'unknown-field': 'This field is not part of this kind of entry.',
  'invalid-reference': 'This points at something that does not exist or cannot be used here.',
  'invalid-format': 'This is not in the right format.',
  'not-unique': 'This must be unique.',
  invalid: 'This is not valid.',
} as const;
export type IssueCode = keyof typeof ISSUE_CODES;

export interface ValidationIssue {
  /** JSON Pointer to the field, e.g. /steps/2/name. For uploads: /rows/<n>/<column>. */
  field: string;
  code: IssueCode;
  message: string;
}

/** The wire and service shape of every error. */
export interface PlaybookErrorShape {
  code: ErrorCode;
  message: string;
  /** For single-field errors. */
  field?: string;
  details?: { issues?: ValidationIssue[]; conflicts?: unknown[]; [key: string]: unknown };
}

export class PlaybookError extends Error implements PlaybookErrorShape {
  readonly code: ErrorCode;
  readonly field?: string;
  readonly details?: PlaybookErrorShape['details'];
  constructor(
    code: ErrorCode,
    opts: {
      message?: string;
      field?: string;
      details?: PlaybookErrorShape['details'];
      cause?: unknown;
    } = {},
  ) {
    super(opts.message ?? ERROR_CODES[code].message, { cause: opts.cause });
    this.name = 'PlaybookError';
    this.code = code;
    if (opts.field !== undefined) this.field = opts.field;
    if (opts.details !== undefined) this.details = opts.details;
  }
  get status(): number {
    return ERROR_CODES[this.code].status;
  }
  toJSON(): PlaybookErrorShape {
    const out: PlaybookErrorShape = { code: this.code, message: this.message };
    if (this.field !== undefined) out.field = this.field;
    if (this.details !== undefined) out.details = this.details;
    return out;
  }
}

export function validationError(issues: ValidationIssue[]): PlaybookError {
  const first = issues[0];
  return new PlaybookError('VALIDATION_FAILED', {
    ...(issues.length === 1 && first ? { field: first.field } : {}),
    details: { issues },
  });
}
