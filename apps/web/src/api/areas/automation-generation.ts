/**
 * Automation generation (C9 generateAutomation and listAutomationRecommendations) to
 * core/automation-generation (WP-33). A proposal is built from a recipe of an adapted playbook
 * (directly from the company's data links where the recipe is complete) or proposed by AI from a
 * description, passes the C5 validator, and arrives as a draft automation with its explanation
 * and assumptions. Without a model a description is AI_NOT_CONNECTED; invalid AI output is
 * AI_OUTPUT_INVALID and nothing is saved. Outside the organisation both operations are NOT_FOUND.
 */
import {
  generateAutomation,
  listAutomationRecommendations,
  type AutomationRecommendation,
} from '@hub/core';
import { operations } from '../types';
import { paged, sameOrganisation } from '../wire';
import { wireAutomation } from './automations';

/** C9 AutomationRecommendation: the fields C9 declares (1.9.0, change request 037). */
function wireRecommendation(r: AutomationRecommendation) {
  return {
    title: r.title,
    forkRepositoryId: r.forkRepositoryId,
    forkName: r.forkName,
    recipeEntryId: r.recipeEntryId,
    ready: r.ready,
    missing: r.missing,
    missingRequirementIds: r.missingRequirementIds,
    parametersNotSet: r.parametersNotSet,
    hasTemplate: r.hasTemplate,
  };
}

export const automationGenerationOperations = operations({
  generateAutomation: {
    handle: async ({ db, actor, path, body, options }) => {
      sameOrganisation(path.orgId, actor.orgId);
      const out = await generateAutomation(db, actor, body, options);
      return {
        automation: wireAutomation(out.automation),
        explanation: out.explanation,
        assumptions: out.assumptions,
        aiUsed: out.aiUsed,
        ...(out.aiCallId ? { aiCallId: out.aiCallId } : {}),
      };
    },
  },

  listAutomationRecommendations: {
    handle: async ({ db, actor, path, query, options }) => {
      sameOrganisation(path.orgId, actor.orgId);
      const forkRepositoryId = query.forkRepositoryId;
      const items = await listAutomationRecommendations(
        db,
        actor,
        typeof forkRepositoryId === 'string' ? { forkRepositoryId } : {},
        options,
      );
      return paged(items.map(wireRecommendation), query);
    },
  },
});

/** The C9 MCP tools for automation generation, each calling exactly one operation above. */
export const AUTOMATION_GENERATION_MCP_TOOLS = {
  generate_automation: 'generateAutomation',
} as const satisfies Record<string, keyof typeof automationGenerationOperations>;
