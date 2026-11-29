/** Internal helpers for building standard validation errors. */
import {
  PlaybookError,
  ISSUE_CODES,
  validationError,
  type IssueCode,
  type ValidationIssue,
} from '@playbook/contracts';

export class Issues {
  readonly list: ValidationIssue[] = [];

  add(field: string, code: IssueCode, message: string = ISSUE_CODES[code]): void {
    this.list.push({ field, code, message });
  }

  /** Throws VALIDATION_FAILED listing every issue, if there are any. */
  throwIfAny(): void {
    if (this.list.length > 0) throw validationError(this.list);
  }
}

/** A single-issue VALIDATION_FAILED error. */
export function invalid(field: string, code: IssueCode, message: string = ISSUE_CODES[code]) {
  return validationError([{ field, code, message }]);
}

export function notFound(message?: string): PlaybookError {
  return new PlaybookError('NOT_FOUND', message ? { message } : {});
}

/** JSON Pointer segment escaping (RFC 6901). */
export function pointerSegment(key: string): string {
  return key.replace(/~/g, '~0').replace(/\//g, '~1');
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
