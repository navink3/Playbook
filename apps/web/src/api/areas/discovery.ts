/**
 * The library (C9 Library) to core/discovery (WP-19): released playbooks the caller may see, and
 * an author's page. Row-level security decides what appears; nothing is filtered here.
 */
import { getCreator, listLibraryFilters, searchLibrary, type LibraryResult } from '@hub/core';
import { operations } from '../types';
import { wireRepository } from './convert';

const SEARCH_PARAMETERS = [
  'q',
  'objective',
  'industry',
  'function',
  'creator',
  'useCase',
  'sharedWithMe',
  'sort',
  'cursor',
  'limit',
] as const;

function wireResult(result: LibraryResult) {
  return { ...result, repository: wireRepository(result.repository) };
}

export const discoveryOperations = operations({
  searchLibrary: {
    handle: async ({ db, actor, query, options }) => {
      const input = Object.fromEntries(
        SEARCH_PARAMETERS.filter((key) => query[key] !== undefined).map((key) => [key, query[key]]),
      );
      const page = await searchLibrary(db, actor, input, options);
      return { ...page, items: page.items.map(wireResult) };
    },
  },

  listLibraryFilters: {
    handle: ({ db, actor, options }) => listLibraryFilters(db, actor, {}, options),
  },

  getCreator: {
    handle: async ({ db, actor, path, options }) => {
      const creator = await getCreator(db, actor, { orgSlug: path.orgSlug }, options);
      return { ...creator, repositories: creator.repositories.map(wireRepository) };
    },
  },
});
