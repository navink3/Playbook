/** What a form's server action hands back, and helpers to show it. Safe for client components. */
import type { HubErrorShape } from '@hub/contracts';
import { issueMessage } from '../../ui';

export interface FormState {
  error?: HubErrorShape;
  /** A short confirmation, shown after a successful action that stays on the screen. */
  done?: string;
  /** Increases on every success, so forms can reset. */
  version?: number;
}

export const EMPTY_FORM_STATE: FormState = {};

/** The problems for one field, by its path such as /email. */
export function issuesFor(state: FormState, field: string): string[] {
  const issues = state.error?.details?.issues ?? [];
  const direct = state.error?.field === field && issues.length === 0 ? [state.error.message] : [];
  return [
    ...direct,
    ...issues.filter((i) => i.field === field).map((i) => besideField(issueMessage(i))),
  ];
}

/**
 * A problem shown beside its field does not need the field's name in front: service input
 * problems read like '"slug": This is not in the right format.'
 */
function besideField(message: string): string {
  return message.replace(/^"[^"]*":\s*/, '');
}

/** Whether an error is fully explained by problems shown beside the listed fields. */
export function shownBesideFields(state: FormState, fields: readonly string[]): boolean {
  const error = state.error;
  if (!error) return false;
  const issues = error.details?.issues ?? [];
  if (issues.length === 0) return error.field !== undefined && fields.includes(error.field);
  return issues.every((i) => fields.includes(i.field));
}

/** Only a path inside the app may follow sign-in, never another site. */
export function safeNext(value: unknown, fallback = '/'): string {
  if (typeof value !== 'string' || !value.startsWith('/')) return fallback;
  if (value.startsWith('//') || value.startsWith('/\\')) return fallback;
  return value;
}
