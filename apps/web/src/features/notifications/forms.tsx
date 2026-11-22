'use client';

import { useActionState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { Button } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { EMPTY_FORM_STATE } from '../identity/form-state';
import { markAllReadAction, markReadAction, savePreferencesAction, watchAction } from './actions';

/** Marks one notification as read. */
export function MarkReadForm({ id, title }: { id: string; title: string }) {
  const [state, action, pending] = useActionState(markReadAction, EMPTY_FORM_STATE);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="id" value={id} />
      <Button
        type="submit"
        variant="quiet"
        size="sm"
        disabled={pending}
        aria-label={`Mark "${title}" as read`}
      >
        Mark as read
      </Button>
      {state.error ? <FormFeedback state={state} /> : null}
    </form>
  );
}

/** Marks everything in the inbox as read. */
export function MarkAllReadForm() {
  const [state, action, pending] = useActionState(markAllReadAction, EMPTY_FORM_STATE);
  return (
    <form action={action} className="flex items-center gap-2">
      <Button type="submit" size="sm" disabled={pending}>
        Mark all as read
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

export interface PreferenceRow {
  event: string;
  label: string;
  description: string;
  inApp: boolean;
  email: boolean;
}

/** Every event the person can receive, with a box for the inbox and one for email. */
export function PreferencesForm({ rows }: { rows: readonly PreferenceRow[] }) {
  const [state, action, pending] = useActionState(savePreferencesAction, EMPTY_FORM_STATE);
  return (
    <form action={action} className="space-y-3">
      <table className="w-full border-collapse text-base">
        <caption className="sr-only">What you hear about, and how</caption>
        <thead>
          <tr className="border-b border-line text-left text-sm text-ink-muted">
            <th scope="col" className="py-2 pr-4 font-medium">
              When
            </th>
            <th scope="col" className="w-28 py-2 pr-4 font-medium">
              In your inbox
            </th>
            <th scope="col" className="w-28 py-2 font-medium">
              By email
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.event} className="border-b border-line last:border-b-0">
              <th scope="row" className="py-2 pr-4 text-left font-normal">
                <span className="block font-medium text-ink">{row.label}</span>
                <span className="block text-sm text-ink-muted">{row.description}</span>
              </th>
              <td className="py-2 pr-4">
                <input
                  type="checkbox"
                  name={`in-app:${row.event}`}
                  defaultChecked={row.inApp}
                  aria-label={`${row.label}: in your inbox`}
                  className="size-4 accent-accent"
                />
              </td>
              <td className="py-2">
                <input
                  type="checkbox"
                  name={`email:${row.event}`}
                  defaultChecked={row.email}
                  aria-label={`${row.label}: by email`}
                  className="size-4 accent-accent"
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <FormFeedback state={state} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Saving…' : 'Save notification settings'}
      </Button>
    </form>
  );
}

/** Watch or stop watching a repository, from the repository frame. */
export function WatchForm({ repositoryId, watching }: { repositoryId: string; watching: boolean }) {
  const [state, action, pending] = useActionState(watchAction, EMPTY_FORM_STATE);
  return (
    <form action={action} className="flex items-center gap-2">
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <input type="hidden" name="watching" value={String(watching)} />
      <Button type="submit" size="sm" disabled={pending}>
        {watching ? (
          <EyeOff aria-hidden className="size-4" />
        ) : (
          <Eye aria-hidden className="size-4" />
        )}
        {watching ? 'Stop watching' : 'Watch'}
      </Button>
      {state.error ? <FormFeedback state={state} /> : null}
    </form>
  );
}
