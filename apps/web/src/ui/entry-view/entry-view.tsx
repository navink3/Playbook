import type { ReactNode } from 'react';
import {
  Bot,
  Database,
  ExternalLink,
  FileText,
  Link2,
  Lock,
  MessageSquareQuote,
  Plug,
  Play,
  User,
} from 'lucide-react';
import {
  INACCESSIBLE_SOURCE_LABEL,
  TERMS,
  type Actor,
  type AiInvolvement,
  type Authorship,
  type Basis,
  type DataSourceValue,
  type EntryTypeDefinition,
  type FieldDefinition,
  type FileValue,
  type IndustryList,
  type QuantityValue,
  type ReferenceValue,
  type ResolvedSource,
  type SourceRef,
  type UnitsRegistry,
} from '@playbook/contracts';
import { AiBadge, BasisBadge } from '../primitives/badge';
import { cn } from '../cn';
import {
  formatDate,
  formatDateTime,
  formatNumber,
  formatQuantity,
  industryLabel,
  unitLabel,
} from '../format';
import { AutomationSummary } from './automation-summary';
import { isEmpty } from '../schema-form/values';

export interface EntryViewProps {
  type: EntryTypeDefinition;
  /** The entry's data, as stored in the version being shown. */
  data: Record<string, unknown>;
  units: UnitsRegistry;
  industries: IndustryList;
  /** Who wrote the entry and who changed it since. */
  authorship?: Authorship;
  /** What the entry rests on and whether AI suggested it. */
  basis?: Basis;
  ai?: AiInvolvement;
  /** The entry's sources, resolved for this reader. */
  sources?: readonly ResolvedSource[];
  /** A person's or agent's display name. */
  actorName?: (actor: Actor) => string;
  /** The title of a referenced entry, and where it opens. */
  referenceLabel?: (value: ReferenceValue) => string | undefined;
  referenceHref?: (value: ReferenceValue) => string | undefined;
  dataSourceLabel?: (value: DataSourceValue) => string | undefined;
  /** Show the entry's title as a heading. Off when the page header already shows it. */
  showTitle?: boolean;
  className?: string;
}

