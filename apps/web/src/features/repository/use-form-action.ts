'use client';

import { startTransition, useActionState, type FormEvent } from 'react';
import { EMPTY_FORM_STATE, type FormState } from '../identity/form-state';

/**
 * A form's server action that keeps what the person typed when the action reports problems.
 * React resets a form after its `action` runs; submitting through the action state instead
 * keeps the fields, so problems can be fixed in place. Before the page is interactive the form
 * still works through `action`.
 */
export function useFormAction(
  serverAction: (previous: FormState, form: FormData) => Promise<FormState>,
) {
  const [state, dispatch, pending] = useActionState(serverAction, EMPTY_FORM_STATE);
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const data = new FormData(
      event.currentTarget,
      submitter instanceof HTMLElement ? submitter : null,
    );
    startTransition(() => dispatch(data));
  };
  return { state, pending, formProps: { action: dispatch, onSubmit, noValidate: true } } as const;
}
