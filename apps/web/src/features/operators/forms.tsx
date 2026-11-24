'use client';

/** The forms of the operator console. Problems appear beside the fields they belong to. */
import { useId } from 'react';
import { Button, Field, Input, Select, Textarea } from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { issuesFor, type FormState } from '../identity/form-state';
import { useFormAction } from '../repository/use-form-action';
import {
  addUnitAction,
  publishConnectorAction,
  publishEntryTypeAction,
  saveIndustryAction,
  setEntryTypeStatusAction,
  setLimitsAction,
  setPublisherStatusAction,
} from './actions';
import {
  INDUSTRY_STATUS_LABELS,
  PUBLISHER_STATUS_EXPLANATIONS,
  PUBLISHER_STATUS_LABELS,
} from './labels';

type PublisherStatus = keyof typeof PUBLISHER_STATUS_LABELS;

/** Issues for a field, including those for anything inside it (such as /fields/0/key). */
function issuesUnder(state: FormState, prefix: string): string[] {
  const issues = state.error?.details?.issues ?? [];
  return issues
    .filter((i) => i.field === prefix || i.field.startsWith(`${prefix}/`))
    .map((i) => (i.field === prefix ? i.message : `${i.field}: ${i.message}`));
}

/** Changes one publisher's status, with the reason recorded beside it. */
export function PublisherStatusForm({
  orgId,
  organisationName,
  status,
  reason,
}: {
  orgId: string;
  organisationName: string;
  status: PublisherStatus;
  reason?: string;
}) {
  const id = useId();
  const { state, pending, formProps } = useFormAction(setPublisherStatusAction);
  const statusIssues = issuesFor(state, '/status');
  const reasonIssues = issuesFor(state, '/reason');
  return (
    <form {...formProps} className="space-y-4">
      <input type="hidden" name="orgId" value={orgId} />
      <Field
        id={`${id}-status`}
        label={`Status of ${organisationName}`}
        hint="Verified and featured publishers are shown with a badge. Suspending hides every repository it publishes from everyone outside it."
        issues={statusIssues}
      >
        <Select
          id={`${id}-status`}
          name="status"
          defaultValue={status}
          invalid={statusIssues.length > 0}
          disabled={pending}
          className="max-w-xs"
        >
          {(Object.keys(PUBLISHER_STATUS_LABELS) as PublisherStatus[]).map((value) => (
            <option key={value} value={value}>
              {PUBLISHER_STATUS_LABELS[value]}
            </option>
          ))}
        </Select>
      </Field>
      <dl className="max-w-xl space-y-1 text-sm text-ink-muted">
        {(Object.keys(PUBLISHER_STATUS_LABELS) as PublisherStatus[]).map((value) => (
          <div key={value} className="flex gap-2">
            <dt className="w-24 shrink-0 font-medium text-ink">{PUBLISHER_STATUS_LABELS[value]}</dt>
            <dd>{PUBLISHER_STATUS_EXPLANATIONS[value]}</dd>
          </div>
        ))}
      </dl>
      <Field
        id={`${id}-reason`}
        label="Reason"
        hint="Why you made this change. Kept with the status."
        issues={reasonIssues}
      >
        <Textarea
          id={`${id}-reason`}
          name="reason"
          defaultValue={reason ?? ''}
          rows={2}
          maxLength={1000}
          invalid={reasonIssues.length > 0}
          disabled={pending}
          className="max-w-xl"
        />
      </Field>
      <FormFeedback state={state} fields={['/status', '/reason']} />
      <Button type="submit" variant="primary" disabled={pending}>
        Save status
      </Button>
    </form>
  );
}

/** A definition written as structured text: an entry type or an app. */
function DefinitionForm({
  action,
  label,
  hint,
  submit,
  example,
  name,
}: {
  action: (previous: FormState, form: FormData) => Promise<FormState>;
  /** The form's accessible name. */
  name: string;
  label: string;
  hint: string;
  submit: string;
  example: string;
}) {
  const id = useId();
  const { state, pending, formProps } = useFormAction(action);
  const issues = issuesUnder(state, '/definition');
  return (
    <form {...formProps} key={state.version ?? 0} className="space-y-4" aria-label={name}>
      <Field id={`${id}-definition`} label={label} hint={hint} required issues={issues}>
        <Textarea
          id={`${id}-definition`}
          name="definition"
          rows={14}
          spellCheck={false}
          placeholder={example}
          invalid={issues.length > 0}
          disabled={pending}
          className="font-mono text-sm"
        />
      </Field>
      <FormFeedback state={state} fields={['/definition']} />
      <Button type="submit" variant="primary" disabled={pending}>
        {submit}
      </Button>
    </form>
  );
}

