/**
 * The history screens, as server components: the version timeline, one version exactly as it was,
 * compare, the releases list and the history of one entry. Route files under app/ only render
 * these. Every read goes through @playbook/core with the request's actor; anything the actor cannot see
 * is the not-found screen, never "forbidden". Outside the owning organisation history is the list
 * of releases and compare works between releases only (VISIBILITY_RULES).
 */
import type { ReactNode } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { PlaybookError, TERMS, decisionFor, type Comparison } from '@playbook/contracts';
import {
  appDatabase,
  compareRepositoryVersions,
  getEntry,
  getEntryHistory,
  getVersion,
  listEntries,
  listReleases,
  listVersions,
  type EntryHistoryItem,
  type EntryView as EntryRecord,
  type ReleaseSummary,
  type VersionSummary,
} from '@playbook/core';
import {
  Badge,
  ButtonLink,
  EmptyState,
  EntryView,
  ErrorMessage,
  Panel,
  Section,
  Timeline,
  formatDateTime,
  toPlaybookErrorShape,
  type Breadcrumb,
  type TimelineItem,
} from '../../ui';
import { ComparePicker, type VersionOption } from './compare-picker';
import { ComparisonView, type EntrySnapshot } from './comparison-view';
import { FieldValue } from './field-value';
import {
  CHANGE_LABELS,
  VERSION_KIND_LABELS,
  type TypeIndex,
  byFieldOrder,
  fieldKeyOf,
  fieldLabel,
  keyInWords,
  shorten,
  typeLabel,
  typePluralLabel,
  versionBadgeLabel,
} from './labels';
import {
  entryTypes,
  historyPaths as paths,
  isNotFound,
  orNotFound,
  requireRepository,
  valueContext,
  type RepositoryContext,
} from './server';

type Params<T> = Promise<T>;
type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function param(params: Record<string, string | string[] | undefined>, name: string): string {
  const value = params[name];
  return typeof value === 'string' ? value : '';
}

/**
 * The heading of a screen inside the repository frame, which already holds the page's main heading
 * and the way back to the repository: a second-level heading, no breadcrumbs.
 */
function PageHeader({
  title,
  description,
  badges,
  actions,
}: {
  title: ReactNode;
  description?: ReactNode;
  badges?: ReactNode;
  actions?: ReactNode;
  breadcrumbs?: Breadcrumb[];
}) {
  return (
    <div className="mt-6 mb-6 flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-xl font-semibold tracking-tight text-ink">{title}</h2>
          {badges}
        </div>
        {description ? <p className="max-w-3xl text-base text-ink-muted">{description}</p> : null}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-2">{actions}</div> : null}
    </div>
  );
}

function crumbs(ctx: RepositoryContext, ...more: Breadcrumb[]): Breadcrumb[] {
  return [
    { label: TERMS.repository.plural, href: '/repositories' },
    { label: ctx.repository.name, href: paths.repository(ctx.repository.id) },
    ...more,
  ];
}

/** A version's release number, and its kind when it is more than a plain save. */
function VersionBadges({
  version,
  showRelease = true,
}: {
  version: VersionSummary;
  showRelease?: boolean;
}) {
  return (
    <>
      {showRelease && version.releaseVersion ? (
        <Badge tone="positive">{versionBadgeLabel(version)}</Badge>
      ) : null}
      {version.kind !== 'edit' && version.kind !== 'initial' ? (
        <Badge>{VERSION_KIND_LABELS[version.kind]}</Badge>
      ) : null}
    </>
  );
}

function Message({ text }: { text: string }) {
  return <span data-user-content="">{text}</span>;
}

/** A version's name in a list: when it was saved and what its author said about it. */
function versionOptionLabel(version: VersionSummary): string {
  const release = version.releaseVersion
    ? `${TERMS.release.label} ${version.releaseVersion}: `
    : '';
  return `${release}${shorten(version.message, 50)} (${formatDateTime(version.createdAt)})`;
}

// ------------------------------------------------------------ history

