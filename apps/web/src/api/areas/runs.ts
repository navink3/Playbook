/**
 * Runs (C9 Automations: runAutomation, listRuns, getRun, cancelRun) to core/runs (WP-29). A live
 * run executes the approved version of an active automation only; run history shows every step,
 * input, output and decision. Runs are company-private: outside the organisation every operation
 * is NOT_FOUND.
 */
import { cancelRun, getRun, listRuns, startRun, type RunView } from '@hub/core';
import { operations } from '../types';

/** C9 Run: the version that ran is `specVersionId`. */
export function wireRun(run: RunView) {
  return { ...run, specVersionId: run.specCommitId };
}

export const runOperations = operations({
  runAutomation: {
    handle: async ({ db, actor, path, body, options }) =>
      wireRun(
        await startRun(
          db,
          actor,
          {
            automationId: path.automationId as string,
            mode: 'live',
            ...(body.inputs !== undefined
              ? { inputs: body.inputs as Record<string, unknown> }
              : {}),
          },
          options,
        ),
      ),
  },

  listRuns: {
    handle: async ({ db, actor, path, query, options }) => {
      const page = await listRuns(
        db,
        actor,
        {
          automationId: path.automationId as string,
          ...(query.mode !== undefined ? { mode: query.mode } : {}),
          ...(query.cursor !== undefined ? { cursor: query.cursor } : {}),
          ...(query.limit !== undefined ? { limit: query.limit } : {}),
        },
        options,
      );
      return { ...page, items: page.items.map(wireRun) };
    },
  },

  getRun: {
    handle: async ({ db, actor, path, options }) =>
      wireRun(await getRun(db, actor, { runId: path.runId as string }, options)),
  },

  cancelRun: {
    handle: async ({ db, actor, path, options }) =>
      wireRun(await cancelRun(db, actor, { runId: path.runId as string }, options)),
  },
});

/** The C9 MCP tools for runs, each calling one operation above (live runs have none, C9 point 6). */
export const RUN_MCP_TOOLS = {
  list_runs: 'listRuns',
  get_run: 'getRun',
} as const satisfies Record<string, keyof typeof runOperations>;
