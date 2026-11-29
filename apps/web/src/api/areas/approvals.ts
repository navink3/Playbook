/**
 * Approval steps of runs (Automations: listPendingApprovals, decideApproval) to core/runs. A run
 * waits at an approval step until one of its named approvers decides; AI agents never decide
 * (AGENT_NOT_ALLOWED), and the API contract gives these operations no MCP tool.
 */
import { decideApproval, listPendingApprovals } from '@playbook/core';
import { operations } from '../types';
import { sameOrganisation } from '../wire';

export const approvalOperations = operations({
  listPendingApprovals: {
    handle: ({ db, actor, path, query, options }) => {
      sameOrganisation(path.orgId, actor.orgId);
      return listPendingApprovals(
        db,
        actor,
        {
          orgId: path.orgId as string,
          ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
          ...(query.limit !== undefined ? { limit: query.limit } : {}),
        },
        options,
      );
    },
  },

  decideApproval: {
    handle: ({ db, actor, path, body, options }) =>
      decideApproval(
        db,
        actor,
        {
          approvalId: path.approvalId as string,
          decision: body.decision as 'approved' | 'rejected',
          ...(body.comment !== undefined ? { comment: body.comment as string } : {}),
        },
        options,
      ),
  },
});
