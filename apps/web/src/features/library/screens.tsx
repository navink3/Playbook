/**
 * The library (/library) and an author's page (/creators/[orgSlug]), as server components. Every
 * read goes through @playbook/core with the request's actor, so the library shows only released
 * repositories the person's organisation may see, and an author the person cannot see is the
 * not-found screen.
 */
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { BookOpen, Search } from 'lucide-react';
import { PlaybookError } from '@playbook/contracts';
import {
  appDatabase,
  getCreator,
  listLibraryFilters,
  searchLibrary,
  type LibraryFilterOption,
  type LibraryFilters,
} from '@playbook/core';
import {
  Badge,
  Button,
  ButtonLink,
  EmptyState,
  Field,
  Input,
  PageHeader,
  Panel,
  Section,
  Select,
  cn,
} from '../../ui';
import { requireOrganisation } from '../identity/server';
import {
  EMPTY_QUERY,
  isFiltered,
  libraryHref,
  parseLibraryQuery,
  resultCountText,
  toSearchInput,
  type LibraryQuery,
} from './labels';
import { RepositoryCard } from './repository-card';

type Params = Record<string, string | string[] | undefined>;

/** Results per page. */
const PAGE_SIZE = 20;

function industryLabelsOf(filters: LibraryFilters): Map<string, string> {
  return new Map(filters.industries.map((o) => [o.value, o.label]));
}

function FilterSelect({
  id,
  name,
  label,
  value,
  options,
  anyLabel,
}: {
  id: string;
  name: keyof LibraryQuery;
  label: string;
  value: string;
  options: readonly LibraryFilterOption[];
  anyLabel: string;
}) {
  // A value from the address that no visible repository has still shows as chosen.
  const known = value === '' || options.some((o) => o.value === value);
  return (
    <Field id={id} label={label}>
      <Select id={id} name={name} defaultValue={value}>
        <option value="">{anyLabel}</option>
        {known ? null : <option value={value}>{value}</option>}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label} ({o.count})
          </option>
        ))}
      </Select>
    </Field>
  );
}