export async function HistoryScreen({
  params,
  searchParams,
}: {
  params: Params<{ id: string }>;
  searchParams: SearchParams;
}) {
  const { id } = await params;
  const ctx = await requireRepository(id, paths.history(id));
  const full = ctx.insider && param(await searchParams, 'show') === 'all';
  const versions = await orNotFound(
    listVersions(appDatabase(), ctx.actor, {
      repositoryId: ctx.repository.id,
      mode: full ? 'full' : 'first-parent',
      limit: 500,
    }),
  );
  const held = new Set(versions.map((v) => v.id));
  const items: TimelineItem[] = versions.map((version, i) => {
    // Outside the organisation the list is of releases: compare each with the release before.
    const before = ctx.insider ? version.parents.find((p) => held.has(p)) : versions[i + 1]?.id;
    return {
      id: version.id,
      title: (
        <Link
          href={paths.version(ctx.repository.id, version.id)}
          className="text-ink underline-offset-2 hover:underline"
        >
          <Message text={version.message} />
        </Link>
      ),
      at: version.createdAt,
      actor: ctx.actorName(version.author),
      meta: <VersionBadges version={version} />,
      tone: version.releaseVersion ? 'positive' : i === 0 ? 'accent' : 'neutral',
      description: (
        <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
          <Link
            href={paths.version(ctx.repository.id, version.id)}
            className="text-accent underline underline-offset-2"
          >
            Open this version
          </Link>
          {before ? (
            <Link
              href={paths.compare(ctx.repository.id, before, version.id)}
              className="text-accent underline underline-offset-2"
            >
              {ctx.insider ? 'What changed in this version' : 'What changed in this release'}
            </Link>
          ) : null}
        </div>
      ),
    };
  });

  return (
    <>
      <PageHeader
        title="History"
        breadcrumbs={crumbs(ctx)}
        description={
          ctx.insider
            ? `Every version of ${ctx.repository.name}, newest first. Open any version to see it exactly as it was.`
            : `The releases of ${ctx.repository.name}, newest first. Open any release to see it exactly as it was published.`
        }
        actions={
          <>
            <ButtonLink href={paths.releases(ctx.repository.id)}>{TERMS.release.plural}</ButtonLink>
            {versions.length > 1 ? (
              <ButtonLink href={paths.compare(ctx.repository.id)} variant="primary">
                Compare two versions
              </ButtonLink>
            ) : null}
          </>
        }
      />
      {ctx.insider ? (
        <p className="mb-4 text-sm text-ink-muted">
          {full ? (
            <>
              Showing every version, including those saved in drafts.{' '}
              <Link
                href={paths.history(ctx.repository.id)}
                className="text-accent underline underline-offset-2"
              >
                Show only the main line of versions
              </Link>
            </>
          ) : (
            <>
              Showing the main line of versions.{' '}
              <Link
                href={`${paths.history(ctx.repository.id)}?show=all`}
                className="text-accent underline underline-offset-2"
              >
                Include versions saved in drafts
              </Link>
            </>
          )}
        </p>
      ) : null}
      {items.length === 0 ? (
        <EmptyState
          title={`No ${TERMS.release.plural.toLowerCase()} yet`}
          explanation="Its author has not published a release yet. Releases appear here when they do."
        />
      ) : (
        <Panel>
          <Timeline items={items} label="History" />
        </Panel>
      )}
    </>
  );
}

// ------------------------------------------------------------ one version

function titleOf(types: TypeIndex, entry: { title: string; typeId: string }): string {
  return entry.title || `Untitled ${typeLabel(types, entry.typeId).toLowerCase()}`;
}

type ValueContext = Awaited<ReturnType<typeof valueContext>>;

function EntryAtVersion({
  ctx,
  types,
  values,
  entry,
  titles,
}: {
  ctx: RepositoryContext;
  types: TypeIndex;
  values: ValueContext;
  entry: EntryRecord;
  titles: ReadonlyMap<string, string>;
}) {
  const type = types.get(entry.typeId);
  return (
    <Panel className="space-y-3">
      <div id={`entry-${entry.id}`} className="scroll-mt-4">
        {type ? (
          <EntryView
            type={type}
            data={entry.data}
            units={values.units}
            industries={values.industries}
            referenceLabel={(ref) => titles.get(ref.entryId)}
          />
        ) : (
          <article className="space-y-3">
            <header className="space-y-1">
              <span className="text-xs font-semibold tracking-wide text-ink-subtle uppercase">
                {TERMS.entry.label}
              </span>
              <h2 className="text-xl font-semibold text-ink" data-user-content="">
                {titleOf(types, entry)}
              </h2>
            </header>
            <dl className="grid gap-x-6 gap-y-3 sm:grid-cols-[12rem_1fr]">
              {Object.entries(entry.data).map(([key, value]) => (
                <div key={key} className="contents">
                  <dt className="text-sm font-medium text-ink-muted">{keyInWords(key)}</dt>
                  <dd className="min-w-0 text-base text-ink" data-user-content="">
                    <FieldValue field={undefined} value={value} ctx={values} />
                  </dd>
                </div>
              ))}
            </dl>
          </article>
        )}
      </div>
      <Link
        href={paths.entryHistory(ctx.repository.id, entry.id)}
        className="inline-block text-sm text-accent underline underline-offset-2"
      >
        History of this entry
      </Link>
    </Panel>
  );
}

