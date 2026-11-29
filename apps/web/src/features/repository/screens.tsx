/**
 * The repository screens, as server components: the list, a new repository, the repository frame
 * and its home (contents by type, drafts, releases and contributors). Route files under app/
 * only render these. Data comes from @playbook/core services with the request's actor; anything the
 * actor cannot see is the not-found screen, never "forbidden".
 */
import Link from 'next/link';
import type { ReactNode } from 'react';
import { BookOpen, FilePen, Tag } from 'lucide-react';
import {
  PlaybookError,
  REPOSITORY_KIND_RULES,
  TERMS,
  type EntryTypeDefinition,
  type IndustryList,
} from '@playbook/contracts';
import {
  appDatabase,
  listContributors,
  listDrafts,
  listEntries,
  listReleases,
  listRepositories,
  type EntriesAtVersion,
  type EntryView as EntryRecord,
  type RepositoryDetails,
} from '@playbook/core';
import {
  AuthorLine,
  Badge,
  ButtonLink,
  DataTable,
  EmptyState,
  PageHeader,
  Panel,
  Section,
  VisibilityBadge,
  formatDate,
  industryLabel,
} from '../../ui';
import { AdaptAction } from '../adaptation/frame';
import { AnswerPanel } from '../answers/panel';
import { CaptureAction } from '../authoring/frame';
import { collaborationFrame } from '../collaboration/frame';
import { requireOrganisation } from '../identity/server';
import { WatchButton } from '../notifications/screens';
import { NewRepositoryForm, StartDraftForm } from './repository-forms';
import { kindLabel, licenceLabel, roleAllows } from './labels';
import { RepositoryTabs, type RepositoryTab } from './repository-tabs';
import {
  catalogue,
  entryType,
  typesFor,
  nameOf,
  peopleNames,
  repositoryContext,
  type RepositoryContext,
} from './server';

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

export function param(params: Record<string, string | string[] | undefined>, name: string): string {
  const value = params[name];
  return typeof value === 'string' ? value : '';
}

export function repositoryHref(repositoryId: string, rest = ''): string {
  return `/repositories/${repositoryId}${rest}`;
}

/** A confirmation shown at the top of a screen after an action that moved here. */
export function Confirmation({ children }: { children: ReactNode }) {
  return (
    <p
      role="status"
      className="mb-6 rounded-lg border border-positive/30 bg-positive-soft px-3.5 py-3 font-medium text-ink"
    >
      {children}
    </p>
  );
}

// ------------------------------------------------------------ list and create

export async function RepositoriesScreen() {
  const { actor, organisation } = await requireOrganisation('/repositories');
  const repositories = await listRepositories(appDatabase(), actor, {
    kind: 'knowledge',
    limit: 200,
  });
  const canCreate = roleAllows(organisation.role, 'repoCreate');
  return (
    <>
      <PageHeader
        title={TERMS.repository.plural}
        description={`Playbooks written in ${organisation.name}. ${TERMS.repository.explanation}`}
        actions={
          canCreate ? (
            <ButtonLink href="/repositories/new" variant="primary">
              New repository
            </ButtonLink>
          ) : null
        }
      />
      <Panel className="p-0">
        <DataTable<RepositoryDetails>
          caption={`Repositories in ${organisation.name}`}
          captionHidden
          rows={repositories}
          rowKey={(r) => r.id}
          empty={
            <EmptyState
              icon={<BookOpen />}
              title="No repositories yet"
              explanation={TERMS.repository.explanation}
              action={
                canCreate ? (
                  <ButtonLink href="/repositories/new" variant="primary">
                    New repository
                  </ButtonLink>
                ) : undefined
              }
            />
          }
          columns={[
            {
              key: 'name',
              header: 'Name',
              cell: (r) => (
                <div>
                  <Link href={repositoryHref(r.id)} className="font-medium text-accent">
                    <span data-user-content>{r.name}</span>
                  </Link>
                  {r.summary ? (
                    <div className="text-sm text-ink-muted" data-user-content>
                      {r.summary}
                    </div>
                  ) : null}
                </div>
              ),
            },
            {
              key: 'visibility',
              header: 'Who can see it',
              width: 'w-40',
              cell: (r) => <VisibilityBadge visibility={r.visibility} />,
            },
            {
              key: 'updated',
              header: 'Last changed',
              width: 'w-44',
              cell: (r) => formatDate(r.updatedAt),
            },
          ]}
        />
      </Panel>
    </>
  );
}

