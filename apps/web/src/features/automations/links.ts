/** Paths of the automation screens (C10 routes owned by WP-32). Safe for client components. */

export const AUTOMATIONS_PATH = '/automations';
export const APPROVALS_PATH = '/approvals';

/** An automation's screen, optionally with more of the path or a query after it. */
export function automationHref(automationId: string, rest = ''): string {
  return `${AUTOMATIONS_PATH}/${encodeURIComponent(automationId)}${rest}`;
}

/** One run's record. */
export function runHref(automationId: string, runId: string): string {
  return automationHref(automationId, `/runs/${encodeURIComponent(runId)}`);
}

/** A version of a repository, as the history screens show it. */
export function versionHref(repositoryId: string, versionId: string): string {
  return `/repositories/${encodeURIComponent(repositoryId)}/versions/${encodeURIComponent(versionId)}`;
}

/** How every automation is doing (change request 042). */
export const PROGRESS_PATH = '/automations/progress';
