/**
 * The portfolio library and the adoption view (C9 getPortfolioAdoption). The library is the
 * owner's repositories shared with the portfolio that its members can reach. Adoption is read
 * from fork_adoptions, which row-level security shows to the source's owner: which organisation
 * forked which release, and the release it is on now. No fork id, fork content, Company Brain,
 * data or runs is read or returned (C7 portfolio-limits).
 */
import { and, eq, inArray, ne } from 'drizzle-orm';
import { schema, type Transaction } from '@hub/db';
import { defineService } from '../service/index.js';
import { toReleaseSummary, toRepository } from '../repositories/model.js';
import { readReleaseRows } from '../repositories/load.js';
import type { ReleaseRow } from '../repositories/model.js';
import { activeMembers, loadOwnedPortfolio, type PortfolioResource } from './load.js';
import type {
  MemberAdoption,
  PortfolioAdoption,
  PortfolioRepository,
  RepositoryAdoption,
} from './model.js';

const UUID = { type: 'string', format: 'uuid' } as const;
const GROUP_INPUT = {
  type: 'object',
  required: ['groupId'],
  additionalProperties: false,
  properties: { groupId: UUID },
} as const;

/**
 * The repositories of the owner organisation shared with the portfolio, by name, each with its
 * releases (newest first). A share takes effect only while the repository is shared or public,
 * so a private one, a Company Brain or one holding company data is not in the library. Archived
 * repositories are left out.
 */
export async function libraryOf(
  tx: Transaction,
  portfolio: PortfolioResource,
): Promise<{ row: typeof schema.repositories.$inferSelect; releases: ReleaseRow[] }[]> {
  const s = schema.repositoryShares;
  const r = schema.repositories;
  const shares = await tx
    .select({ repositoryId: s.repositoryId })
    .from(s)
    .where(
      and(
        eq(s.orgId, portfolio.ownerOrgId),
        eq(s.granteeKind, 'group'),
        eq(s.granteeId, portfolio.id),
      ),
    );
  if (shares.length === 0) return [];
  const rows = await tx
    .select()
    .from(r)
    .where(
      and(
        inArray(
          r.id,
          shares.map((x) => x.repositoryId),
        ),
        eq(r.orgId, portfolio.ownerOrgId),
        eq(r.kind, 'knowledge'),
        inArray(r.visibility, ['shared', 'public']),
        eq(r.containsPrivateClass, false),
        ne(r.status, 'archived'),
      ),
    );
  rows.sort((a, b) => a.name.localeCompare(b.name, 'en-GB') || a.id.localeCompare(b.id));
  const out = [];
  for (const row of rows) out.push({ row, releases: await readReleaseRows(tx, row.id) });
  return out;
}

/**
 * The portfolio library: the owner's repositories shared with the portfolio, with their latest
 * release. Anyone in the owner organisation may read it (group.view); members get NOT_FOUND
 * (see change request 034 for a members' library).
 */
export const listPortfolioLibrary = defineService<
  { groupId: string },
  PortfolioResource,
  PortfolioRepository[]
>({
  action: 'group.view',
  input: GROUP_INPUT,
  load: (tx, input, actor) => loadOwnedPortfolio(tx, input.groupId, actor.orgId),
  act: async ({ tx, resource }) =>
    (await libraryOf(tx, resource)).map(({ row, releases }) => ({
      repository: toRepository(row, releases[0] ?? null),
      latestRelease: releases[0] ? toReleaseSummary(releases[0]) : null,
    })),
  auditDetails: (output, { resource }) => ({ groupId: resource.id, repositories: output.length }),
});

/** Which of the source's releases a fork is on, and how far behind the newest that is. */
function adoptionOf(
  releases: readonly ReleaseRow[],
  forks: readonly { forkedReleaseId: string; currentReleaseId: string }[],
): Omit<MemberAdoption, 'orgId' | 'name'> {
  if (forks.length === 0) return { forked: false, forks: 0 };
  const position = (id: string) => {
    const index = releases.findIndex((r) => r.id === id);
    return index === -1 ? releases.length : index;
  };
  // The most up to date fork: the fewest releases behind.
  const best = [...forks].sort(
    (a, b) => position(a.currentReleaseId) - position(b.currentReleaseId),
  )[0]!;
  const forkedRelease = releases.find((r) => r.id === best.forkedReleaseId);
  const currentRelease = releases.find((r) => r.id === best.currentReleaseId);
  return {
    forked: true,
    ...(forkedRelease ? { forkedRelease: forkedRelease.version } : {}),
    ...(currentRelease ? { currentRelease: currentRelease.version } : {}),
    releasesBehind: position(best.currentReleaseId),
    forks: forks.length,
  };
}

/**
 * The adoption view (C9 getPortfolioAdoption, portfolio.view-adoption): for each released
 * repository in the library, every active member organisation, whether it forked, which release
 * it forked, which release it is on and how many releases behind the newest that is.
 */
export const getPortfolioAdoption = defineService<
  { groupId: string },
  PortfolioResource,
  PortfolioAdoption
>({
  action: 'portfolio.view-adoption',
  input: GROUP_INPUT,
  load: (tx, input, actor) => loadOwnedPortfolio(tx, input.groupId, actor.orgId),
  act: async ({ tx, resource }) => {
    const library = (await libraryOf(tx, resource)).filter((x) => x.releases.length > 0);
    const members = await activeMembers(tx, resource.id);
    const a = schema.forkAdoptions;
    const rows =
      library.length && members.length
        ? await tx
            .select({
              sourceRepositoryId: a.sourceRepositoryId,
              forkOrgId: a.forkOrgId,
              forkedReleaseId: a.forkedReleaseId,
              currentReleaseId: a.currentReleaseId,
            })
            .from(a)
            .where(
              and(
                eq(a.orgId, resource.ownerOrgId),
                inArray(
                  a.sourceRepositoryId,
                  library.map((x) => x.row.id),
                ),
                inArray(
                  a.forkOrgId,
                  members.map((m) => m.orgId),
                ),
              ),
            )
        : [];
    const repositories: RepositoryAdoption[] = library.map(({ row, releases }) => ({
      repository: toRepository(row, releases[0]!),
      latestRelease: toReleaseSummary(releases[0]!),
      members: members.map((m) => ({
        orgId: m.orgId,
        name: m.name,
        ...adoptionOf(
          releases,
          rows.filter((x) => x.sourceRepositoryId === row.id && x.forkOrgId === m.orgId),
        ),
      })),
    }));
    return { groupId: resource.id, repositories };
  },
  auditDetails: (output, { resource }) => ({
    groupId: resource.id,
    repositories: output.repositories.length,
  }),
});
