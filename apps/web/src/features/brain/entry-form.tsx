'use client';

/**
 * Writes one Company Brain fact: the form generated from its type, then what it rests on (its
 * basis) and where it comes from (its sources). Problems appear beside the fields and controls
 * they belong to, and nothing is stored until they are fixed.
 */
import {
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
  useTransition,
  type FormEvent,
} from 'react';
import { useRouter } from 'next/navigation';
import type {
  Basis,
  DataSourceField,
  DataSourceValue,
  EntryTypeDefinition,
  FileField,
  FileValue,
  PlaybookErrorShape,
  IndustryList,
  ReferenceField,
  ReferenceValue,
  UnitsRegistry,
} from '@playbook/contracts';
import {
  Button,
  ButtonLink,
  Checkbox,
  Dialog,
  ErrorMessage,
  Field,
  Fieldset,
  Input,
  RadioGroup,
  SchemaForm,
  Select,
  issueMessage,
  tidyData,
  type SchemaFormLabels,
  type SchemaFormPickers,
} from '../../ui';
import { MarkdownEditor } from '../repository/rich-text-editor';
import { saveBrainEntryAction, uploadDocumentAction } from './actions';
import { BRAIN_BASIS_OPTIONS, NEW_FACT_BASIS, splitIssues } from './labels';

/** Another fact in the Company Brain, which a reference field can point at. */
export interface FactOption {
  id: string;
  typeId: string;
  typeLabel: string;
  title: string;
}

/** A choice in a drop-down: its value and what it says. */
export interface Choice {
  value: string;
  label: string;
}

/** A group of choices under a heading. */
export interface ChoiceGroup {
  label: string;
  choices: Choice[];
}

/** Company data a data-source field can link to, by the kind of link. */
export interface DataChoices {
  datasetColumns: (Choice & { datasetId: string; column: string })[];
  connectorTools: (Choice & { connectionId: string; toolId: string })[];
}

export interface BrainEntryFormProps {
  type: EntryTypeDefinition;
  units: UnitsRegistry;
  industries: IndustryList;
  /** Left out for a new fact. */
  entryId?: string;
  defaultValue?: Record<string, unknown>;
  /** What the fact rests on now; a new fact starts as an assumption. */
  basis?: Basis;
  /** The fact's current sources, by their position, as the reader sees them. */
  existingSources?: readonly Choice[];
  /** Other facts, for reference fields. */
  facts: readonly FactOption[];
  /** Datasets and their columns a fact can rest on. */
  datasetSources: readonly ChoiceGroup[];
  /** Connected apps' tools a fact can rest on. */
  connectionSources: readonly Choice[];
  /** Documents already uploaded, newest first, which a fact can rest on. */
  documentSources?: readonly Choice[];
  data: DataChoices;
  /** The organisation's industry is set from the profile too (onboarding). */
  setup?: boolean;
  submitLabel: string;
  cancelHref: string;
  /** Where to go once saved: the fact itself, unless given. */
  doneHref?: string;
}

interface PendingPick<F, V> {
  field: F;
  resolve: (value: V | null | undefined) => void;
}

function matches(field: ReferenceField, option: FactOption): boolean {
  return field.targetTypes.includes('*') || field.targetTypes.includes(option.typeId);
}

/** Chooses another fact for a reference field. */
function FactPicker({
  pending,
  facts,
  onClose,
}: {
  pending: PendingPick<ReferenceField, ReferenceValue> | null;
  facts: readonly FactOption[];
  onClose: (value: ReferenceValue | undefined) => void;
}) {
  const choices = pending ? facts.filter((f) => matches(pending.field, f)) : [];
  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) onClose(undefined);
      }}
      title={pending ? `Choose: ${pending.field.label}` : 'Choose a fact'}
      description="Facts in your Company Brain that this field can point to."
    >
      {choices.length === 0 ? (
        <p className="text-base text-ink-muted">
          There is no suitable fact in your Company Brain yet. Add one first, then come back to
          choose it.
        </p>
      ) : (
        <ul className="divide-y divide-line">
          {choices.map((option) => (
            <li key={option.id} className="flex items-center justify-between gap-3 py-2">
              <div className="min-w-0">
                <div className="truncate font-medium text-ink" data-user-content>
                  {option.title}
                </div>
                <div className="text-sm text-ink-muted">{option.typeLabel}</div>
              </div>
              <Button size="sm" onClick={() => onClose({ entryId: option.id })}>
                Choose
              </Button>
            </li>
          ))}
        </ul>
      )}
    </Dialog>
  );
}

