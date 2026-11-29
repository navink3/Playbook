/**
 * Entries and fields as people read them on the collaboration screens: a whole entry, a field's
 * before and after, and one side of an overlapping change. Server components; everything shown
 * is what people wrote, so it is marked as user content.
 */
import type { ReactNode } from 'react';
import type { EntryTypeDefinition, FieldChange } from '@playbook/contracts';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  isEmpty,
} from '../../ui';
import { FieldValue, type ValueContext } from '../history/field-value';
import { byFieldOrder, fieldDefinition, fieldKeyOf, fieldLabel } from '../history/labels';

/** Every filled-in field of an entry, in the type's order, with the title field left out. */
export function EntryFields({
  type,
  data,
  ctx,
}: {
  type: EntryTypeDefinition | undefined;
  data: Record<string, unknown> | undefined;
  ctx: ValueContext;
}): ReactNode {
  if (!data) return null;
  const keys = type
    ? type.fields.map((f) => f.key).filter((k) => k !== type.titleField)
    : Object.keys(data);
  const extra = type ? Object.keys(data).filter((k) => !type.fields.some((f) => f.key === k)) : [];
  const shown = [...keys, ...extra].filter((k) => !isEmpty(data[k]));
  if (shown.length === 0) return null;
  return (
    <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[12rem_1fr]">
      {shown.map((key) => (
        <div key={key} className="contents">
          <dt className="text-sm font-medium text-ink-muted">{fieldLabel(type, key)}</dt>
          <dd className="min-w-0 text-base text-ink" data-user-content="">
            <FieldValue field={fieldDefinition(type, key)} value={data[key]} ctx={ctx} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

/** Each changed field before and after, under the two headings given. */
export function FieldChanges({
  type,
  fields,
  beforeLabel,
  afterLabel,
  before,
  after,
}: {
  type: EntryTypeDefinition | undefined;
  fields: readonly FieldChange[];
  beforeLabel: string;
  afterLabel: string;
  before: ValueContext;
  after: ValueContext;
}): ReactNode {
  const ordered = byFieldOrder(type, fields);
  if (ordered.length === 0) return null;
  return (
    <div className="overflow-x-auto rounded-md border border-line">
      <Table>
        <TableHead>
          <TableRow>
            <TableHeaderCell className="w-48">Field</TableHeaderCell>
            <TableHeaderCell>{beforeLabel}</TableHeaderCell>
            <TableHeaderCell>{afterLabel}</TableHeaderCell>
          </TableRow>
        </TableHead>
        <TableBody>
          {ordered.map((field) => {
            const key = fieldKeyOf(field.path);
            const definition = fieldDefinition(type, key);
            return (
              <TableRow key={field.path}>
                <TableCell className="align-top font-medium text-ink-muted">
                  {fieldLabel(type, key)}
                </TableCell>
                <TableCell className="align-top" data-user-content="">
                  <FieldValue field={definition} value={field.before} ctx={before} />
                </TableCell>
                <TableCell className="align-top" data-user-content="">
                  <FieldValue field={definition} value={field.after} ctx={after} />
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </div>
  );
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * One side of an overlapping change: a field's value, or for a whole entry its fields (or that it
 * is removed).
 */
export function OverlapSide({
  type,
  fieldPath,
  value,
  ctx,
}: {
  type: EntryTypeDefinition | undefined;
  fieldPath: string | undefined;
  value: unknown;
  ctx: ValueContext;
}): ReactNode {
  if (fieldPath)
    return (
      <div data-user-content="">
        <FieldValue field={fieldDefinition(type, fieldKeyOf(fieldPath))} value={value} ctx={ctx} />
      </div>
    );
  if (value === undefined || value === null)
    return <span className="text-ink-muted italic">Removed</span>;
  const data = isObject(value) && isObject(value.data) ? value.data : undefined;
  return <EntryFields type={type} data={data} ctx={ctx} />;
}
