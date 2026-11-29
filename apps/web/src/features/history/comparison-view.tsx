/**
 * What changed between two versions: the plain-language summary from the repository service
 * (describeChanges), then every entry that was added, changed or removed, with each changed
 * field before and after.
 */
import Link from 'next/link';
import type { Comparison, EntryChange, EntryTypeDefinition } from '@playbook/contracts';
import {
  Badge,
  EmptyState,
  Panel,
  Section,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeaderCell,
  TableRow,
  isEmpty,
  type BadgeTone,
} from '../../ui';
import { FieldValue, type ValueContext } from './field-value';
import {
  CHANGE_LABELS,
  byFieldOrder,
  fieldDefinition,
  fieldKeyOf,
  fieldLabel,
  typeLabel,
  type TypeIndex,
} from './labels';

/** The data of an entry as it stood in one of the two versions. */
export interface EntrySnapshot {
  id: string;
  typeId: string;
  title: string;
  data: Record<string, unknown>;
}

export interface ComparisonViewProps {
  comparison: Comparison;
  types: TypeIndex;
  /** Entries of the earlier and later version, by entry id. */
  fromEntries: ReadonlyMap<string, EntrySnapshot>;
  toEntries: ReadonlyMap<string, EntrySnapshot>;
  ctx: Omit<ValueContext, 'entryTitle'>;
  /** Where the history of one entry opens. */
  entryHistoryHref?: (entryId: string) => string;
}

const CHANGE_TONES: Record<EntryChange['change'], BadgeTone> = {
  added: 'positive',
  changed: 'accent',
  removed: 'critical',
};

const CHANGE_ORDER: Record<EntryChange['change'], number> = { added: 0, changed: 1, removed: 2 };

/** Changes in the order describeChanges uses: added, changed, removed; then type, title, id. */
export function orderChanges(types: TypeIndex, changes: readonly EntryChange[]): EntryChange[] {
  return [...changes].sort(
    (a, b) =>
      CHANGE_ORDER[a.change] - CHANGE_ORDER[b.change] ||
      typeLabel(types, a.typeId).localeCompare(typeLabel(types, b.typeId), 'en-GB') ||
      a.title.localeCompare(b.title, 'en-GB') ||
      a.entryId.localeCompare(b.entryId),
  );
}

/** "3 entries changed: 1 added, 1 changed and 1 removed." */
export function countSentence(changes: readonly EntryChange[]): string {
  if (changes.length === 0) return 'Nothing changed.';
  const counts = (['added', 'changed', 'removed'] as const)
    .map((kind) => [kind, changes.filter((c) => c.change === kind).length] as const)
    .filter(([, n]) => n > 0)
    .map(([kind, n]) => `${n} ${kind}`);
  const list =
    counts.length > 1 ? `${counts.slice(0, -1).join(', ')} and ${counts.at(-1)}` : counts[0];
  const noun = changes.length === 1 ? 'entry' : 'entries';
  return `${changes.length} ${noun} changed: ${list}.`;
}

function titleOf(change: { title: string }, type: string): string {
  return change.title || `Untitled ${type.toLowerCase()}`;
}

function WholeEntry({
  type,
  entry,
  ctx,
}: {
  type: EntryTypeDefinition | undefined;
  entry: EntrySnapshot | undefined;
  ctx: ValueContext;
}) {
  if (!entry) return null;
  const keys = type
    ? type.fields.map((f) => f.key).filter((k) => k !== type.titleField)
    : Object.keys(entry.data);
  const extra = type
    ? Object.keys(entry.data).filter((k) => !type.fields.some((f) => f.key === k))
    : [];
  const shown = [...keys, ...extra].filter((k) => !isEmpty(entry.data[k]));
  if (shown.length === 0) return null;
  return (
    <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[12rem_1fr]">
      {shown.map((key) => (
        <div key={key} className="contents">
          <dt className="text-sm font-medium text-ink-muted">{fieldLabel(type, key)}</dt>
          <dd className="min-w-0 text-base text-ink" data-user-content="">
            <FieldValue field={fieldDefinition(type, key)} value={entry.data[key]} ctx={ctx} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

function ChangedFields({
  change,
  type,
  label,
  before,
  after,
}: {
  change: EntryChange;
  type: EntryTypeDefinition | undefined;
  label: string;
  before: ValueContext;
  after: ValueContext;
}) {
  const fields = byFieldOrder(type, change.fields);
  return (
    <div className="space-y-2">
      {change.typeVersionChanged ? (
        <p className="text-sm text-ink-muted">
          It now uses version {change.typeVersionChanged.to} of the {label} type, instead of version{' '}
          {change.typeVersionChanged.from}.
        </p>
      ) : null}
      {fields.length > 0 ? (
        <div className="overflow-x-auto rounded-md border border-line">
          <Table>
            <TableHead>
              <TableRow>
                <TableHeaderCell className="w-48">Field</TableHeaderCell>
                <TableHeaderCell>Before</TableHeaderCell>
                <TableHeaderCell>After</TableHeaderCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {fields.map((field) => {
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
      ) : null}
    </div>
  );
}

/** The summary, then entry by entry. */
export function ComparisonView({
  comparison,
  types,
  fromEntries,
  toEntries,
  ctx,
  entryHistoryHref,
}: ComparisonViewProps) {
  const changes = orderChanges(types, comparison.changes);
  const titleAt = (entries: ReadonlyMap<string, EntrySnapshot>) => (entryId: string) => {
    const entry = entries.get(entryId);
    return entry ? titleOf(entry, typeLabel(types, entry.typeId)) : undefined;
  };
  const before: ValueContext = { ...ctx, entryTitle: titleAt(fromEntries) };
  const after: ValueContext = { ...ctx, entryTitle: titleAt(toEntries) };

  if (changes.length === 0)
    return (
      <EmptyState
        title="No changes"
        explanation="These two versions hold exactly the same entries."
      />
    );

  return (
    <div className="space-y-8">
      <Section title="What changed" description={countSentence(changes)}>
        <Panel>
          <ul aria-label="Summary of changes" className="list-disc space-y-1 pl-5 text-base">
            {comparison.summary.map((line, i) => (
              <li key={i}>{line}</li>
            ))}
          </ul>
        </Panel>
      </Section>
      <Section title="Entry by entry">
        <ol className="space-y-4" aria-label="Changes, entry by entry">
          {changes.map((change) => {
            const type = types.get(change.typeId);
            const label = typeLabel(types, change.typeId);
            return (
              <li key={change.entryId}>
                <Panel className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={CHANGE_TONES[change.change]}>
                        {CHANGE_LABELS[change.change]}
                      </Badge>
                      <span className="text-xs font-semibold tracking-wide text-ink-subtle uppercase">
                        {label}
                      </span>
                      <h3 className="text-base font-semibold text-ink" data-user-content="">
                        {titleOf(change, label)}
                      </h3>
                    </div>
                    {entryHistoryHref ? (
                      <Link
                        href={entryHistoryHref(change.entryId)}
                        className="text-sm text-accent underline underline-offset-2"
                      >
                        History of this entry
                      </Link>
                    ) : null}
                  </div>
                  {change.change === 'changed' ? (
                    <ChangedFields
                      change={change}
                      type={type}
                      label={label}
                      before={before}
                      after={after}
                    />
                  ) : change.change === 'added' ? (
                    <WholeEntry type={type} entry={toEntries.get(change.entryId)} ctx={after} />
                  ) : (
                    <WholeEntry type={type} entry={fromEntries.get(change.entryId)} ctx={before} />
                  )}
                </Panel>
              </li>
            );
          })}
        </ol>
      </Section>
    </div>
  );
}
