/**
 * Recommending an update to a portfolio's members (recommendUpdate). The owner names a release of a
 * repository in the library; the recommendation is stored in the owner's organisation and every
 * active member organisation's owners and admins are told through the Event
 * portfolio.update-recommended (audience group-members), delivered after commit. The message stays
 * with the recommendation (members read it in the portfolio); the event carries only the API
 * outside fields.
 */
import { and, desc, eq, inArray } from 'drizzle-orm';
import { validationError } from '@playbook/contracts';
import { schema, type Transaction } from '@playbook/db';
import { defineService } from '../service/index.js';
import { personOf, readReleaseRows } from '../repositories/load.js';
import type { ReleaseRow } from '../repositories/model.js';
import { libraryOf } from './adoption.js';
import {
  loadOwnedPortfolio,
  loadPortfolio,
  organisationNames,
  type PortfolioResource,
} from './load.js';
import type { UpdateRecommendation } from './model.js';

const UUID = { type: 'string', format: 'uuid' } as const;

export interface RecommendUpdateInput {
  groupId: string;
  repositoryId: string;
  releaseId: string;
  message?: string;
}

type RecommendationRow = typeof schema.updateRecommendations.$inferSelect;

function toRecommendation(
  row: RecommendationRow,
  extra: Partial<UpdateRecommendation> = {},
): UpdateRecommendation {
  return {
    id: row.id,
    groupId: row.groupId,
    repositoryId: row.repositoryId,
    releaseId: row.releaseId,
    ...(row.message ? { message: row.message } : {}),
    createdBy: row.createdBy,
    createdAt: new Date(row.createdAt).toISOString(),
    ...extra,
  };
}

/**
 * Recommends a release of a repository in the portfolio library to every member
 * (portfolio.recommend-update). Refused when the repository is not in the library or the release
 * is not one of its releases. Members are told in their inbox and by email.
 */
export const recommendUpdate = defineService<
  RecommendUpdateInput,
  PortfolioResource,
  UpdateRecommendation
>({
  action: 'portfolio.recommend-update',
  input: {
    type: 'object',
    required: ['groupId', 'repositoryId', 'releaseId'],
    additionalProperties: false,
    properties: {
      groupId: UUID,
      repositoryId: UUID,
      releaseId: UUID,
      message: { type: 'string', maxLength: 2000 },
    },
  },
  load: (tx, input, actor) => loadOwnedPortfolio(tx, input.groupId, actor.orgId),
  act: async ({ tx, actor, input, resource, emit }) => {
    const entry = (await libraryOf(tx, resource)).find((x) => x.row.id === input.repositoryId);
    if (!entry)
      throw validationError([
        {
          field: '/repositoryId',
          code: 'invalid',
          message: 'This repository is not shared with the portfolio.',
        },
      ]);
    const release = entry.releases.find((r) => r.id === input.releaseId);
    if (!release)
      throw validationError([
        {
          field: '/releaseId',
          code: 'invalid',
          message: 'This is not a release of the repository.',
        },
      ]);
    const message = input.message?.trim() || null;
    const [row] = await tx
      .insert(schema.updateRecommendations)
      .values({
        groupId: resource.id,
        orgId: resource.ownerOrgId,
        repositoryId: entry.row.id,
        releaseId: release.id,
        message,
        createdBy: personOf(actor),
      })
      .returning();
    const ownerName = (await organisationNames(tx, [resource.ownerOrgId])).get(resource.ownerOrgId);
    emit({
      name: 'portfolio.update-recommended',
      subject: { kind: 'group', id: resource.id },
      payload: {
        groupId: resource.id,
        groupName: resource.name,
        ...(ownerName ? { ownerName } : {}),
        repositoryId: entry.row.id,
        repositoryName: entry.row.name,
        version: release.version,
        releaseId: release.id,
      },
    });
    return toRecommendation(row!, { repositoryName: entry.row.name, version: release.version });
  },
  auditDetails: (output) => ({
    groupId: output.groupId,
    repositoryId: output.repositoryId,
    releaseId: output.releaseId,
  }),
});

