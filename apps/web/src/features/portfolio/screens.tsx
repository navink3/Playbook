/**
 * The portfolio screens (/portfolio and /portfolio/[groupId]), as server components. Every read
 * goes through @playbook/core with the request's actor. The owner of a portfolio sees its library, which
 * release each member is on, its recommendations and the metrics members chose to share; a member
 * sees the owner's recommendations and what it shares itself.
 */
import Link from 'next/link';
import type { ReactNode } from 'react';
import { notFound } from 'next/navigation';
import { PlaybookError, TERMS, type UnitsRegistry } from '@playbook/contracts';
import {
  appDatabase,
  getGroup,
  getPortfolioAdoption,
  listGroups,
  listPortfolioLibrary,
  listSharedMetrics,
  listUnits,
  listReleases,
  listUpdateRecommendations,
  type GroupForOrganisation,
  type RepositoryAdoption,
  type SharedMetric,
  type UpdateRecommendation,
} from '@playbook/core';
import {
  Badge,
  ButtonLink,
  DataTable,
  EmptyState,
  PageHeader,
  Panel,
  Section,
  VisibilityBadge,
  formatDate,
  formatDateTime,
  formatQuantity,
} from '../../ui';
import { requireOrganisation } from '../identity/server';
import { RecommendUpdateForm } from './forms';
import {
  OWNER_LIMITS,
  adoptionCounts,
  adoptionSummary,
  behindText,
  portfolioAllows,
  releaseChoices,
} from './labels';

const HOME = '/portfolio';

async function orNotFound<T>(read: Promise<T>): Promise<T> {
  try {
    return await read;
  } catch (error) {
    if (error instanceof PlaybookError && error.code === 'NOT_FOUND') notFound();
    throw error;
  }
}

function memberCount(group: GroupForOrganisation): string {
  const n = group.members?.filter((m) => m.status === 'active').length ?? 0;
  return n === 1 ? '1 member organisation' : `${n} member organisations`;
}

function GroupLink({ group, line }: { group: GroupForOrganisation; line: ReactNode }) {
  return (
    <li className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line py-3 last:border-b-0">
      <Link
        href={`${HOME}/${group.id}`}
        className="text-base font-semibold text-ink hover:underline"
      >
        <span data-user-content>{group.name}</span>
      </Link>
      <span className="text-sm text-ink-muted">{line}</span>
    </li>
  );
}

/** /portfolio: the portfolios the organisation runs and those it belongs to. */
export async function PortfolioHomeScreen() {
  const { actor } = await requireOrganisation(HOME);
  const groups = await listGroups(appDatabase(), actor, { organizationId: actor.orgId });
  const owned = groups.filter((g) => g.owned);
  const joined = groups.filter((g) => !g.owned && g.status === 'active');
  return (
    <>
      <PageHeader
        title={TERMS.group.label}
        description={TERMS.group.explanation}
        actions={<ButtonLink href="/settings/portfolios">Manage portfolios</ButtonLink>}
      />
      <div className="space-y-8">
        <Section
          title={`${TERMS.group.plural} you run`}
          description="Share repositories with your member organisations, see which release each is on and recommend updates."
        >
          {owned.length === 0 ? (
            <EmptyState
              title="You do not run any portfolios yet"
              explanation="Create a portfolio and invite organisations in Settings."
              action={<ButtonLink href="/settings/portfolios">Create a portfolio</ButtonLink>}
            />
          ) : (
            <Panel>
              <ul>
                {owned.map((g) => (
                  <GroupLink key={g.id} group={g} line={memberCount(g)} />
                ))}
              </ul>
            </Panel>
          )}
        </Section>
        <Section
          title={`${TERMS.group.plural} you belong to`}
          description="Recommendations from the organisations that run them, and what you share with them."
        >
          {joined.length === 0 ? (
            <EmptyState
              title="You do not belong to any portfolios"
              explanation="Invitations to join appear in Settings, under Portfolios."
            />
          ) : (
            <Panel>
              <ul>
                {joined.map((g) => (
                  <GroupLink
                    key={g.id}
                    group={g}
                    line={
                      <>
                        Run by <span data-user-content>{g.ownerName}</span>
                      </>
                    }
                  />
                ))}
              </ul>
            </Panel>
          )}
        </Section>
      </div>
    </>
  );
}

// ------------------------------------------------------------ the owner's view

