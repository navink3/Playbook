/**
 * The operator console (/operators), as server components: publisher curation, entry types, units,
 * industries, app definitions, usage and limits, and the platform audit log. Only people in a Playbook
 * operator organisation see it; everyone else gets "not found". Nothing here reads company content:
 * the services give operators platform data, organisation names and statuses, and usage totals
 * only. The route file under app/operators only renders OperatorsScreen.
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import type { ReactNode } from 'react';
import { PlaybookError, TERMS, type Actor } from '@playbook/contracts';
import {
  appDatabase,
  currentPeriod,
  getOrganisationLimits,
  getUsage,
  listConnectorDefinitionVersions,
  listEntryTypeVersions,
  listIndustries,
  listMembers,
  listPublishers,
  listUnits,
  queryPlatformAudit,
  type AuditEvent,
  type ConnectorDefinitionVersion,
  type EntryTypeVersion,
  type Industry,
  type OrganisationUsage,
  type Publisher,
} from '@playbook/core';
import {
  Badge,
  ButtonLink,
  DataTable,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Panel,
  Section as Area,
  Select,
  StatusBadge,
  Button,
  cn,
  formatDate,
  formatDateTime,
  formatNumber,
  type BadgeTone,
} from '../../ui';
import { param } from '../repository/screens';
import { AppBuilder, EntryTypeBuilder } from './definition-builders';
import {
  AddUnitForm,
  EntryTypeStatusForm,
  IndustryForm,
  LimitsForm,
  PublishConnectorForm,
  PublishEntryTypeForm,
  PublisherStatusForm,
} from './forms';
import {
  AUDIT_FILTERS,
  INDUSTRY_STATUS_LABELS,
  PUBLISHER_STATUS_LABELS,
  REPOSITORY_KIND_LABELS,
  RESULT_LABELS,
  SECTIONS,
  SECTION_DESCRIPTIONS,
  SECTION_LABELS,
  SHARING_CLASS_LABELS,
  TYPE_STATUS_LABELS,
  actionLabel,
  auditSummary,
  consoleHref,
  formatUsd,
  monthLabel,
  publicRepositoriesText,
  sectionOf,
  type Section,
} from './labels';
import { CONSOLE_PATH, requireOperator } from './server';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;
type Params = Record<string, string | string[] | undefined>;

const PUBLISHER_TONES: Record<Publisher['status'], BadgeTone> = {
  none: 'neutral',
  verified: 'positive',
  featured: 'accent',
  suspended: 'critical',
};

function PublisherBadge({ status }: { status: Publisher['status'] }) {
  return <Badge tone={PUBLISHER_TONES[status]}>{PUBLISHER_STATUS_LABELS[status]}</Badge>;
}

/** Links between the console's sections. */
function SectionTabs({ current }: { current: Section }) {
  return (
    <nav aria-label="Operator console" className="mb-6 flex flex-wrap gap-1 border-b border-line">
      {SECTIONS.map((id) => (
        <Link
          key={id}
          href={consoleHref(id)}
          aria-current={id === current ? 'page' : undefined}
          className={cn(
            '-mb-px border-b-2 px-3 py-2 text-base no-underline',
            id === current
              ? 'border-accent font-medium text-ink'
              : 'border-transparent text-ink-muted hover:text-ink',
          )}
        >
          {SECTION_LABELS[id]}
        </Link>
      ))}
    </nav>
  );
}

/** A service read that may be refused or ask for something missing: not found. */
async function orNotFound<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (error) {
    if (
      error instanceof PlaybookError &&
      (error.code === 'NOT_FOUND' || error.code === 'VALIDATION_FAILED')
    )
      notFound();
    throw error;
  }
}

// ------------------------------------------------------------ publishers

