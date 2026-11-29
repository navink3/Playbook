'use client';

import {
  createContext,
  useCallback,
  useContext,
  useId,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type FormEvent,
  type ReactNode,
} from 'react';
import { Plus, Trash } from 'lucide-react';
import {
  PlaybookError,
  LIMITS,
  TERMS,
  type AutomationSpecField,
  type DataSourceField,
  type DataSourceValue,
  type EntryTypeDefinition,
  type FieldDefinition,
  type FileField,
  type FileValue,
  type PlaybookErrorShape,
  type IndustryList,
  type ReferenceField,
  type ReferenceValue,
  type UnitsRegistry,
  type ValidationIssue,
} from '@playbook/contracts';
import { Button } from '../primitives/button';
import { ErrorMessage, issueMessage } from '../primitives/error-message';
import {
  Field,
  FieldIssues,
  Fieldset,
  Input,
  RadioGroup,
  Select,
  Textarea,
  describedBy,
} from '../primitives/form-controls';
import { AutomationSummary } from '../entry-view/automation-summary';
import { cn } from '../cn';
import {
  fromLocalDateTimeInput,
  issuesUnder,
  locateField,
  ownIssues,
  tidyData,
  toLocalDateTimeInput,
  toPointer,
  setIn,
  type Data,
  type PathSegment,
} from './values';

/** Pickers the screen supplies, because choosing entries, data and files needs services. */
export interface SchemaFormPickers {
  /** Choose an entry in the same repository. Resolve to null or undefined if cancelled. */
  reference?: (
    field: ReferenceField,
    current: ReferenceValue | undefined,
  ) => Promise<ReferenceValue | null | undefined>;
  /** Choose company data: a Company Brain entry, a dataset column or a connected app tool. */
  dataSource?: (
    field: DataSourceField,
    current: DataSourceValue | undefined,
  ) => Promise<DataSourceValue | null | undefined>;
  /** Choose or upload a file. */
  file?: (
    field: FileField,
    current: FileValue | undefined,
  ) => Promise<FileValue | null | undefined>;
  /** Open the workflow editor and resolve to the edited workflow. */
  automationSpec?: (field: AutomationSpecField, current: unknown) => Promise<unknown>;
}

/** How chosen references and data sources are named on screen. */
export interface SchemaFormLabels {
  reference?: (value: ReferenceValue, field: ReferenceField) => string | undefined;
  dataSource?: (value: DataSourceValue, field: DataSourceField) => string | undefined;
}

/** What SchemaForm gives the rich-text editor a screen supplies. Storage stays Markdown. */
export interface RichTextEditorProps {
  id: string;
  /** Markdown. */
  value: string;
  onChange: (markdown: string) => void;
  invalid: boolean;
  disabled: boolean;
  'aria-describedby'?: string;
  /** Inside lists, where the label is hidden. */
  'aria-label'?: string;
}

export interface SchemaFormProps {
  type: EntryTypeDefinition;
  units: UnitsRegistry;
  industries: IndustryList;
  /** The entry's current data. Reset the form by changing its React key. */
  defaultValue?: Data;
  /** Called with the tidied data after every change. */
  onChange?: (value: Data) => void;
  /** Called with the tidied data when the form is submitted. */
  onSubmit?: (value: Data) => void | Promise<void>;
  /** An error from saving. VALIDATION_FAILED issues are shown beside the fields they name. */
  error?: PlaybookErrorShape | null;
  /** Validation issues to show without a full error, for example from checking as you type. */
  issues?: readonly ValidationIssue[];
  pickers?: SchemaFormPickers;
  labels?: SchemaFormLabels;
  /** Edits rich-text fields; without it they are a Markdown text area, as now. */
  richTextEditor?: ComponentType<RichTextEditorProps>;
  submitLabel?: string;
  /** Extra buttons next to submit, such as Cancel. */
  secondaryActions?: ReactNode;
  disabled?: boolean;
  className?: string;
}

interface FormContext {
  idFor: (path: readonly PathSegment[]) => string;
  units: UnitsRegistry;
  industries: IndustryList;
  pickers: SchemaFormPickers;
  labels: SchemaFormLabels;
  richTextEditor: ComponentType<RichTextEditorProps> | undefined;
  disabled: boolean;
  update: (path: readonly PathSegment[], value: unknown) => void;
}

const Context = createContext<FormContext | null>(null);

function useForm(): FormContext {
  const ctx = useContext(Context);
  if (!ctx)
    throw new PlaybookError('INTERNAL', {
      message: 'A form field was rendered outside SchemaForm.',
    });
  return ctx;
}

