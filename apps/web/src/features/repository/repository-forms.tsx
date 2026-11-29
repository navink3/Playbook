'use client';

import { useActionState, useState } from 'react';
import { STATUS_LABELS, type Licence, type Visibility } from '@playbook/contracts';
import {
  Button,
  Field,
  Fieldset,
  Input,
  Panel,
  RadioGroup,
  Select,
  Textarea,
  describedBy,
} from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { EMPTY_FORM_STATE, issuesFor } from '../identity/form-state';
import { createRepositoryAction, startDraftAction } from './actions';
import { useFormAction } from './use-form-action';
import { LICENCE_OPTIONS, VISIBILITY_DESCRIPTIONS } from './labels';

const VISIBILITY_ORDER: readonly Visibility[] = ['private', 'shared', 'public'];

/** Who can see it: radio buttons with an explanation of each. */
export function VisibilityChoice({
  id,
  value,
  onChange,
  issues,
  disabled,
}: {
  id: string;
  value: Visibility;
  onChange: (value: Visibility) => void;
  issues: string[];
  disabled?: boolean;
}) {
  return (
    <Fieldset id={id} legend="Who can see it" hint={VISIBILITY_DESCRIPTIONS[value]} issues={issues}>
      <RadioGroup
        name="visibility"
        value={value}
        onChange={(v) => onChange(v as Visibility)}
        invalid={issues.length > 0}
        {...(disabled ? { disabled } : {})}
        options={VISIBILITY_ORDER.map((v) => ({ value: v, label: STATUS_LABELS.visibility[v] }))}
      />
    </Fieldset>
  );
}

/** The licence, as a drop-down with the chosen licence explained underneath. */
export function LicenceSelect({
  id,
  defaultValue,
  issues,
  disabled,
}: {
  id: string;
  defaultValue: Licence;
  issues: string[];
  disabled?: boolean;
}) {
  const [licence, setLicence] = useState<Licence>(defaultValue);
  const chosen = LICENCE_OPTIONS.find((l) => l.value === licence);
  return (
    <Field id={id} label="Licence" hint={chosen?.description} issues={issues}>
      <Select
        id={id}
        name="licence"
        value={licence}
        onChange={(e) => setLicence(e.target.value as Licence)}
        invalid={issues.length > 0}
        disabled={disabled}
        aria-describedby={describedBy(id, { hint: true, issues: issues.length > 0 })}
        className="max-w-md"
      >
        {LICENCE_OPTIONS.map((l) => (
          <option key={l.value} value={l.value}>
            {l.label}
          </option>
        ))}
      </Select>
    </Field>
  );
}

const NEW_FIELDS = ['/name', '/summary', '/objective', '/visibility', '/licence', '/slug'];

/** Create a repository: its name, what it is for, who can see it and its licence. */
export function NewRepositoryForm({ canChooseVisibility }: { canChooseVisibility: boolean }) {
  const { state, pending, formProps } = useFormAction(createRepositoryAction);
  const [visibility, setVisibility] = useState<Visibility>('private');
  const nameIssues = [...issuesFor(state, '/name'), ...issuesFor(state, '/slug')];
  const summaryIssues = issuesFor(state, '/summary');
  const objectiveIssues = issuesFor(state, '/objective');
  return (
    <Panel className="max-w-2xl">
      <form {...formProps} className="space-y-5">
        <Field
          id="repository-name"
          label="Name"
          hint="For example: Working capital in 90 days."
          required
          issues={nameIssues}
        >
          <Input
            id="repository-name"
            name="name"
            required
            maxLength={200}
            invalid={nameIssues.length > 0}
            aria-describedby={describedBy('repository-name', {
              hint: true,
              issues: nameIssues.length > 0,
            })}
          />
        </Field>
        <Field
          id="repository-summary"
          label="Summary"
          hint="One sentence on what this playbook helps a company do."
          issues={summaryIssues}
        >
          <Input
            id="repository-summary"
            name="summary"
            maxLength={500}
            invalid={summaryIssues.length > 0}
            aria-describedby={describedBy('repository-summary', {
              hint: true,
              issues: summaryIssues.length > 0,
            })}
          />
        </Field>
        <Field
          id="repository-objective"
          label="Objective"
          hint="The result a company should expect when it follows this playbook."
          issues={objectiveIssues}
        >
          <Textarea
            id="repository-objective"
            name="objective"
            rows={3}
            maxLength={2000}
            invalid={objectiveIssues.length > 0}
            aria-describedby={describedBy('repository-objective', {
              hint: true,
              issues: objectiveIssues.length > 0,
            })}
          />
        </Field>
        {canChooseVisibility ? (
          <VisibilityChoice
            id="repository-visibility"
            value={visibility}
            onChange={setVisibility}
            issues={issuesFor(state, '/visibility')}
          />
        ) : (
          <p className="text-sm text-ink-muted">
            It starts private: only people in your organisation can see it. An owner or admin can
            share it or make it public later.
          </p>
        )}
        <LicenceSelect
          id="repository-licence"
          defaultValue="hub-standard"
          issues={issuesFor(state, '/licence')}
        />
        <FormFeedback state={state} fields={NEW_FIELDS} />
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Creating…' : 'Create repository'}
        </Button>
      </form>
    </Panel>
  );
}

/** Starts a draft, optionally to change one entry, and opens it. */
export function StartDraftForm({
  repositoryId,
  entryId,
  label = 'Start a draft',
  variant = 'primary',
}: {
  repositoryId: string;
  entryId?: string;
  label?: string;
  variant?: 'primary' | 'secondary';
}) {
  const [state, action, pending] = useActionState(startDraftAction, EMPTY_FORM_STATE);
  return (
    <form action={action} className="inline-flex flex-col items-start gap-2">
      <input type="hidden" name="repositoryId" value={repositoryId} />
      {entryId ? <input type="hidden" name="entryId" value={entryId} /> : null}
      <Button type="submit" variant={variant} disabled={pending}>
        {pending ? 'Starting…' : label}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}
