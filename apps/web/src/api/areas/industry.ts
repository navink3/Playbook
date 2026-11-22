/**
 * Industry intelligence (C9) to core/industry (WP-17): the industry list, the industry knowledge
 * relevant to a company (always labelled industry knowledge), and operators' changes to the list.
 */
import { listIndustries, listIndustryKnowledge, upsertIndustry } from '@hub/core';
import { operations } from '../types';

function pageInput(query: Record<string, unknown>) {
  return {
    ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
    ...(query.limit !== undefined ? { limit: query.limit } : {}),
  };
}

export const industryOperations = operations({
  listIndustries: {
    scope: 'read',
    handle: ({ db, actor, query }) => listIndustries(db, actor, pageInput(query)),
  },

  listIndustryKnowledge: {
    handle: ({ db, actor, path, query, options }) =>
      listIndustryKnowledge(
        db,
        actor,
        {
          organizationId: path.orgId,
          ...(query.typeId !== undefined ? { typeId: query.typeId } : {}),
          ...pageInput(query),
        },
        options,
      ),
  },

  upsertIndustry: {
    handle: ({ db, actor, path, body, options }) =>
      upsertIndustry(db, actor, { ...body, code: path.code }, options),
  },
});