const RICH_TEXT_HINT =
  'You can use simple formatting: **bold**, lists starting with -, headings with #.';
const FORMULA_HINT = 'A calculation using the names of other values, for example revenue - costs.';
const PICK_FAILED = 'That could not be chosen. Try again.';

function collectIssues(
  error: PlaybookErrorShape | null | undefined,
  extra: readonly ValidationIssue[] | undefined,
): ValidationIssue[] {
  const out: ValidationIssue[] = [...(extra ?? [])];
  if (error?.details?.issues) out.push(...error.details.issues);
  else if (error?.field !== undefined)
    out.push({ field: error.field, code: 'invalid', message: error.message });
  return out;
}

function messages(issues: readonly ValidationIssue[]): string[] {
  return issues.map(issueMessage);
}

/**
 * An editable form generated from an entry type, for every metamodel field kind, with problems
 * shown beside the fields they name. What it hands back is tidied: empty values are left out.
 */
export function SchemaForm({
  type,
  units,
  industries,
  defaultValue,
  onChange,
  onSubmit,
  error,
  issues: extraIssues,
  pickers = {},
  labels = {},
  richTextEditor,
  submitLabel = 'Save',
  secondaryActions,
  disabled = false,
  className,
}: SchemaFormProps) {
  const formId = useId();
  const [data, setData] = useState<Data>(() => defaultValue ?? {});
  const dataRef = useRef(data);
  const [submitting, setSubmitting] = useState(false);
  const issues = useMemo(() => collectIssues(error, extraIssues), [error, extraIssues]);

  const update = useCallback(
    (path: readonly PathSegment[], value: unknown) => {
      const next = setIn(dataRef.current, path, value) as Data;
      dataRef.current = next;
      setData(next);
      onChange?.(tidyData(type.fields, next));
    },
    [onChange, type.fields],
  );

  const idFor = useCallback(
    (path: readonly PathSegment[]) =>
      `${formId.replace(/[^a-zA-Z0-9_-]/g, '')}-field-${path.join('-')}`,
    [formId],
  );

  const ctx = useMemo<FormContext>(
    () => ({ idFor, units, industries, pickers, labels, richTextEditor, disabled, update }),
    [idFor, units, industries, pickers, labels, richTextEditor, disabled, update],
  );

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = tidyData(type.fields, dataRef.current);
    dataRef.current = value;
    setData(value);
    if (!onSubmit) return;
    setSubmitting(true);
    try {
      await onSubmit(value);
    } finally {
      setSubmitting(false);
    }
  };

  const summaryError: PlaybookErrorShape | null =
    error ??
    (issues.length > 0
      ? {
          code: 'VALIDATION_FAILED',
          message: 'Some information is missing or not valid.',
          details: { issues },
        }
      : null);

  return (
    <Context.Provider value={ctx}>
      <form noValidate onSubmit={handleSubmit} className={cn('space-y-5', className)}>
        {summaryError ? (
          <ErrorMessage
            error={summaryError}
            fieldLabel={(pointer) => locateField(type.fields, data, pointer).label}
            fieldHref={(pointer) => {
              const located = locateField(type.fields, data, pointer);
              return located.path.length > 0 ? `#${idFor(located.path)}` : undefined;
            }}
          />
        ) : null}
        <div className="space-y-5">
          {type.fields.map((field) => (
            <FieldRenderer
              key={field.key}
              field={field}
              path={[field.key]}
              value={data[field.key]}
              issues={issuesUnder(issues, toPointer([field.key]))}
            />
          ))}
        </div>
        {onSubmit || secondaryActions ? (
          <div className="flex items-center gap-2 border-t border-line pt-4">
            {onSubmit ? (
              <Button type="submit" variant="primary" disabled={disabled || submitting}>
                {submitLabel}
              </Button>
            ) : null}
            {secondaryActions}
          </div>
        ) : null}
      </form>
    </Context.Provider>
  );
}

interface RendererProps {
  field: FieldDefinition;
  path: readonly PathSegment[];
  value: unknown;
  /** Every issue under this field's pointer. */
  issues: readonly ValidationIssue[];
}

function FieldRenderer(props: RendererProps) {
  const { field } = props;
  if (field.many) {
    if (field.kind === 'choice') return <ChoiceListControl {...props} field={field} />;
    if (field.kind === 'reference' || field.kind === 'dataSource' || field.kind === 'file')
      return <PickedListControl {...props} field={field} />;
    return <ListControl {...props} />;
  }
  return <SingleControl {...props} label={field.label} labelHidden={false} />;
}