async function PublishersSection({ actor, params }: { actor: Actor; params: Params }) {
  const db = appDatabase();
  const chosen = param(params, 'org');
  if (chosen) {
    const { items } = await orNotFound(listPublishers(db, actor, { orgId: chosen }));
    const publisher = items[0];
    if (!publisher) notFound();
    return <PublisherPanel publisher={publisher} own={publisher.organisation.id === actor.orgId} />;
  }
  const q = param(params, 'q').trim();
  const status = param(params, 'status');
  const cursor = param(params, 'cursor');
  const page = await orNotFound(
    listPublishers(db, actor, {
      ...(q ? { q } : {}),
      ...(status && status in PUBLISHER_STATUS_LABELS ? { status } : {}),
      ...(cursor ? { cursor } : {}),
      limit: 50,
    }),
  );
  return (
    <div className="space-y-4">
      <form method="get" action={CONSOLE_PATH} className="flex flex-wrap items-end gap-3">
        <Field id="publisher-q" label="Find an organisation" className="w-72">
          <Input id="publisher-q" name="q" defaultValue={q} placeholder="Name or web address" />
        </Field>
        <Field id="publisher-status" label="Status" className="w-48">
          <Select id="publisher-status" name="status" defaultValue={status}>
            <option value="">Any status</option>
            {Object.entries(PUBLISHER_STATUS_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </Select>
        </Field>
        <Button type="submit">Search</Button>
        {q || status ? (
          <ButtonLink href={consoleHref('publishers')} variant="quiet">
            Clear
          </ButtonLink>
        ) : null}
      </form>
      <DataTable<Publisher>
        caption="Organisations and their publisher status"
        captionHidden
        rows={page.items}
        rowKey={(p) => p.organisation.id}
        empty={
          <EmptyState
            title="No organisations match"
            explanation="Try other words, or any status."
          />
        }
        columns={[
          {
            key: 'organisation',
            header: 'Organisation',
            cell: (p) => (
              <div className="space-y-0.5">
                <Link
                  href={consoleHref('publishers', { org: p.organisation.id })}
                  className="font-medium"
                  data-user-content
                >
                  {p.organisation.name}
                </Link>
                <p className="text-sm text-ink-muted" data-user-content>
                  {p.organisation.slug}
                </p>
                {p.isOperator ? <Badge tone="insight">Playbook operator</Badge> : null}
              </div>
            ),
          },
          { key: 'status', header: 'Status', cell: (p) => <PublisherBadge status={p.status} /> },
          { key: 'public', header: 'Public', cell: (p) => publicRepositoriesText(p) },
          {
            key: 'changed',
            header: 'Status changed',
            cell: (p) => (p.statusChangedAt ? formatDateTime(p.statusChangedAt) : 'Never'),
          },
          {
            key: 'actions',
            header: <span className="sr-only">Actions</span>,
            cell: (p) => (
              <div className="flex flex-wrap gap-2">
                <ButtonLink
                  size="sm"
                  href={consoleHref('publishers', { org: p.organisation.id })}
                  aria-label={`Change status of ${p.organisation.name}`}
                >
                  Change status
                </ButtonLink>
                <ButtonLink
                  size="sm"
                  variant="quiet"
                  href={consoleHref('usage', { org: p.organisation.id })}
                  aria-label={`Limits for ${p.organisation.name}`}
                >
                  Limits
                </ButtonLink>
              </div>
            ),
          },
        ]}
      />
      <Paging
        next={page.nextCursor}
        href={(c) => consoleHref('publishers', { q, status, ...(c ? { cursor: c } : {}) })}
        current={cursor}
      />
    </div>
  );
}

function PublisherPanel({ publisher, own }: { publisher: Publisher; own: boolean }) {
  const o = publisher.organisation;
  return (
    <Area
      title={<span data-user-content>{o.name}</span>}
      description={`Web address ${o.slug}. Joined ${formatDate(o.createdAt)}.`}
      actions={<ButtonLink href={consoleHref('publishers')}>Back to publishers</ButtonLink>}
    >
      <Panel className="max-w-3xl space-y-4">
        <dl className="grid gap-2 text-base sm:grid-cols-[12rem_1fr]">
          <dt className="text-ink-muted">Status now</dt>
          <dd>
            <PublisherBadge status={publisher.status} />
          </dd>
          {publisher.reason ? (
            <>
              <dt className="text-ink-muted">Reason given</dt>
              <dd data-user-content>{publisher.reason}</dd>
            </>
          ) : null}
          <dt className="text-ink-muted">Public</dt>
          <dd>{publicRepositoriesText(publisher)}</dd>
        </dl>
        {own ? (
          <p className="text-base text-ink-muted">
            This is your own organisation. Another operator must change its status.
          </p>
        ) : (
          <PublisherStatusForm
            orgId={o.id}
            organisationName={o.name}
            status={publisher.status}
            {...(publisher.reason ? { reason: publisher.reason } : {})}
          />
        )}
      </Panel>
    </Area>
  );
}

function Paging({
  next,
  current,
  href,
}: {
  next: string | undefined;
  current: string;
  href: (cursor?: string) => string;
}) {
  if (!next && !current) return null;
  return (
    <div className="flex gap-2">
      {current ? <ButtonLink href={href()}>Back to the first page</ButtonLink> : null}
      {next ? <ButtonLink href={href(next)}>Show more</ButtonLink> : null}
    </div>
  );
}

// ------------------------------------------------------------ entry types

/** The latest version of each entry type or app, by id, from versions listed newest first. */
function latestOf<T extends { definition: { id: string; version: number } }>(
  versions: readonly T[],
): T[] {
  const latest = new Map<string, T>();
  for (const v of versions) {
    const seen = latest.get(v.definition.id);
    if (!seen || seen.definition.version < v.definition.version) latest.set(v.definition.id, v);
  }
  return [...latest.values()];
}

/** The structured text form, for what the form does not cover or for pasting a definition. */
function AsText({ children }: { children: ReactNode }) {
  return (
    <details className="rounded-lg border border-line bg-surface-muted p-3">
      <summary className="cursor-pointer text-base font-medium text-ink">
        Write the definition as structured text instead
      </summary>
      <div className="pt-4">{children}</div>
    </details>
  );
}

async function TypesSection({ actor }: { actor: Actor }) {
  const db = appDatabase();
  const [versions, registry] = await Promise.all([
    listEntryTypeVersions(db, actor),
    listUnits(db, actor),
  ]);
  const types = latestOf(versions)
    .map((v) => ({
      id: v.definition.id,
      label: v.definition.label,
      definition: v.definition as unknown as Record<string, unknown>,
    }))
    .sort((a, b) => a.label.localeCompare(b.label, 'en-GB'));
  return (
    <div className="space-y-8">
      <Area
        title="Publish an entry type"
        description="A new kind of entry, or the next version of one. It is checked like every type: a sharing class, a required title field, knowledge types never holding company data."
      >
        <Panel className="max-w-3xl space-y-6">
          <EntryTypeBuilder
            types={types}
            dimensions={registry.dimensions.map((d) => ({ id: d.id, label: d.label }))}
          />
          <AsText>
            <PublishEntryTypeForm />
          </AsText>
        </Panel>
      </Area>
      <Area
        title="Entry types"
        description="Every version, newest first. Retired versions are no longer offered for new entries; entries already written keep working."
      >
        <DataTable<EntryTypeVersion>
          caption="Entry type versions"
          captionHidden
          rows={versions}
          rowKey={(v) => `${v.definition.id}@${v.definition.version}`}
          columns={[
            {
              key: 'type',
              header: 'Entry type',
              cell: (v) => (
                <div className="space-y-0.5">
                  <p className="font-medium" data-user-content>
                    {v.definition.label}
                  </p>
                  <p className="text-sm text-ink-muted" data-user-content>
                    {v.definition.id}
                  </p>
                </div>
              ),
            },
            {
              key: 'version',
              header: 'Version',
              align: 'right',
              cell: (v) => v.definition.version,
            },
            {
              key: 'sharing',
              header: 'Sharing',
              cell: (v) => SHARING_CLASS_LABELS[v.definition.sharingClass],
            },
            {
              key: 'used',
              header: 'Used in',
              cell: (v) => v.definition.allowedIn.map((k) => REPOSITORY_KIND_LABELS[k]).join(', '),
            },
            {
              key: 'fields',
              header: 'Fields',
              align: 'right',
              cell: (v) => v.definition.fields.length,
            },
            {
              key: 'status',
              header: 'Status',
              cell: (v) => (
                <div className="flex flex-wrap gap-1">
                  <Badge tone={v.status === 'active' ? 'positive' : 'neutral'}>
                    {TYPE_STATUS_LABELS[v.status]}
                  </Badge>
                  {v.base ? <Badge tone="insight">Comes with the platform</Badge> : null}
                </div>
              ),
            },
            {
              key: 'actions',
              header: <span className="sr-only">Actions</span>,
              cell: (v) =>
                v.base ? null : (
                  <EntryTypeStatusForm
                    typeId={v.definition.id}
                    version={v.definition.version}
                    label={v.definition.label}
                    status={v.status}
                  />
                ),
            },
          ]}
        />
      </Area>
    </div>
  );
}

// ------------------------------------------------------------ units

async function UnitsSection({ actor }: { actor: Actor }) {
  const registry = await listUnits(appDatabase(), actor);
  const dimensionLabel = new Map(registry.dimensions.map((d) => [d.id, d.label]));
  const units = [...registry.units].sort(
    (a, b) =>
      (dimensionLabel.get(a.dimension) ?? a.dimension).localeCompare(
        dimensionLabel.get(b.dimension) ?? b.dimension,
        'en-GB',
      ) || a.code.localeCompare(b.code, 'en-GB'),
  );
  return (
    <div className="space-y-8">
      <Area
        title="Add a unit"
        description="Units are never changed or removed once added, because entries use them."
      >
        <Panel className="max-w-3xl">
          <AddUnitForm dimensions={registry.dimensions} />
        </Panel>
      </Area>
      <Area title="Units">
        <DataTable
          caption="Units"
          captionHidden
          rows={units}
          rowKey={(u) => u.code}
          columns={[
            {
              key: 'dimension',
              header: 'Measures',
              cell: (u) => dimensionLabel.get(u.dimension) ?? u.dimension,
            },
            { key: 'code', header: 'Code', cell: (u) => <span data-user-content>{u.code}</span> },
            { key: 'label', header: 'Name', cell: (u) => <span data-user-content>{u.label}</span> },
            {
              key: 'symbol',
              header: 'Symbol',
              cell: (u) => <span data-user-content>{u.symbol ?? ''}</span>,
            },
          ]}
        />
      </Area>
    </div>
  );
}

// ------------------------------------------------------------ industries

async function allIndustries(actor: Actor): Promise<Industry[]> {
  const db = appDatabase();
  const out: Industry[] = [];
  let cursor: string | undefined;
  do {
    const page = await listIndustries(db, actor, {
      includeDeprecated: true,
      limit: 200,
      ...(cursor ? { cursor } : {}),
    });
    out.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

async function IndustriesSection({ actor, params }: { actor: Actor; params: Params }) {
  const industries = await allIndustries(actor);
  const label = new Map(industries.map((i) => [i.code, i.label]));
  const code = param(params, 'code');
  const editing = code ? industries.find((i) => i.code === code) : undefined;
  if (code && !editing) notFound();
  const sectors = industries
    .filter((i) => !i.parent && i.code !== code)
    .map((i) => ({ code: i.code, label: i.label }));
  return (
    <div className="space-y-8">
      <Area
        title={editing ? `Change ${editing.label}` : 'Add an industry'}
        description="Companies choose their industry from this list; industry knowledge is tagged with it. A change applies at once."
        {...(editing
          ? {
              actions: (
                <ButtonLink href={consoleHref('industries')}>Add another instead</ButtonLink>
              ),
            }
          : {})}
      >
        <Panel className="max-w-3xl">
          <IndustryForm sectors={sectors} {...(editing ? { industry: editing } : {})} />
        </Panel>
      </Area>
      <Area title="Industries">
        <DataTable<Industry>
          caption="Industries"
          captionHidden
          rows={industries}
          rowKey={(i) => i.code}
          columns={[
            {
              key: 'label',
              header: 'Industry',
              cell: (i) => (
                <div className="space-y-0.5">
                  <p className="font-medium" data-user-content>
                    {i.label}
                  </p>
                  <p className="text-sm text-ink-muted" data-user-content>
                    {i.code}
                  </p>
                </div>
              ),
            },
            {
              key: 'sector',
              header: 'Sector',
              cell: (i) => (
                <span data-user-content>{i.parent ? (label.get(i.parent) ?? i.parent) : ''}</span>
              ),
            },
            {
              key: 'status',
              header: 'Status',
              cell: (i) => (
                <Badge tone={i.status === 'active' ? 'positive' : 'neutral'}>
                  {INDUSTRY_STATUS_LABELS[i.status]}
                </Badge>
              ),
            },
            {
              key: 'actions',
              header: <span className="sr-only">Actions</span>,
              cell: (i) => (
                <ButtonLink
                  size="sm"
                  href={consoleHref('industries', { code: i.code })}
                  aria-label={`Change ${i.label}`}
                >
                  Change
                </ButtonLink>
              ),
            },
          ]}
        />
      </Area>
    </div>
  );
}

// ------------------------------------------------------------ apps

async function AppsSection({ actor }: { actor: Actor }) {
  const versions = await listConnectorDefinitionVersions(appDatabase(), actor);
  const apps = latestOf(versions)
    .map((v) => {
      const { tools, ...definition } = v.definition;
      return {
        id: v.definition.id,
        name: v.definition.name,
        definition: definition as unknown as Record<string, unknown>,
        // JSON is structured text too; the operator changes it like YAML.
        toolsText: tools.length > 0 ? JSON.stringify(tools, null, 2) : '',
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name, 'en-GB'));
  return (
    <div className="space-y-8">
      <Area
        title="Publish an app"
        description={`A new app for the catalogue of ${TERMS.connection.plural.toLowerCase()}, or a new version of one. Apps marked not yet available are listed but cannot be connected.`}
      >
        <Panel className="max-w-3xl space-y-6">
          <AppBuilder apps={apps} />
          <AsText>
            <PublishConnectorForm />
          </AsText>
        </Panel>
      </Area>
      <Area
        title="Apps"
        description="Every version, newest first. Companies connect the latest version of each."
      >
        <DataTable<ConnectorDefinitionVersion>
          caption="App definitions"
          captionHidden
          rows={versions}
          rowKey={(v) => `${v.definition.id}@${v.definition.version}`}
          columns={[
            {
              key: 'app',
              header: 'App',
              cell: (v) => (
                <div className="space-y-0.5">
                  <p className="font-medium" data-user-content>
                    {v.definition.name}
                  </p>
                  <p className="text-sm text-ink-muted" data-user-content>
                    {v.definition.id}
                  </p>
                </div>
              ),
            },
            {
              key: 'version',
              header: 'Version',
              align: 'right',
              cell: (v) => v.definition.version,
            },
            {
              key: 'status',
              header: 'Status',
              cell: (v) => <StatusBadge kind="connector" status={v.definition.status} />,
            },
            {
              key: 'tools',
              header: 'Actions offered',
              align: 'right',
              cell: (v) => v.definition.tools.length,
            },
            {
              key: 'source',
              header: 'Added',
              cell: (v) =>
                v.catalogue ? 'With the platform' : `Published ${formatDate(v.publishedAt)}`,
            },
          ]}
        />
      </Area>
    </div>
  );
}

// ------------------------------------------------------------ usage and limits

async function UsageSection({ actor, params }: { actor: Actor; params: Params }) {
  const db = appDatabase();
  const chosen = param(params, 'org');
  if (chosen) {
    const view = await orNotFound(getOrganisationLimits(db, actor, { orgId: chosen }));
    return (
      <Area
        title={<span data-user-content>Limits for {view.name}</span>}
        description="AI calls stop once the month’s spending reaches the limit. Runs stop for the day once the daily number has started."
        actions={<ButtonLink href={consoleHref('usage')}>Back to usage</ButtonLink>}
      >
        <Panel className="max-w-3xl">
          <LimitsForm
            orgId={view.orgId}
            organisationName={view.name}
            defaults={view.defaults}
            {...view.limits}
          />
        </Panel>
      </Area>
    );
  }
  const requested = param(params, 'period');
  const period = /^\d{4}-(0[1-9]|1[0-2])$/.test(requested) ? requested : currentPeriod();
  const usage = await orNotFound(getUsage(db, actor, { period }));
  const total = usage.organisations.reduce(
    (sum, o) => ({
      cost: sum.cost + o.aiCostUsd,
      calls: sum.calls + o.aiCalls,
      runs: sum.runs + o.runs,
    }),
    { cost: 0, calls: 0, runs: 0 },
  );
  return (
    <div className="space-y-4">
      <form method="get" action={CONSOLE_PATH} className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="section" value="usage" />
        <Field id="usage-period" label="Month" className="w-56">
          <Input id="usage-period" name="period" type="month" defaultValue={period} />
        </Field>
        <Button type="submit">Show</Button>
      </form>
      <p className="text-base text-ink-muted" role="status">
        {monthLabel(usage.period)}: {formatNumber(total.calls)} AI{' '}
        {total.calls === 1 ? 'call' : 'calls'} costing {formatUsd(total.cost)}, and{' '}
        {formatNumber(total.runs)} automation {total.runs === 1 ? 'run' : 'runs'}. Totals only: what
        was asked and what ran stay inside each organisation.
      </p>
      <DataTable<OrganisationUsage>
        caption={`Usage in ${monthLabel(usage.period)}`}
        captionHidden
        rows={usage.organisations}
        rowKey={(o) => o.orgId}
        empty={
          <EmptyState
            title={`Nothing used in ${monthLabel(usage.period)}`}
            explanation="No organisation made an AI call or ran an automation that month, and none has limits of its own."
          />
        }
        columns={[
          {
            key: 'name',
            header: 'Organisation',
            cell: (o) => <span data-user-content>{o.name}</span>,
          },
          {
            key: 'calls',
            header: 'AI calls',
            align: 'right',
            cell: (o) => formatNumber(o.aiCalls),
          },
          {
            key: 'tokens',
            header: 'Tokens in and out',
            align: 'right',
            cell: (o) => `${formatNumber(o.inputTokens)} / ${formatNumber(o.outputTokens)}`,
          },
          { key: 'cost', header: 'AI cost', align: 'right', cell: (o) => formatUsd(o.aiCostUsd) },
          { key: 'runs', header: 'Runs', align: 'right', cell: (o) => formatNumber(o.runs) },
          {
            key: 'limit',
            header: 'AI limit a month',
            align: 'right',
            cell: (o) => formatUsd(o.limitUsd),
          },
          {
            key: 'runsPerDay',
            header: 'Runs a day',
            align: 'right',
            cell: (o) => formatNumber(o.runsPerDay),
          },
          {
            key: 'actions',
            header: <span className="sr-only">Actions</span>,
            cell: (o) => (
              <div className="flex items-center gap-2">
                {o.customLimits ? <Badge tone="accent">Own limits</Badge> : null}
                <ButtonLink
                  size="sm"
                  href={consoleHref('usage', { org: o.orgId })}
                  aria-label={`Set limits for ${o.name}`}
                >
                  Set limits
                </ButtonLink>
              </div>
            ),
          },
        ]}
      />
      <p className="text-sm text-ink-muted">
        To set limits for an organisation not listed, find it under{' '}
        <Link href={consoleHref('publishers')}>Publishers</Link> and choose Limits.
      </p>
    </div>
  );
}

// ------------------------------------------------------------ audit log

const RESULT_TONES: Record<AuditEvent['result'], BadgeTone> = {
  allowed: 'positive',
  denied: 'caution',
  failed: 'critical',
};

async function AuditSection({ actor, params }: { actor: Actor; params: Params }) {
  const db = appDatabase();
  const action = param(params, 'action');
  const since = param(params, 'since');
  const cursor = param(params, 'cursor');
  const validSince = /^\d{4}-\d{2}-\d{2}$/.test(since) ? since : '';
  const [page, members] = await Promise.all([
    orNotFound(
      queryPlatformAudit(db, actor, {
        ...((AUDIT_FILTERS as readonly string[]).includes(action) ? { action } : {}),
        ...(validSince ? { since: `${validSince}T00:00:00.000Z` } : {}),
        ...(cursor ? { cursor } : {}),
        limit: 50,
      }),
    ),
    listMembers(db, actor, { organizationId: actor.orgId }),
  ]);
  const names = new Map(members.map((m) => [m.userId, m.name]));
  const who = (e: AuditEvent): ReactNode => {
    if (e.actor.kind === 'system') return 'The platform';
    const name = names.get(e.actor.id);
    if (name) return <span data-user-content>{name}</span>;
    return e.actor.orgId === actor.orgId ? 'Someone who has left' : 'Another operator';
  };
  return (
    <div className="space-y-4">
      <form method="get" action={CONSOLE_PATH} className="flex flex-wrap items-end gap-3">
        <input type="hidden" name="section" value="audit" />
        <Field id="audit-action" label="What happened" className="w-64">
          <Select id="audit-action" name="action" defaultValue={action}>
            <option value="">Everything</option>
            {AUDIT_FILTERS.map((a) => (
              <option key={a} value={a}>
                {actionLabel(a)}
              </option>
            ))}
          </Select>
        </Field>
        <Field id="audit-since" label="From" className="w-48">
          <Input id="audit-since" name="since" type="date" defaultValue={validSince} />
        </Field>
        <Button type="submit">Show</Button>
      </form>
      <DataTable<AuditEvent>
        caption="Platform audit log"
        captionHidden
        rows={page.items}
        rowKey={(e) => String(e.id)}
        empty={
          <EmptyState
            title="Nothing recorded yet"
            explanation="Changes made in this console appear here, newest first."
          />
        }
        columns={[
          { key: 'at', header: 'When', cell: (e) => formatDateTime(e.at) },
          { key: 'who', header: 'Who', cell: who },
          { key: 'what', header: 'What', cell: (e) => actionLabel(e.action) },
          {
            key: 'detail',
            header: 'Detail',
            cell: (e) => <span data-user-content>{auditSummary(e)}</span>,
          },
          {
            key: 'result',
            header: 'Result',
            cell: (e) => <Badge tone={RESULT_TONES[e.result]}>{RESULT_LABELS[e.result]}</Badge>,
          },
        ]}
      />
      <Paging
        next={page.nextCursor}
        current={cursor}
        href={(c) =>
          consoleHref('audit', { action, since: validSince, ...(c ? { cursor: c } : {}) })
        }
      />
    </div>
  );
}

// ------------------------------------------------------------ the screen

export async function OperatorsScreen({ searchParams }: { searchParams: SearchParams }) {
  const params = await searchParams;
  const section = sectionOf(param(params, 'section'));
  const { actor } = await requireOperator(consoleHref(section));
  return (
    <>
      <PageHeader
        title="Operator console"
        description="Playbook staff curate publishers and maintain the platform’s base data here. Company content is never shown: not private repositories, a Company Brain, data or runs."
      />
      <SectionTabs current={section} />
      <p className="mb-6 max-w-3xl text-base text-ink-muted">{SECTION_DESCRIPTIONS[section]}</p>
      {section === 'publishers' ? (
        <PublishersSection actor={actor} params={params} />
      ) : section === 'types' ? (
        <TypesSection actor={actor} />
      ) : section === 'units' ? (
        <UnitsSection actor={actor} />
      ) : section === 'industries' ? (
        <IndustriesSection actor={actor} params={params} />
      ) : section === 'apps' ? (
        <AppsSection actor={actor} />
      ) : section === 'usage' ? (
        <UsageSection actor={actor} params={params} />
      ) : (
        <AuditSection actor={actor} params={params} />
      )}
    </>
  );
}