export async function NewRepositoryScreen() {
  const { organisation } = await requireOrganisation('/repositories/new');
  return (
    <>
      <PageHeader
        title="New repository"
        breadcrumbs={[{ label: TERMS.repository.plural, href: '/repositories' }]}
        description="A repository holds one playbook: its principles, processes, rules and metrics, with every version kept."
      />
      <NewRepositoryForm
        canChooseVisibility={roleAllows(organisation.role, 'repoChangeVisibility')}
      />
    </>
  );
}

// ------------------------------------------------------------ the repository frame

/**
 * The frame around every screen of a repository: its name, kind, who can see it, and the tabs
 * Contents, History, Releases and Settings. Settings is offered only inside the organisation.
 */
export async function RepositoryFrame({ id, children }: { id: string; children: ReactNode }) {
  const { repository, outsider, actor } = await repositoryContext(id);
  const base = repositoryHref(repository.id);
  const tabs: RepositoryTab[] = [
    { id: 'contents', label: 'Contents', href: base },
    { id: 'history', label: 'History', href: `${base}/history` },
  ];
  if (REPOSITORY_KIND_RULES[repository.kind].releases)
    tabs.push({ id: 'releases', label: TERMS.release.plural, href: `${base}/releases` });
  const collaboration = await collaborationFrame(id);
  tabs.push(...collaboration.tabs);
  // Ratings and reviews: a released playbook that is not itself a fork.
  if (repository.kind === 'knowledge' && !repository.forkOf && repository.latestRelease)
    tabs.push({ id: 'reviews', label: 'Reviews', href: `${base}/reviews` });
  if (!outsider) tabs.push({ id: 'settings', label: 'Settings', href: `${base}/settings` });
  return (
    <>
      <PageHeader
        title={<span data-user-content>{repository.name}</span>}
        {...(outsider
          ? {}
          : { breadcrumbs: [{ label: TERMS.repository.plural, href: '/repositories' }] })}
        badges={
          <>
            <Badge>{kindLabel(repository.kind)}</Badge>
            <VisibilityBadge visibility={repository.visibility} />
            {repository.latestRelease ? (
              <Badge tone="accent" icon={<Tag aria-hidden />}>
                {TERMS.release.label} {repository.latestRelease.version}
              </Badge>
            ) : null}
            {repository.status === 'archived' ? <Badge tone="caution">Archived</Badge> : null}
          </>
        }
        {...(repository.summary
          ? { description: <span data-user-content>{repository.summary}</span> }
          : {})}
        actions={
          <>
            {collaboration.actions}
            <AdaptAction id={repository.id} />
            <CaptureAction id={repository.id} />
            <WatchButton actor={actor} repositoryId={repository.id} />
          </>
        }
        className="mb-0 border-b-0 pb-3"
      />
      {collaboration.notice}
      <RepositoryTabs base={base} tabs={tabs} />
      {children}
    </>
  );
}

/** Entries grouped by type, in the order of the type labels. */
export function groupByType<E extends EntryRecord>(
  entries: readonly E[],
  types: readonly EntryTypeDefinition[],
): { typeId: string; type: EntryTypeDefinition | undefined; entries: E[] }[] {
  const groups = new Map<string, E[]>();
  for (const entry of entries)
    groups.set(entry.typeId, [...(groups.get(entry.typeId) ?? []), entry]);
  return [...groups.entries()]
    .map(([typeId, list]) => ({ typeId, type: entryType(types, typeId), entries: list }))
    .sort((a, b) =>
      (a.type?.pluralLabel ?? a.typeId).localeCompare(b.type?.pluralLabel ?? b.typeId, 'en-GB'),
    );
}

export function entryTitle(entry: EntryRecord): string {
  return entry.title || 'Untitled entry';
}

// ------------------------------------------------------------ home

async function readContents(context: RepositoryContext): Promise<EntriesAtVersion | null> {
  try {
    return await listEntries(appDatabase(), context.actor, {
      repositoryId: context.repository.id,
      withAuthorship: true,
    });
  } catch (error) {
    // Outside the organisation, a repository with no release has no content to read.
    if (context.outsider && error instanceof PlaybookError && error.code === 'NOT_FOUND')
      return null;
    throw error;
  }
}

