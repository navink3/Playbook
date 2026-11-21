'use client';

import { CircleCheck } from 'lucide-react';
import { ErrorMessage } from '../../ui';
import { shownBesideFields, type FormState } from './form-state';

/**
 * A form's result: the error in plain language (its field problems are listed only when they
 * are not already shown beside the fields), or a short confirmation.
 */
export function FormFeedback({
  state,
  fields = [],
  className,
}: {
  state: FormState;
  /** Field paths whose problems the form shows beside the field. */
  fields?: readonly string[];
  className?: string;
}) {
  if (state.error)
    return (
      <ErrorMessage
        error={state.error}
        hideIssues={shownBesideFields(state, fields)}
        {...(className ? { className } : {})}
      />
    );
  if (state.done)
    return (
      <p
        role="status"
        className={`flex items-center gap-1.5 text-sm font-medium text-positive ${className ?? ''}`}
      >
        <CircleCheck aria-hidden className="size-4" />
        {state.done}
      </p>
    );
  return null;
}
