'use client';

import { useState } from 'react';
import { Button, Checkbox, Field, FieldIssues, Input, Select, describedBy } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { issuesFor } from '../identity/form-state';
import { useFormAction } from '../repository/use-form-action';
import { forkAction } from './actions';

export interface ForkReleaseOption {
  id: string;
  label: string;
}

/**
 * Forking a release: which release, the fork's name, and accepting the licence on behalf of the
 * organisation. Nothing is created until the licence is accepted.
 */
export function ForkForm({
  repositoryId,
  releases,
  defaultName,
  licence,
  organisation,
}: {
  repositoryId: string;
  releases: readonly ForkReleaseOption[];
  defaultName: string;
  licence: { label: string; description: string };
  organisation: string;
}) {
  const { state, pending, formProps } = useFormAction(forkAction);
  const [accepted, setAccepted] = useState(false);
  const nameIssues = issuesFor(state, '/name');
  const licenceIssues = issuesFor(state, '/acceptLicence');
  return (
    <form {...formProps} className="space-y-5">
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <Field
        id="fork-release"
        label="Release to fork"
        hint="Your fork starts from this release. You can take later releases as updates."
      >
        <Select
          id="fork-release"
          name="releaseId"
          defaultValue={releases[0]?.id}
          aria-describedby={describedBy('fork-release', { hint: true })}
        >
          {releases.map((r) => (
            <option key={r.id} value={r.id}>
              {r.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field
        id="fork-name"
        label="Name of your fork"
        hint="Only people in your organisation see it."
        issues={nameIssues}
      >
        <Input
          id="fork-name"
          name="name"
          defaultValue={defaultName}
          maxLength={200}
          invalid={nameIssues.length > 0}
          aria-describedby={describedBy('fork-name', {
            hint: true,
            issues: nameIssues.length > 0,
          })}
        />
      </Field>
      <div className="space-y-2 rounded-lg border border-line bg-canvas p-4">
        <p className="text-base font-medium text-ink">Licence: {licence.label}</p>
        <p className="text-sm text-ink-muted">{licence.description}</p>
        <Checkbox
          id="fork-accept-licence"
          name="acceptLicence"
          checked={accepted}
          onChange={(e) => setAccepted(e.currentTarget.checked)}
          aria-invalid={licenceIssues.length > 0 || undefined}
          aria-describedby={licenceIssues.length > 0 ? 'fork-accept-licence-issues' : undefined}
          label={`I accept the ${licence.label} on behalf of ${organisation}`}
        />
        <FieldIssues id="fork-accept-licence-issues" issues={licenceIssues} />
      </div>
      <FormFeedback state={state} fields={['/name', '/acceptLicence']} />
      <Button type="submit" variant="primary" disabled={pending || !accepted}>
        {pending ? 'Forking…' : 'Fork this release'}
      </Button>
      {!accepted ? (
        <p className="text-sm text-ink-muted">Accept the licence to fork this release.</p>
      ) : null}
    </form>
  );
}