const TYPE_EXAMPLE = `id: acme.service-tier
version: 1
label: Service tier
pluralLabel: Service tiers
description: A level of service and what it costs.
category: knowledge
sharingClass: knowledge
allowedIn: [knowledge]
titleField: name
fields:
  - { key: name, label: Tier name, kind: text, required: true }
  - { key: price, label: Monthly price, kind: quantity, dimension: currency }`;

/** Publishes an entry type, or a new version of one. */
export function PublishEntryTypeForm() {
  return (
    <DefinitionForm
      action={publishEntryTypeAction}
      name="Write an entry type as structured text"
      label="Entry type definition"
      hint="Written as structured text (YAML): its id, version, labels, sharing class, where it may be used, its title field and its fields. To change a type, publish its next version; versions never change once published."
      submit="Publish entry type"
      example={TYPE_EXAMPLE}
    />
  );
}

const APP_EXAMPLE = `id: acme-ledger
version: 1
name: Acme Ledger
category: accounting
description: Invoices and payments.
status: not-yet-available
tools: []`;

/** Publishes an app's connector definition, or a new version of it. */
export function PublishConnectorForm() {
  return (
    <DefinitionForm
      action={publishConnectorAction}
      name="Write an app as structured text"
      label="App definition"
      hint="Written as structured text (YAML): its id, version, name, category, description, status, how to sign in and its tools. Connections keep the version they were made with, so publish a higher version to change an app."
      submit="Publish app"
      example={APP_EXAMPLE}
    />
  );
}

/** Retires or restores one entry type version. */
export function EntryTypeStatusForm({
  typeId,
  version,
  label,
  status,
}: {
  typeId: string;
  version: number;
  label: string;
  status: 'active' | 'deprecated';
}) {
  const { state, pending, formProps } = useFormAction(setEntryTypeStatusAction);
  const next = status === 'active' ? 'deprecated' : 'active';
  return (
    <form {...formProps} className="space-y-1">
      <input type="hidden" name="typeId" value={typeId} />
      <input type="hidden" name="version" value={version} />
      <input type="hidden" name="status" value={next} />
      <Button
        type="submit"
        size="sm"
        disabled={pending}
        aria-label={`${next === 'deprecated' ? 'Retire' : 'Restore'} ${label} version ${version}`}
      >
        {next === 'deprecated' ? 'Retire' : 'Restore'}
      </Button>
      <FormFeedback state={state} />
    </form>
  );
}