/** Chooses the company data a data-source field links to. */
function DataPicker({
  pending,
  data,
  facts,
  onClose,
}: {
  pending: PendingPick<DataSourceField, DataSourceValue> | null;
  data: DataChoices;
  facts: readonly FactOption[];
  onClose: (value: DataSourceValue | undefined) => void;
}) {
  const id = useId();
  const [choice, setChoice] = useState('');
  const options: { value: string; label: string; group: string; link: DataSourceValue }[] = [
    ...data.datasetColumns.map((c) => ({
      value: `d:${c.value}`,
      label: c.label,
      group: 'Dataset columns',
      link: { kind: 'dataset-column' as const, datasetId: c.datasetId, column: c.column },
    })),
    ...data.connectorTools.map((c) => ({
      value: `c:${c.value}`,
      label: c.label,
      group: 'Connected apps',
      link: { kind: 'connector-tool' as const, connectionId: c.connectionId, toolId: c.toolId },
    })),
    ...facts.map((f) => ({
      value: `b:${f.id}`,
      label: `${f.title} (${f.typeLabel})`,
      group: 'Company Brain',
      link: { kind: 'brain-entry' as const, entryId: f.id },
    })),
  ];
  const groups = [...new Set(options.map((o) => o.group))];
  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) onClose(undefined);
      }}
      title={pending ? `Link: ${pending.field.label}` : 'Link company data'}
      description="Where this value comes from in your own data."
    >
      {options.length === 0 ? (
        <p className="text-base text-ink-muted">
          There is no company data to link yet. Upload a dataset or connect an app first.
        </p>
      ) : (
        <div className="space-y-4">
          <Field id={`${id}-data`} label="Company data">
            <Select id={`${id}-data`} value={choice} onChange={(e) => setChoice(e.target.value)}>
              <option value="">Choose…</option>
              {groups.map((group) => (
                <optgroup key={group} label={group}>
                  {options
                    .filter((o) => o.group === group)
                    .map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                </optgroup>
              ))}
            </Select>
          </Field>
          <Button
            variant="primary"
            disabled={!choice}
            onClick={() => onClose(options.find((o) => o.value === choice)?.link)}
          >
            Link
          </Button>
        </div>
      )}
    </Dialog>
  );
}

/** Uploads a document for a file field. */
function DocumentPicker({
  pending,
  onClose,
}: {
  pending: PendingPick<FileField, FileValue> | null;
  onClose: (value: FileValue | undefined) => void;
}) {
  const id = useId();
  const [error, setError] = useState<PlaybookErrorShape | null>(null);
  const [uploading, startUpload] = useTransition();
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    event.stopPropagation();
    const form = new FormData(event.currentTarget);
    setError(null);
    startUpload(async () => {
      const result = await uploadDocumentAction(form);
      if (result.error) setError(result.error);
      else if (result.file) onClose(result.file);
    });
  };
  return (
    <Dialog
      open={pending !== null}
      onOpenChange={(open) => {
        if (!open) onClose(undefined);
      }}
      title={pending ? `Add: ${pending.field.label}` : 'Add a document'}
      description="A PDF, Word, text or Markdown file of up to 25 MB."
    >
      <form noValidate onSubmit={submit} className="space-y-4">
        <Field id={`${id}-document`} label="Document" issues={error ? [errorText(error)] : []}>
          <Input
            id={`${id}-document`}
            name="document"
            type="file"
            accept=".pdf,.docx,.txt,.md"
            invalid={error !== null}
          />
        </Field>
        <Button type="submit" variant="primary" disabled={uploading}>
          Upload
        </Button>
      </form>
    </Dialog>
  );
}

function errorText(error: PlaybookErrorShape): string {
  const issues = error.details?.issues ?? [];
  return issues.length > 0 ? issues.map(issueMessage).join(' ') : error.message;
}

