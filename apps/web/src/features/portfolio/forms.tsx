'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { Button, Field, Input, Select, Textarea, describedBy } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { EMPTY_FORM_STATE, issuesFor } from '../identity/form-state';
import { recommendUpdateAction, revokeMetricAction, shareMetricAction } from './actions';

/** Recommends one release of a library repository to every member organisation. */
export function RecommendUpdateForm({
  groupId,
  repositoryId,
  repositoryName,
  releases,
}: {
  groupId: string;
  repositoryId: string;
  repositoryName: string;
  /** Newest first. */
  releases: readonly { id: string; version: string }[];
}) {
  const [state, action, pending] = useActionState(recommendUpdateAction, EMPTY_FORM_STATE);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.version) form.current?.reset();
  }, [state.version]);
  const id = `recommend-${repositoryId}`;
  const releaseIssues = issuesFor(state, '/releaseId');
  const messageIssues = issuesFor(state, '/message');
  return (
    <form ref={form} action={action} className="space-y-3" noValidate>
      <input type="hidden" name="groupId" value={groupId} />
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <Field
        id={`${id}-release`}
        label={`Release of ${repositoryName} to recommend`}
        issues={releaseIssues}
      >
        <Select
          id={`${id}-release`}
          name="releaseId"
          defaultValue={releases[0]?.id}
          invalid={releaseIssues.length > 0}
          aria-describedby={describedBy(`${id}-release`, { issues: releaseIssues.length > 0 })}
        >
          {releases.map((r) => (
            <option key={r.id} value={r.id}>
              {r.version}
            </option>
          ))}
        </Select>
      </Field>
      <Field
        id={`${id}-message`}
        label="Message to members"
        hint="Optional. Members read it in the portfolio."
        issues={messageIssues}
      >
        <Textarea
          id={`${id}-message`}
          name="message"
          rows={2}
          maxLength={2000}
          invalid={messageIssues.length > 0}
          aria-describedby={describedBy(`${id}-message`, {
            hint: true,
            issues: messageIssues.length > 0,
          })}
        />
      </Field>
      <FormFeedback state={state} fields={['/releaseId', '/message']} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Recommending…' : 'Recommend to members'}
      </Button>
    </form>
  );
}

export interface MetricOption {
  brainEntryId: string;
  name: string;
  /** The value and date, as people read them. */
  description: string;
}

/** Chooses a metric value from the Company Brain to share with a portfolio's owner. */
export function ShareMetricForm({
  groupId,
  groupName,
  options,
}: {
  groupId: string;
  groupName: string;
  options: readonly MetricOption[];
}) {
  const [state, action, pending] = useActionState(shareMetricAction, EMPTY_FORM_STATE);
  const [entryId, setEntryId] = useState(options[0]?.brainEntryId ?? '');
  const [label, setLabel] = useState(options[0]?.name ?? '');
  const id = `share-${groupId}`;
  const entryIssues = issuesFor(state, '/brainEntryId');
  const labelIssues = issuesFor(state, '/label');
  return (
    <form action={action} className="space-y-3" noValidate>
      <input type="hidden" name="groupId" value={groupId} />
      <Field id={`${id}-metric`} label={`Metric to share with ${groupName}`} issues={entryIssues}>
        <Select
          id={`${id}-metric`}
          name="brainEntryId"
          value={entryId}
          onChange={(event) => {
            const chosen = options.find((o) => o.brainEntryId === event.target.value);
            setEntryId(event.target.value);
            if (chosen) setLabel(chosen.name);
          }}
          invalid={entryIssues.length > 0}
          aria-describedby={describedBy(`${id}-metric`, { issues: entryIssues.length > 0 })}
        >
          {options.map((o) => (
            <option key={o.brainEntryId} value={o.brainEntryId}>
              {o.name}: {o.description}
            </option>
          ))}
        </Select>
      </Field>
      <Field
        id={`${id}-label`}
        label="Name the owner sees"
        hint="For example the name the portfolio uses for this figure."
        required
        issues={labelIssues}
      >
        <Input
          id={`${id}-label`}
          name="label"
          required
          maxLength={200}
          value={label}
          onChange={(event) => setLabel(event.target.value)}
          invalid={labelIssues.length > 0}
          aria-describedby={describedBy(`${id}-label`, {
            hint: true,
            issues: labelIssues.length > 0,
          })}
        />
      </Field>
      <FormFeedback state={state} fields={['/brainEntryId', '/label']} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Sharing…' : 'Share this metric'}
      </Button>
    </form>
  );
}

/** Stops sharing one metric. */
export function RevokeMetricForm({
  groupId,
  sharedMetricId,
  label,
}: {
  groupId: string;
  sharedMetricId: string;
  label: string;
}) {
  const [state, action, pending] = useActionState(revokeMetricAction, EMPTY_FORM_STATE);
  return (
    <form action={action} className="flex items-center justify-end gap-2">
      <input type="hidden" name="groupId" value={groupId} />
      <input type="hidden" name="sharedMetricId" value={sharedMetricId} />
      <Button type="submit" size="sm" disabled={pending} aria-label={`Stop sharing ${label}`}>
        Stop sharing
      </Button>
      {state.error ? <FormFeedback state={state} /> : null}
    </form>
  );
}