/** Adds a unit. */
export function AddUnitForm({ dimensions }: { dimensions: { id: string; label: string }[] }) {
  const id = useId();
  const { state, pending, formProps } = useFormAction(addUnitAction);
  const fields = ['/code', '/dimension', '/label', '/symbol'] as const;
  const issues = Object.fromEntries(fields.map((f) => [f, issuesFor(state, f)]));
  return (
    <form {...formProps} key={state.version ?? 0} className="grid max-w-3xl gap-4 sm:grid-cols-2">
      <Field
        id={`${id}-code`}
        label="Code"
        hint="Short and unique, such as GBP or kWh. It never changes."
        required
        issues={issues['/code']}
      >
        <Input
          id={`${id}-code`}
          name="code"
          maxLength={40}
          autoComplete="off"
          invalid={issues['/code']!.length > 0}
          disabled={pending}
        />
      </Field>
      <Field
        id={`${id}-dimension`}
        label="Measures"
        hint="What the unit measures. Quantities convert only within one."
        required
        issues={issues['/dimension']}
      >
        <Select
          id={`${id}-dimension`}
          name="dimension"
          invalid={issues['/dimension']!.length > 0}
          disabled={pending}
        >
          {dimensions.map((d) => (
            <option key={d.id} value={d.id}>
              {d.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field id={`${id}-label`} label="Name" required issues={issues['/label']}>
        <Input
          id={`${id}-label`}
          name="label"
          maxLength={80}
          invalid={issues['/label']!.length > 0}
          disabled={pending}
        />
      </Field>
      <Field
        id={`${id}-symbol`}
        label="Symbol"
        hint="Optional, such as £."
        issues={issues['/symbol']}
      >
        <Input
          id={`${id}-symbol`}
          name="symbol"
          maxLength={20}
          invalid={issues['/symbol']!.length > 0}
          disabled={pending}
        />
      </Field>
      <div className="space-y-3 sm:col-span-2">
        <FormFeedback state={state} fields={fields} />
        <Button type="submit" variant="primary" disabled={pending}>
          Add unit
        </Button>
      </div>
    </form>
  );
}

/** Adds an industry, or changes the one given. */
export function IndustryForm({
  industry,
  sectors,
}: {
  industry?: {
    code: string;
    label: string;
    parent?: string;
    description?: string;
    status: 'active' | 'deprecated';
  };
  sectors: { code: string; label: string }[];
}) {
  const id = useId();
  const { state, pending, formProps } = useFormAction(saveIndustryAction);
  const fields = ['/code', '/label', '/parent', '/description', '/status'] as const;
  const issues = Object.fromEntries(fields.map((f) => [f, issuesFor(state, f)]));
  return (
    <form
      {...formProps}
      key={`${industry?.code ?? 'new'}-${industry ? 0 : (state.version ?? 0)}`}
      className="grid max-w-3xl gap-4 sm:grid-cols-2"
    >
      <Field
        id={`${id}-code`}
        label="Code"
        hint="Lower case, with a dot under its sector, such as retail.vintage."
        required
        issues={issues['/code']}
      >
        <Input
          id={`${id}-code`}
          name="code"
          defaultValue={industry?.code ?? ''}
          readOnly={industry !== undefined}
          maxLength={100}
          autoComplete="off"
          invalid={issues['/code']!.length > 0}
          disabled={pending}
        />
      </Field>
      <Field id={`${id}-label`} label="Name" required issues={issues['/label']}>
        <Input
          id={`${id}-label`}
          name="label"
          defaultValue={industry?.label ?? ''}
          maxLength={200}
          invalid={issues['/label']!.length > 0}
          disabled={pending}
        />
      </Field>
      <Field
        id={`${id}-parent`}
        label="Sector"
        hint="Leave empty for a sector of its own."
        issues={issues['/parent']}
      >
        <Select
          id={`${id}-parent`}
          name="parent"
          defaultValue={industry?.parent ?? ''}
          invalid={issues['/parent']!.length > 0}
          disabled={pending}
        >
          <option value="">None: this is a sector</option>
          {sectors.map((s) => (
            <option key={s.code} value={s.code}>
              {s.label}
            </option>
          ))}
        </Select>
      </Field>
      <Field id={`${id}-status`} label="Status" issues={issues['/status']}>
        <Select
          id={`${id}-status`}
          name="status"
          defaultValue={industry?.status ?? 'active'}
          disabled={pending}
        >
          {(['active', 'deprecated'] as const).map((value) => (
            <option key={value} value={value}>
              {INDUSTRY_STATUS_LABELS[value]}
            </option>
          ))}
        </Select>
      </Field>
      <Field
        id={`${id}-description`}
        label="Description"
        className="sm:col-span-2"
        issues={issues['/description']}
      >
        <Textarea
          id={`${id}-description`}
          name="description"
          defaultValue={industry?.description ?? ''}
          rows={2}
          maxLength={2000}
          disabled={pending}
        />
      </Field>
      <div className="space-y-3 sm:col-span-2">
        <FormFeedback state={state} fields={fields} />
        <Button type="submit" variant="primary" disabled={pending}>
          {industry ? 'Save industry' : 'Add industry'}
        </Button>
      </div>
    </form>
  );
}

/** Sets one organisation's limits; a blank limit uses the platform default. */
export function LimitsForm({
  orgId,
  organisationName,
  aiMonthlyLimitUsd,
  automationRunsPerDay,
  defaults,
}: {
  orgId: string;
  organisationName: string;
  aiMonthlyLimitUsd?: number;
  automationRunsPerDay?: number;
  defaults: { aiMonthlyLimitUsd: number; automationRunsPerDay: number };
}) {
  const id = useId();
  const { state, pending, formProps } = useFormAction(setLimitsAction);
  const aiIssues = issuesFor(state, '/aiMonthlyLimitUsd');
  const runIssues = issuesFor(state, '/automationRunsPerDay');
  return (
    <form {...formProps} className="grid max-w-3xl gap-4 sm:grid-cols-2">
      <input type="hidden" name="orgId" value={orgId} />
      <Field
        id={`${id}-ai`}
        label={`AI spending a month for ${organisationName} (US dollars)`}
        hint={`Leave empty for the platform default of ${defaults.aiMonthlyLimitUsd}. 0 turns AI off.`}
        issues={aiIssues}
      >
        <Input
          id={`${id}-ai`}
          name="aiMonthlyLimitUsd"
          inputMode="decimal"
          defaultValue={aiMonthlyLimitUsd ?? ''}
          invalid={aiIssues.length > 0}
          disabled={pending}
        />
      </Field>
      <Field
        id={`${id}-runs`}
        label="Automation runs a day"
        hint={`Leave empty for the platform default of ${defaults.automationRunsPerDay}. 0 pauses its automations.`}
        issues={runIssues}
      >
        <Input
          id={`${id}-runs`}
          name="automationRunsPerDay"
          inputMode="numeric"
          defaultValue={automationRunsPerDay ?? ''}
          invalid={runIssues.length > 0}
          disabled={pending}
        />
      </Field>
      <div className="space-y-3 sm:col-span-2">
        <FormFeedback state={state} fields={['/aiMonthlyLimitUsd', '/automationRunsPerDay']} />
        <Button type="submit" variant="primary" disabled={pending}>
          Save limits
        </Button>
      </div>
    </form>
  );
}
