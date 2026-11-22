'use client';

/**
 * Uploading company data: a new dataset, whose columns the person checks before it is stored,
 * and a new version of a dataset. Problems appear beside the fields they belong to.
 */
import { startTransition, useActionState, useEffect, useId, useState, type FormEvent } from 'react';
import type { HubErrorShape, UnitsRegistry } from '@hub/contracts';
import type { DatasetColumn } from '@hub/core';
import {
  Button,
  ErrorMessage,
  Field,
  Input,
  Select,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  Textarea,
  issueMessage,
} from '../../ui';
import { FormFeedback } from '../identity/form-feedback';
import { EMPTY_FORM_STATE, type FormState } from '../identity/form-state';
import { useFormAction } from '../repository/use-form-action';
import {
  createDatasetAction,
  previewDatasetAction,
  uploadDatasetVersionAction,
  type PreviewState,
} from './data-actions';
import { COLUMN_KIND_LABELS, isColumnKind, type ColumnKind } from './labels';

const SPREADSHEET_TYPES = '.csv,.xlsx';
const SPREADSHEET_HINT =
  'A CSV or Excel (.xlsx) file of up to 10 MB. The first row names the columns.';

/** The problems of an error that belong to one field, as text. */
function problemsAt(error: HubErrorShape | undefined, field: string): string[] {
  if (!error) return [];
  const issues = error.details?.issues ?? [];
  if (issues.length === 0) return error.field === field ? [error.message] : [];
  return issues.filter((i) => i.field === field).map(issueMessage);
}

/** Problems with the file itself (too large, not a spreadsheet, unreadable) belong beside it. */
function fileProblems(error: HubErrorShape | undefined): string[] {
  if (!error) return [];
  if (error.code === 'FILE_TOO_LARGE' || error.code === 'FILE_TYPE_NOT_ALLOWED')
    return [error.message];
  return problemsAt(error, '/file');
}

/** Whether every problem of an error is shown beside a field. */
function allBeside(error: HubErrorShape | undefined, fields: (field: string) => boolean): boolean {
  if (!error) return true;
  if (error.code === 'FILE_TOO_LARGE' || error.code === 'FILE_TYPE_NOT_ALLOWED') return true;
  const issues = error.details?.issues ?? [];
  if (issues.length === 0) return error.field !== undefined && fields(error.field);
  return issues.every((i) => fields(i.field));
}

function unitOptions(units: UnitsRegistry) {
  return units.dimensions.map((d) => (
    <optgroup key={d.id} label={d.label}>
      {units.units
        .filter((u) => u.dimension === d.id)
        .map((u) => (
          <option key={u.code} value={u.code}>
            {u.symbol ? `${u.label} (${u.symbol})` : u.label}
          </option>
        ))}
    </optgroup>
  ));
}

/** What each column holds: its kind and, for amounts, its unit. */
function ColumnChoices({
  id,
  columns,
  onChange,
  units,
  error,
  disabled,
}: {
  id: string;
  columns: readonly DatasetColumn[];
  onChange: (columns: DatasetColumn[]) => void;
  units: UnitsRegistry;
  error: HubErrorShape | undefined;
  disabled: boolean;
}) {
  const set = (index: number, change: Partial<DatasetColumn>) =>
    onChange(
      columns.map((c, i) => {
        if (i !== index) return c;
        const next = { ...c, ...change };
        if (next.kind !== 'quantity') delete next.unit;
        return next;
      }),
    );
  return (
    <Table>
      <caption className="sr-only">What each column holds</caption>
      <TableHead>
        <TableRow>
          <TableHeaderCell>Column</TableHeaderCell>
          <TableHeaderCell>Holds</TableHeaderCell>
          <TableHeaderCell>Unit</TableHeaderCell>
        </TableRow>
      </TableHead>
      <TableBody>
        {columns.map((column, index) => {
          const kindId = `${id}-kind-${index}`;
          const unitId = `${id}-unit-${index}`;
          const kindProblems = problemsAt(error, `/columns/${index}/kind`);
          const unitProblems = problemsAt(error, `/columns/${index}/unit`);
          const keyProblems = problemsAt(error, `/columns/${index}/key`);
          return (
            <TableRow key={index}>
              <TableCell className="align-top font-medium" data-user-content>
                {column.label}
                {keyProblems.map((p) => (
                  <p key={p} className="text-sm font-medium text-critical">
                    {p}
                  </p>
                ))}
              </TableCell>
              <TableCell className="align-top">
                <Field
                  id={kindId}
                  label={<span className="sr-only">What {column.label} holds</span>}
                  issues={kindProblems}
                >
                  <Select
                    id={kindId}
                    value={column.kind}
                    onChange={(e) =>
                      isColumnKind(e.target.value) &&
                      set(index, {
                        kind: e.target.value,
                        ...(e.target.value === 'quantity' && !column.unit
                          ? { unit: units.units[0]?.code ?? '' }
                          : {}),
                      })
                    }
                    invalid={kindProblems.length > 0}
                    disabled={disabled}
                  >
                    {(Object.keys(COLUMN_KIND_LABELS) as ColumnKind[]).map((kind) => (
                      <option key={kind} value={kind}>
                        {COLUMN_KIND_LABELS[kind]}
                      </option>
                    ))}
                  </Select>
                </Field>
              </TableCell>
              <TableCell className="align-top">
                {column.kind === 'quantity' ? (
                  <Field
                    id={unitId}
                    label={<span className="sr-only">Unit of {column.label}</span>}
                    issues={unitProblems}
                  >
                    <Select
                      id={unitId}
                      value={column.unit ?? ''}
                      onChange={(e) => set(index, { unit: e.target.value })}
                      invalid={unitProblems.length > 0}
                      disabled={disabled}
                    >
                      <option value="">Choose…</option>
                      {unitOptions(units)}
                    </Select>
                  </Field>
                ) : (
                  <span className="text-sm text-ink-muted">None</span>
                )}
              </TableCell>
            </TableRow>
          );
        })}
      </TableBody>
    </Table>
  );
}