interface SingleProps extends RendererProps {
  label: string;
  labelHidden: boolean;
}

function SingleControl(props: SingleProps) {
  const { field } = props;
  switch (field.kind) {
    case 'text':
    case 'richText':
    case 'formula':
      return <TextControl {...props} field={field} />;
    case 'number':
      return <NumberControl {...props} field={field} />;
    case 'boolean':
      return <BooleanControl {...props} />;
    case 'date':
      return <DateControl {...props} />;
    case 'datetime':
      return <DateTimeControl {...props} />;
    case 'choice':
      return <ChoiceControl {...props} field={field} />;
    case 'quantity':
      return <QuantityControl {...props} field={field} />;
    case 'unit':
      return <UnitControl {...props} field={field} />;
    case 'industry':
      return <IndustryControl {...props} />;
    case 'reference':
      return <ReferenceControl {...props} field={field} />;
    case 'dataSource':
      return <DataSourceControl {...props} field={field} />;
    case 'file':
      return <FileControl {...props} field={field} />;
    case 'automationSpec':
      return <AutomationSpecControl {...props} field={field} />;
    case 'group':
      return <GroupControl {...props} field={field} />;
  }
}

/** Label, hint and issues around a single control; the label is hidden inside lists. */
function Labelled({
  id,
  label,
  labelHidden,
  hint,
  required,
  issues,
  children,
}: {
  id: string;
  label: string;
  labelHidden: boolean;
  hint: string | undefined;
  required: boolean | undefined;
  issues: string[];
  children: ReactNode;
}) {
  if (labelHidden)
    return (
      <div className="min-w-0 flex-1">
        {children}
        <FieldIssues id={id} issues={issues} />
      </div>
    );
  return (
    <Field id={id} label={label} hint={hint} required={required} issues={issues}>
      {children}
    </Field>
  );
}

function useControl(props: SingleProps) {
  const ctx = useForm();
  const id = ctx.idFor(props.path);
  const hint = props.labelHidden ? undefined : props.field.description;
  const issueMessages = messages(props.issues);
  const aria = {
    id,
    'aria-describedby':
      describedBy(id, { hint: !!hint, issues: issueMessages.length > 0 }) || undefined,
    ...(props.labelHidden ? { 'aria-label': props.label } : {}),
    ...(props.field.required && !props.labelHidden ? { 'aria-required': true } : {}),
  };
  return {
    ctx,
    id,
    hint,
    issueMessages,
    aria,
    invalid: issueMessages.length > 0,
    set: (value: unknown) => ctx.update(props.path, value),
  };
}

function asString(value: unknown): string {
  if (value === undefined || value === null) return '';
  return typeof value === 'string' ? value : String(value);
}

function TextControl(
  props: SingleProps & {
    field: Extract<FieldDefinition, { kind: 'text' | 'richText' | 'formula' }>;
  },
) {
  const { ctx, id, hint, issueMessages, aria, invalid, set } = useControl(props);
  const { field } = props;
  const fieldHint =
    hint ??
    (props.labelHidden
      ? undefined
      : field.kind === 'richText'
        ? RICH_TEXT_HINT
        : field.kind === 'formula'
          ? FORMULA_HINT
          : undefined);
  const value = asString(props.value);
  const onChange = (e: { target: { value: string } }) => set(e.target.value);
  const ariaWithHint = {
    ...aria,
    'aria-describedby':
      describedBy(id, { hint: !!fieldHint, issues: issueMessages.length > 0 }) || undefined,
  };
  const RichTextEditor = ctx.richTextEditor;
  let control: ReactNode;
  if (field.kind === 'richText' && RichTextEditor)
    control = (
      <RichTextEditor
        id={id}
        value={value}
        onChange={set}
        invalid={invalid}
        disabled={ctx.disabled}
        {...(ariaWithHint['aria-describedby']
          ? { 'aria-describedby': ariaWithHint['aria-describedby'] }
          : {})}
        {...(props.labelHidden ? { 'aria-label': props.label } : {})}
      />
    );
  else if (field.kind === 'text' && !field.multiline)
    control = (
      <Input
        {...ariaWithHint}
        type="text"
        value={value}
        onChange={onChange}
        maxLength={field.maxLength ?? LIMITS.textMaxLengthDefault}
        invalid={invalid}
        disabled={ctx.disabled}
        className="max-w-2xl"
      />
    );
  else
    control = (
      <Textarea
        {...ariaWithHint}
        value={value}
        onChange={onChange}
        rows={field.kind === 'richText' ? 6 : field.kind === 'formula' ? 2 : 3}
        className={cn(field.kind === 'formula' && 'font-mono text-sm')}
        invalid={invalid}
        disabled={ctx.disabled}
      />
    );
  return (
    <Labelled
      id={id}
      label={props.label}
      labelHidden={props.labelHidden}
      hint={fieldHint}
      required={field.required}
      issues={issueMessages}
    >
      {control}
    </Labelled>
  );
}

