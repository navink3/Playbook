'use client';

/**
 * Form builders for the operator console: an entry type (C1) and an app's listing (C6), built
 * field by field instead of written as structured text. Each sends the definition it makes to the
 * same publish action as the text forms, so core checks it exactly as it checks those; problems
 * come back beside the part of the form they belong to.
 */
import { useEffect, useId, useState, type ReactNode } from 'react';
import { Button, Checkbox, Field, Fieldset, Input, Select, Textarea } from '../../ui';
import { CATEGORY_LABELS as APP_CATEGORY_LABELS } from '../connections/labels';
import { FormFeedback } from '../identity/form-feedback';
import type { FormState } from '../identity/form-state';
import { useFormAction } from '../repository/use-form-action';
import { publishConnectorAction, publishEntryTypeAction } from './actions';
import {
  ALLOWED_IN_LABELS,
  APP_CATEGORIES,
  CATEGORIES,
  CATEGORY_LABELS,
  EXTRA_SETTING_LABELS,
  DATA_SOURCES,
  DATA_SOURCE_LABELS,
  FIELD_KINDS,
  FIELD_KIND_LABELS,
  REPOSITORY_KINDS,
  appDefinition,
  emptyApp,
  emptyCredentialField,
  emptyField,
  emptyType,
  issuesAt,
  nextAppVersionDraft,
  nextVersionDraft,
  typeDefinition,
  type AppDraft,
  type FieldDraft,
  type Issue,
  type TypeDraft,
} from './definition-drafts';
import { SHARING_CLASS_LABELS } from './labels';

function issuesOf(state: FormState): Issue[] {
  return (state.error?.details?.issues ?? []).map((i) => ({ field: i.field, message: i.message }));
}

/** The issue paths shown beside the form's parts, so the summary does not repeat them. */
function placed(issues: readonly Issue[], keys: readonly string[]): string[] {
  return issues
    .filter((i) => keys.some((k) => i.field === `/${k}` || i.field.startsWith(`/${k}/`)))
    .map((i) => i.field);
}

/** The problems under a path that no part inside it shows. */
function remaining(issues: readonly Issue[], path: string, shown: readonly string[]): string[] {
  return issues
    .filter(
      (i) =>
        (i.field === path || i.field.startsWith(`${path}/`)) &&
        !shown.some((s) => i.field === `${path}/${s}` || i.field.startsWith(`${path}/${s}/`)),
    )
    .map((i) => i.message);
}

function move<T>(list: readonly T[], from: number, to: number): T[] {
  const copy = [...list];
  const [item] = copy.splice(from, 1);
  copy.splice(to, 0, item!);
  return copy;
}

function ListButtons({
  index,
  count,
  what,
  onMove,
  onRemove,
  disabled,
}: {
  index: number;
  count: number;
  what: string;
  onMove: (to: number) => void;
  onRemove: () => void;
  disabled: boolean;
}) {
  return (
    <div className="flex flex-wrap gap-2">
      <Button
        type="button"
        size="sm"
        variant="quiet"
        disabled={disabled || index === 0}
        onClick={() => onMove(index - 1)}
      >
        Move {what} up
      </Button>
      <Button
        type="button"
        size="sm"
        variant="quiet"
        disabled={disabled || index === count - 1}
        onClick={() => onMove(index + 1)}
      >
        Move {what} down
      </Button>
      <Button
        type="button"
        size="sm"
        variant="quiet"
        disabled={disabled || count === 1}
        onClick={onRemove}
      >
        Remove {what}
      </Button>
    </div>
  );
}

function Toggles<T extends string>({
  id,
  legend,
  hint,
  values,
  labels,
  chosen,
  onChange,
  issues,
  disabled,
}: {
  id: string;
  legend: ReactNode;
  hint?: string;
  values: readonly T[];
  labels: Record<T, string>;
  chosen: readonly string[];
  onChange: (next: string[]) => void;
  issues: readonly string[];
  disabled: boolean;
}) {
  return (
    <Fieldset id={id} legend={legend} {...(hint ? { hint } : {})} issues={issues}>
      <div className="flex flex-wrap gap-x-5 gap-y-1">
        {values.map((value) => (
          <Checkbox
            key={value}
            id={`${id}-${value}`}
            label={labels[value]}
            checked={chosen.includes(value)}
            disabled={disabled}
            onChange={(e) =>
              onChange(
                e.currentTarget.checked ? [...chosen, value] : chosen.filter((c) => c !== value),
              )
            }
          />
        ))}
      </div>
    </Fieldset>
  );
}