function Contents({
  context,
  listing,
  types,
  names,
  startDraft,
}: {
  context: RepositoryContext;
  listing: EntriesAtVersion | null;
  types: readonly EntryTypeDefinition[];
  names: Record<string, string>;
  startDraft: ReactNode;
}) {
  const base = repositoryHref(context.repository.id);
  if (!listing)
    return (
      <EmptyState
        title="Nothing has been released yet"
        explanation="You will see this repository's contents once its author publishes a release."
      />
    );
  if (listing.entries.length === 0)
    return (
      <EmptyState
        icon={<FilePen />}
        title="This repository has no entries yet"
        explanation={`Start a draft to write its principles, processes, rules and metrics. ${TERMS.draft.explanation}`}
        action={startDraft ?? undefined}
      />
    );
  return (
    <div className="space-y-5">
      {groupByType(listing.entries, types).map((group) => (
        <section key={group.typeId} aria-labelledby={`type-${group.typeId}`} className="space-y-2">
          <h3 id={`type-${group.typeId}`} className="text-base font-semibold text-ink">
            {group.type?.pluralLabel ?? 'Other entries'}{' '}
            <span className="font-normal text-ink-muted">({group.entries.length})</span>
          </h3>
          <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
            {group.entries.map((entry) => {
              const written = entry.authorship;
              return (
                <li key={entry.id} className="space-y-0.5 px-4 py-2.5">
                  <Link
                    href={`${base}/entries/${encodeURIComponent(entry.id)}`}
                    className="font-medium text-accent"
                  >
                    <span data-user-content>{entryTitle(entry)}</span>
                  </Link>
                  {written ? (
                    <AuthorLine
                      authorship={written}
                      actorName={(a) => nameOf(names, a, context.outsider)}
                    />
                  ) : null}
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}

function About({
  repository,
  industries,
}: {
  repository: RepositoryDetails;
  industries: IndustryList;
}) {
  const rows: [string, ReactNode][] = [];
  if (repository.objective)
    rows.push(['Objective', <span data-user-content>{repository.objective}</span>]);
  rows.push(['Licence', licenceLabel(repository.licence)]);
  if (repository.industryCodes.length > 0)
    rows.push([
      'Industries',
      repository.industryCodes.map((c) => industryLabel(industries, c)).join(', '),
    ]);
  if (repository.functions.length > 0)
    rows.push(['Functions', <span data-user-content>{repository.functions.join(', ')}</span>]);
  if (repository.useCases.length > 0)
    rows.push(['Use cases', <span data-user-content>{repository.useCases.join(', ')}</span>]);
  rows.push([
    'Changes',
    repository.reviewRequired
      ? `Need a reviewed ${TERMS.changeRequest.label.toLowerCase()}`
      : 'Published straight from a draft',
  ]);
  return (
    <dl className="space-y-2.5 text-sm">
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt className="font-medium text-ink">{label}</dt>
          <dd className="text-ink-muted">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

export async function RepositoryHomeScreen({
  id,
  searchParams,
}: {
  id: string;
  searchParams: SearchParams;
}) {
  const params = await searchParams;
  const context = await repositoryContext(id);
  const { repository, actor, outsider, role } = context;
  const db = appDatabase();
  const base = repositoryHref(repository.id);
  const releasesAllowed = REPOSITORY_KIND_RULES[repository.kind].releases;
  const active = repository.status === 'active';

  const [listing, drafts, releases, contributors, names] = await Promise.all([
    readContents(context),
    listDrafts(db, actor, { repositoryId: repository.id }),
    releasesAllowed ? listReleases(db, actor, { repositoryId: repository.id }) : [],
    listContributors(db, actor, { repositoryId: repository.id }).catch((error: unknown) => {
      if (error instanceof PlaybookError && error.code === 'NOT_FOUND') return [];
      throw error;
    }),
    outsider ? Promise.resolve({}) : peopleNames(actor),
  ]);
  const [{ industries }, types] = await Promise.all([
    catalogue(actor),
    typesFor(actor, listing?.entries.map((e) => e.typeId) ?? []),
  ]);

  const canDraft = !outsider && active && roleAllows(role, 'draftCreate');
  const canRelease = !outsider && active && releasesAllowed && roleAllows(role, 'releaseCreate');
  const startDraft = canDraft ? <StartDraftForm repositoryId={repository.id} /> : null;
  const released = param(params, 'released');

  return (
    <div className="space-y-8">
      {param(params, 'published') ? (
        <Confirmation>Your draft is now part of the repository.</Confirmation>
      ) : null}
      {released ? (
        <Confirmation>
          {TERMS.release.label} {released} is published.
        </Confirmation>
      ) : null}
      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_18rem]">
        <div className="min-w-0 space-y-8">
          {listing ? (
            <AnswerPanel
              actor={actor}
              scope={{
                kind: repository.kind === 'brain' ? 'brain' : 'repository',
                repositoryId: repository.id,
              }}
              answerId={param(params, 'answer')}
            />
          ) : null}
          <Section
            title="Contents"
            description={
              listing?.release && outsider
                ? `As released in ${TERMS.release.label.toLowerCase()} ${listing.release.version}.`
                : undefined
            }
            actions={
              <>
                {canRelease ? (
                  <ButtonLink href={`${base}/releases/new`}>Publish a release</ButtonLink>
                ) : null}
                {listing && listing.entries.length > 0 ? startDraft : null}
              </>
            }
          >
            <Contents
              context={context}
              listing={listing}
              types={types}
              names={names}
              startDraft={startDraft}
            />
          </Section>
          {!outsider ? (
            <Section title={TERMS.draft.plural} description={TERMS.draft.explanation}>
              {drafts.length === 0 ? (
                <p className="text-sm text-ink-muted">No drafts in progress.</p>
              ) : (
                <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
                  {drafts.map((d) => (
                    <li
                      key={d.id}
                      className="flex flex-wrap items-baseline justify-between gap-2 px-4 py-2.5"
                    >
                      <div>
                        <Link href={`${base}/drafts/${d.id}`} className="font-medium text-accent">
                          <span data-user-content>{d.title || 'Untitled draft'}</span>
                        </Link>
                        <div className="text-sm text-ink-muted">
                          {d.ownerUserId
                            ? `Started by ${nameOf(names, { kind: 'user', id: d.ownerUserId, orgId: actor.orgId }, false)}`
                            : 'Started by an AI agent'}
                          {' · '}
                          {d.pendingChanges.length === 0
                            ? 'no unsaved changes'
                            : `${d.pendingChanges.length} unsaved ${d.pendingChanges.length === 1 ? 'change' : 'changes'}`}
                        </div>
                      </div>
                      <span className="text-sm text-ink-muted">
                        Last changed {formatDate(d.updatedAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          ) : null}
        </div>
        <aside className="space-y-8" aria-label="About this repository">
          <Section title="About">
            <About repository={repository} industries={industries} />
          </Section>
          {releasesAllowed ? (
            <Section
              title={TERMS.release.plural}
              actions={
                releases.length > 0 ? (
                  <Link href={`${base}/releases`} className="text-sm text-accent">
                    See all
                  </Link>
                ) : null
              }
            >
              {releases.length === 0 ? (
                <p className="text-sm text-ink-muted">Nothing released yet.</p>
              ) : (
                <ul className="space-y-2 text-sm">
                  {releases.slice(0, 5).map((r) => (
                    <li key={r.id}>
                      <span className="font-medium text-ink">
                        {TERMS.release.label} {r.version}
                      </span>{' '}
                      <span className="text-ink-muted">{formatDate(r.createdAt)}</span>
                      {r.notes ? (
                        <p className="line-clamp-2 text-ink-muted" data-user-content>
                          {r.notes}
                        </p>
                      ) : null}
                    </li>
                  ))}
                </ul>
              )}
            </Section>
          ) : null}
          <Section title="Contributors">
            {contributors.length === 0 ? (
              <p className="text-sm text-ink-muted">No one has written anything yet.</p>
            ) : (
              <ul className="space-y-1.5 text-sm">
                {contributors.map((c) => (
                  <li key={`${c.actor.kind}:${c.actor.id}`}>
                    <span className="font-medium text-ink">{nameOf(names, c.actor, outsider)}</span>{' '}
                    <span className="text-ink-muted">
                      {outsider
                        ? `${c.versions} ${c.versions === 1 ? 'release' : 'releases'}`
                        : `${c.versions} ${c.versions === 1 ? 'version' : 'versions'}`}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </Section>
        </aside>
      </div>
    </div>
  );
}
