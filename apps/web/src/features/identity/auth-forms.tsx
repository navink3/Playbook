'use client';

import Link from 'next/link';
import { useActionState } from 'react';
import { Button, Field, Input, Panel, describedBy } from '../../ui';
import {
  requestPasswordResetAction,
  resetPasswordAction,
  signInAction,
  signUpAction,
} from './actions';
import { FormFeedback } from './form-feedback';
import { EMPTY_FORM_STATE, issuesFor } from './form-state';

function SubmitButton({ pending, children }: { pending: boolean; children: string }) {
  return (
    <Button type="submit" variant="primary" size="lg" className="w-full" disabled={pending}>
      {pending ? 'Please wait…' : children}
    </Button>
  );
}

function TextField({
  id,
  name,
  label,
  type = 'text',
  autoComplete,
  issues,
  hint,
  defaultValue,
  required = true,
}: {
  id: string;
  name: string;
  label: string;
  type?: string;
  autoComplete?: string;
  issues: string[];
  hint?: string;
  defaultValue?: string;
  required?: boolean;
}) {
  const described = describedBy(id, { hint: !!hint, issues: issues.length > 0 });
  return (
    <Field id={id} label={label} required={required} issues={issues} {...(hint ? { hint } : {})}>
      <Input
        id={id}
        name={name}
        type={type}
        required={required}
        invalid={issues.length > 0}
        {...(autoComplete ? { autoComplete } : {})}
        {...(defaultValue ? { defaultValue } : {})}
        {...(described ? { 'aria-describedby': described } : {})}
      />
    </Field>
  );
}

/** Sign in with email and password. */
export function SignInForm({
  next,
  passwordWasReset,
}: {
  next: string;
  passwordWasReset?: boolean;
}) {
  const [state, action, pending] = useActionState(signInAction, EMPTY_FORM_STATE);
  const query = next !== '/' ? `?next=${encodeURIComponent(next)}` : '';
  return (
    <Panel className="space-y-5">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Sign in to The Hub</h1>
        <p className="text-base text-ink-muted">Welcome back to The Hub.</p>
      </div>
      {passwordWasReset ? (
        <p role="status" className="text-sm font-medium text-positive">
          Your password has been changed. Sign in with your new password.
        </p>
      ) : null}
      <form action={action} className="space-y-4" noValidate>
        <input type="hidden" name="next" value={next} />
        <TextField
          id="sign-in-email"
          name="email"
          label="Email address"
          type="email"
          autoComplete="email"
          issues={issuesFor(state, '/email')}
        />
        <TextField
          id="sign-in-password"
          name="password"
          label="Password"
          type="password"
          autoComplete="current-password"
          issues={issuesFor(state, '/password')}
        />
        <FormFeedback state={state} fields={['/email', '/password']} />
        <SubmitButton pending={pending}>Sign in</SubmitButton>
      </form>
      <div className="flex flex-wrap justify-between gap-2 text-sm">
        <Link href="/reset-password">Forgotten your password?</Link>
        <Link href={`/sign-up${query}`}>Create an account</Link>
      </div>
    </Panel>
  );
}

/** Create an account with name, email and password. */
export function SignUpForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(signUpAction, EMPTY_FORM_STATE);
  const query = next !== '/organisations/new' ? `?next=${encodeURIComponent(next)}` : '';
  return (
    <Panel className="space-y-5">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Create your account</h1>
        <p className="text-base text-ink-muted">
          Then create your organisation, or join one you have been invited to.
        </p>
      </div>
      <form action={action} className="space-y-4" noValidate>
        <input type="hidden" name="next" value={next} />
        <TextField
          id="sign-up-name"
          name="name"
          label="Your name"
          autoComplete="name"
          issues={issuesFor(state, '/name')}
        />
        <TextField
          id="sign-up-email"
          name="email"
          label="Work email address"
          type="email"
          autoComplete="email"
          issues={issuesFor(state, '/email')}
        />
        <TextField
          id="sign-up-password"
          name="password"
          label="Password"
          type="password"
          autoComplete="new-password"
          hint="At least 10 characters."
          issues={issuesFor(state, '/password')}
        />
        <FormFeedback state={state} fields={['/name', '/email', '/password']} />
        <SubmitButton pending={pending}>Create account</SubmitButton>
      </form>
      <p className="text-sm">
        Already have an account? <Link href={`/sign-in${query}`}>Sign in</Link>
      </p>
    </Panel>
  );
}

/** Ask for a password reset link. */
export function ResetRequestForm() {
  const [state, action, pending] = useActionState(requestPasswordResetAction, EMPTY_FORM_STATE);
  return (
    <Panel className="space-y-5">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Reset password</h1>
        <p className="text-base text-ink-muted">
          Enter the email address you sign in with. We will send you a link to choose a new
          password.
        </p>
      </div>
      <form action={action} className="space-y-4" noValidate>
        <TextField
          id="reset-email"
          name="email"
          label="Email address"
          type="email"
          autoComplete="email"
          issues={issuesFor(state, '/email')}
        />
        <FormFeedback state={state} fields={['/email']} />
        <SubmitButton pending={pending}>Send the link</SubmitButton>
      </form>
      <p className="text-sm">
        <Link href="/sign-in">Back to sign in</Link>
      </p>
    </Panel>
  );
}

/** Choose a new password from a reset link. */
export function NewPasswordForm({ token }: { token: string }) {
  const [state, action, pending] = useActionState(resetPasswordAction, EMPTY_FORM_STATE);
  return (
    <Panel className="space-y-5">
      <div className="space-y-1">
        <h1 className="text-2xl font-semibold tracking-tight text-ink">Choose a new password</h1>
        <p className="text-base text-ink-muted">
          You will be signed out everywhere, then you can sign in with the new password.
        </p>
      </div>
      <form action={action} className="space-y-4" noValidate>
        <input type="hidden" name="token" value={token} />
        <TextField
          id="new-password"
          name="password"
          label="New password"
          type="password"
          autoComplete="new-password"
          hint="At least 10 characters."
          issues={issuesFor(state, '/password')}
        />
        <FormFeedback state={state} fields={['/password']} />
        <SubmitButton pending={pending}>Save new password</SubmitButton>
      </form>
    </Panel>
  );
}
