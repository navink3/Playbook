/**
 * Opportunities (C9 Opportunities, change request 043) to core/opportunities: which playbooks
 * fit the company, worked out on request from what the Hub knows about it. Read inside the
 * organisation only: another organisation's id is NOT_FOUND. listSuggestedLinks is under
 * Adaptation, for a fork.
 */
import {
  explainOpportunity,
  getOpportunity,
  listSuggestedLinks,
  scanOpportunities,
  type Fit,
} from '@hub/core';
import { operations } from '../types';
import { paged, sameOrganisation } from '../wire';

export const opportunityOperations = operations({
  scanOpportunities: {
    // For an outside AI tool, only what the switches "allow export and outside AI tools" allow.
    handle: async ({ db, actor, path, query, options, outsideTool }) => {
      sameOrganisation(path.orgId, actor.orgId);
      const items = await scanOpportunities(
        db,
        actor,
        {
          ...(query.fit !== undefined ? { fit: query.fit as Fit } : {}),
          ...(outsideTool ? { outsideTools: true } : {}),
        },
        options,
      );
      return paged(items, query);
    },
  },

  getOpportunity: {
    handle: ({ db, actor, path, options }) => {
      sameOrganisation(path.orgId, actor.orgId);
      return getOpportunity(db, actor, { repositoryId: path.repositoryId as string }, options);
    },
  },

  explainOpportunity: {
    handle: ({ db, actor, path, options }) => {
      sameOrganisation(path.orgId, actor.orgId);
      return explainOpportunity(db, actor, { repositoryId: path.repositoryId as string }, options);
    },
  },

  listSuggestedLinks: {
    handle: async ({ db, actor, path, query, options }) =>
      paged(
        await listSuggestedLinks(db, actor, { repositoryId: path.repositoryId as string }, options),
        query,
      ),
  },
});
