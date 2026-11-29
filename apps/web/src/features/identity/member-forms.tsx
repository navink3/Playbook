'use client';

import { useActionState, useEffect, useRef } from 'react';
import type { OrgRole } from '@playbook/contracts';
import { Button, Field, Input, Select, describedBy } from '../../ui';
import { changeRoleAction, inviteMemberAction, removeMemberAction } from './actions';
import { FormFeedback } from './form-feedback';
import { EMPTY_FORM_STATE, issuesFor } from './form-state';
import { ROLE_DESCRIPTIONS, ROLE_LABELS } from './roles';

/** Invite someone by email, with a role. */
export function InviteMemberForm({ roles }: { roles: readonly OrgRole[] }) {
  const [state, action, pending] = useActionState(inviteMemberAction, EMPTY_FORM_STATE);
  const form = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.version) form.current?.reset();
  }, [state.version]);
  const emailIssues = issuesFor(state, '/email');
  const roleIssues = issuesFor(state, '/role');
  return (
    <form ref={form} action={action} className="space-y-3" noValidate>
      <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
        <Field id="invite-email" label="Email address" required issues={emailIssues}>
          <Input
            id="invite-email"
            name="email"
            type="email"
            required
            invalid={emailIssues.length > 0}
            aria-describedby={describedBy('invite-email', { issues: emailIssues.length > 0 })}
          />
        </Field>
        <Field id="invite-role" label="Role" required issues={roleIssues}>
          <Select
            id="invite-role"
            name="role"
            defaultValue="editor"
            invalid={roleIssues.length > 0}
            aria-describedby={describedBy('invite-role', { issues: roleIssues.length > 0 })}
          >
            {roles.map((r) => (
              <option key={r} value={r}>
                {ROLE_LABELS[r]}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <ul className="space-y-0.5 text-sm text-ink-muted">
        {roles.map((r) => (
          <li key={r}>
            <span className="font-medium text-ink">{ROLE_LABELS[r]}:</span> {ROLE_DESCRIPTIONS[r]}
          </li>
        ))}
      </ul>
      <FormFeedback state={state} fields={['/email', '/role']} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Sending…' : 'Send invitation'}
      </Button>
    </form>
  );
}

/** A member's role, changeable when the viewer may change it. */
export function MemberRoleForm({
  memberId,
  name,
  role,
  roles,
}: {
  memberId: string;
  name: string;
  role: OrgRole;
  roles: readonly OrgRole[];
}) {
  const [state, action, pending] = useActionState(changeRoleAction, EMPTY_FORM_STATE);
  const id = `role-${memberId}`;
  return (
    <form action={action} className="space-y-1">
      <input type="hidden" name="memberId" value={memberId} />
      <div className="flex items-center gap-2">
        <label htmlFor={id} className="sr-only">
          Role for {name}
        </label>
        <Select id={id} name="role" defaultValue={role} className="w-36">
          {roles.map((r) => (
            <option key={r} value={r}>
              {ROLE_LABELS[r]}
            </option>
          ))}
        </Select>
        <Button type="submit" size="sm" disabled={pending} aria-label={`Change role for ${name}`}>
          Change
        </Button>
      </div>
      <FormFeedback state={state} />
    </form>
  );
}

/** Remove someone from the organisation. */
export function RemoveMemberForm({ memberId, name }: { memberId: string; name: string }) {
  const [state, action, pending] = useActionState(removeMemberAction, EMPTY_FORM_STATE);
  return (
    <form
      action={action}
      className="space-y-1"
      onSubmit={(e) => {
        if (!window.confirm(`Remove ${name} from the organisation?`)) e.preventDefault();
      }}
    >
      <input type="hidden" name="memberId" value={memberId} />
      <Button
        type="submit"
        size="sm"
        variant="quiet"
        disabled={pending}
        aria-label={`Remove ${name}`}
      >
        Remove
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}