interface ViewContext {
  units: UnitsRegistry;
  industries: IndustryList;
  referenceLabel: EntryViewProps['referenceLabel'];
  referenceHref: EntryViewProps['referenceHref'];
  dataSourceLabel: EntryViewProps['dataSourceLabel'];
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

function SingleValue({
  field,
  value,
  ctx,
}: {
  field: FieldDefinition;
  value: unknown;
  ctx: ViewContext;
}): ReactNode {
  switch (field.kind) {
    case 'text':
    case 'richText':
      return <span className="whitespace-pre-wrap">{String(value)}</span>;
    case 'formula':
      return <code className="font-mono text-sm">{String(value)}</code>;
    case 'number':
      return (
        <span className="tabular-nums">
          {typeof value === 'number' ? formatNumber(value) : String(value)}
        </span>
      );
    case 'boolean':
      return value === true ? 'Yes' : value === false ? 'No' : String(value);
    case 'date':
      return typeof value === 'string' ? formatDate(value) : String(value);
    case 'datetime':
      return typeof value === 'string' ? formatDateTime(value) : String(value);
    case 'choice':
      return field.options.find((o) => o.value === value)?.label ?? String(value);
    case 'quantity':
      return isObject(value) &&
        typeof value.value === 'number' &&
        typeof value.unit === 'string' ? (
        <span className="tabular-nums">
          {formatQuantity(ctx.units, value as unknown as QuantityValue)}
        </span>
      ) : (
        String(value)
      );
    case 'unit':
      return unitLabel(ctx.units, String(value));
    case 'industry':
      return industryLabel(ctx.industries, String(value));
    case 'reference': {
      const ref = value as ReferenceValue;
      const label = ctx.referenceLabel?.(ref) ?? 'An entry in this repository';
      const href = ctx.referenceHref?.(ref);
      return href ? (
        <a href={href} className="text-accent underline underline-offset-2">
          {label}
        </a>
      ) : (
        label
      );
    }
    case 'dataSource': {
      const source = value as DataSourceValue;
      return ctx.dataSourceLabel?.(source) ?? dataSourceText(source);
    }
    case 'file':
      return (
        <span className="inline-flex items-center gap-1">
          <FileText aria-hidden className="size-3.5 text-ink-subtle" />
          {(value as FileValue).name ?? 'A file'}
        </span>
      );
    case 'automationSpec':
      return <AutomationSummary spec={value} />;
    case 'group':
      return isObject(value) ? (
        <FieldList fields={field.fields} data={value} ctx={ctx} nested />
      ) : (
        String(value)
      );
  }
}

function FieldValue({
  field,
  value,
  ctx,
}: {
  field: FieldDefinition;
  value: unknown;
  ctx: ViewContext;
}) {
  if (field.many && Array.isArray(value)) {
    if (field.kind === 'group')
      return (
        <ol className="space-y-2">
          {value.map((item, i) => (
            <li key={i} className="rounded-md border border-line bg-surface-muted/50 p-2.5">
              <SingleValue field={field} value={item} ctx={ctx} />
            </li>
          ))}
        </ol>
      );
    return (
      <ul className="list-disc space-y-0.5 pl-4">
        {value.map((item, i) => (
          <li key={i}>
            <SingleValue field={field} value={item} ctx={ctx} />
          </li>
        ))}
      </ul>
    );
  }
  return <SingleValue field={field} value={value} ctx={ctx} />;
}

function FieldList({
  fields,
  data,
  ctx,
  nested,
  skip,
}: {
  fields: readonly FieldDefinition[];
  data: Record<string, unknown>;
  ctx: ViewContext;
  nested?: boolean;
  skip?: string;
}) {
  const shown = fields.filter((f) => f.key !== skip && !isEmpty(data[f.key]));
  if (shown.length === 0) return <p className="text-sm text-ink-muted">Nothing filled in yet.</p>;
  return (
    <dl className={cn('grid gap-x-6 gap-y-3', nested ? 'grid-cols-1' : 'sm:grid-cols-[12rem_1fr]')}>
      {shown.map((field) => (
        <div key={field.key} className={cn(!nested && 'contents')}>
          <dt className={cn('text-sm font-medium text-ink-muted', !nested && 'sm:pt-px')}>
            {field.label}
          </dt>
          <dd className="min-w-0 text-base text-ink" data-user-content="">
            <FieldValue field={field} value={data[field.key]} ctx={ctx} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

const SOURCE_ICONS: Record<SourceRef['kind'], ReactNode> = {
  entry: <Link2 aria-hidden />,
  file: <FileText aria-hidden />,
  dataset: <Database aria-hidden />,
  connector: <Plug aria-hidden />,
  person: <User aria-hidden />,
  'capture-answer': <MessageSquareQuote aria-hidden />,
  external: <ExternalLink aria-hidden />,
  run: <Play aria-hidden />,
};

/** One source, as this reader may see it: a link and excerpt, or the author's own material. */
export function SourceItem({ source }: { source: ResolvedSource }) {
  if (!source.accessible)
    return (
      <li className="flex items-start gap-2 text-base text-ink-muted">
        <span className="mt-0.5 text-ink-subtle [&_svg]:size-3.5">
          <Lock aria-hidden />
        </span>
        <span>{INACCESSIBLE_SOURCE_LABEL}</span>
      </li>
    );
  return (
    <li className="flex items-start gap-2 text-base">
      <span className="mt-0.5 text-ink-subtle [&_svg]:size-3.5">
        {SOURCE_ICONS[source.source.kind]}
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        {source.href ? (
          <a href={source.href} className="text-accent underline underline-offset-2">
            {source.label}
          </a>
        ) : (
          <span className="text-ink">{source.label}</span>
        )}
        {source.excerpt ? (
          <blockquote
            className="border-l-2 border-line-strong pl-2.5 text-sm whitespace-pre-wrap text-ink-muted"
            data-user-content=""
          >
            {source.excerpt}
          </blockquote>
        ) : null}
      </div>
    </li>
  );
}

function defaultActorName(actor: Actor): string {
  if (actor.kind === 'system') return 'Playbook';
  if (actor.kind === 'agent') return TERMS.agent.label;
  return 'A member of your organisation';
}

function describeActor(actor: Actor, name: (actor: Actor) => string): string {
  if (actor.kind === 'system') return 'Playbook';
  if (actor.kind === 'agent' && actor.onBehalfOf)
    return `${name(actor)} (${TERMS.agent.label} working for ${name({
      kind: 'user',
      id: actor.onBehalfOf,
      orgId: actor.orgId,
    })})`;
  return name(actor);
}

/** Who wrote an entry and who changed it since. */
export function AuthorLine({
  authorship,
  actorName = defaultActorName,
}: {
  authorship: Authorship;
  actorName?: (actor: Actor) => string;
}) {
  const others = authorship.contributors.filter(
    (c) => !(c.actor.kind === authorship.createdBy.kind && c.actor.id === authorship.createdBy.id),
  );
  return (
    <p className="flex flex-wrap items-center gap-x-1.5 text-sm text-ink-muted">
      {authorship.createdBy.kind === 'agent' ? (
        <Bot aria-hidden className="size-3.5" />
      ) : (
        <User aria-hidden className="size-3.5" />
      )}
      <span>
        Written by{' '}
        <span className="font-medium text-ink">
          {describeActor(authorship.createdBy, actorName)}
        </span>{' '}
        on <time dateTime={authorship.createdAt}>{formatDate(authorship.createdAt)}</time>
      </span>
      {others.length > 0 ? (
        <span>
          · Also changed by {others.map((c) => describeActor(c.actor, actorName)).join(', ')}
        </span>
      ) : null}
    </p>
  );
}

/**
 * An entry, read only: its fields in plain language, its author and contributors, what it rests
 * on and its sources. Sources the reader may not open show as "The author's own material".
 */
export function EntryView({
  type,
  data,
  units,
  industries,
  authorship,
  basis,
  ai,
  sources,
  actorName,
  referenceLabel,
  referenceHref,
  dataSourceLabel,
  showTitle = true,
  className,
}: EntryViewProps) {
  const ctx: ViewContext = { units, industries, referenceLabel, referenceHref, dataSourceLabel };
  const title = data[type.titleField];
  return (
    <article className={cn('space-y-4', className)}>
      <header className="space-y-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold tracking-wide text-ink-subtle uppercase">
            {type.label}
          </span>
          {basis ? <BasisBadge basis={basis} /> : null}
          {ai ? <AiBadge ai={ai} /> : null}
        </div>
        {showTitle ? (
          <h2 className="text-xl font-semibold text-ink" data-user-content="">
            {typeof title === 'string' && title ? title : `Untitled ${type.label.toLowerCase()}`}
          </h2>
        ) : null}
        {authorship ? (
          <AuthorLine authorship={authorship} {...(actorName ? { actorName } : {})} />
        ) : null}
      </header>
      <FieldList
        fields={type.fields}
        data={data}
        ctx={ctx}
        {...(showTitle ? { skip: type.titleField } : {})}
      />
      {sources ? (
        <section aria-label="Sources" className="border-t border-line pt-3">
          <h3 className="mb-2 text-sm font-semibold text-ink">Sources</h3>
          {sources.length === 0 ? (
            <p className="text-sm text-ink-muted">No sources recorded.</p>
          ) : (
            <ul className="space-y-2">
              {sources.map((source, i) => (
                <SourceItem key={i} source={source} />
              ))}
            </ul>
          )}
        </section>
      ) : null}
    </article>
  );
}