function AdoptionTable({ adoption }: { adoption: RepositoryAdoption }) {
  return (
    <DataTable
      caption={`Which release of ${adoption.repository.name} each member is on`}
      captionHidden
      rowKey={(m) => m.orgId}
      rows={adoption.members}
      empty={<EmptyState title="No member organisations yet" />}
      columns={[
        {
          key: 'organisation',
          header: 'Organisation',
          cell: (m) => <span data-user-content>{m.name || 'An organisation'}</span>,
        },
        {
          key: 'forked',
          header: 'Forked',
          cell: (m) => (m.forked ? `Release ${m.forkedRelease ?? ''}` : 'Not forked'),
        },
        {
          key: 'current',
          header: 'On release',
          cell: (m) => (m.forked ? (m.currentRelease ?? 'Not known') : ''),
        },
        {
          key: 'behind',
          header: 'Up to date',
          cell: (m) =>
            m.forked ? (
              <Badge tone={m.releasesBehind === 0 ? 'positive' : 'caution'}>
                {behindText(m.releasesBehind)}
              </Badge>
            ) : (
              <Badge>Not forked</Badge>
            ),
        },
      ]}
    />
  );
}

function RecommendationList({
  recommendations,
  owned,
}: {
  recommendations: readonly UpdateRecommendation[];
  owned: boolean;
}) {
  if (recommendations.length === 0)
    return (
      <EmptyState
        title="No recommendations yet"
        explanation={
          owned
            ? 'Recommend a release to tell every member organisation to take it.'
            : 'When the organisation that runs this portfolio recommends a release, it appears here.'
        }
      />
    );
  return (
    <Panel>
      <ul>
        {recommendations.map((r) => (
          <li key={r.id} className="space-y-1 border-b border-line py-3 last:border-b-0">
            <p className="flex flex-wrap items-center gap-2 text-base">
              <Link
                href={`/repositories/${r.repositoryId}`}
                className="font-semibold text-ink hover:underline"
              >
                <span data-user-content>{r.repositoryName}</span>
              </Link>
              <span>release {r.version ?? ''}</span>
              {r.ownFork ? (
                r.ownFork.taken ? (
                  <Badge tone="positive">Your fork has it</Badge>
                ) : (
                  <Badge tone="caution">
                    Your fork is on {r.ownFork.currentRelease ?? 'an older release'}
                  </Badge>
                )
              ) : null}
            </p>
            {r.message ? (
              <p className="text-base text-ink" data-user-content>
                {r.message}
              </p>
            ) : null}
            <p className="text-sm text-ink-muted">
              Recommended <time dateTime={r.createdAt}>{formatDateTime(r.createdAt)}</time>
            </p>
            {r.ownFork && !r.ownFork.taken ? (
              <ButtonLink size="sm" href={`/repositories/${r.ownFork.repositoryId}/updates`}>
                Update your fork
              </ButtonLink>
            ) : null}
            {!owned && !r.ownFork ? (
              <ButtonLink size="sm" href={`/repositories/${r.repositoryId}`}>
                Open the repository
              </ButtonLink>
            ) : null}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

function latestValue(units: UnitsRegistry, metric: SharedMetric): { value: string; asOf: string } {
  const [latest] = metric.values;
  return latest
    ? { value: formatQuantity(units, latest.value), asOf: formatDate(latest.asOf) }
    : { value: 'No value yet', asOf: '' };
}

function SharedMetricsTable({
  metrics,
  units,
  showOrganisation,
}: {
  metrics: readonly SharedMetric[];
  units: UnitsRegistry;
  showOrganisation: boolean;
}) {
  return (
    <DataTable
      caption="Shared metrics"
      captionHidden
      rowKey={(m) => m.id}
      rows={metrics}
      empty={
        <EmptyState
          title="No metrics shared yet"
          explanation={
            showOrganisation
              ? 'Member organisations choose which metrics to share with you, in their settings.'
              : 'Choose metrics to share in Settings, under Portfolios.'
          }
        />
      }
      columns={[
        ...(showOrganisation
          ? [
              {
                key: 'organisation',
                header: 'Organisation',
                cell: (m: SharedMetric) => <span data-user-content>{m.orgName}</span>,
              },
            ]
          : []),
        {
          key: 'metric',
          header: 'Metric',
          cell: (m) => <span data-user-content>{m.label}</span>,
        },
        { key: 'value', header: 'Latest value', cell: (m) => latestValue(units, m).value },
        { key: 'asOf', header: 'As of', cell: (m) => latestValue(units, m).asOf },
      ]}
    />
  );
}

async function OwnerView({
  group,
  role,
}: {
  group: GroupForOrganisation;
  role: Parameters<typeof portfolioAllows>[0];
}) {
  const { actor } = await requireOrganisation(`${HOME}/${group.id}`);
  const db = appDatabase();
  const seesAdoption = portfolioAllows(role, 'viewAdoption');
  const recommends = portfolioAllows(role, 'recommend');
  const [library, adoption, recommendations, metrics, units] = await Promise.all([
    listPortfolioLibrary(db, actor, { groupId: group.id }),
    seesAdoption ? getPortfolioAdoption(db, actor, { groupId: group.id }) : null,
    listUpdateRecommendations(db, actor, { groupId: group.id }),
    seesAdoption ? listSharedMetrics(db, actor, { groupId: group.id }) : null,
    listUnits(db, actor),
  ]);
  // Every release of each repository, newest first, so an older one can be recommended too (a
  // member may not be ready for the latest).
  const releasesOf = new Map(
    recommends
      ? await Promise.all(
          (adoption?.repositories ?? []).map(
            async (r) =>
              [
                r.repository.id,
                releaseChoices(r, await listReleases(db, actor, { repositoryId: r.repository.id })),
              ] as const,
          ),
        )
      : [],
  );
  return (
    <div className="space-y-8">
      <p className="max-w-3xl text-base text-ink-muted">{OWNER_LIMITS}</p>
      <Section
        title="Library"
        description="Your repositories shared with this portfolio. Share another from its Settings tab."
      >
        <DataTable
          caption="Repositories shared with this portfolio"
          captionHidden
          rowKey={(x) => x.repository.id}
          rows={library}
          empty={
            <EmptyState
              title="Nothing shared with this portfolio yet"
              explanation="Open one of your repositories, go to Settings and share it with this portfolio."
              action={<ButtonLink href="/repositories">Your repositories</ButtonLink>}
            />
          }
          columns={[
            {
              key: 'name',
              header: TERMS.repository.label,
              cell: (x) => (
                <Link
                  href={`/repositories/${x.repository.id}`}
                  className="font-medium text-ink hover:underline"
                >
                  <span data-user-content>{x.repository.name}</span>
                </Link>
              ),
            },
            {
              key: 'visibility',
              header: 'Who can see it',
              cell: (x) => <VisibilityBadge visibility={x.repository.visibility} />,
            },
            {
              key: 'release',
              header: 'Latest release',
              cell: (x) =>
                x.latestRelease
                  ? `${x.latestRelease.version}, ${formatDate(x.latestRelease.createdAt)}`
                  : 'Nothing released yet',
            },
          ]}
        />
      </Section>

      {adoption ? (
        <Section
          title="Adoption"
          description="Which release of each repository your member organisations forked, and how far behind they are."
        >
          {adoption.repositories.length === 0 ? (
            <EmptyState
              title="No released repositories in the library"
              explanation="Members can fork a repository once it has a release."
            />
          ) : (
            <div className="space-y-6">
              {adoption.repositories.map((r) => (
                <Panel key={r.repository.id} className="space-y-3">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <h3 className="text-base font-semibold text-ink">
                      <span data-user-content>{r.repository.name}</span>{' '}
                      <span className="font-normal text-ink-muted">
                        latest release {r.latestRelease.version}
                      </span>
                    </h3>
                    <p className="text-sm text-ink-muted">
                      {adoptionSummary(adoptionCounts(r.members))}
                    </p>
                  </div>
                  <AdoptionTable adoption={r} />
                  {recommends ? (
                    <details className="rounded-md border border-line p-3">
                      <summary className="cursor-pointer text-base font-medium text-ink">
                        Recommend an update
                      </summary>
                      <div className="pt-3">
                        <RecommendUpdateForm
                          groupId={group.id}
                          repositoryId={r.repository.id}
                          repositoryName={r.repository.name}
                          releases={releasesOf.get(r.repository.id) ?? releaseChoices(r, [])}
                        />
                      </div>
                    </details>
                  ) : null}
                </Panel>
              ))}
            </div>
          )}
        </Section>
      ) : null}

      <Section
        title="Recommendations"
        description="Releases you recommended to members, newest first."
      >
        <RecommendationList recommendations={recommendations} owned />
      </Section>

      {metrics ? (
        <Section
          title="Shared metrics"
          description="Figures member organisations chose to share with you. A member can stop sharing at any time."
        >
          <SharedMetricsTable metrics={metrics} units={units} showOrganisation />
        </Section>
      ) : null}
    </div>
  );
}

/** The releases a recommendation can name: the latest, as the adoption view knows it. */
// ------------------------------------------------------------ a member's view

async function MemberView({ group }: { group: GroupForOrganisation }) {
  const { actor } = await requireOrganisation(`${HOME}/${group.id}`);
  const db = appDatabase();
  const [library, recommendations, metrics, units] = await Promise.all([
    listPortfolioLibrary(db, actor, { groupId: group.id }),
    listUpdateRecommendations(db, actor, { groupId: group.id }),
    listSharedMetrics(db, actor, { groupId: group.id }),
    listUnits(db, actor),
  ]);
  return (
    <div className="space-y-8">
      <Section
        title="Library"
        description={
          <>
            Repositories <span data-user-content>{group.ownerName}</span> shares with this
            portfolio. Open one to read its releases or fork it.
          </>
        }
      >
        <DataTable
          caption="Repositories this portfolio shares with you"
          captionHidden
          rowKey={(x) => x.repository.id}
          rows={library}
          empty={
            <EmptyState
              title="Nothing shared with this portfolio yet"
              explanation={
                <>
                  <span data-user-content>{group.ownerName}</span> has not shared a repository with
                  this portfolio.
                </>
              }
            />
          }
          columns={[
            {
              key: 'name',
              header: TERMS.repository.label,
              cell: (x) => (
                <Link
                  href={`/repositories/${x.repository.id}`}
                  className="font-medium text-ink hover:underline"
                >
                  <span data-user-content>{x.repository.name}</span>
                </Link>
              ),
            },
            {
              key: 'release',
              header: 'Latest release',
              cell: (x) =>
                x.latestRelease
                  ? `${x.latestRelease.version}, ${formatDate(x.latestRelease.createdAt)}`
                  : 'Nothing released yet',
            },
          ]}
        />
      </Section>
      <Section
        title="Recommended updates"
        description={
          <>
            Releases <span data-user-content>{group.ownerName}</span> recommends its member
            organisations take.
          </>
        }
        actions={
          <ButtonLink href={`/library?shared=1&creator=${encodeURIComponent(group.ownerOrgId)}`}>
            Repositories shared with you
          </ButtonLink>
        }
      >
        <RecommendationList recommendations={recommendations} owned={false} />
      </Section>
      <Section
        title="What you share"
        description={
          <>
            <span data-user-content>{group.ownerName}</span> sees which release your forks are on,
            and these metrics. It never sees your forks, Company Brain, data or runs.
          </>
        }
        actions={<ButtonLink href="/settings/portfolios">Choose what to share</ButtonLink>}
      >
        <SharedMetricsTable metrics={metrics} units={units} showOrganisation={false} />
      </Section>
    </div>
  );
}

/** /portfolio/[groupId]: one portfolio, as its owner or as a member organisation sees it. */
export async function PortfolioScreen({ groupId }: { groupId: string }) {
  const { actor, organisation } = await requireOrganisation(`${HOME}/${groupId}`);
  const group = await orNotFound(
    getGroup(appDatabase(), actor, { groupId }).catch((error: unknown) => {
      // An address that is not a portfolio id at all is simply not found.
      if (error instanceof PlaybookError && error.code === 'VALIDATION_FAILED')
        throw new PlaybookError('NOT_FOUND');
      throw error;
    }),
  );
  // A member that was invited, declined or left sees the invitation in Settings instead.
  if (!group.owned && group.status !== 'active') notFound();
  return (
    <>
      <PageHeader
        title={<span data-user-content>{group.name}</span>}
        breadcrumbs={[{ label: TERMS.group.plural, href: HOME }]}
        badges={
          <Badge>
            {group.owned ? (
              'You run this portfolio'
            ) : (
              <>
                Run by <span data-user-content>{group.ownerName}</span>
              </>
            )}
          </Badge>
        }
        {...(group.description
          ? { description: <span data-user-content>{group.description}</span> }
          : {})}
      />
      {group.owned ? (
        <OwnerView group={group} role={organisation.role} />
      ) : (
        <MemberView group={group} />
      )}
    </>
  );
}
