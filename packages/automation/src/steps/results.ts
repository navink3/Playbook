/**
 * How a step reports a failure (StepResult `failed`): the standard error code, a plain-language
 * message that includes every validation problem, and whether trying again could help. The runner
 * decides what happens next from the step's onError: retry, carry on, go to another step, or fail.
 */
import {
  PlaybookError,
  type ErrorCode,
  type StepContext,
  type StepResult,
} from '@playbook/contracts';

/** Codes for failures that may pass if the step is tried again later. */
export const RETRYABLE_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'CONNECTION_FAILED',
  'RATE_LIMITED',
  'INTERNAL',
  'AI_OUTPUT_INVALID',
  'CONFLICT_STALE',
]);

/** Longest failure message a step records. */
export const MAX_FAILURE_MESSAGE_LENGTH = 2_000;

/** A failed StepResult for any thrown value: PlaybookErrors keep their code; anything else is INTERNAL. */
export function failed(error: unknown): Extract<StepResult, { status: 'failed' }> {
  const hub =
    error instanceof PlaybookError
      ? error
      : isForeignPlaybookError(error)
        ? new PlaybookError(error.code, { message: error.message, details: error.details })
        : new PlaybookError('INTERNAL', { cause: error });
  const issues = (hub.details?.issues ?? [])
    .map((i) => i.message)
    .filter((m): m is string => typeof m === 'string' && m.length > 0);
  const message = [hub.message, ...issues.filter((m) => m !== hub.message)].join(' ');
  return {
    status: 'failed',
    error: {
      code: hub.code,
      message:
        message.length > MAX_FAILURE_MESSAGE_LENGTH
          ? `${message.slice(0, MAX_FAILURE_MESSAGE_LENGTH - 3)}...`
          : message,
    },
    retryable: RETRYABLE_CODES.has(hub.code),
  };
}

/** A PlaybookError from another loaded copy of @playbook/contracts (the AI gateway's, in a bundled app). */
function isForeignPlaybookError(
  error: unknown,
): error is { code: ErrorCode; message: string; details?: PlaybookError['details'] } {
  return (
    error instanceof Error &&
    error.name === 'PlaybookError' &&
    typeof (error as { code?: unknown }).code === 'string'
  );
}

/** A step stopped by the runner (its time ran out, or the automation was paused) before it ended. */
export function stopped(): Extract<StepResult, { status: 'failed' }> {
  return {
    status: 'failed',
    error: {
      code: 'LIMIT_REACHED',
      message:
        'This step was stopped before it finished: its time ran out or the automation was paused.',
    },
    retryable: true,
  };
}

/** Runs a step's work, turning anything thrown into a failed result and honouring the stop signal. */
export async function guarded(
  ctx: StepContext,
  work: () => Promise<StepResult>,
): Promise<StepResult> {
  if (ctx.signal.aborted) return stopped();
  try {
    // A step that finished is reported as it finished, even if the signal came meanwhile: what it
    // did (a report saved, an email sent) must be in the run record.
    return await work();
  } catch (error) {
    if (ctx.signal.aborted) return stopped();
    return failed(error);
  }
}
