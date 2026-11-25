/**
 * Automations (C9 Automations) to core/automations (WP-31): the life cycle of a company's
 * automations, from a draft through a test run and approval to being switched on. Automations are
 * company-private: outside the organisation every operation is NOT_FOUND. The organisation's pause
 * switch is here too (change request 027). Generating automations
 * and recommendations (generateAutomation, listAutomationRecommendations) are WP-33's.
 */
import {
  activateAutomation,
  approveAutomation,
  clearAutomationGoal,
  createAutomation,
  explainAutomation,
  getAutomation,
  getAutomationProgress,
  listAutomationProgress,
  listAutomations,
  pauseAutomation,
  pauseOrganisationAutomations,
  resumeOrganisationAutomations,
  retireAutomation,
  setAutomationGoal,
  testRunAutomation,
  updateAutomation,
  updateAutomationSpec,
  validateAutomation,
  type AutomationView,
  type GoalDirection,
  type ProgressPeriod,
} from '@hub/core';
import type { AutomationSpec } from '@hub/contracts';
import { operations } from '../types';
import { paged, sameOrganisation } from '../wire';
import { wireRun } from './runs';

/** C9 Automation: its latest run in the Run shape. */
export function wireAutomation(automation: AutomationView) {
  const { lastRun, ...rest } = automation;
  return { ...rest, ...(lastRun ? { lastRun: wireRun(lastRun) } : {}) };
}

const id = (path: Record<string, unknown>) => ({ automationId: path.automationId as string });

export const automationOperations = operations({
  listAutomations: {
    handle: async ({ db, actor, path, query, options }) => {
      sameOrganisation(path.orgId, actor.orgId);
      const items = await listAutomations(
        db,
        actor,
        { ...(query.state !== undefined ? { state: query.state } : {}) },
        options,
      );
      return paged(items.map(wireAutomation), query);
    },
  },

  createAutomation: {
    handle: async ({ db, actor, path, body, options }) => {
      sameOrganisation(path.orgId, actor.orgId);
      return wireAutomation(
        await createAutomation(
          db,
          actor,
          {
            repositoryId: body.repositoryId as string,
            name: body.name as string,
            spec: body.spec as AutomationSpec,
            ...(body.description !== undefined ? { description: body.description as string } : {}),
            ...(body.recipeEntryId !== undefined
              ? { recipeEntryId: body.recipeEntryId as string }
              : {}),
          },
          options,
        ),
      );
    },
  },

  // Change request 042: how automations are doing, and their goals.
  listAutomationProgress: {
    handle: async ({ db, actor, path, query, options }) => {
      sameOrganisation(path.orgId, actor.orgId);
      const items = await listAutomationProgress(
        db,
        actor,
        { ...(query.days !== undefined ? { days: query.days as ProgressPeriod } : {}) },
        options,
      );
      return paged(items, query);
    },
  },

  getAutomationProgress: {
    handle: ({ db, actor, path, query, options }) =>
      getAutomationProgress(
        db,
        actor,
        {
          ...id(path),
          ...(query.days !== undefined ? { days: query.days as ProgressPeriod } : {}),
        },
        options,
      ),
  },

  setAutomationGoal: {
    handle: ({ db, actor, path, body, options }) =>
      setAutomationGoal(
        db,
        actor,
        {
          ...id(path),
          stepId: body.stepId as string,
          direction: body.direction as GoalDirection,
          target: body.target as number,
          ...(body.dueOn !== undefined ? { dueOn: body.dueOn as string } : {}),
        },
        options,
      ),
  },

  clearAutomationGoal: {
    handle: async ({ db, actor, path, options }) => {
      await clearAutomationGoal(db, actor, id(path), options);
    },
  },

  getAutomation: {
    handle: async ({ db, actor, path, options }) =>
      wireAutomation(await getAutomation(db, actor, id(path), options)),
  },

  updateAutomation: {
    handle: async ({ db, actor, path, body, options }) =>
      wireAutomation(
        await updateAutomation(
          db,
          actor,
          {
            ...id(path),
            ...(body.name !== undefined ? { name: body.name as string } : {}),
            ...(body.description !== undefined ? { description: body.description as string } : {}),
            ...(body.message !== undefined ? { message: body.message as string } : {}),
          },
          options,
        ),
      ),
  },

  updateAutomationSpec: {
    handle: async ({ db, actor, path, body, options }) =>
      wireAutomation(
        await updateAutomationSpec(
          db,
          actor,
          {
            ...id(path),
            spec: body.spec as AutomationSpec,
            ...(body.message !== undefined ? { message: body.message as string } : {}),
          },
          options,
        ),
      ),
  },

  explainAutomation: {
    handle: ({ db, actor, path, options }) => explainAutomation(db, actor, id(path), options),
  },

  validateAutomation: {
    handle: ({ db, actor, path, options }) => validateAutomation(db, actor, id(path), options),
  },

  testRunAutomation: {
    handle: async ({ db, actor, path, body, options }) =>
      wireRun(
        await testRunAutomation(
          db,
          actor,
          {
            ...id(path),
            ...(body.inputs !== undefined
              ? { inputs: body.inputs as Record<string, unknown> }
              : {}),
          },
          options,
        ),
      ),
  },

  approveAutomation: {
    handle: async ({ db, actor, path, options }) =>
      wireAutomation(await approveAutomation(db, actor, id(path), options)),
  },

  activateAutomation: {
    handle: async ({ db, actor, path, options }) =>
      wireAutomation(await activateAutomation(db, actor, id(path), options)),
  },

  pauseAutomation: {
    handle: async ({ db, actor, path, options }) =>
      wireAutomation(await pauseAutomation(db, actor, id(path), options)),
  },

  retireAutomation: {
    handle: async ({ db, actor, path, options }) =>
      wireAutomation(await retireAutomation(db, actor, id(path), options)),
  },

  // The organisation's pause switch (change request 027 A): owners and admins only.
  pauseOrganisationAutomations: {
    handle: ({ db, actor, path, options }) => {
      sameOrganisation(path.orgId, actor.orgId);
      return pauseOrganisationAutomations(db, actor, { orgId: path.orgId as string }, options);
    },
  },

  resumeOrganisationAutomations: {
    handle: ({ db, actor, path, options }) => {
      sameOrganisation(path.orgId, actor.orgId);
      return resumeOrganisationAutomations(db, actor, { orgId: path.orgId as string }, options);
    },
  },
});

/**
 * The C9 MCP tools for automations (packages/contracts/api/mcp-tools.json), each calling exactly
 * one operation above. They appear in the MCP server once their operation is mapped. Approving,
 * switching on, pausing and retiring have no MCP tool (C9 point 6); generate_automation is
 * WP-33's.
 */
export const AUTOMATION_MCP_TOOLS = {
  list_automations: 'listAutomations',
  get_automation: 'getAutomation',
  explain_automation: 'explainAutomation',
  validate_automation: 'validateAutomation',
  create_automation: 'createAutomation',
  update_automation: 'updateAutomationSpec',
  rename_automation: 'updateAutomation',
  test_run_automation: 'testRunAutomation',
} as const satisfies Record<string, keyof typeof automationOperations>;