export async function VersionScreen({
  params,
}: {
  params: Params<{ id: string; versionId: string }>;
}) {
  const { id, versionId } = await params;
  const ctx = await requireRepository(id, paths.version(id, versionId));
  const db = appDatabase();
  const details = await orNotFound(
    getVersion(db, ctx.actor, { repositoryId: ctx.repository.id, versionId }),
  );
  const [latest] = await orNotFound(
    listVersions(db, ctx.actor, { repositoryId: ctx.repository.id, limit: 1 }),
  );
  const [types, values] = await Promise.all([
    entryTypes(
      ctx.actor,
      details.entries.map((e) => e.typeId),
    ),
    valueContext(ctx.actor),
  ]);
  const version = details.version;
  const current = latest?.id === version.id;
  const titles = new Map(details.entries.map((e) => [e.id, titleOf(types, e)]));
  const groups = new Map<string, EntryRecord[]>();
  for (const entry of details.entries)
    groups.set(entry.typeId, [...(groups.get(entry.typeId) ?? []), entry]);
  const previousWord = ctx.insider ? 'version' : 'release';

  return (
    <>
      <PageHeader
        title={
          version.releaseVersion
            ? `${TERMS.release.label} ${version.releaseVersion}`
            : `${TERMS.version.label} of ${formatDateTime(version.createdAt)}`
        }
        breadcrumbs={crumbs(ctx, { label: 'History', href: paths.history(ctx.repository.id) })}
        badges={<VersionBadges version={version} showRelease={false} />}
        description={<Message text={version.message} />}
        actions={
          current ? null : (
            <ButtonLink href={paths.compare(ctx.repository.id, version.id, latest?.id)}>
              Compare with the current {previousWord}
            </ButtonLink>
          )
        }
      />
      <div className="space-y-8">
        <Panel className="space-y-1">
          <p className="text-base text-ink">
            {VERSION_KIND_LABELS[version.kind]} by{' '}
            <span className="font-medium">{ctx.actorName(version.author)}</span> on{' '}
            <time dateTime={version.createdAt}>{formatDateTime(version.createdAt)}</time>.
          </p>
          <p className="text-sm text-ink-muted">
            {current
              ? `This is the current ${previousWord}.`
              : 'This is a past version, shown exactly as it was saved. It cannot be changed.'}
          </p>
        </Panel>

        <Section
          title={`What changed in this ${previousWord}`}
          actions={
            details.comparedWith && details.summary.length > 0 ? (
              <Link
                href={paths.compare(ctx.repository.id, details.comparedWith, version.id)}
                className="text-sm text-accent underline underline-offset-2"
              >
                See every change, entry by entry
              </Link>
            ) : null
          }
        >
          {!details.comparedWith ? (
            <p className="text-base text-ink-muted">
              {ctx.insider
                ? 'This is the first version, so there is nothing earlier to compare it with.'
                : 'This is the first release, so there is nothing earlier to compare it with.'}
            </p>
          ) : details.summary.length === 0 ? (
            <p className="text-base text-ink-muted">
              No entries changed since the {previousWord} before.
            </p>
          ) : (
            <Panel>
              <ul aria-label="Summary of changes" className="list-disc space-y-1 pl-5 text-base">
                {details.summary.map((line, i) => (
                  <li key={i}>{line}</li>
                ))}
              </ul>
            </Panel>
          )}
        </Section>

        <Section
          title={`${TERMS.entry.plural} in this ${previousWord}`}
          description={`${details.entries.length} ${details.entries.length === 1 ? 'entry' : 'entries'}, exactly as they were.`}
        >
          {details.entries.length === 0 ? (
            <EmptyState
              title={`No ${TERMS.entry.plural.toLowerCase()}`}
              explanation={`This ${previousWord} has no entries.`}
            />
          ) : (
            <div className="space-y-6">
              {[...groups].map(([typeId, entries]) => (
                <section
                  key={typeId}
                  aria-label={typePluralLabel(types, typeId)}
                  className="space-y-3"
                >
                  <h3 className="text-base font-semibold text-ink">
                    {typePluralLabel(types, typeId)} ({entries.length})
                  </h3>
                  {entries.map((entry) => (
                    <EntryAtVersion
                      key={entry.id}
                      ctx={ctx}
                      types={types}
                      values={values}
                      entry={entry}
                      titles={titles}
                    />
                  ))}
                </section>
              ))}
            </div>
          )}
        </Section>
      </div>
    </>
  );
}

