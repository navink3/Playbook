/**
 * Adapting a fork to the company (C9 Adaptation) to core/adaptation (WP-25). Adaptation is
 * company work: outside the forking organisation every operation is NOT_FOUND. Data links are
 * company-private entries in the fork; people may write them to the main version or a draft, and
 * AI agents must name a draft they own. Proposing customisations asks a model through the AI
 * gateway and answers with the change request a person reviews; without a model it is
 * AI_NOT_CONNECTED, and the fork is adapted by hand.
 */
import {
  getAdaptation,
  linkRequirement,
  proposeCustomisations,
  unlinkRequirement,
  type ProposeCustomisationsOutput,
} from '@hub/core';
import { operations } from '../types';

/** C9 ChangeRequest, with the customisations it holds, each with its basis and sources. */
function wireProposal(out: ProposeCustomisationsOutput) {
  const { contributor: _contributor, reviewPolicy: _reviewPolicy, ...request } = out.changeRequest;
  return { ...request, customisations: out.customisations, dropped: out.dropped };
}

export const adaptationOperations = operations({
  getAdaptation: {
    handle: ({ db, actor, path, options }) =>
      getAdaptation(db, actor, { repositoryId: path.repositoryId }, options),
  },

  linkRequirement: {
    handle: async ({ db, actor, path, query, body, options }) => {
      const out = await linkRequirement(
        db,
        actor,
        {
          ...body,
          repositoryId: path.repositoryId,
          requirementId: path.requirementId,
          ...(query.draftId !== undefined ? { draftId: query.draftId } : {}),
        },
        options,
      );
      return { ...out.link, basis: out.provenance.basis };
    },
  },

  unlinkRequirement: {
    handle: ({ db, actor, path, query, options }) =>
      unlinkRequirement(
        db,
        actor,
        {
          repositoryId: path.repositoryId,
          requirementId: path.requirementId,
          ...(query.draftId !== undefined ? { draftId: query.draftId } : {}),
        },
        options,
      ),
  },

  proposeCustomisations: {
    handle: async ({ db, actor, path, body, options }) =>
      wireProposal(
        await proposeCustomisations(
          db,
          actor,
          { ...body, repositoryId: path.repositoryId },
          options,
        ),
      ),
  },
});

/**
 * The C9 MCP tools for adaptation (packages/contracts/api/mcp-tools.json), each calling exactly
 * one operation above. The MCP server (WP-23) is built at the same time in apps/web/src/mcp; at
 * integration it registers these tools through these operations, with the same token sign-in,
 * scopes and rate limits as the REST API. unlinkRequirement has no MCP tool in C9.
 */
export const ADAPTATION_MCP_TOOLS = {
  get_adaptation: 'getAdaptation',
  link_requirement: 'linkRequirement',
  propose_customisations: 'proposeCustomisations',
} as const satisfies Record<string, keyof typeof adaptationOperations>;
