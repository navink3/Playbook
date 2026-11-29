'use client';

import { useActionState, useState } from 'react';
import { TERMS, type Licence, type Visibility } from '@playbook/contracts';
import { Button, Checkbox, Field, Fieldset, Input, Select, Textarea, describedBy } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { EMPTY_FORM_STATE, issuesFor } from '../identity/form-state';
import {
  addShareAction,
  removeShareAction,
  setVisibilityAction,
  updateSettingsAction,
} from './actions';
import { LicenceSelect, VisibilityChoice } from './repository-forms';
import { useFormAction } from './use-form-action';

export interface SettingsValues {
  repositoryId: string;
  name: string;
  summary: string;
  objective: string;
  industryCodes: string[];
  functions: string[];
  useCases: string[];
  licence: Licence;
  reviewRequired: boolean;
  requiredApprovals: number;
  acceptsContributions: boolean;
  allowExportAndAgents: boolean;
  /** Only playbooks can be forked, so only they take contributions. */
  forkable: boolean;
}

export interface Option {
  value: string;
  label: string;
}

const SETTINGS_FIELDS = [
  '/name',
  '/summary',
  '/objective',
  '/industryCodes',
  '/functions',
  '/useCases',
  '/licence',
  '/reviewRequired',
  '/requiredApprovals',
  '/acceptsContributions',
  '/allowExportAndAgents',
];

/** Issues for a list field, including those for one of its items such as /industryCodes/2. */
function listIssues(state: Parameters<typeof issuesFor>[0], field: string): string[] {
  const own = issuesFor(state, field);
  const items = (state.error?.details?.issues ?? [])
    .filter((i) => i.field.startsWith(`${field}/`))
    .map((i) => i.message);
  return [...own, ...items];
}

/** The repository's details, licence and rules. */
export function SettingsForm({
  values,
  industries,
  canEdit,
}: {
  values: SettingsValues;
  industries: readonly Option[];
  canEdit: boolean;
}) {
  const { state, pending, formProps } = useFormAction(updateSettingsAction);
  const [reviewRequired, setReviewRequired] = useState(values.reviewRequired);
  const issue = (field: string) => issuesFor(state, field);
  const disabled = !canEdit;
  const text = (
    id: string,
    name: keyof SettingsValues,
    label: string,
    hint: string | undefined,
    multiline: boolean,
    defaultValue: string,
    required = false,
  ) => {
    const problems = name === 'industryCodes' ? [] : listIssues(state, `/${name}`);
    const aria = describedBy(id, { hint: !!hint, issues: problems.length > 0 });
    return (
      <Field id={id} label={label} hint={hint} issues={problems} required={required}>
        {multiline ? (
          <Textarea
            id={id}
            name={name}
            rows={3}
            defaultValue={defaultValue}
            disabled={disabled}
            invalid={problems.length > 0}
            aria-describedby={aria}
          />
        ) : (
          <Input
            id={id}
            name={name}
            defaultValue={defaultValue}
            disabled={disabled}
            required={required}
            invalid={problems.length > 0}
            aria-describedby={aria}
          />
        )}
      </Field>
    );
  };
  const industryIssues = listIssues(state, '/industryCodes');
  return (
    <form {...formProps} className="max-w-2xl space-y-5">
      <input type="hidden" name="repositoryId" value={values.repositoryId} />
      {text('settings-name', 'name', 'Name', undefined, false, values.name, true)}
      {text(
        'settings-summary',
        'summary',
        'Summary',
        'One sentence on what this playbook helps a company do.',
        false,
        values.summary,
      )}
      {text(
        'settings-objective',
        'objective',
        'Objective',
        'The result a company should expect when it follows this playbook.',
        true,
        values.objective,
      )}
      <Field
        id="settings-industries"
        label="Industries"
        hint="Hold Ctrl (or ⌘ on a Mac) to choose more than one."
        issues={industryIssues}
      >
        <Select
          id="settings-industries"
          name="industryCodes"
          multiple
          size={8}
          defaultValue={values.industryCodes}
          disabled={disabled}
          invalid={industryIssues.length > 0}
          aria-describedby={describedBy('settings-industries', {
            hint: true,
            issues: industryIssues.length > 0,
          })}
          className="h-auto max-w-md"
        >
          {industries.map((i) => (
            <option key={i.value} value={i.value}>
              {i.label}
            </option>
          ))}
        </Select>
      </Field>
      {text(
        'settings-functions',
        'functions',
        'Business functions',
        'One per line, such as Finance or Operations.',
        true,
        values.functions.join('\n'),
      )}
      {text(
        'settings-use-cases',
        'useCases',
        'Use cases',
        'One per line, such as Reduce debtor days.',
        true,
        values.useCases.join('\n'),
      )}
      <LicenceSelect
        id="settings-licence"
        defaultValue={values.licence}
        issues={issue('/licence')}
        disabled={disabled}
      />
      <Fieldset
        id="settings-review"
        legend="Review rule"
        hint={`When on, changes reach the repository only through an approved ${TERMS.changeRequest.label.toLowerCase()}. Nobody approves their own.`}
        issues={[...issue('/reviewRequired'), ...issue('/requiredApprovals')]}
      >
        <Checkbox
          id="settings-review-required"
          name="reviewRequired"
          label="Changes need a review"
          checked={reviewRequired}
          onChange={(e) => setReviewRequired(e.target.checked)}
          disabled={disabled}
        />
        {reviewRequired ? (
          <div className="flex items-center gap-2 pt-1">
            <label htmlFor="settings-approvals" className="text-base text-ink">
              Approvals needed
            </label>
            <Input
              id="settings-approvals"
              name="requiredApprovals"
              type="number"
              min={1}
              max={10}
              defaultValue={values.requiredApprovals}
              disabled={disabled}
              className="w-20"
            />
          </div>
        ) : (
          <input type="hidden" name="requiredApprovals" value={values.requiredApprovals} />
        )}
      </Fieldset>
      <Fieldset
        id="settings-access"
        legend="What others may do"
        issues={[...issue('/acceptsContributions'), ...issue('/allowExportAndAgents')]}
      >
        {values.forkable ? (
          <Checkbox
            id="settings-contributions"
            name="acceptsContributions"
            label={`Companies with a ${TERMS.fork.label.toLowerCase()} may offer improvements back (${TERMS.contribution.plural.toLowerCase()})`}
            defaultChecked={values.acceptsContributions}
            disabled={disabled}
          />
        ) : null}
        <Checkbox
          id="settings-export"
          name="allowExportAndAgents"
          label="Allow export and outside AI tools to read it"
          defaultChecked={values.allowExportAndAgents}
          disabled={disabled}
        />
      </Fieldset>
      <FormFeedback state={state} fields={SETTINGS_FIELDS} />
      {canEdit ? (
        <Button type="submit" variant="primary" disabled={pending}>
          {pending ? 'Saving…' : 'Save settings'}
        </Button>
      ) : (
        <p className="text-sm text-ink-muted">Only owners and admins can change these settings.</p>
      )}
    </form>
  );
}