// ------------------------------------------------------------ entry types

export interface TypeChoice {
  id: string;
  label: string;
  /** The latest version's definition. */
  definition: Record<string, unknown>;
}

interface FieldContext {
  issues: readonly Issue[];
  dimensions: readonly { id: string; label: string }[];
  types: readonly TypeChoice[];
  disabled: boolean;
}

/** The parts of one field its kind takes. */
function KindSettings({
  id,
  path,
  field,
  set,
  context,
}: {
  id: string;
  path: string;
  field: FieldDraft;
  set: (change: Partial<FieldDraft>) => void;
  context: FieldContext;
}) {
  const { issues, disabled } = context;
  const range = (
    <div className="grid gap-3 sm:grid-cols-2">
      <Field
        id={`${id}-minimum`}
        label="Lowest allowed"
        issues={issuesAt(issues, `${path}/minimum`)}
      >
        <Input
          id={`${id}-minimum`}
          inputMode="decimal"
          value={field.minimum}
          disabled={disabled}
          onChange={(e) => set({ minimum: e.currentTarget.value })}
        />
      </Field>
      <Field
        id={`${id}-maximum`}
        label="Highest allowed"
        issues={issuesAt(issues, `${path}/maximum`)}
      >
        <Input
          id={`${id}-maximum`}
          inputMode="decimal"
          value={field.maximum}
          disabled={disabled}
          onChange={(e) => set({ maximum: e.currentTarget.value })}
        />
      </Field>
    </div>
  );
  const dimension = (
    <Field
      id={`${id}-dimension`}
      label="Measured in"
      hint="Which kind of unit it takes. Leave it as any to allow every unit."
      issues={issuesAt(issues, `${path}/dimension`)}
    >
      <Select
        id={`${id}-dimension`}
        value={field.dimension}
        disabled={disabled}
        aria-describedby={`${id}-dimension-hint`}
        onChange={(e) => set({ dimension: e.currentTarget.value })}
        className="max-w-md"
      >
        <option value="">Any unit</option>
        {context.dimensions.map((d) => (
          <option key={d.id} value={d.id}>
            {d.label}
          </option>
        ))}
      </Select>
    </Field>
  );
  const maxLength = (
    <Field
      id={`${id}-max-length`}
      label="Longest allowed, in characters"
      issues={issuesAt(issues, `${path}/maxLength`)}
    >
      <Input
        id={`${id}-max-length`}
        inputMode="numeric"
        value={field.maxLength}
        disabled={disabled}
        onChange={(e) => set({ maxLength: e.currentTarget.value })}
        className="max-w-40"
      />
    </Field>
  );
  switch (field.kind) {
    case 'text':
      return (
        <>
          <Checkbox
            id={`${id}-multiline`}
            label="Several lines"
            checked={field.multiline}
            disabled={disabled}
            onChange={(e) => set({ multiline: e.currentTarget.checked })}
          />
          {maxLength}
        </>
      );
    case 'richText':
      return maxLength;
    case 'number':
      return (
        <>
          <Checkbox
            id={`${id}-integer`}
            label="Whole numbers only"
            checked={field.integer}
            disabled={disabled}
            onChange={(e) => set({ integer: e.currentTarget.checked })}
          />
          {range}
        </>
      );
    case 'quantity':
      return (
        <>
          {dimension}
          {range}
        </>
      );
    case 'unit':
      return dimension;
    case 'choice':
      return (
        <Fieldset
          id={`${id}-options`}
          legend="Choices"
          hint="Each choice has a short code, in lower case with dashes, and the words people see."
          issues={remaining(
            issues,
            `${path}/options`,
            field.options.map((_, n) => String(n)),
          )}
        >
          <ol className="space-y-3">
            {field.options.map((option, n) => {
              const optionPath = `${path}/options/${n}`;
              const optionId = `${id}-option-${n}`;
              const setOption = (change: Partial<typeof option>) =>
                set({
                  options: field.options.map((o, i) => (i === n ? { ...o, ...change } : o)),
                });
              return (
                <li key={n} className="space-y-2 rounded-md border border-line p-3">
                  <div className="grid gap-3 sm:grid-cols-2">
                    <Field
                      id={`${optionId}-label`}
                      label={`Choice ${n + 1}`}
                      issues={issuesAt(issues, `${optionPath}/label`)}
                    >
                      <Input
                        id={`${optionId}-label`}
                        value={option.label}
                        disabled={disabled}
                        onChange={(e) => setOption({ label: e.currentTarget.value })}
                      />
                    </Field>
                    <Field
                      id={`${optionId}-value`}
                      label={`Code for choice ${n + 1}`}
                      issues={issuesAt(issues, `${optionPath}/value`)}
                    >
                      <Input
                        id={`${optionId}-value`}
                        value={option.value}
                        disabled={disabled}
                        spellCheck={false}
                        onChange={(e) => setOption({ value: e.currentTarget.value })}
                      />
                    </Field>
                  </div>
                  <ListButtons
                    index={n}
                    count={field.options.length}
                    what={`choice ${n + 1}`}
                    disabled={disabled}
                    onMove={(to) => set({ options: move(field.options, n, to) })}
                    onRemove={() => set({ options: field.options.filter((_, i) => i !== n) })}
                  />
                </li>
              );
            })}
          </ol>
          <Button
            type="button"
            size="sm"
            variant="secondary"
            disabled={disabled}
            onClick={() => set({ options: [...field.options, { value: '', label: '' }] })}
          >
            Add a choice
          </Button>
        </Fieldset>
      );
    case 'reference':
      return (
        <Toggles
          id={`${id}-targets`}
          legend="It may link to"
          values={['*', ...context.types.map((t) => t.id)]}
          labels={Object.fromEntries([
            ['*', 'Any kind of entry'],
            ...context.types.map((t) => [t.id, t.label]),
          ])}
          chosen={field.targetTypes}
          onChange={(targetTypes) => set({ targetTypes })}
          issues={issuesAt(issues, `${path}/targetTypes`)}
          disabled={disabled}
        />
      );
    case 'dataSource':
      return (
        <Toggles
          id={`${id}-sources`}
          legend="It may be linked to"
          values={DATA_SOURCES}
          labels={DATA_SOURCE_LABELS}
          chosen={field.sources}
          onChange={(sources) => set({ sources })}
          issues={issuesAt(issues, `${path}/sources`)}
          disabled={disabled}
        />
      );
    case 'file':
      return (
        <Field
          id={`${id}-media`}
          label="Kinds of file allowed"
          hint="Media types separated by commas, such as application/pdf, text/csv. Leave it empty to allow every kind the Hub accepts."
          issues={issuesAt(issues, `${path}/mediaTypes`)}
        >
          <Input
            id={`${id}-media`}
            value={field.mediaTypes}
            disabled={disabled}
            spellCheck={false}
            aria-describedby={`${id}-media-hint`}
            onChange={(e) => set({ mediaTypes: e.currentTarget.value })}
          />
        </Field>
      );
    case 'automationSpec':
      return (
        <Field id={`${id}-mode`} label="Workflow" issues={issuesAt(issues, `${path}/mode`)}>
          <Select
            id={`${id}-mode`}
            value={field.mode}
            disabled={disabled}
            onChange={(e) => set({ mode: e.currentTarget.value as FieldDraft['mode'] })}
            className="max-w-md"
          >
            <option value="template">A template, filled in from the company’s data</option>
            <option value="concrete">A complete workflow</option>
          </Select>
        </Field>
      );
    case 'group':
      return (
        <FieldsEditor
          id={`${id}-group`}
          path={`${path}/fields`}
          legend="Fields in the group"
          fields={field.fields.length > 0 ? field.fields : []}
          onChange={(fields) => set({ fields })}
          context={context}
        />
      );
    default:
      return null;
  }
}

