'use client';

import { useActionState, useEffect, useRef, useState } from 'react';
import { Button, Field, Fieldset, Input, RadioGroup, Textarea, describedBy } from '../../ui';
import {
  createGroupAction,
  inviteGroupMemberAction,
  removeGroupMemberAction,
  respondToGroupAction,
} from './actions';
import { FormFeedback } from './form-feedback';
import { EMPTY_FORM_STATE, issuesFor } from './form-state';

const KIND_OPTIONS = [
  { value: 'portfolio', label: 'Portfolio: a fund or group and the companies it works with' },
  { value: 'network', label: 'Network: companies that share with each other' },
];

/** Create a portfolio or network. */
export function CreateGroupForm() {
  const [state, action, pending] = useActionState(createGroupAction, EMPTY_FORM_STATE);
  const [kind, setKind] = useState('portfolio');
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.version) form.current?.reset();
  }, [state.version]);
  const nameIssues = issuesFor(state, '/name');
  return (
    <form ref={form} action={action} className="max-w-xl space-y-3" noValidate>
      <Field id="group-name" label="Name" required issues={nameIssues}>
        <Input
          id="group-name"
          name="name"
          required
          invalid={nameIssues.length > 0}
          aria-describedby={describedBy('group-name', { issues: nameIssues.length > 0 })}
        />
      </Field>
      <Fieldset id="group-kind" legend="Kind" required issues={issuesFor(state, '/kind')}>
        <RadioGroup
          name="kind"
          value={kind}
          options={KIND_OPTIONS}
          onChange={setKind}
          direction="column"
        />
      </Fieldset>
      <Field id="group-description" label="Description" issues={issuesFor(state, '/description')}>
        <Textarea id="group-description" name="description" rows={2} />
      </Field>
      <FormFeedback state={state} fields={['/name', '/kind', '/description']} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Creating…' : 'Create portfolio'}
      </Button>
    </form>
  );
}

/** Invite an organisation, by its address, to a portfolio the organisation owns. */
export function InviteGroupMemberForm({
  groupId,
  groupName,
}: {
  groupId: string;
  groupName: string;
}) {
  const [state, action, pending] = useActionState(inviteGroupMemberAction, EMPTY_FORM_STATE);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.version) form.current?.reset();
  }, [state.version]);
  const id = `invite-to-${groupId}`;
  const issues = issuesFor(state, '/orgSlug');
  return (
    <form ref={form} action={action} className="space-y-2" noValidate>
      <input type="hidden" name="groupId" value={groupId} />
      <Field
        id={id}
        label={`Invite an organisation to ${groupName}`}
        hint="Ask the organisation for its address. It is shown on its Organisation settings."
        issues={issues}
      >
        <div className="flex gap-2">
          <Input
            id={id}
            name="orgSlug"
            required
            placeholder="their-address"
            invalid={issues.length > 0}
            aria-describedby={describedBy(id, { hint: true, issues: issues.length > 0 })}
          />
          <Button type="submit" disabled={pending}>
            Invite
          </Button>
        </div>
      </Field>
      <FormFeedback state={state} fields={['/orgSlug']} />
    </form>
  );
}

/** The owner removes an organisation, or a member organisation leaves or declines. */
export function RemoveGroupMemberForm({
  groupId,
  memberOrgId,
  label,
  confirm,
}: {
  groupId: string;
  memberOrgId: string;
  label: string;
  confirm: string;
}) {
  const [state, action, pending] = useActionState(removeGroupMemberAction, EMPTY_FORM_STATE);
  return (
    <form
      action={action}
      className="space-y-1"
      onSubmit={(e) => {
        if (!window.confirm(confirm)) e.preventDefault();
      }}
    >
      <input type="hidden" name="groupId" value={groupId} />
      <input type="hidden" name="memberOrgId" value={memberOrgId} />
      <Button type="submit" size="sm" variant="quiet" disabled={pending}>
        {label}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

/** Accept or decline an invitation to a portfolio. */
export function RespondToGroupForm({ groupId, groupName }: { groupId: string; groupName: string }) {
  const [state, action, pending] = useActionState(respondToGroupAction, EMPTY_FORM_STATE);
  return (
    <form action={action} className="space-y-1">
      <input type="hidden" name="groupId" value={groupId} />
      <div className="flex gap-2">
        <Button
          type="submit"
          name="accept"
          value="yes"
          size="sm"
          variant="primary"
          disabled={pending}
          aria-label={`Accept the invitation to ${groupName}`}
        >
          Accept
        </Button>
        <Button
          type="submit"
          name="accept"
          value="no"
          size="sm"
          disabled={pending}
          aria-label={`Decline the invitation to ${groupName}`}
        >
          Decline
        </Button>
      </div>
      <FormFeedback state={state} />
    </form>
  );
}
