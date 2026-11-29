import type { ReactNode } from 'react';
import { CircleExclamationPoint, Info } from 'lucide-react';
import {
  ERROR_CODES,
  ISSUE_CODES,
  type ErrorCode,
  type PlaybookErrorShape,
  type ValidationIssue,
} from '@playbook/contracts';
import { cn } from '../cn';

/** Errors that are information rather than a failure, shown calmly. */
const INFORMATIONAL: ReadonlySet<ErrorCode> = new Set(['AI_NOT_CONNECTED', 'AUTOMATION_PAUSED']);

/** What a person can do next, in plain words, for errors where there is an obvious next step. */
const NEXT_STEPS: Partial<Record<ErrorCode, string>> = {
  UNAUTHENTICATED: 'Sign in again, then try once more.',
  CONFLICT_STALE: 'Your changes have not been saved. Reload, then make them again.',
  RATE_LIMITED: 'Wait a few seconds, then try again.',
  INTERNAL: 'Try again. If it keeps happening, contact support.',
  CONNECTION_FAILED: 'Check the details you entered and try again.',
  AI_NOT_CONNECTED: 'Everything AI would do here can also be done by hand.',
};

/** The message to show for an error, falling back to the standard one for its code. */
export function errorMessage(error: Pick<PlaybookErrorShape, 'code' | 'message'>): string {
  return error.message || ERROR_CODES[error.code]?.message || ERROR_CODES.INTERNAL.message;
}

/** The message to show for one validation issue. */
export function issueMessage(issue: Pick<ValidationIssue, 'code' | 'message'>): string {
  return issue.message || ISSUE_CODES[issue.code] || ISSUE_CODES.invalid;
}

/** Turns anything caught into a PlaybookErrorShape, so unknown failures still read plainly. */
export function toPlaybookErrorShape(error: unknown): PlaybookErrorShape {
  if (
    error &&
    typeof error === 'object' &&
    'code' in error &&
    typeof error.code === 'string' &&
    error.code in ERROR_CODES
  ) {
    const e = error as PlaybookErrorShape;
    return {
      code: e.code,
      message: errorMessage(e),
      ...(e.field !== undefined ? { field: e.field } : {}),
      ...(e.details !== undefined ? { details: e.details } : {}),
    };
  }
  return { code: 'INTERNAL', message: ERROR_CODES.INTERNAL.message };
}

export interface ErrorMessageProps {
  error: PlaybookErrorShape;
  /** Names fields in the list of problems, from a field path such as /steps/2/name. */
  fieldLabel?: (field: string) => string | undefined;
  /** Link each listed problem to its field, by element id. */
  fieldHref?: (field: string) => string | undefined;
  /** Hide the list of problems, for example when each is already shown beside its field. */
  hideIssues?: boolean;
  /** A button such as "Try again". */
  action?: ReactNode;
  className?: string;
}

/**
 * A PlaybookError in plain language: the message, what to do next, and for VALIDATION_FAILED the list
 * of problems. Never shows codes or technical detail.
 */
export function ErrorMessage({
  error,
  fieldLabel,
  fieldHref,
  hideIssues,
  action,
  className,
}: ErrorMessageProps) {
  const informational = INFORMATIONAL.has(error.code);
  const issues = error.details?.issues ?? [];
  const next = NEXT_STEPS[error.code];
  const Icon = informational ? Info : CircleExclamationPoint;
  return (
    <div
      role={informational ? 'status' : 'alert'}
      className={cn(
        'flex gap-2.5 rounded-lg border px-3.5 py-3',
        informational
          ? 'border-accent/25 bg-accent-soft text-accent-ink'
          : 'border-critical/30 bg-critical-soft text-ink',
        className,
      )}
    >
      <Icon
        aria-hidden
        className={cn('mt-0.5 size-4 shrink-0', informational ? 'text-accent' : 'text-critical')}
      />
      <div className="min-w-0 flex-1 space-y-1.5">
        <p className="font-medium">{errorMessage(error)}</p>
        {next ? <p className="text-sm">{next}</p> : null}
        {!hideIssues && issues.length > 0 ? (
          <ul className="list-disc space-y-0.5 pl-4 text-sm">
            {issues.map((issue, i) => {
              const label = fieldLabel?.(issue.field);
              const href = fieldHref?.(issue.field);
              const text = label ? `${label}: ${issueMessage(issue)}` : issueMessage(issue);
              return (
                <li key={i}>
                  {href ? (
                    <a href={href} className="underline underline-offset-2">
                      {text}
                    </a>
                  ) : (
                    text
                  )}
                </li>
              );
            })}
          </ul>
        ) : null}
        {action ? <div className="pt-1">{action}</div> : null}
      </div>
    </div>
  );
}