/** Who can see the repository. Owners and admins only. */
export function VisibilityForm({
  repositoryId,
  visibility,
  allowed,
}: {
  repositoryId: string;
  visibility: Visibility;
  /** False when it can never leave the organisation, for example after holding company data. */
  allowed: boolean;
}) {
  const { state, pending, formProps } = useFormAction(setVisibilityAction);
  const [value, setValue] = useState<Visibility>(visibility);
  return (
    <form {...formProps} className="max-w-2xl space-y-4">
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <VisibilityChoice
        id="settings-visibility"
        value={value}
        onChange={setValue}
        issues={issuesFor(state, '/visibility')}
        disabled={!allowed}
      />
      <FormFeedback state={state} fields={['/visibility']} />
      <Button
        type="submit"
        variant="primary"
        disabled={pending || !allowed || value === visibility}
      >
        {pending ? 'Saving…' : 'Change visibility'}
      </Button>
    </form>
  );
}

/** Shares the repository with a portfolio. */
export function AddShareForm({
  repositoryId,
  portfolios,
}: {
  repositoryId: string;
  portfolios: readonly Option[];
}) {
  const [state, action, pending] = useActionState(addShareAction, EMPTY_FORM_STATE);
  const issues = issuesFor(state, '/granteeId');
  return (
    <form action={action} className="space-y-2">
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <div className="flex flex-wrap items-end gap-2">
        <Field id="share-portfolio" label={TERMS.group.label} issues={issues}>
          <Select id="share-portfolio" name="granteeId" required className="w-72">
            {portfolios.map((p) => (
              <option key={p.value} value={p.value}>
                {p.label}
              </option>
            ))}
          </Select>
        </Field>
        <Button type="submit" disabled={pending}>
          Share
        </Button>
      </div>
      <FormFeedback state={state} fields={['/granteeId']} />
    </form>
  );
}

export function RemoveShareForm({
  repositoryId,
  granteeKind,
  granteeId,
  name,
}: {
  repositoryId: string;
  granteeKind: 'organisation' | 'group';
  granteeId: string;
  name: string;
}) {
  const [state, action, pending] = useActionState(removeShareAction, EMPTY_FORM_STATE);
  return (
    <form action={action} className="inline-flex flex-col items-end gap-1">
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <input type="hidden" name="granteeKind" value={granteeKind} />
      <input type="hidden" name="granteeId" value={granteeId} />
      <Button
        type="submit"
        size="sm"
        variant="quiet"
        disabled={pending}
        aria-label={`Stop sharing with ${name}`}
      >
        Stop sharing
      </Button>
      {state.error ? <FormFeedback state={state} /> : null}
    </form>
  );
}