function NumberControl(
  props: SingleProps & { field: Extract<FieldDefinition, { kind: 'number' }> },
) {
  const { ctx, id, hint, issueMessages, aria, invalid, set } = useControl(props);
  const { field } = props;
  return (
    <Labelled
      id={id}
      label={props.label}
      labelHidden={props.labelHidden}
      hint={hint}
      required={field.required}
      issues={issueMessages}
    >
      <Input
        {...aria}
        type="number"
        inputMode="decimal"
        step={field.integer ? 1 : 'any'}
        {...(field.minimum !== undefined ? { min: field.minimum } : {})}
        {...(field.maximum !== undefined ? { max: field.maximum } : {})}
        value={asString(props.value)}
        onChange={(e) => set(e.target.value === '' ? undefined : Number(e.target.value))}
        invalid={invalid}
        disabled={ctx.disabled}
        className="max-w-48 tabular-nums"
      />
    </Labelled>
  );
}

function DateControl(props: SingleProps) {
  const { ctx, id, hint, issueMessages, aria, invalid, set } = useControl(props);
  return (
    <Labelled
      id={id}
      label={props.label}
      labelHidden={props.labelHidden}
      hint={hint}
      required={props.field.required}
      issues={issueMessages}
    >
      <Input
        {...aria}
        type="date"
        value={asString(props.value)}
        onChange={(e) => set(e.target.value || undefined)}
        invalid={invalid}
        disabled={ctx.disabled}
        className="max-w-48"
      />
    </Labelled>
  );
}

function DateTimeControl(props: SingleProps) {
  const { ctx, id, hint, issueMessages, aria, invalid, set } = useControl(props);
  const value = typeof props.value === 'string' ? toLocalDateTimeInput(props.value) : '';
  return (
    <Labelled
      id={id}
      label={props.label}
      labelHidden={props.labelHidden}
      hint={hint}
      required={props.field.required}
      issues={issueMessages}
    >
      <Input
        {...aria}
        type="datetime-local"
        step={1}
        value={value}
        onChange={(e) => set(fromLocalDateTimeInput(e.target.value))}
        invalid={invalid}
        disabled={ctx.disabled}
        className="max-w-64"
      />
    </Labelled>
  );
}

function UnknownOption({ value, known }: { value: unknown; known: boolean }) {
  if (known || value === undefined || value === '') return null;
  return <option value={asString(value)}>{`Not recognised (${asString(value)})`}</option>;
}