const SHOWN_FIELD_PARTS = [
  'key',
  'label',
  'description',
  'kind',
  'maxItems',
  'minimum',
  'maximum',
  'maxLength',
  'dimension',
  'options',
  'targetTypes',
  'sources',
  'mediaTypes',
  'mode',
  'fields',
];

function FieldEditor({
  id,
  path,
  number,
  field,
  onChange,
  buttons,
  context,
}: {
  id: string;
  path: string;
  number: string;
  field: FieldDraft;
  onChange: (field: FieldDraft) => void;
  buttons: ReactNode;
  context: FieldContext;
}) {
  const { issues, disabled } = context;
  const set = (change: Partial<FieldDraft>) => onChange({ ...field, ...change });
  return (
    <Fieldset
      id={id}
      legend={`Field ${number}${field.label.trim() ? `: ${field.label.trim()}` : ''}`}
      issues={remaining(issues, path, SHOWN_FIELD_PARTS)}
      boxed
    >
      <div className="space-y-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <Field
            id={`${id}-label`}
            label="Label"
            required
            issues={issuesAt(issues, `${path}/label`)}
          >
            <Input
              id={`${id}-label`}
              value={field.label}
              maxLength={80}
              disabled={disabled}
              onChange={(e) => set({ label: e.currentTarget.value })}
            />
          </Field>
          <Field
            id={`${id}-key`}
            label="Key"
            hint="How the field is stored: letters and digits, starting with a lower-case letter."
            required
            issues={issuesAt(issues, `${path}/key`)}
          >
            <Input
              id={`${id}-key`}
              value={field.key}
              maxLength={64}
              spellCheck={false}
              disabled={disabled}
              aria-describedby={`${id}-key-hint`}
              onChange={(e) => set({ key: e.currentTarget.value })}
            />
          </Field>
        </div>
        <Field id={`${id}-kind`} label="Kind" required issues={issuesAt(issues, `${path}/kind`)}>
          <Select
            id={`${id}-kind`}
            value={field.kind}
            disabled={disabled}
            onChange={(e) => set({ kind: e.currentTarget.value as FieldDraft['kind'] })}
            className="max-w-md"
          >
            {FIELD_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {FIELD_KIND_LABELS[kind]}
              </option>
            ))}
          </Select>
        </Field>
        <Field
          id={`${id}-description`}
          label="Help text"
          hint="Shown beside the field to whoever fills it in."
          issues={issuesAt(issues, `${path}/description`)}
        >
          <Input
            id={`${id}-description`}
            value={field.description}
            maxLength={1000}
            disabled={disabled}
            aria-describedby={`${id}-description-hint`}
            onChange={(e) => set({ description: e.currentTarget.value })}
          />
        </Field>
        <div className="flex flex-wrap gap-x-5 gap-y-1">
          <Checkbox
            id={`${id}-required`}
            label="Required"
            checked={field.required}
            disabled={disabled}
            onChange={(e) => set({ required: e.currentTarget.checked })}
          />
          {field.kind === 'automationSpec' ? null : (
            <Checkbox
              id={`${id}-many`}
              label="Several values"
              checked={field.many}
              disabled={disabled}
              onChange={(e) => set({ many: e.currentTarget.checked })}
            />
          )}
        </div>
        {field.many && field.kind !== 'automationSpec' ? (
          <Field
            id={`${id}-max-items`}
            label="Most values allowed"
            issues={issuesAt(issues, `${path}/maxItems`)}
          >
            <Input
              id={`${id}-max-items`}
              inputMode="numeric"
              value={field.maxItems}
              disabled={disabled}
              onChange={(e) => set({ maxItems: e.currentTarget.value })}
              className="max-w-40"
            />
          </Field>
        ) : null}
        <KindSettings id={id} path={path} field={field} set={set} context={context} />
        {buttons}
      </div>
    </Fieldset>
  );
}

