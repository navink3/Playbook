/**
 * Operator tools (C9 Operators) to core/operators (WP-35): publisher curation, entry types, units
 * and connector definitions published as data, usage by organisation, limits and the
 * platform-level audit log. Industries (upsertIndustry) are mapped with industry intelligence.
 * Only Hub operators may use these; the services decide, and reads answer NOT_FOUND to anyone else.
 */
import {
  addUnit,
  getUsage,
  listPublishers,
  publishConnectorDefinition,
  publishEntryType,
  queryPlatformAudit,
  setEntryTypeStatus,
  setLimits,
  setPublisherStatus,
} from '@hub/core';
import { operations } from '../types';

function present(query: Record<string, unknown>, keys: readonly string[]) {
  const out: Record<string, unknown> = {};
  for (const key of keys) if (query[key] !== undefined) out[key] = query[key];
  return out;
}

export const operatorOperations = operations({
  listPublishers: {
    handle: ({ db, actor, query, options }) =>
      listPublishers(db, actor, present(query, ['status', 'cursor', 'limit']), options),
  },

  setPublisherStatus: {
    handle: ({ db, actor, path, body, options }) =>
      setPublisherStatus(db, actor, { ...body, orgId: path.orgId }, options),
  },

  publishEntryType: {
    handle: ({ db, actor, body, options }) => publishEntryType(db, actor, body, options),
  },

  setEntryTypeStatus: {
    handle: ({ db, actor, path, body, options }) =>
      setEntryTypeStatus(
        db,
        actor,
        { typeId: path.typeId, version: path.version, status: body.status },
        options,
      ),
  },

  addUnit: {
    handle: ({ db, actor, body, options }) => addUnit(db, actor, body, options),
  },

  publishConnectorDefinition: {
    handle: ({ db, actor, body, options }) => publishConnectorDefinition(db, actor, body, options),
  },

  getUsage: {
    handle: ({ db, actor, query, options }) =>
      getUsage(db, actor, present(query, ['period']), options),
  },

  setLimits: {
    handle: ({ db, actor, path, body, options }) =>
      setLimits(db, actor, { ...body, orgId: path.orgId }, options),
  },

  queryPlatformAudit: {
    handle: ({ db, actor, query, options }) =>
      queryPlatformAudit(
        db,
        actor,
        present(query, ['action', 'since', 'cursor', 'limit']),
        options,
      ),
  },
});