function ChoiceControl(
  props: SingleProps & { field: Extract<FieldDefinition, { kind: 'choice' }> },
) {
  const { ctx, id, hint, issueMessages, aria, invalid, set } = useControl(props);
  const { field } = props;
  const value = asString(props.value);
  return (
    <Labelled
      id={id}
      label={props.label}
      labelHidden={props.labelHidden}
      hint={hint}
      required={field.required}
      issues={issueMessages}
    >
      <Select
        {...aria}
        value={value}
        onChange={(e) => set(e.target.value || undefined)}
        invalid={invalid}
        disabled={ctx.disabled}
        className="max-w-md"
      >
        <option value="">Choose…</option>
        {field.options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
        <UnknownOption value={props.value} known={field.options.some((o) => o.value === value)} />
      </Select>
    </Labelled>
  );
}

function unitOptions(units: UnitsRegistry, dimension: string | undefined, current: string) {
  const list = units.units.filter((u) => !dimension || u.dimension === dimension);
  const groups = dimension
    ? null
    : units.dimensions.map((d) => ({
        label: d.label,
        units: list.filter((u) => u.dimension === d.id),
      }));
  const option = (u: UnitsRegistry['units'][number]) => (
    <option key={u.code} value={u.code}>
      {u.symbol && u.symbol !== u.code ? `${u.label} (${u.symbol})` : u.label}
    </option>
  );
  return (
    <>
      <option value="">Choose…</option>
      {groups
        ? groups.map((g) => (
            <optgroup key={g.label} label={g.label}>
              {g.units.map(option)}
            </optgroup>
          ))
        : list.map(option)}
      <UnknownOption value={current} known={list.some((u) => u.code === current)} />
    </>
  );
}

function UnitControl(props: SingleProps & { field: Extract<FieldDefinition, { kind: 'unit' }> }) {
  const { ctx, id, hint, issueMessages, aria, invalid, set } = useControl(props);
  const value = asString(props.value);
  return (
    <Labelled
      id={id}
      label={props.label}
      labelHidden={props.labelHidden}
      hint={hint}
      required={props.field.required}
      issues={issueMessages}
    >
      <Select
        {...aria}
        value={value}
        onChange={(e) => set(e.target.value || undefined)}
        invalid={invalid}
        disabled={ctx.disabled}
        className="max-w-xs"
      >
        {unitOptions(ctx.units, props.field.dimension, value)}
      </Select>
    </Labelled>
  );
}

function IndustryControl(props: SingleProps) {
  const { ctx, id, hint, issueMessages, aria, invalid, set } = useControl(props);
  const value = asString(props.value);
  const all = ctx.industries.industries;
  const tops = all.filter((i) => !i.parent);
  return (
    <Labelled
      id={id}
      label={props.label}
      labelHidden={props.labelHidden}
      hint={hint}
      required={props.field.required}
      issues={issueMessages}
    >
      <Select
        {...aria}
        value={value}
        onChange={(e) => set(e.target.value || undefined)}
        invalid={invalid}
        disabled={ctx.disabled}
        className="max-w-md"
      >
        <option value="">Choose…</option>
        {tops.map((top) => (
          <optgroup key={top.code} label={top.label}>
            <option value={top.code}>{`${top.label}, all`}</option>
            {all
              .filter((i) => i.parent === top.code)
              .map((i) => (
                <option key={i.code} value={i.code}>
                  {i.label}
                </option>
              ))}
          </optgroup>
        ))}
        <UnknownOption value={props.value} known={all.some((i) => i.code === value)} />
      </Select>
    </Labelled>
  );
}

function BooleanControl(props: SingleProps) {
  const { ctx, id, hint, issueMessages, set } = useControl(props);
  const value = props.value === true ? 'yes' : props.value === false ? 'no' : undefined;
  return (
    <Fieldset
      id={id}
      legend={props.label}
      legendHidden={props.labelHidden}
      hint={hint}
      required={props.field.required}
      issues={issueMessages}
    >
      <RadioGroup
        name={id}
        value={value}
        options={[
          { value: 'yes', label: 'Yes' },
          { value: 'no', label: 'No' },
        ]}
        onChange={(v) => set(v === 'yes')}
        invalid={issueMessages.length > 0}
        disabled={ctx.disabled}
      />
    </Fieldset>
  );
}

function QuantityControl(
  props: SingleProps & { field: Extract<FieldDefinition, { kind: 'quantity' }> },
) {
  const { ctx, id, hint, issueMessages, set } = useControl(props);
  const { field } = props;
  const current =
    props.value && typeof props.value === 'object' && !Array.isArray(props.value)
      ? (props.value as Record<string, unknown>)
      : {};
  const unit = asString(current.unit);
  const invalid = issueMessages.length > 0;
  return (
    <Fieldset
      id={id}
      legend={props.label}
      legendHidden={props.labelHidden}
      hint={hint}
      required={field.required}
      issues={issueMessages}
    >
      <div className="flex max-w-md gap-2">
        <Input
          aria-label="Amount"
          type="number"
          inputMode="decimal"
          step="any"
          {...(field.minimum !== undefined ? { min: field.minimum } : {})}
          {...(field.maximum !== undefined ? { max: field.maximum } : {})}
          value={asString(current.value)}
          onChange={(e) =>
            set({
              ...current,
              value: e.target.value === '' ? undefined : Number(e.target.value),
            })
          }
          invalid={invalid}
          disabled={ctx.disabled}
          className="w-40 tabular-nums"
        />
        <Select
          aria-label="Unit"
          value={unit}
          onChange={(e) => set({ ...current, unit: e.target.value || undefined })}
          invalid={invalid}
          disabled={ctx.disabled}
          className="flex-1"
        >
          {unitOptions(ctx.units, field.dimension, unit)}
        </Select>
      </div>
    </Fieldset>
  );
}

/** Runs a picker, reporting a failure beside the field rather than failing silently. */
function usePick() {
  const [failed, setFailed] = useState(false);
  const pick = async <T,>(run: () => Promise<T | null | undefined>, apply: (value: T) => void) => {
    setFailed(false);
    try {
      const result = await run();
      if (result !== null && result !== undefined) apply(result);
    } catch {
      setFailed(true);
    }
  };
  return { failed, pick };
}

function referenceText(ctx: FormContext, field: ReferenceField, value: unknown): string {
  if (!value || typeof value !== 'object') return 'Nothing chosen';
  return ctx.labels.reference?.(value as ReferenceValue, field) ?? 'An entry in this repository';
}

function dataSourceText(ctx: FormContext, field: DataSourceField, value: unknown): string {
  if (!value || typeof value !== 'object') return 'Nothing linked';
  const v = value as DataSourceValue;
  const custom = ctx.labels.dataSource?.(v, field);
  if (custom) return custom;
  switch (v.kind) {
    case 'brain-entry':
      return `An entry in your ${TERMS.brain.label}`;
    case 'dataset-column':
      return `The "${v.column}" column of a dataset`;
    case 'connector-tool':
      return `Information from a ${TERMS.connection.label.toLowerCase()}`;
    default:
      return 'Linked company data';
  }
}

function fileText(value: unknown): string {
  if (!value || typeof value !== 'object') return 'No file chosen';
  const name = (value as Partial<FileValue>).name;
  return typeof name === 'string' && name ? name : 'A file';
}

interface PickedProps {
  id: string;
  label: string;
  labelHidden: boolean;
  hint: string | undefined;
  required: boolean | undefined;
  issues: string[];
  text: string;
  hasValue: boolean;
  chooseLabel: string;
  unavailable: string;
  onChoose: (() => void) | undefined;
  onRemove: () => void;
  disabled: boolean;
}

function Picked({
  id,
  label,
  labelHidden,
  hint,
  required,
  issues,
  text,
  hasValue,
  chooseLabel,
  unavailable,
  onChoose,
  onRemove,
  disabled,
}: PickedProps) {
  return (
    <Fieldset
      id={id}
      legend={label}
      legendHidden={labelHidden}
      hint={hint ?? (onChoose ? undefined : unavailable)}
      required={required}
      issues={issues}
    >
      <div className="flex max-w-2xl flex-wrap items-center gap-2">
        <span
          className={cn(
            'min-h-8 min-w-0 flex-1 truncate rounded-md border border-line bg-surface-muted px-2.5 py-1.5 text-base',
            hasValue ? 'text-ink' : 'text-ink-muted',
          )}
        >
          {text}
        </span>
        <Button size="md" onClick={onChoose} disabled={disabled || !onChoose}>
          {hasValue ? 'Change' : chooseLabel}
        </Button>
        {hasValue ? (
          <Button
            variant="quiet"
            onClick={onRemove}
            disabled={disabled}
            aria-label={`Remove ${label}`}
          >
            Remove
          </Button>
        ) : null}
      </div>
    </Fieldset>
  );
}

function ReferenceControl(
  props: SingleProps & { field: Extract<FieldDefinition, { kind: 'reference' }> },
) {
  const { ctx, id, hint, issueMessages, set } = useControl(props);
  const { failed, pick } = usePick();
  const picker = ctx.pickers.reference;
  return (
    <Picked
      id={id}
      label={props.label}
      labelHidden={props.labelHidden}
      hint={hint}
      required={props.field.required}
      issues={failed ? [...issueMessages, PICK_FAILED] : issueMessages}
      text={referenceText(ctx, props.field, props.value)}
      hasValue={!!props.value}
      chooseLabel="Choose entry"
      unavailable="Choosing entries is not available here."
      onChoose={
        picker
          ? () => void pick(() => picker(props.field, props.value as ReferenceValue), set)
          : undefined
      }
      onRemove={() => set(undefined)}
      disabled={ctx.disabled}
    />
  );
}

function DataSourceControl(
  props: SingleProps & { field: Extract<FieldDefinition, { kind: 'dataSource' }> },
) {
  const { ctx, id, hint, issueMessages, set } = useControl(props);
  const { failed, pick } = usePick();
  const picker = ctx.pickers.dataSource;
  return (
    <Picked
      id={id}
      label={props.label}
      labelHidden={props.labelHidden}
      hint={hint}
      required={props.field.required}
      issues={failed ? [...issueMessages, PICK_FAILED] : issueMessages}
      text={dataSourceText(ctx, props.field, props.value)}
      hasValue={!!props.value}
      chooseLabel="Link data"
      unavailable="Linking company data is not available here."
      onChoose={
        picker
          ? () => void pick(() => picker(props.field, props.value as DataSourceValue), set)
          : undefined
      }
      onRemove={() => set(undefined)}
      disabled={ctx.disabled}
    />
  );
}

function FileControl(props: SingleProps & { field: Extract<FieldDefinition, { kind: 'file' }> }) {
  const { ctx, id, hint, issueMessages, set } = useControl(props);
  const { failed, pick } = usePick();
  const picker = ctx.pickers.file;
  return (
    <Picked
      id={id}
      label={props.label}
      labelHidden={props.labelHidden}
      hint={hint}
      required={props.field.required}
      issues={failed ? [...issueMessages, PICK_FAILED] : issueMessages}
      text={fileText(props.value)}
      hasValue={!!props.value}
      chooseLabel="Choose file"
      unavailable="Adding files is not available here."
      onChoose={
        picker
          ? () => void pick(() => picker(props.field, props.value as FileValue), set)
          : undefined
      }
      onRemove={() => set(undefined)}
      disabled={ctx.disabled}
    />
  );
}

function AutomationSpecControl(
  props: SingleProps & { field: Extract<FieldDefinition, { kind: 'automationSpec' }> },
) {
  const { ctx, id, hint, issueMessages, set } = useControl(props);
  const { failed, pick } = usePick();
  const editor = ctx.pickers.automationSpec;
  const hasValue = !!props.value;
  return (
    <Fieldset
      id={id}
      legend={props.label}
      legendHidden={props.labelHidden}
      hint={hint ?? (editor ? undefined : 'The workflow editor is not available here.')}
      required={props.field.required}
      issues={failed ? [...issueMessages, PICK_FAILED] : issueMessages}
    >
      <div className="max-w-2xl space-y-2">
        <AutomationSummary spec={props.value} />
        <Button
          onClick={
            editor ? () => void pick(() => editor(props.field, props.value), set) : undefined
          }
          disabled={ctx.disabled || !editor}
        >
          {hasValue ? 'Edit workflow' : 'Create workflow'}
        </Button>
      </div>
    </Fieldset>
  );
}

function GroupControl(props: SingleProps & { field: Extract<FieldDefinition, { kind: 'group' }> }) {
  const { id, hint } = useControl(props);
  const { field, path } = props;
  const value =
    props.value && typeof props.value === 'object' && !Array.isArray(props.value)
      ? (props.value as Record<string, unknown>)
      : {};
  const childPointers = field.fields.map((f) => toPointer([...path, f.key]));
  return (
    <Fieldset
      id={id}
      legend={props.label}
      legendHidden={props.labelHidden}
      hint={hint}
      required={field.required}
      issues={messages(ownIssues(props.issues, childPointers))}
      boxed
    >
      <div className="space-y-4 pt-1">
        {field.fields.map((sub) => (
          <FieldRenderer
            key={sub.key}
            field={sub}
            path={[...path, sub.key]}
            value={value[sub.key]}
            issues={issuesUnder(props.issues, toPointer([...path, sub.key]))}
          />
        ))}
      </div>
    </Fieldset>
  );
}

function listOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function maxItemsOf(field: FieldDefinition): number {
  return field.maxItems ?? LIMITS.listMaxItemsDefault;
}

function ListControl({ field, path, value, issues }: RendererProps) {
  const ctx = useForm();
  const id = ctx.idFor(path);
  const items = listOf(value);
  const itemPointers = items.map((_, i) => toPointer([...path, i]));
  const full = items.length >= maxItemsOf(field);
  const isGroup = field.kind === 'group';
  const add = () => ctx.update(path, [...items, isGroup ? {} : undefined]);
  const remove = (index: number) =>
    ctx.update(
      path,
      items.filter((_, i) => i !== index),
    );
  return (
    <Fieldset
      id={id}
      legend={field.label}
      hint={field.description}
      required={field.required}
      issues={messages(ownIssues(issues, itemPointers))}
    >
      {items.length === 0 ? <p className="text-sm text-ink-muted">None added yet.</p> : null}
      <ol className="space-y-2">
        {items.map((item, index) => (
          <li key={index} className="flex items-start gap-2">
            <div className="min-w-0 flex-1">
              <SingleControl
                field={field}
                path={[...path, index]}
                value={item}
                issues={issuesUnder(issues, itemPointers[index] ?? '')}
                label={`${field.label}, item ${index + 1}`}
                labelHidden={!isGroup}
              />
            </div>
            <Button
              variant="quiet"
              size="md"
              onClick={() => remove(index)}
              disabled={ctx.disabled}
              aria-label={`Remove ${field.label}, item ${index + 1}`}
              className={cn(isGroup && 'mt-7')}
            >
              <Trash aria-hidden />
            </Button>
          </li>
        ))}
      </ol>
      <Button
        size="sm"
        onClick={add}
        disabled={ctx.disabled || full}
        aria-label={`Add to ${field.label}`}
        className="mt-1"
      >
        <Plus aria-hidden />
        Add
      </Button>
    </Fieldset>
  );
}

function ChoiceListControl({
  field,
  path,
  value,
  issues,
}: RendererProps & { field: Extract<FieldDefinition, { kind: 'choice' }> }) {
  const ctx = useForm();
  const id = ctx.idFor(path);
  const selected = listOf(value).map(asString);
  const toggle = (optionValue: string, on: boolean) => {
    const known = field.options
      .map((o) => o.value)
      .filter((v) => (v === optionValue ? on : selected.includes(v)));
    const unknown = selected.filter((v) => !field.options.some((o) => o.value === v));
    ctx.update(path, [...known, ...unknown]);
  };
  return (
    <Fieldset
      id={id}
      legend={field.label}
      hint={field.description}
      required={field.required}
      issues={messages(issues)}
    >
      <div className="flex flex-col gap-1.5">
        {field.options.map((o) => (
          <label key={o.value} className="inline-flex items-center gap-2 text-base">
            <input
              type="checkbox"
              className="size-4 accent-accent"
              checked={selected.includes(o.value)}
              onChange={(e) => toggle(o.value, e.target.checked)}
              disabled={ctx.disabled}
            />
            <span>{o.label}</span>
          </label>
        ))}
      </div>
    </Fieldset>
  );
}

function PickedListControl({
  field,
  path,
  value,
  issues,
}: RendererProps & { field: ReferenceField | DataSourceField | FileField }) {
  const ctx = useForm();
  const id = ctx.idFor(path);
  const { failed, pick } = usePick();
  const items = listOf(value);
  const itemPointers = items.map((_, i) => toPointer([...path, i]));
  const full = items.length >= maxItemsOf(field);
  const append = (picked: unknown) => ctx.update(path, [...items, picked]);
  let onAdd: (() => void) | undefined;
  let text: (item: unknown) => string;
  let unavailable: string;
  if (field.kind === 'reference') {
    const picker = ctx.pickers.reference;
    onAdd = picker ? () => void pick(() => picker(field, undefined), append) : undefined;
    text = (item) => referenceText(ctx, field, item);
    unavailable = 'Choosing entries is not available here.';
  } else if (field.kind === 'dataSource') {
    const picker = ctx.pickers.dataSource;
    onAdd = picker ? () => void pick(() => picker(field, undefined), append) : undefined;
    text = (item) => dataSourceText(ctx, field, item);
    unavailable = 'Linking company data is not available here.';
  } else {
    const picker = ctx.pickers.file;
    onAdd = picker ? () => void pick(() => picker(field, undefined), append) : undefined;
    text = fileText;
    unavailable = 'Adding files is not available here.';
  }
  const ownMessages = messages(ownIssues(issues, itemPointers));
  return (
    <Fieldset
      id={id}
      legend={field.label}
      hint={field.description ?? (onAdd ? undefined : unavailable)}
      required={field.required}
      issues={failed ? [...ownMessages, PICK_FAILED] : ownMessages}
    >
      {items.length === 0 ? <p className="text-sm text-ink-muted">None added yet.</p> : null}
      <ol className="space-y-1.5">
        {items.map((item, index) => {
          const itemId = ctx.idFor([...path, index]);
          const itemIssues = messages(issuesUnder(issues, itemPointers[index] ?? ''));
          return (
            <li key={index} id={itemId} className="max-w-2xl">
              <div className="flex items-center gap-2">
                <span className="min-h-8 min-w-0 flex-1 truncate rounded-md border border-line bg-surface-muted px-2.5 py-1.5 text-base text-ink">
                  {text(item)}
                </span>
                <Button
                  variant="quiet"
                  onClick={() =>
                    ctx.update(
                      path,
                      items.filter((_, i) => i !== index),
                    )
                  }
                  disabled={ctx.disabled}
                  aria-label={`Remove ${field.label}, item ${index + 1}`}
                >
                  <Trash aria-hidden />
                </Button>
              </div>
              <FieldIssues id={itemId} issues={itemIssues} />
            </li>
          );
        })}
      </ol>
      <Button
        size="sm"
        onClick={onAdd}
        disabled={ctx.disabled || full || !onAdd}
        aria-label={`Add to ${field.label}`}
        className="mt-1"
      >
        <Plus aria-hidden />
        Add
      </Button>
    </Fieldset>
  );
}
