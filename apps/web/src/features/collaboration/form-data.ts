/**
 * Reading the collaboration forms: the decision for each incoming change and the choice for each
 * overlapping change, as the services take them. Pure, so it is tested without a server.
 */
import type { Resolution, UpdateDecision } from '@playbook/contracts';
import { FORM_NAMES, editedText } from './labels';

function prefixed(form: FormData, prefix: string): [string, string][] {
  const out: [string, string][] = [];
  for (const [name, value] of form.entries())
    if (name.startsWith(prefix) && typeof value === 'string')
      out.push([name.slice(prefix.length), value]);
  return out;
}

/** One decision per incoming change that the person answered; unanswered ones are left out. */
export function decisionsFrom(form: FormData): UpdateDecision[] {
  return prefixed(form, FORM_NAMES.decision('')).flatMap(([entryId, value]) =>
    value === 'accept' || value === 'decline' ? [{ entryId, decision: value }] : [],
  );
}

/**
 * The choice for each overlapping change. "edited" carries the hand-written text; an edit left
 * empty is not an answer. With `declined`, overlaps on changes the person declined are left out:
 * keeping the company's version needs no choice.
 */
export function resolutionsFrom(
  form: FormData,
  declined: ReadonlySet<string> = new Set(),
): Resolution[] {
  const entryOf = new Map(prefixed(form, FORM_NAMES.conflictEntry('')));
  return prefixed(form, FORM_NAMES.resolution('')).flatMap(([conflictId, choice]): Resolution[] => {
    const entryId = entryOf.get(conflictId);
    if (entryId !== undefined && declined.has(entryId)) return [];
    if (choice === 'ours' || choice === 'theirs') return [{ conflictId, choice }];
    if (choice !== 'edited') return [];
    const raw = form.get(FORM_NAMES.edited(conflictId));
    const value = typeof raw === 'string' ? editedText(raw) : undefined;
    return value === undefined ? [] : [{ conflictId, choice: 'edited', value }];
  });
}
