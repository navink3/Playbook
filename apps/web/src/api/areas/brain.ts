/**
 * The Company Brain (C9) to core/brain (WP-16). Facts are written through the brain repository's
 * drafts (putDraftEntry with the brain's repository id), where every fact needs a basis and a
 * source, and only a person applies them.
 */
import { getBrain, listMissingInformation, listRelationships } from '@hub/core';
import { operations } from '../types';
import { wireRepository } from './convert';

function pageInput(query: Record<string, unknown>) {
  return {
    ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
    ...(query.limit !== undefined ? { limit: query.limit } : {}),
  };
}

export const brainOperations = operations({
  getBrain: {
    handle: async ({ db, actor, path, options }) => {
      const brain = await getBrain(db, actor, { orgId: path.orgId }, options);
      return { ...brain, repository: wireRepository(brain.repository) };
    },
  },

  listMissingInformation: {
    handle: ({ db, actor, path, query, options }) =>
      listMissingInformation(db, actor, { orgId: path.orgId, ...pageInput(query) }, options),
  },

  listRelationships: {
    handle: ({ db, actor, path, query, options }) =>
      listRelationships(
        db,
        actor,
        {
          orgId: path.orgId,
          ...(query.entryId !== undefined ? { entryId: query.entryId } : {}),
          ...pageInput(query),
        },
        options,
      ),
  },
});