/** Writes a Company Brain fact with its basis and sources, and applies it. */
export function BrainEntryForm({
  type,
  units,
  industries,
  entryId,
  defaultValue,
  basis: currentBasis,
  existingSources = [],
  facts,
  datasetSources,
  connectionSources,
  documentSources = [],
  data: dataChoices,
  setup,
  submitLabel,
  cancelHref,
  doneHref,
}: BrainEntryFormProps) {
  const id = useId();
  const router = useRouter();
  const [data, setData] = useState<Record<string, unknown>>(() =>
    tidyData(type.fields, defaultValue ?? {}),
  );
  const [basis, setBasis] = useState<Basis>(currentBasis ?? NEW_FACT_BASIS);
  const [error, setError] = useState<PlaybookErrorShape | null>(null);
  const [saving, startSaving] = useTransition();

  const [reference, setReference] = useState<PendingPick<ReferenceField, ReferenceValue> | null>(
    null,
  );
  const [dataSource, setDataSource] = useState<PendingPick<
    DataSourceField,
    DataSourceValue
  > | null>(null);
  const [file, setFile] = useState<PendingPick<FileField, FileValue> | null>(null);
  const referenceRef = useRef(reference);
  const dataSourceRef = useRef(dataSource);
  const fileRef = useRef(file);

  const pickers = useMemo<SchemaFormPickers>(
    () => ({
      reference: (field) =>
        new Promise((resolve) => {
          const pick = { field, resolve };
          referenceRef.current = pick;
          setReference(pick);
        }),
      dataSource: (field) =>
        new Promise((resolve) => {
          const pick = { field, resolve };
          dataSourceRef.current = pick;
          setDataSource(pick);
        }),
      file: (field) =>
        new Promise((resolve) => {
          const pick = { field, resolve };
          fileRef.current = pick;
          setFile(pick);
        }),
    }),
    [],
  );
  const titles = useMemo(() => Object.fromEntries(facts.map((f) => [f.id, f.title])), [facts]);
  const dataTitles = useMemo(
    () =>
      new Map<string, string>([
        ...dataChoices.datasetColumns.map(
          (c) => [`d:${c.datasetId}:${c.column}`, c.label] as const,
        ),
        ...dataChoices.connectorTools.map(
          (c) => [`c:${c.connectionId}:${c.toolId}`, c.label] as const,
        ),
      ]),
    [dataChoices],
  );
  const labels = useMemo<SchemaFormLabels>(
    () => ({
      reference: (value) => titles[value.entryId] ?? 'A fact no longer in your Company Brain',
      dataSource: (value) => {
        if (value.kind === 'dataset-column')
          return dataTitles.get(`d:${value.datasetId}:${value.column}`);
        if (value.kind === 'connector-tool')
          return dataTitles.get(`c:${value.connectionId}:${value.toolId}`);
        return titles[value.entryId];
      },
    }),
    [titles, dataTitles],
  );
  const closeReference = useCallback((value: ReferenceValue | undefined) => {
    referenceRef.current?.resolve(value);
    referenceRef.current = null;
    setReference(null);
  }, []);
  const closeDataSource = useCallback((value: DataSourceValue | undefined) => {
    dataSourceRef.current?.resolve(value);
    dataSourceRef.current = null;
    setDataSource(null);
  }, []);
  const closeFile = useCallback((value: FileValue | undefined) => {
    fileRef.current?.resolve(value);
    fileRef.current = null;
    setFile(null);
  }, []);

  const split = useMemo(() => splitIssues(error), [error]);
  const shownBeside = split.data.length + split.basis.length + split.sources.length;
  const formError: PlaybookErrorShape | null =
    error && (error.code !== 'VALIDATION_FAILED' || split.other.length > 0 || shownBeside === 0)
      ? split.other.length > 0
        ? { ...error, details: { ...error.details, issues: split.other } }
        : error
      : null;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    form.set('typeId', type.id);
    form.set('data', JSON.stringify(data));
    if (entryId) form.set('entryId', entryId);
    if (setup) form.set('setup', 'on');
    setError(null);
    startSaving(async () => {
      const result = await saveBrainEntryAction(form);
      if (result.error) {
        setError(result.error);
        return;
      }
      const target =
        doneHref ??
        `/company/entries/${encodeURIComponent(result.entryId ?? '')}?saved=${result.unchanged ? 'unchanged' : 'changed'}`;
      router.push(target);
      router.refresh();
    });
  };

  return (
    <div className="space-y-6">
      <SchemaForm
        type={type}
        units={units}
        industries={industries}
        {...(defaultValue ? { defaultValue } : {})}
        onChange={setData}
        issues={split.data}
        pickers={pickers}
        labels={labels}
        richTextEditor={MarkdownEditor}
        disabled={saving}
      />
      <form noValidate onSubmit={submit} className="space-y-5 border-t border-line pt-5">
        <Fieldset
          id={`${id}-basis`}
          legend="What this rests on"
          hint="Every fact in the Company Brain shows this as a badge."
          required
          issues={split.basis.map(issueMessage)}
        >
          <input type="hidden" name="basis" value={basis} />
          <RadioGroup
            name={`${id}-basis-choice`}
            value={basis}
            direction="column"
            options={BRAIN_BASIS_OPTIONS.map((o) => ({
              value: o.value,
              label: `${o.label}: ${o.description}`,
            }))}
            onChange={(value) => setBasis(value as Basis)}
            invalid={split.basis.length > 0}
            disabled={saving}
          />
        </Fieldset>

        <Fieldset
          id={`${id}-sources`}
          legend="Where this comes from"
          hint="Give at least one source, so everyone can see where it comes from and open it."
          required
          issues={split.sources.map(issueMessage)}
        >
          <div className="space-y-4">
            {existingSources.length > 0 ? (
              <div className="space-y-1.5">
                <p className="text-sm font-medium text-ink">Sources it has now</p>
                {existingSources.map((source) => (
                  <Checkbox
                    key={source.value}
                    id={`${id}-keep-${source.value}`}
                    name="keep"
                    value={source.value}
                    defaultChecked
                    label={`Keep: ${source.label}`}
                    disabled={saving}
                  />
                ))}
              </div>
            ) : null}
            <Checkbox
              id={`${id}-stated`}
              name="statedByMe"
              defaultChecked={existingSources.length === 0}
              label="I am stating this myself"
              disabled={saving}
            />
            <Field
              id={`${id}-document`}
              label="A document it comes from"
              hint="A PDF, Word, text or Markdown file of up to 25 MB."
            >
              <Input
                id={`${id}-document`}
                name="document"
                type="file"
                accept=".pdf,.docx,.txt,.md"
                disabled={saving}
              />
            </Field>
            {documentSources.length > 0 ? (
              <Field id={`${id}-uploaded-document`} label="A document you have already uploaded">
                <Select
                  id={`${id}-uploaded-document`}
                  name="uploadedDocument"
                  defaultValue=""
                  disabled={saving}
                >
                  <option value="">None</option>
                  {documentSources.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
            {datasetSources.length > 0 ? (
              <Field id={`${id}-dataset`} label="A dataset it comes from">
                <Select id={`${id}-dataset`} name="dataset" defaultValue="" disabled={saving}>
                  <option value="">None</option>
                  {datasetSources.map((group) => (
                    <optgroup key={group.label} label={group.label}>
                      {group.choices.map((c) => (
                        <option key={c.value} value={c.value}>
                          {c.label}
                        </option>
                      ))}
                    </optgroup>
                  ))}
                </Select>
              </Field>
            ) : null}
            {connectionSources.length > 0 ? (
              <Field id={`${id}-connection`} label="A connected app it comes from">
                <Select id={`${id}-connection`} name="connection" defaultValue="" disabled={saving}>
                  <option value="">None</option>
                  {connectionSources.map((c) => (
                    <option key={c.value} value={c.value}>
                      {c.label}
                    </option>
                  ))}
                </Select>
              </Field>
            ) : null}
            <div className="grid gap-3 sm:grid-cols-2">
              <Field id={`${id}-external-title`} label="An outside publication">
                <Input
                  id={`${id}-external-title`}
                  name="externalTitle"
                  placeholder="Its title"
                  disabled={saving}
                />
              </Field>
              <Field id={`${id}-external-url`} label="Its web address">
                <Input
                  id={`${id}-external-url`}
                  name="externalUrl"
                  type="url"
                  placeholder="https://"
                  disabled={saving}
                />
              </Field>
            </div>
          </div>
        </Fieldset>

        {formError ? <ErrorMessage error={formError} /> : null}
        <div className="flex items-center gap-2 border-t border-line pt-4">
          <Button type="submit" variant="primary" disabled={saving}>
            {submitLabel}
          </Button>
          <ButtonLink href={cancelHref} variant="quiet">
            Cancel
          </ButtonLink>
        </div>
      </form>
      <FactPicker
        pending={reference}
        facts={facts.filter((f) => f.id !== entryId)}
        onClose={closeReference}
      />
      <DataPicker
        pending={dataSource}
        data={dataChoices}
        facts={facts.filter((f) => f.id !== entryId)}
        onClose={closeDataSource}
      />
      <DocumentPicker pending={file} onClose={closeFile} />
    </div>
  );
}