function FieldsEditor({
  id,
  path,
  legend,
  fields,
  onChange,
  context,
  numberPrefix = '',
}: {
  id: string;
  path: string;
  legend: string;
  fields: readonly FieldDraft[];
  onChange: (fields: FieldDraft[]) => void;
  context: FieldContext;
  numberPrefix?: string;
}) {
  return (
    <Fieldset
      id={id}
      legend={legend}
      issues={remaining(
        context.issues,
        path,
        fields.map((_, n) => String(n)),
      )}
    >
      <ol className="space-y-4">
        {fields.map((field, n) => (
          <li key={field.uid}>
            <FieldEditor
              id={`${id}-${n}`}
              path={`${path}/${n}`}
              number={`${numberPrefix}${n + 1}`}
              field={field}
              context={context}
              onChange={(next) => onChange(fields.map((f, i) => (i === n ? next : f)))}
              buttons={
                <ListButtons
                  index={n}
                  count={fields.length}
                  what={`field ${numberPrefix}${n + 1}`}
                  disabled={context.disabled}
                  onMove={(to) => onChange(move(fields, n, to))}
                  onRemove={() => onChange(fields.filter((_, i) => i !== n))}
                />
              }
            />
          </li>
        ))}
      </ol>
      <Button
        type="button"
        size="sm"
        variant="secondary"
        disabled={context.disabled}
        onClick={() => onChange([...fields, emptyField()])}
      >
        Add a field
      </Button>
    </Fieldset>
  );
}