// ------------------------------------------------------------ compare

function snapshots(entries: readonly EntryRecord[]): Map<string, EntrySnapshot> {
  return new Map(entries.map((e) => [e.id, e]));
}

export async function CompareScreen({
  params,
  searchParams,
}: {
  params: Params<{ id: string }>;
  searchParams: SearchParams;
}) {
  const { id } = await params;
  const query = await searchParams;
  const ctx = await requireRepository(id, paths.compare(id));
  const db = appDatabase();
  const repositoryId = ctx.repository.id;

  // What can be compared: every version on the main line, or outside the organisation the releases
  // (compare between releases only).
  let options: VersionOption[];
  if (ctx.insider) {
    const versions = await orNotFound(listVersions(db, ctx.actor, { repositoryId, limit: 200 }));
    options = versions.map((v) => ({ value: v.id, label: versionOptionLabel(v) }));
  } else {
    const releases = await orNotFound(listReleases(db, ctx.actor, { repositoryId }));
    options = releases.map((r) => ({
      value: r.commitId,
      label: `${TERMS.release.label} ${r.version}, ${formatDateTime(r.createdAt)}`,
    }));
  }

  const header = (
    <PageHeader
      title={TERMS.compare.label}
      breadcrumbs={crumbs(ctx, { label: 'History', href: paths.history(repositoryId) })}
      description={TERMS.compare.explanation}
    />
  );
  if (options.length < 2 && !param(query, 'from') && !param(query, 'to'))
    return (
      <>
        {header}
        <EmptyState
          title="Nothing to compare yet"
          explanation={
            ctx.insider
              ? 'Compare needs at least two versions. Save another version to compare it with this one.'
              : 'Compare needs at least two releases.'
          }
        />
      </>
    );

  let to = param(query, 'to') || (options[0]?.value ?? 'main');
  let from = param(query, 'from');
  if (!from) {
    const at = options.findIndex((o) => o.value === to);
    from = options[at + 1]?.value ?? options[1]?.value ?? to;
  }

  let comparison: Comparison | null = null;
  let problem: ReturnType<typeof toPlaybookErrorShape> | null = null;
  let fromEntries = new Map<string, EntrySnapshot>();
  let toEntries = new Map<string, EntrySnapshot>();
  try {
    comparison = await compareRepositoryVersions(db, ctx.actor, { repositoryId, from, to });
    const [before, after] = await Promise.all([
      listEntries(db, ctx.actor, { repositoryId, at: comparison.from }),
      listEntries(db, ctx.actor, { repositoryId, at: comparison.to }),
    ]);
    fromEntries = snapshots(before.entries);
    toEntries = snapshots(after.entries);
  } catch (error) {
    if (error instanceof PlaybookError && error.code === 'NOT_FOUND') notFound();
    if (!(error instanceof PlaybookError && error.code === 'VALIDATION_FAILED')) throw error;
    problem = toPlaybookErrorShape(error);
  }

  // A release number or "main" in the address is shown as the version it stands for.
  if (comparison) {
    from = comparison.from;
    to = comparison.to;
  }
  const extra = (value: string, label: string) =>
    options.some((o) => o.value === value) ? [] : [{ value, label }];
  const choices = [
    ...extra(to, 'The chosen later version'),
    ...options,
    ...extra(from, 'The chosen earlier version'),
  ];
  const sameVersion = comparison !== null && comparison.from === comparison.to;
  const [types, values] = await Promise.all([
    entryTypes(ctx.actor, comparison?.changes.map((c) => c.typeId) ?? []),
    valueContext(ctx.actor),
  ]);

  return (
    <>
      {header}
      <div className="space-y-8">
        <Panel className="space-y-3">
          <ComparePicker
            action={paths.compare(repositoryId)}
            options={choices.filter(
              (o, i) => choices.findIndex((other) => other.value === o.value) === i,
            )}
            from={from}
            to={to}
          />
          {comparison ? (
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
              <Link
                href={paths.version(repositoryId, comparison.from)}
                className="text-accent underline underline-offset-2"
              >
                Open the earlier version
              </Link>
              <Link
                href={paths.version(repositoryId, comparison.to)}
                className="text-accent underline underline-offset-2"
              >
                Open the later version
              </Link>
              <Link
                href={paths.compare(repositoryId, to, from)}
                className="text-accent underline underline-offset-2"
              >
                Swap them
              </Link>
            </div>
          ) : null}
        </Panel>
        {problem ? <ErrorMessage error={problem} /> : null}
        {sameVersion ? (
          <EmptyState
            title="This is the same version twice"
            explanation="Choose two different versions to see what changed between them."
          />
        ) : comparison ? (
          <ComparisonView
            comparison={comparison}
            types={types}
            fromEntries={fromEntries}
            toEntries={toEntries}
            ctx={values}
            entryHistoryHref={(entryId) => paths.entryHistory(repositoryId, entryId)}
          />
        ) : null}
      </div>
    </>
  );
}

