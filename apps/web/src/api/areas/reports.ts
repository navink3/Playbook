/**
 * Reports (C9 Automations: listReports, getReport, change request 028 D) to core/reports (WP-30).
 * Reports are saved by live automation runs and read with report.view, inside the organisation
 * only: outside it every operation is NOT_FOUND. Saving one is the run's own work, never an
 * operation.
 */
import { getReport, listReports } from '@hub/core';
import { operations } from '../types';

export const reportOperations = operations({
  listReports: {
    handle: ({ db, actor, query, options }) =>
      listReports(
        db,
        actor,
        {
          ...(query.runId !== undefined ? { runId: query.runId as string } : {}),
          ...(query.cursor !== undefined ? { cursor: query.cursor as string } : {}),
          ...(query.limit !== undefined ? { limit: query.limit as number } : {}),
        },
        options,
      ),
  },

  getReport: {
    handle: ({ db, actor, path, options }) =>
      getReport(db, actor, { reportId: path.reportId as string }, options),
  },
});

/** The C9 MCP tools for reports, each calling one operation above (both read). */
export const REPORT_MCP_TOOLS = {
  list_reports: 'listReports',
  get_report: 'getReport',
} as const satisfies Record<string, keyof typeof reportOperations>;
