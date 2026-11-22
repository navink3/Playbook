/** Access (C9): access tokens and AI agent accounts, to core/tokens (WP-21). */
import {
  createAgent,
  createToken,
  disableAgent,
  listAgents,
  listTokens,
  revokeToken,
} from '@hub/core';
import { operations } from '../types';
import { paged } from '../wire';

export const accessOperations = operations({
  listTokens: {
    handle: async ({ db, actor, path, query, options }) =>
      paged(await listTokens(db, actor, { organizationId: path.orgId }, options), query),
  },

  createToken: {
    handle: ({ db, actor, path, body, options }) =>
      createToken(db, actor, { ...body, organizationId: path.orgId }, options),
  },

  revokeToken: {
    handle: ({ db, actor, path, options }) =>
      revokeToken(db, actor, { organizationId: path.orgId, tokenId: path.tokenId }, options),
  },

  listAgents: {
    handle: async ({ db, actor, path, query, options }) =>
      paged(await listAgents(db, actor, { organizationId: path.orgId }, options), query),
  },

  createAgent: {
    handle: ({ db, actor, path, body, options }) =>
      createAgent(db, actor, { ...body, organizationId: path.orgId }, options),
  },

  disableAgent: {
    handle: ({ db, actor, path, options }) =>
      disableAgent(db, actor, { organizationId: path.orgId, agentId: path.agentId }, options),
  },
});