// ------------------------------------------------------------ releases

export async function ReleasesScreen({ params }: { params: Params<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireRepository(id, paths.releases(id));
  const repositoryId = ctx.repository.id;
  const releases = await orNotFound(listReleases(appDatabase(), ctx.actor, { repositoryId }));
  const canRelease =
    ctx.insider &&
    ctx.repository.kind !== 'brain' &&
    decisionFor('release.create', ctx.organisation.role) === 'A';

  return (
    <>
      <PageHeader
        title={TERMS.release.plural}
        breadcrumbs={crumbs(ctx)}
        description={TERMS.release.explanation}
        actions={
          canRelease ? (
            <ButtonLink href={paths.newRelease(repositoryId)} variant="primary">
              Publish a release
            </ButtonLink>
          ) : null
        }
      />
      {ctx.repository.kind === 'brain' ? (
        <EmptyState
          title={`A ${TERMS.brain.label} has no releases`}
          explanation={TERMS.brain.explanation}
        />
      ) : releases.length === 0 ? (
        <EmptyState
          title={`No ${TERMS.release.plural.toLowerCase()} yet`}
          explanation={
            ctx.insider
              ? 'Publish a release when the repository is ready for others to use. Each release has a number and notes on what changed.'
              : 'Its author has not published a release yet.'
          }
        />
      ) : (
        <ol className="space-y-4" aria-label={TERMS.release.plural}>
          {releases.map((release, i) => (
            <li key={release.id}>
              <ReleaseItem
                ctx={ctx}
                release={release}
                previous={releases[i + 1]}
                latest={i === 0}
              />
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

function ReleaseItem({
  ctx,
  release,
  previous,
  latest,
}: {
  ctx: RepositoryContext;
  release: ReleaseSummary;
  previous: ReleaseSummary | undefined;
  latest: boolean;
}) {
  const repositoryId = ctx.repository.id;
  return (
    <Panel className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold text-ink">
          {TERMS.release.label} {release.version}
        </h2>
        {latest ? <Badge tone="positive">Latest</Badge> : null}
      </div>
      <p className="text-sm text-ink-muted">
        Published by {ctx.personName(release.createdBy)} on{' '}
        <time dateTime={release.createdAt}>{formatDateTime(release.createdAt)}</time>
      </p>
      {release.notes.trim() ? (
        <div className="text-base whitespace-pre-wrap text-ink" data-user-content="">
          {release.notes}
        </div>
      ) : (
        <p className="text-base text-ink-muted">No notes were written for this release.</p>
      )}
      <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <Link
          href={paths.version(repositoryId, release.commitId)}
          className="text-accent underline underline-offset-2"
        >
          Open {TERMS.release.label.toLowerCase()} {release.version}
        </Link>
        {previous ? (
          <Link
            href={paths.compare(repositoryId, previous.version, release.version)}
            className="text-accent underline underline-offset-2"
          >
            Compare with {TERMS.release.label.toLowerCase()} {previous.version}
          </Link>
        ) : null}
      </div>
    </Panel>
  );
}

// ------------------------------------------------------------ one entry's history

/** How many earlier changes of an entry are worked out field by field. */
const DETAILED_ITEMS = 25;

async function changedFieldLabels(
  ctx: RepositoryContext,
  types: TypeIndex,
  entryId: string,
  item: EntryHistoryItem,
  before: EntryHistoryItem | undefined,
): Promise<string[] | null> {
  if (item.change !== 'changed' || !before) return null;
  try {
    const comparison = await compareRepositoryVersions(appDatabase(), ctx.actor, {
      repositoryId: ctx.repository.id,
      from: before.version.id,
      to: item.version.id,
    });
    const change = comparison.changes.find((c) => c.entryId === entryId);
    if (!change) return null;
    const type = types.get(change.typeId);
    return byFieldOrder(type, change.fields).map((f) => fieldLabel(type, fieldKeyOf(f.path)));
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
}

export async function EntryHistoryScreen({
  params,
}: {
  params: Params<{ id: string; entryId: string }>;
}) {
  const { id, entryId } = await params;
  const ctx = await requireRepository(id, paths.entryHistory(id, entryId));
  const db = appDatabase();
  const repositoryId = ctx.repository.id;
  const history = await orNotFound(
    getEntryHistory(db, ctx.actor, { repositoryId, entryId, limit: 200 }),
  );
  if (history.length === 0) notFound();

  // The entry as it last stood, for its title and type.
  const lastHeld = history.find((h) => h.entryHash !== null);
  const entry = lastHeld
    ? await orNotFound(getEntry(db, ctx.actor, { repositoryId, entryId, at: lastHeld.version.id }))
    : null;
  const removed = history[0]!.change === 'removed';
  const types = await entryTypes(ctx.actor, entry ? [entry.typeId] : []);
  const label = entry ? typeLabel(types, entry.typeId) : TERMS.entry.label;
  const title = entry ? titleOf(types, entry) : 'An entry';

  const fieldLabels = await Promise.all(
    history.map((item, i) =>
      i < DETAILED_ITEMS ? changedFieldLabels(ctx, types, entryId, item, history[i + 1]) : null,
    ),
  );

  const items: TimelineItem[] = history.map((item, i) => {
    const fields = fieldLabels[i];
    const before = history[i + 1];
    return {
      id: `${item.version.id}-${i}`,
      title: (
        <>
          {CHANGE_LABELS[item.change]}
          {fields && fields.length > 0 ? `: ${fields.join(', ')}` : ''}
        </>
      ),
      at: item.version.createdAt,
      actor: ctx.actorName(item.version.author),
      meta: <VersionBadges version={item.version} />,
      tone:
        item.change === 'added' ? 'positive' : item.change === 'removed' ? 'critical' : 'accent',
      description: (
        <div className="space-y-1">
          <p className="text-sm text-ink-muted">
            <Message text={item.version.message} />
          </p>
          <div className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <Link
              href={`${paths.version(repositoryId, item.version.id)}${item.change === 'removed' ? '' : `#entry-${entryId}`}`}
              className="text-accent underline underline-offset-2"
            >
              Open this version
            </Link>
            {before ? (
              <Link
                href={paths.compare(repositoryId, before.version.id, item.version.id)}
                className="text-accent underline underline-offset-2"
              >
                Compare with the version before
              </Link>
            ) : null}
          </div>
        </div>
      ),
    };
  });

  return (
    <>
      <PageHeader
        title={
          <>
            History of <span data-user-content="">{title}</span>
          </>
        }
        badges={<Badge>{label}</Badge>}
        breadcrumbs={crumbs(ctx, { label: 'History', href: paths.history(repositoryId) })}
        description={
          removed
            ? `This entry was removed in the latest ${ctx.insider ? 'version' : 'release'}. Its earlier versions are still here.`
            : `Every ${ctx.insider ? 'version' : 'release'} that added, changed or removed this entry, newest first.`
        }
        actions={
          removed ? null : (
            <ButtonLink href={paths.entry(repositoryId, entryId)}>Open this entry</ButtonLink>
          )
        }
      />
      <Panel>
        <Timeline items={items} label={`History of ${title}`} />
      </Panel>
    </>
  );
}