function LibraryTabs({ query }: { query: LibraryQuery }) {
  const tabs = [
    { label: 'All repositories', shared: false },
    { label: 'Shared with you', shared: true },
  ];
  return (
    <nav aria-label="Library" className="mb-6 flex gap-1 border-b border-line">
      {tabs.map((tab) => {
        const active = query.shared === tab.shared;
        return (
          <Link
            key={tab.label}
            href={libraryHref({ ...EMPTY_QUERY, shared: tab.shared })}
            aria-current={active ? 'page' : undefined}
            className={cn(
              '-mb-px border-b-2 px-3 py-2 text-base font-medium',
              active
                ? 'border-accent text-ink'
                : 'border-transparent text-ink-muted hover:text-ink',
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}

function SearchForm({ query, filters }: { query: LibraryQuery; filters: LibraryFilters }) {
  return (
    <form method="get" action="/library" role="search" aria-label="Search the library">
      <Panel className="space-y-4">
        {query.shared ? <input type="hidden" name="shared" value="1" /> : null}
        <Field id="library-q" label="Search">
          <Input
            id="library-q"
            name="q"
            type="search"
            defaultValue={query.q}
            placeholder="Words, such as procurement or pricing"
          />
        </Field>
        <Field
          id="library-objective"
          label="Business objective"
          hint="Words from what the repository sets out to achieve."
        >
          <Input id="library-objective" name="objective" defaultValue={query.objective} />
        </Field>
        <FilterSelect
          id="library-industry"
          name="industry"
          label="Industry"
          value={query.industry}
          options={filters.industries}
          anyLabel="Any industry"
        />
        <FilterSelect
          id="library-function"
          name="function"
          label="Business function"
          value={query.function}
          options={filters.functions}
          anyLabel="Any function"
        />
        <FilterSelect
          id="library-creator"
          name="creator"
          label="Author"
          value={query.creator}
          options={filters.creators}
          anyLabel="Any author"
        />
        <FilterSelect
          id="library-use-case"
          name="useCase"
          label="Use case"
          value={query.useCase}
          options={filters.useCases}
          anyLabel="Any use case"
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" variant="primary">
            <Search aria-hidden className="size-4" />
            Search
          </Button>
          {isFiltered(query) ? (
            <ButtonLink href={libraryHref({ ...EMPTY_QUERY, shared: query.shared })}>
              Clear filters
            </ButtonLink>
          ) : null}
        </div>
      </Panel>
    </form>
  );
}

/** The library: released repositories the organisation may see, searched and filtered. */
export async function LibraryScreen({ searchParams }: { searchParams: Params }) {
  const query = parseLibraryQuery(searchParams);
  const { actor } = await requireOrganisation(libraryHref(query));
  const db = appDatabase();
  const filters = await listLibraryFilters(db, actor, {});
  let page;
  try {
    page = await searchLibrary(db, actor, toSearchInput(query, PAGE_SIZE));
  } catch (error) {
    // A list position from an old address: start again from the first page.
    if (error instanceof PlaybookError && error.code === 'VALIDATION_FAILED' && query.after)
      page = await searchLibrary(db, actor, toSearchInput({ ...query, after: '' }, PAGE_SIZE));
    else throw error;
  }
  const industryLabels = industryLabelsOf(filters);
  const filtered = isFiltered(query);

  return (
    <>
      <PageHeader
        title="Library"
        description="Find a playbook to adopt. The library lists the released repositories you can see: public ones, those shared with your organisation or its portfolios, and your own."
      />
      <LibraryTabs query={query} />
      <div className="grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
        <div>
          <SearchForm query={query} filters={filters} />
        </div>
        <Section
          title={query.shared ? 'Shared with you' : 'Results'}
          description={
            query.shared
              ? 'Repositories other organisations share with yours, or with a portfolio you belong to.'
              : undefined
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p role="status" className="text-base text-ink-muted">
              {resultCountText(page.total, query.shared)}
            </p>
            <nav aria-label="Order" className="flex flex-wrap gap-2 text-sm">
              {(
                [
                  ['', query.q ? 'Best match' : 'By name'],
                  ['rating', 'Highest rated'],
                ] as const
              ).map(([sort, label]) => (
                <Link
                  key={sort || 'best'}
                  href={libraryHref(query, { sort, after: '' })}
                  aria-current={query.sort === sort ? 'true' : undefined}
                  className={
                    query.sort === sort
                      ? 'rounded-md border border-accent bg-accent-soft px-2 py-1 font-medium text-accent-ink'
                      : 'rounded-md border border-line px-2 py-1 text-accent'
                  }
                >
                  {label}
                </Link>
              ))}
            </nav>
          </div>
          {page.items.length === 0 ? (
            <EmptyState
              icon={<BookOpen />}
              title={
                filtered
                  ? 'Nothing matches'
                  : query.shared
                    ? 'Nothing is shared with you yet'
                    : 'Nothing has been released yet'
              }
              explanation={
                filtered
                  ? 'Try fewer words or clear some filters.'
                  : query.shared
                    ? 'When another organisation or a portfolio shares a released repository with you, it appears here.'
                    : 'Repositories appear here once their first release is published.'
              }
              {...(filtered
                ? {
                    action: (
                      <ButtonLink href={libraryHref({ ...EMPTY_QUERY, shared: query.shared })}>
                        Clear filters
                      </ButtonLink>
                    ),
                  }
                : {})}
            />
          ) : (
            <ul aria-label="Repositories found" className="space-y-3">
              {page.items.map((item) => (
                <li key={item.repository.id}>
                  <RepositoryCard
                    repository={item.repository}
                    creator={item.creator}
                    forkCount={item.forkCount}
                    {...(item.rating ? { rating: item.rating } : {})}
                    matched={item.matched}
                    industryLabels={industryLabels}
                  />
                </li>
              ))}
            </ul>
          )}
          {query.after || page.nextCursor ? (
            <div className="flex flex-wrap gap-2">
              {query.after ? (
                <ButtonLink href={libraryHref(query, { after: '' })}>
                  Back to the first results
                </ButtonLink>
              ) : null}
              {page.nextCursor ? (
                <ButtonLink href={libraryHref(query, { after: page.nextCursor })}>
                  Show more results
                </ButtonLink>
              ) : null}
            </div>
          ) : null}
        </Section>
      </div>
    </>
  );
}

const PUBLISHER_BADGES: Record<string, string> = {
  verified: 'Verified author',
  featured: 'Featured author',
};

/** An author's page: the organisation and its released repositories the person can see. */
export async function CreatorScreen({ orgSlug }: { orgSlug: string }) {
  const { actor } = await requireOrganisation(`/creators/${encodeURIComponent(orgSlug)}`);
  const db = appDatabase();
  let creator;
  try {
    creator = await getCreator(db, actor, { orgSlug });
  } catch (error) {
    if (
      error instanceof PlaybookError &&
      (error.code === 'NOT_FOUND' || error.code === 'VALIDATION_FAILED')
    )
      notFound();
    throw error;
  }
  const filters = await listLibraryFilters(db, actor, {});
  const industryLabels = industryLabelsOf(filters);
  const { organisation, repositories } = creator;
  const badge = organisation.publisherStatus
    ? PUBLISHER_BADGES[organisation.publisherStatus]
    : undefined;
  return (
    <>
      <PageHeader
        title={<span data-user-content>{organisation.name}</span>}
        breadcrumbs={[{ label: 'Library', href: '/library' }]}
        badges={badge ? <Badge tone="positive">{badge}</Badge> : null}
        description={
          organisation.publisherBio ? (
            <span data-user-content>{organisation.publisherBio}</span>
          ) : (
            'An author of playbooks on Playbook.'
          )
        }
        actions={
          <ButtonLink href={libraryHref({ ...EMPTY_QUERY, creator: organisation.slug })}>
            Search their repositories
          </ButtonLink>
        }
      />
      <Section
        title="Released repositories"
        description={
          repositories.length === 1
            ? '1 repository you can see.'
            : `${repositories.length} repositories you can see.`
        }
      >
        {repositories.length === 0 ? (
          <EmptyState
            icon={<BookOpen />}
            title="Nothing released for you yet"
            explanation="When this organisation releases a repository you can see, it appears here."
          />
        ) : (
          <ul aria-label="Released repositories" className="space-y-3">
            {repositories.map((repository) => (
              <li key={repository.id}>
                <RepositoryCard
                  repository={repository}
                  forkCount={creator.forkCounts[repository.id] ?? 0}
                  industryLabels={industryLabels}
                />
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
}