/** Whether release `current` is the same as or later than `target`. */
function atLeast(current: ReleaseRow, target: ReleaseRow): boolean {
  if (current.major !== target.major) return current.major > target.major;
  if (current.minor !== target.minor) return current.minor > target.minor;
  return current.patch >= target.patch;
}

/** For a member: its own forks of each repository, read from its own fork_adoptions rows. */
async function ownForks(tx: Transaction, orgId: string, repositoryIds: readonly string[]) {
  if (repositoryIds.length === 0) return [];
  const a = schema.forkAdoptions;
  return tx
    .select({
      forkRepositoryId: a.forkRepositoryId,
      sourceRepositoryId: a.sourceRepositoryId,
      currentReleaseId: a.currentReleaseId,
    })
    .from(a)
    .where(and(eq(a.forkOrgId, orgId), inArray(a.sourceRepositoryId, [...repositoryIds])));
}

/**
 * The portfolio's recommendations, newest first (group.view). The owner organisation sees every
 * one; an active member sees those row-level security shows it, with its own most up-to-date
 * fork of each repository and whether that fork already took the release. A recommendation for
 * a repository the member can no longer see is left out.
 */
export const listUpdateRecommendations = defineService<
  { groupId: string },
  PortfolioResource,
  UpdateRecommendation[]
>({
  action: 'group.view',
  input: {
    type: 'object',
    required: ['groupId'],
    additionalProperties: false,
    properties: { groupId: UUID },
  },
  load: (tx, input, actor) =>
    loadPortfolio(tx, input.groupId, actor.orgId, { allowOwner: true, statuses: ['active'] }),
  act: async ({ tx, actor, resource }) => {
    const u = schema.updateRecommendations;
    const rows = await tx
      .select()
      .from(u)
      .where(eq(u.groupId, resource.id))
      .orderBy(desc(u.createdAt), desc(u.id));
    const repositoryIds = [...new Set(rows.map((r) => r.repositoryId))];
    const r = schema.repositories;
    const repositories = repositoryIds.length
      ? await tx.select({ id: r.id, name: r.name }).from(r).where(inArray(r.id, repositoryIds))
      : [];
    const names = new Map(repositories.map((x) => [x.id, x.name]));
    const releases = new Map<string, ReleaseRow[]>();
    for (const id of names.keys()) releases.set(id, await readReleaseRows(tx, id));
    const forks = resource.owned ? [] : await ownForks(tx, actor.orgId, [...names.keys()]);

    const out: UpdateRecommendation[] = [];
    for (const row of rows) {
      const name = names.get(row.repositoryId);
      if (name === undefined) continue;
      const list = releases.get(row.repositoryId) ?? [];
      const release = list.find((x) => x.id === row.releaseId);
      let ownFork: UpdateRecommendation['ownFork'];
      if (!resource.owned) {
        const mine = forks
          .filter((f) => f.sourceRepositoryId === row.repositoryId)
          .map((f) => ({ fork: f, current: list.find((x) => x.id === f.currentReleaseId) }))
          .sort(
            (a, b) =>
              (b.current ? list.length - list.indexOf(b.current) : 0) -
              (a.current ? list.length - list.indexOf(a.current) : 0),
          )[0];
        if (mine)
          ownFork = {
            repositoryId: mine.fork.forkRepositoryId,
            ...(mine.current ? { currentRelease: mine.current.version } : {}),
            taken: !!(mine.current && release && atLeast(mine.current, release)),
          };
      }
      out.push(
        toRecommendation(row, {
          repositoryName: name,
          ...(release ? { version: release.version } : {}),
          ...(ownFork ? { ownFork } : {}),
        }),
      );
    }
    return out;
  },
  auditDetails: (output, { resource }) => ({
    groupId: resource.id,
    recommendations: output.length,
  }),
});