/**
 * Adds a dataset in two steps: check the spreadsheet (its columns as suggested, and its first
 * rows), then upload it with the columns as the person set them.
 */
export function NewDatasetForm({ units }: { units: UnitsRegistry }) {
  const id = useId();
  const [previewState, preview, previewing] = useActionState<PreviewState, FormData>(
    previewDatasetAction,
    {},
  );
  const [createState, create, creating] = useActionState<FormState, FormData>(
    createDatasetAction,
    EMPTY_FORM_STATE,
  );
  const [columns, setColumns] = useState<DatasetColumn[]>([]);
  const checked = previewState.preview;
  useEffect(() => {
    if (checked) setColumns(checked.suggestedColumns);
  }, [checked, previewState.version]);

  const busy = previewing || creating;
  const error = createState.error ?? previewState.error;
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const submitter = (event.nativeEvent as SubmitEvent).submitter;
    const data = new FormData(event.currentTarget);
    const intent = submitter instanceof HTMLButtonElement ? submitter.value : 'check';
    if (intent === 'upload' && checked) {
      data.set('columns', JSON.stringify(columns));
      startTransition(() => create(data));
    } else startTransition(() => preview(data));
  };
  const besideFields = (field: string) =>
    field === '/file' || field === '/name' || field.startsWith('/columns/');

  return (
    <form noValidate onSubmit={onSubmit} className="space-y-5">
      <Field
        id={`${id}-file`}
        label="Spreadsheet"
        hint={SPREADSHEET_HINT}
        required
        issues={fileProblems(error)}
      >
        <Input
          id={`${id}-file`}
          name="file"
          type="file"
          accept={SPREADSHEET_TYPES}
          invalid={fileProblems(error).length > 0}
          disabled={busy}
          onChange={() => setColumns([])}
        />
      </Field>
      <Field
        id={`${id}-name`}
        label="Name"
        hint="Left empty, the dataset is named after the file."
        issues={problemsAt(error, '/name')}
      >
        <Input id={`${id}-name`} name="name" maxLength={200} disabled={busy} className="max-w-md" />
      </Field>
      <Field id={`${id}-description`} label="What it holds">
        <Textarea
          id={`${id}-description`}
          name="description"
          rows={2}
          maxLength={2000}
          disabled={busy}
        />
      </Field>

      {checked && columns.length > 0 ? (
        <section aria-labelledby={`${id}-columns`} className="space-y-3">
          <div>
            <h3 id={`${id}-columns`} className="text-base font-semibold text-ink">
              Check the columns
            </h3>
            <p className="text-sm text-ink-muted">
              {checked.rowCount} {checked.rowCount === 1 ? 'row' : 'rows'} in{' '}
              <span data-user-content>{checked.fileName}</span>. Say what each column holds; every
              row is checked against it when you upload.
            </p>
          </div>
          <ColumnChoices
            id={id}
            columns={columns}
            onChange={setColumns}
            units={units}
            error={createState.error}
            disabled={busy}
          />
          {checked.sampleRows.length > 0 ? (
            <details className="text-sm">
              <summary className="cursor-pointer text-accent">The first rows of the file</summary>
              <div className="mt-2 overflow-x-auto">
                <Table>
                  <caption className="sr-only">The first rows of the file</caption>
                  <TableHead>
                    <TableRow>
                      <TableHeaderCell>Row</TableHeaderCell>
                      {checked.header.map((h, i) => (
                        <TableHeaderCell key={i}>{h}</TableHeaderCell>
                      ))}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {checked.sampleRows.slice(0, 5).map((row) => (
                      <TableRow key={row.rowNumber}>
                        <TableCell>{row.rowNumber}</TableCell>
                        {row.cells.map((cell, i) => (
                          <TableCell key={i} data-user-content>
                            {cell === null ? '' : String(cell)}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </details>
          ) : null}
        </section>
      ) : null}

      {error && !allBeside(error, besideFields) ? <ErrorMessage error={error} /> : null}
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
        <Button
          type="submit"
          name="intent"
          value="check"
          variant={checked ? 'secondary' : 'primary'}
          disabled={busy}
        >
          {checked ? 'Check the file again' : 'Check the file'}
        </Button>
        {checked && columns.length > 0 ? (
          <Button type="submit" name="intent" value="upload" variant="primary" disabled={busy}>
            Upload the dataset
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** Uploads a new version of a dataset, such as a corrected file. */
export function UploadVersionForm({ datasetId, label }: { datasetId: string; label: string }) {
  const id = useId();
  const { state, pending, formProps } = useFormAction(uploadDatasetVersionAction);
  const problems = fileProblems(state.error);
  return (
    <form {...formProps} className="space-y-3">
      <input type="hidden" name="datasetId" value={datasetId} />
      <Field
        id={`${id}-file`}
        label="Spreadsheet"
        hint={SPREADSHEET_HINT}
        required
        issues={problems}
      >
        <Input
          id={`${id}-file`}
          name="file"
          type="file"
          accept={SPREADSHEET_TYPES}
          invalid={problems.length > 0}
          disabled={pending}
        />
      </Field>
      <Button type="submit" variant="primary" disabled={pending}>
        {label}
      </Button>
      {state.error && problems.length === 0 ? <FormFeedback state={state} /> : null}
    </form>
  );
}