const TYPE_PARTS = [
  'id',
  'version',
  'label',
  'pluralLabel',
  'description',
  'category',
  'sharingClass',
  'allowedIn',
  'titleField',
  'fields',
];

/** Builds an entry type, or the next version of one, field by field. */
export function EntryTypeBuilder({
  types,
  dimensions,
}: {
  /** The latest version of each entry type, to start the next version from, or to link to. */
  types: readonly TypeChoice[];
  dimensions: readonly { id: string; label: string }[];
}) {
  const id = useId();
  const { state, pending, formProps } = useFormAction(publishEntryTypeAction);
  const [draft, setDraft] = useState<TypeDraft>(emptyType);
  const [startedFrom, setStartedFrom] = useState('');
  useEffect(() => {
    if (state.done) {
      setDraft(emptyType());
      setStartedFrom('');
    }
  }, [state.done, state.version]);
  const issues = issuesOf(state);
  const set = (change: Partial<TypeDraft>) => setDraft((d) => ({ ...d, ...change }));
  const context: FieldContext = { issues, dimensions, types, disabled: pending };
  const titleChoices = draft.fields.filter((f) => f.key.trim());
  const at = (part: string) => issuesAt(issues, `/${part}`);
  return (
    <form {...formProps} className="space-y-5" aria-label="Build an entry type">
      <input type="hidden" name="definition" value={JSON.stringify(typeDefinition(draft))} />
      <Field
        id={`${id}-start`}
        label="Start from"
        hint="A new kind of entry, or the next version of one already published. Published versions never change."
      >
        <Select
          id={`${id}-start`}
          value={startedFrom}
          disabled={pending}
          aria-describedby={`${id}-start-hint`}
          className="max-w-md"
          onChange={(e) => {
            const chosen = types.find((t) => t.id === e.currentTarget.value);
            setStartedFrom(e.currentTarget.value);
            setDraft(chosen ? nextVersionDraft(chosen.definition) : emptyType());
          }}
        >
          <option value="">A new entry type</option>
          {types.map((t) => (
            <option key={t.id} value={t.id}>
              Next version of {t.label}
            </option>
          ))}
        </Select>
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id={`${id}-label`} label="Name" required issues={at('label')}>
          <Input
            id={`${id}-label`}
            value={draft.label}
            maxLength={80}
            disabled={pending}
            onChange={(e) => set({ label: e.currentTarget.value })}
          />
        </Field>
        <Field id={`${id}-plural`} label="Name for several" required issues={at('pluralLabel')}>
          <Input
            id={`${id}-plural`}
            value={draft.pluralLabel}
            maxLength={80}
            disabled={pending}
            onChange={(e) => set({ pluralLabel: e.currentTarget.value })}
          />
        </Field>
        <Field
          id={`${id}-id`}
          label="Identifier"
          hint="Who publishes it, then its name, such as acme.service-tier. It never changes."
          required
          issues={at('id')}
        >
          <Input
            id={`${id}-id`}
            value={draft.id}
            maxLength={100}
            spellCheck={false}
            disabled={pending || !!startedFrom}
            aria-describedby={`${id}-id-hint`}
            onChange={(e) => set({ id: e.currentTarget.value })}
          />
        </Field>
        <Field id={`${id}-version`} label="Version" required issues={at('version')}>
          <Input
            id={`${id}-version`}
            inputMode="numeric"
            value={draft.version}
            disabled={pending}
            onChange={(e) => set({ version: e.currentTarget.value })}
            className="max-w-40"
          />
        </Field>
      </div>
      <Field id={`${id}-description`} label="Description" required issues={at('description')}>
        <Textarea
          id={`${id}-description`}
          rows={2}
          value={draft.description}
          maxLength={1000}
          disabled={pending}
          onChange={(e) => set({ description: e.currentTarget.value })}
        />
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field id={`${id}-category`} label="Kind of knowledge" required issues={at('category')}>
          <Select
            id={`${id}-category`}
            value={draft.category}
            disabled={pending}
            onChange={(e) => set({ category: e.currentTarget.value as TypeDraft['category'] })}
          >
            {CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABELS[c]}
              </option>
            ))}
          </Select>
        </Field>
        <Field id={`${id}-sharing`} label="Sharing" required issues={at('sharingClass')}>
          <Select
            id={`${id}-sharing`}
            value={draft.sharingClass}
            disabled={pending}
            onChange={(e) =>
              set({ sharingClass: e.currentTarget.value as TypeDraft['sharingClass'] })
            }
          >
            {(['knowledge', 'company-private'] as const).map((c) => (
              <option key={c} value={c}>
                {SHARING_CLASS_LABELS[c]}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Toggles
        id={`${id}-allowed`}
        legend="Where it may be used"
        values={REPOSITORY_KINDS}
        labels={ALLOWED_IN_LABELS}
        chosen={draft.allowedIn}
        onChange={(allowedIn) => set({ allowedIn })}
        issues={at('allowedIn')}
        disabled={pending}
      />
      <Checkbox
        id={`${id}-singleton`}
        label="Only one of these in a repository"
        checked={draft.singleton}
        disabled={pending}
        onChange={(e) => set({ singleton: e.currentTarget.checked })}
      />
      <FieldsEditor
        id={`${id}-fields`}
        path="/fields"
        legend="Fields"
        fields={draft.fields}
        onChange={(fields) => set({ fields })}
        context={context}
      />
      <Field
        id={`${id}-title`}
        label="Title field"
        hint="The field each entry is listed by. It must be a required text field."
        required
        issues={at('titleField')}
      >
        <Select
          id={`${id}-title`}
          value={draft.titleField}
          disabled={pending}
          aria-describedby={`${id}-title-hint`}
          className="max-w-md"
          onChange={(e) => set({ titleField: e.currentTarget.value })}
        >
          <option value="">Choose a field</option>
          {titleChoices.map((f) => (
            <option key={f.uid} value={f.key.trim()}>
              {f.label.trim() || f.key.trim()}
            </option>
          ))}
        </Select>
      </Field>
      <FormFeedback state={state} fields={placed(issues, TYPE_PARTS)} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Publishing…' : 'Publish entry type'}
      </Button>
    </form>
  );
}

// ------------------------------------------------------------ apps

export interface AppChoice {
  id: string;
  name: string;
  definition: Record<string, unknown>;
  /** Its tools as structured text, to change in the next version. */
  toolsText: string;
}

const APP_PARTS = [
  'id',
  'version',
  'name',
  'category',
  'description',
  'status',
  'website',
  'auth',
  'baseUrl',
  'tools',
];

/** Builds an app's listing, or its next version: what it is, how to sign in, and its tools. */
export function AppBuilder({ apps }: { apps: readonly AppChoice[] }) {
  const id = useId();
  const { state, pending, formProps } = useFormAction(publishConnectorAction);
  const [draft, setDraft] = useState<AppDraft>(emptyApp);
  const [startedFrom, setStartedFrom] = useState('');
  useEffect(() => {
    if (state.done) {
      setDraft(emptyApp());
      setStartedFrom('');
    }
  }, [state.done, state.version]);
  const issues = issuesOf(state);
  const set = (change: Partial<AppDraft>) => setDraft((d) => ({ ...d, ...change }));
  const at = (part: string) => issuesAt(issues, `/${part}`);
  const kept = [...Object.keys(draft.extra), ...Object.keys(draft.authExtra)].map(
    (key) => EXTRA_SETTING_LABELS[key] ?? key,
  );
  const text = (
    part: keyof AppDraft,
    label: string,
    options: { hint?: string; required?: boolean; issuesPath?: string; mono?: boolean } = {},
  ) => (
    <Field
      id={`${id}-${part}`}
      label={label}
      {...(options.hint ? { hint: options.hint } : {})}
      {...(options.required ? { required: true } : {})}
      issues={issuesAt(issues, options.issuesPath ?? `/${part}`)}
    >
      <Input
        id={`${id}-${part}`}
        value={draft[part] as string}
        disabled={pending || (part === 'id' && !!startedFrom)}
        spellCheck={options.mono ? false : undefined}
        {...(options.hint ? { 'aria-describedby': `${id}-${part}-hint` } : {})}
        onChange={(e) => set({ [part]: e.currentTarget.value } as Partial<AppDraft>)}
      />
    </Field>
  );
  return (
    <form {...formProps} className="space-y-5" aria-label="Build an app">
      <input type="hidden" name="definition" value={JSON.stringify(appDefinition(draft))} />
      <input type="hidden" name="tools" value={draft.toolsText} />
      <Field
        id={`${id}-start`}
        label="Start from"
        hint="A new app, or the next version of one in the catalogue. Connections keep the version they were made with."
      >
        <Select
          id={`${id}-start`}
          value={startedFrom}
          disabled={pending}
          aria-describedby={`${id}-start-hint`}
          className="max-w-md"
          onChange={(e) => {
            const chosen = apps.find((a) => a.id === e.currentTarget.value);
            setStartedFrom(e.currentTarget.value);
            setDraft(
              chosen ? nextAppVersionDraft(chosen.definition, chosen.toolsText) : emptyApp(),
            );
          }}
        >
          <option value="">A new app</option>
          {apps.map((a) => (
            <option key={a.id} value={a.id}>
              Next version of {a.name}
            </option>
          ))}
        </Select>
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        {text('name', 'Name', { required: true })}
        <Field id={`${id}-category`} label="Category" required issues={at('category')}>
          <Select
            id={`${id}-category`}
            value={draft.category}
            disabled={pending}
            onChange={(e) => set({ category: e.currentTarget.value as AppDraft['category'] })}
          >
            {APP_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {APP_CATEGORY_LABELS[c]}
              </option>
            ))}
          </Select>
        </Field>
        {text('id', 'Identifier', {
          hint: 'Lower case with dashes, such as acme-ledger. It never changes.',
          required: true,
          mono: true,
        })}
        {text('version', 'Version', { required: true })}
      </div>
      <Field id={`${id}-description`} label="Description" required issues={at('description')}>
        <Textarea
          id={`${id}-description`}
          rows={2}
          value={draft.description}
          maxLength={1000}
          disabled={pending}
          onChange={(e) => set({ description: e.currentTarget.value })}
        />
      </Field>
      {text('website', 'Website', { hint: 'Its https:// address, if it has one.', mono: true })}
      <Field
        id={`${id}-status`}
        label="In the catalogue as"
        hint="An app that is not yet available is listed but cannot be connected. One that is available needs a way to sign in and at least one tool."
        required
        issues={at('status')}
      >
        <Select
          id={`${id}-status`}
          value={draft.status}
          disabled={pending}
          aria-describedby={`${id}-status-hint`}
          className="max-w-md"
          onChange={(e) => set({ status: e.currentTarget.value as AppDraft['status'] })}
        >
          <option value="not-yet-available">Not yet available</option>
          <option value="available">Available to connect</option>
        </Select>
      </Field>
      <Fieldset
        id={`${id}-auth`}
        legend="How companies sign in to it"
        issues={remaining(issues, '/auth', [
          'fields',
          'header',
          'authorizeUrl',
          'tokenUrl',
          'scopes',
          'clientIdSetting',
          'clientSecretSetting',
        ])}
        boxed
      >
        <Field id={`${id}-sign-in`} label="Sign-in">
          <Select
            id={`${id}-sign-in`}
            value={draft.signIn}
            disabled={pending}
            className="max-w-md"
            onChange={(e) => set({ signIn: e.currentTarget.value as AppDraft['signIn'] })}
          >
            <option value="none">No sign-in</option>
            <option value="api-key">An API key or other details the company enters</option>
            <option value="oauth2">Signing in at the app (OAuth)</option>
          </Select>
        </Field>
        {draft.signIn === 'api-key' ? (
          <div className="space-y-3">
            <Fieldset
              id={`${id}-credentials`}
              legend="Details the company enters"
              issues={remaining(
                issues,
                '/auth/fields',
                draft.apiKeyFields.map((_, n) => String(n)),
              )}
            >
              <ol className="space-y-3">
                {draft.apiKeyFields.map((f, n) => {
                  const fieldId = `${id}-credential-${n}`;
                  const path = `/auth/fields/${n}`;
                  const setField = (change: Partial<typeof f>) =>
                    set({
                      apiKeyFields: draft.apiKeyFields.map((c, i) =>
                        i === n ? { ...c, ...change } : c,
                      ),
                    });
                  return (
                    <li key={f.uid} className="space-y-2 rounded-md border border-line p-3">
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field
                          id={`${fieldId}-label`}
                          label={`Detail ${n + 1}`}
                          issues={issuesAt(issues, `${path}/label`)}
                        >
                          <Input
                            id={`${fieldId}-label`}
                            value={f.label}
                            disabled={pending}
                            onChange={(e) => setField({ label: e.currentTarget.value })}
                          />
                        </Field>
                        <Field
                          id={`${fieldId}-key`}
                          label={`Key for detail ${n + 1}`}
                          issues={issuesAt(issues, `${path}/key`)}
                        >
                          <Input
                            id={`${fieldId}-key`}
                            value={f.key}
                            spellCheck={false}
                            disabled={pending}
                            onChange={(e) => setField({ key: e.currentTarget.value })}
                          />
                        </Field>
                      </div>
                      <Checkbox
                        id={`${fieldId}-secret`}
                        label="Secret: kept encrypted and never shown again"
                        checked={f.secret}
                        disabled={pending}
                        onChange={(e) => setField({ secret: e.currentTarget.checked })}
                      />
                      <ListButtons
                        index={n}
                        count={draft.apiKeyFields.length}
                        what={`detail ${n + 1}`}
                        disabled={pending}
                        onMove={(to) => set({ apiKeyFields: move(draft.apiKeyFields, n, to) })}
                        onRemove={() =>
                          set({ apiKeyFields: draft.apiKeyFields.filter((_, i) => i !== n) })
                        }
                      />
                    </li>
                  );
                })}
              </ol>
              <Button
                type="button"
                size="sm"
                variant="secondary"
                disabled={pending}
                onClick={() =>
                  set({ apiKeyFields: [...draft.apiKeyFields, emptyCredentialField()] })
                }
              >
                Add a detail
              </Button>
            </Fieldset>
            <div className="grid gap-3 sm:grid-cols-3">
              {text('headerName', 'Sent in the header', {
                hint: 'For example Authorization. Leave it empty if no request is sent.',
                issuesPath: '/auth/header/name',
                mono: true,
              })}
              {text('headerField', 'Using the detail with key', {
                issuesPath: '/auth/header/field',
                mono: true,
              })}
              {text('headerPrefix', 'Before it', {
                hint: 'For example "Bearer ".',
                issuesPath: '/auth/header/prefix',
                mono: true,
              })}
            </div>
          </div>
        ) : null}
        {draft.signIn === 'oauth2' ? (
          <div className="space-y-3">
            {text('authorizeUrl', 'Sign-in address', {
              issuesPath: '/auth/authorizeUrl',
              mono: true,
            })}
            {text('tokenUrl', 'Token address', { issuesPath: '/auth/tokenUrl', mono: true })}
            {text('scopes', 'Permissions asked for', {
              hint: 'The scopes, separated by spaces.',
              issuesPath: '/auth/scopes',
              mono: true,
            })}
            <Checkbox
              id={`${id}-pkce`}
              label="Use PKCE"
              checked={draft.pkce}
              disabled={pending}
              onChange={(e) => set({ pkce: e.currentTarget.checked })}
            />
            <div className="grid gap-3 sm:grid-cols-2">
              {text('clientIdSetting', 'Setting with the client id', {
                hint: 'The server setting named after the app, such as CONNECTOR_OAUTH_ACME_LEDGER_CLIENT_ID.',
                issuesPath: '/auth/clientIdSetting',
                mono: true,
              })}
              {text('clientSecretSetting', 'Setting with the client secret', {
                issuesPath: '/auth/clientSecretSetting',
                mono: true,
              })}
            </div>
          </div>
        ) : null}
      </Fieldset>
      {text('baseUrl', 'Address its requests go to', {
        hint: 'The https:// address every tool request is sent to. Needed when a tool sends requests.',
        mono: true,
      })}
      <Field
        id={`${id}-tools`}
        label="Tools"
        hint="What it can do, written as structured text (YAML): a list, each tool with its id, name, description, risk, inputs, outputs and operation. Leave it empty for an app that is not yet available."
        issues={at('tools')}
      >
        <Textarea
          id={`${id}-tools`}
          rows={8}
          value={draft.toolsText}
          spellCheck={false}
          disabled={pending}
          aria-describedby={`${id}-tools-hint`}
          className="font-mono text-sm"
          onChange={(e) => set({ toolsText: e.currentTarget.value })}
        />
      </Field>
      {kept.length > 0 ? (
        <p role="note" className="text-sm text-ink-muted">
          This app also has settings this form does not show: {kept.join(', ')}. They are kept as
          they are. To change them, write the definition as structured text.
        </p>
      ) : null}
      <FormFeedback state={state} fields={placed(issues, APP_PARTS)} />
      <Button type="submit" variant="primary" disabled={pending}>
        {pending ? 'Publishing…' : 'Publish app'}
      </Button>
    </form>
  );
}
