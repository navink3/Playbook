/**
 * Portfolios (C9 Portfolios) to core/portfolio (WP-34): the portfolio library (C9 1.9.0, change
 * request 034 A), the adoption view, recommending a release to members, and the metrics members
 * choose to share. The services decide who sees
 * what; a portfolio owner never reads fork content, the Company Brain, data or runs.
 */
import {
  getPortfolioAdoption,
  listPortfolioLibrary,
  listSharedMetrics,
  recommendUpdate,
  revokeSharedMetric,
  shareMetric,
  type PortfolioAdoption,
} from '@hub/core';
import { operations } from '../types';
import { paged } from '../wire';
import { wireRelease, wireRepository } from './convert';

function wireAdoption(adoption: PortfolioAdoption) {
  return {
    repositories: adoption.repositories.map((r) => ({
      repository: wireRepository(r.repository),
      latestRelease: wireRelease(r.latestRelease),
      members: r.members,
    })),
  };
}

export const portfolioOperations = operations({
  listPortfolioLibrary: {
    handle: async ({ db, actor, path, query, options }) =>
      paged(
        (await listPortfolioLibrary(db, actor, { groupId: path.groupId }, options)).map((x) =>
          wireRepository(x.repository),
        ),
        query,
      ),
  },

  getPortfolioAdoption: {
    handle: async ({ db, actor, path, options }) =>
      wireAdoption(await getPortfolioAdoption(db, actor, { groupId: path.groupId }, options)),
  },

  recommendUpdate: {
    handle: ({ db, actor, path, body, options }) =>
      recommendUpdate(db, actor, { ...body, groupId: path.groupId }, options),
  },

  listSharedMetrics: {
    handle: async ({ db, actor, path, query, options }) =>
      paged(await listSharedMetrics(db, actor, { groupId: path.groupId }, options), query),
  },

  shareMetric: {
    handle: ({ db, actor, path, body, options }) =>
      shareMetric(db, actor, { ...body, groupId: path.groupId }, options),
  },

  revokeSharedMetric: {
    handle: ({ db, actor, path, options }) =>
      revokeSharedMetric(
        db,
        actor,
        { groupId: path.groupId, sharedMetricId: path.sharedMetricId },
        options,
      ),
  },
});
