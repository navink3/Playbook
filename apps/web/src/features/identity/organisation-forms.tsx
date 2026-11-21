'use client';

import { useActionState, useRef } from 'react';
import { Button, Field, Input, Panel, Select, Textarea, describedBy } from '../../ui';
import {
  createOrganisationAction,
  leaveOrganisationAction,
  updateOrganisationAction,
} from './actions';
import { FormFeedback } from './form-feedback';
import { EMPTY_FORM_STATE, issuesFor } from './form-state';

export interface IndustryOption {
  code: string;
  label: string;
}

/** Suggests an address from a name, as the service does: "Acme Ltd" becomes "acme-ltd". */
function addressFrom(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 50)
    .replace(/-+$/g, '');
}

function IndustrySelect({
  id,
  industries,
  defaultValue,
  issues,
  disabled,
}: {
  id: string;
  industries: readonly IndustryOption[];
  defaultValue?: string;
  issues: string[];
  disabled?: boolean;
}) {
  const described = describedBy(id, { hint: true, issues: issues.length > 0 });
  return (
    <Field
      id={id}
      label="Industry"
      hint="Used to suggest industry knowledge. You can change it later."
      issues={issues}
    >
      <Select
        id={id}
        name="industryCode"
        defaultValue={defaultValue ?? ''}
        invalid={issues.length > 0}
        disabled={disabled}
        aria-describedby={described}
      >
        <option value="">Not set</option>
        {industries.map((i) => (
          <option key={i.code} value={i.code}>
            {i.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

/** Create an organisation: its name, address and industry. */
export function NewOrganisationForm({ industries }: { industries: readonly IndustryOption[] }) {
  const [state, action, pending] = useActionState(createOrganisationAction, EMPTY_FORM_STATE);
  // Uncontrolled, so anything typed before the page finishes loading is kept. The address is
  // suggested from the name until the person edits it; the server suggests one if it is empty.
  const slugEdited = useRef(false);
  const nameIssues = issuesFor(state, '/name');
  const slugIssues = issuesFor(state, '/slug');
  return (
    <Panel className="max-w-xl">
      <form action={action} className="space-y-4" noValidate>
        <Field id="organisation-name" label="Organisation name" required issues={nameIssues}>
          <Input
            id="organisation-name"
            name="name"
            required
            autoComplete="organization"
            invalid={nameIssues.length > 0}
            aria-describedby={describedBy('organisation-name', { issues: nameIssues.length > 0 })}
            onChange={(e) => {
              const slug = e.currentTarget.form?.elements.namedItem('slug');
              if (!slugEdited.current && slug instanceof HTMLInputElement)
                slug.value = addressFrom(e.target.value);
            }}
          />
        </Field>
        <Field
          id="organisation-slug"
          label="Address"
          hint="Lower-case letters, numbers and hyphens. Portfolio owners use it to invite your organisation. Left empty, it is made from the name."
          issues={slugIssues}
        >
          <Input
            id="organisation-slug"
            name="slug"
            invalid={slugIssues.length > 0}
            aria-describedby={describedBy('organisation-slug', {
              hint: true,
              issues: slugIssues.length > 0,
            })}
            onChange={() => {
              slugEdited.current = true;
            }}
          />
        </Field>
        <IndustrySelect
          id="organisation-industry"
          industries={industries}
          issues={issuesFor(state, '/industryCode')}
        />
        <FormFeedback state={state} fields={['/name', '/slug', '/industryCode']} />
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Creating…' : 'Create organisation'}
        </Button>
      </form>
    </Panel>
  );
}

export interface OrganisationProfile {
  name: string;
  slug: string;
  industryCode?: string;
  publisherBio?: string;
}

/** The organisation's details. Owners and admins edit them; everyone else reads them. */
export function OrganisationProfileForm({
  organisation,
  industries,
  canEdit,
}: {
  organisation: OrganisationProfile;
  industries: readonly IndustryOption[];
  canEdit: boolean;
}) {
  const [state, action, pending] = useActionState(updateOrganisationAction, EMPTY_FORM_STATE);
  const nameIssues = issuesFor(state, '/name');
  const bioIssues = issuesFor(state, '/publisherBio');
  return (
    <form action={action} className="max-w-xl space-y-4" noValidate>
      <Field id="profile-name" label="Organisation name" required issues={nameIssues}>
        <Input
          id="profile-name"
          name="name"
          required
          defaultValue={organisation.name}
          disabled={!canEdit}
          invalid={nameIssues.length > 0}
          aria-describedby={describedBy('profile-name', { issues: nameIssues.length > 0 })}
        />
      </Field>
      <Field
        id="profile-address"
        label="Address"
        hint="Share it with a portfolio owner who wants to invite your organisation."
      >
        <Input
          id="profile-address"
          value={organisation.slug}
          readOnly
          aria-describedby={describedBy('profile-address', { hint: true })}
        />
      </Field>
      <IndustrySelect
        id="profile-industry"
        industries={industries}
        {...(organisation.industryCode ? { defaultValue: organisation.industryCode } : {})}
        issues={issuesFor(state, '/industryCode')}
        disabled={!canEdit}
      />
      <Field
        id="profile-bio"
        label="About your organisation"
        hint="Shown with repositories you publish."
        issues={bioIssues}
      >
        <Textarea
          id="profile-bio"
          name="publisherBio"
          defaultValue={organisation.publisherBio ?? ''}
          disabled={!canEdit}
          invalid={bioIssues.length > 0}
          aria-describedby={describedBy('profile-bio', {
            hint: true,
            issues: bioIssues.length > 0,
          })}
        />
      </Field>
      <FormFeedback state={state} fields={['/name', '/industryCode', '/publisherBio']} />
      {canEdit ? (
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Saving…' : 'Save details'}
        </Button>
      ) : (
        <p className="text-sm text-ink-muted">Only owners and admins can change these details.</p>
      )}
    </form>
  );
}

/** Leave the organisation. The last owner is told to make someone else an owner first. */
export function LeaveOrganisationForm({ organisationName }: { organisationName: string }) {
  const [state, action, pending] = useActionState(leaveOrganisationAction, EMPTY_FORM_STATE);
  return (
    <form action={action} className="space-y-3">
      <p className="text-sm text-ink-muted">
        You will lose access to {organisationName} until someone invites you again.
      </p>
      <FormFeedback state={state} />
      <Button type="submit" variant="danger" disabled={pending}>
        Leave organisation
      </Button>
    </form>
  );
}
