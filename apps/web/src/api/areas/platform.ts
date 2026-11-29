/**
 * Platform: health, and the entry types and units as stored (core/types). The services return whole
 * lists; the API contract pages them.
 */
import { getEntryType, listEntryTypes, listUnits } from '@playbook/core';
import { operations } from '../types';
import { paged } from '../wire';

export const platformOperations = operations({
  getHealth: {
    caller: 'public',
    handle: async () => ({ status: 'ok' }),
  },

  listEntryTypes: {
    scope: 'read',
    handle: async ({ db, actor, query }) =>
      paged(
        await listEntryTypes(db, actor, {
          ...(query.repositoryKind ? { repositoryKind: query.repositoryKind } : {}),
        }),
        query,
      ),
  },

  getEntryType: {
    scope: 'read',
    handle: ({ db, actor, path }) =>
      getEntryType(db, actor, { typeId: path.typeId, version: path.version }),
  },

  listUnits: {
    scope: 'read',
    handle: async ({ db, actor, query }) => {
      const registry = await listUnits(db, actor, {
        ...(query.dimension ? { dimension: query.dimension } : {}),
      });
      return paged(registry.units, query);
    },
  },
});
