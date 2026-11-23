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
  // Browsers drop tabs and line breaks and read a backslash as a slash, so "/\t/site" and
  // "/\\site" become "//site", another site. Refuse them, then check where it really leads.
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\]/.test(value) || value.startsWith('//')) return fallback;
  const base = 'http://hub.invalid';
  let url: URL;
  try {
    url = new URL(value, base);
  } catch {
    return fallback;
  }
  if (url.origin !== base) return fallback;
  // Dot segments are removed while parsing, so "/.//site" or "/%2e//site" comes out as "//site",
  // which a browser reads as another site (security review S-05). Exactly one leading slash only.
  if (url.pathname.startsWith('//')) return fallback;
  return `${url.pathname}${url.search}${url.hash}`;
}
