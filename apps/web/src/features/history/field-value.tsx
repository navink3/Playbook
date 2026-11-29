/**
 * One field's value in plain language, for the before and after of a comparison and for entries
 * whose type this screen does not know. Everything here is what people wrote, so it is marked as
 * user content.
 */
import type { ReactNode } from 'react';
import { FileText } from 'lucide-react';
import {
  TERMS,
  type DataSourceValue,
  type FieldDefinition,
  type IndustryList,
  type QuantityValue,
  type UnitsRegistry,
} from '@playbook/contracts';
import {
  AutomationSummary,
  formatDate,
  formatDateTime,
  formatNumber,
  formatQuantity,
  industryLabel,
  isEmpty,
  unitLabel,
} from '../../ui';
import { keyInWords } from './labels';

export interface ValueContext {
  units: UnitsRegistry;
  industries: IndustryList;
  /** The title of an entry by id, for references. */
  entryTitle?: (entryId: string) => string | undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function dataSourceText(value: DataSourceValue): string {
  switch (value.kind) {
    case 'brain-entry':
      return `An entry in your ${TERMS.brain.label}`;
    case 'dataset-column':
      return `The "${value.column}" column of a dataset`;
    case 'connector-tool':
      return `Information from a ${TERMS.connection.label.toLowerCase()}`;
    default:
      return 'Linked company data';
  }
}

/** A value with no field definition: text, numbers, yes or no, lists and named parts. */
export function PlainValue({ value }: { value: unknown }): ReactNode {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string') return <span className="whitespace-pre-wrap">{value}</span>;
  if (typeof value === 'number') return <span className="tabular-nums">{formatNumber(value)}</span>;
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (Array.isArray(value))
    return (
      <ul className="list-disc space-y-0.5 pl-4">
        {value.map((item, i) => (
          <li key={i}>
            <PlainValue value={item} />
          </li>
        ))}
      </ul>
    );
  if (isObject(value))
    return (
      <dl className="space-y-1">
        {Object.entries(value).map(([key, part]) => (
          <div key={key}>
            <dt className="text-sm font-medium text-ink-muted">{keyInWords(key)}</dt>
            <dd>
              <PlainValue value={part} />
            </dd>
          </div>
        ))}
      </dl>
    );
  return String(value);
}

function SingleValue({
  field,
  value,
  ctx,
}: {
  field: FieldDefinition;
  value: unknown;
  ctx: ValueContext;
}): ReactNode {
  switch (field.kind) {
    case 'text':
    case 'richText':
      return typeof value === 'string' ? (
        <span className="whitespace-pre-wrap">{value}</span>
      ) : (
        <PlainValue value={value} />
      );
    case 'formula':
      return <code className="font-mono text-sm">{String(value)}</code>;
    case 'number':
      return typeof value === 'number' ? (
        <span className="tabular-nums">{formatNumber(value)}</span>
      ) : (
        <PlainValue value={value} />
      );
    case 'boolean':
      return value === true ? 'Yes' : value === false ? 'No' : <PlainValue value={value} />;
    case 'date':
      return typeof value === 'string' ? formatDate(value) : <PlainValue value={value} />;
    case 'datetime':
      return typeof value === 'string' ? formatDateTime(value) : <PlainValue value={value} />;
    case 'choice':
      return field.options.find((o) => o.value === value)?.label ?? <PlainValue value={value} />;
    case 'quantity':
      return isObject(value) &&
        typeof value.value === 'number' &&
        typeof value.unit === 'string' ? (
        <span className="tabular-nums">
          {formatQuantity(ctx.units, value as unknown as QuantityValue)}
        </span>
      ) : (
        <PlainValue value={value} />
      );
    case 'unit':
      return unitLabel(ctx.units, String(value));
    case 'industry':
      return industryLabel(ctx.industries, String(value));
    case 'reference': {
      const entryId = isObject(value) && typeof value.entryId === 'string' ? value.entryId : '';
      return ctx.entryTitle?.(entryId) ?? 'An entry in this repository';
    }
    case 'dataSource':
      return isObject(value) ? (
        dataSourceText(value as unknown as DataSourceValue)
      ) : (
        <PlainValue value={value} />
      );
    case 'file':
      return (
        <span className="inline-flex items-center gap-1">
          <FileText aria-hidden className="size-3.5 text-ink-subtle" />
          {isObject(value) && typeof value.name === 'string' ? value.name : 'A file'}
        </span>
      );
    case 'automationSpec':
      return <AutomationSummary spec={value} />;
    case 'group':
      return isObject(value) ? (
        <dl className="space-y-1">
          {field.fields
            .filter((sub) => !isEmpty(value[sub.key]))
            .map((sub) => (
              <div key={sub.key}>
                <dt className="text-sm font-medium text-ink-muted">{sub.label}</dt>
                <dd>
                  <FieldValue field={sub} value={value[sub.key]} ctx={ctx} />
                </dd>
              </div>
            ))}
        </dl>
      ) : (
        <PlainValue value={value} />
      );
  }
}

/**
 * A field's value in plain language. With no definition (a field the type does not define) the
 * value is shown as it is. An empty value shows "Not filled in".
 */
export function FieldValue({
  field,
  value,
  ctx,
}: {
  field: FieldDefinition | undefined;
  value: unknown;
  ctx: ValueContext;
}): ReactNode {
  if (isEmpty(value)) return <span className="text-ink-subtle italic">Not filled in</span>;
  if (!field) return <PlainValue value={value} />;
  if (field.many && Array.isArray(value))
    return (
      <ul className="list-disc space-y-0.5 pl-4">
        {value.map((item, i) => (
          <li key={i}>
            <SingleValue field={field} value={item} ctx={ctx} />
          </li>
        ))}
      </ul>
    );
  return <SingleValue field={field} value={value} ctx={ctx} />;
}
