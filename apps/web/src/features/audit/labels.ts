/**
 * Screen words for the organisation's audit log (D-01). Action and resource names are internal
 * (some hold words the screens never show, such as "repo"); every one is shown in plain words.
 */
import type { AuditEvent } from '@hub/core';

/** What each recorded action did, in words. */
export const ACTION_LABELS: Record<string, string> = {
  // organisation and people
  'org.create': 'Created the organisation',
  'org.view': 'Viewed the organisation',
  'org.update': 'Changed the organisation details',
  'org.delete': 'Deleted the organisation',
  'member.view': 'Viewed the people',
  'member.invite': 'Invited someone',
  'invitation.accept': 'Accepted an invitation',
  'member.change-role': 'Changed someone’s role',
  'member.remove': 'Removed someone',
  'member.leave': 'Left the organisation',
  'group.create': 'Created a portfolio',
  'group.manage': 'Changed a portfolio',
  'group.respond': 'Answered a portfolio invitation',
  'group.view': 'Viewed portfolios',
  'token.manage-own': 'Managed access tokens',
  'token.use': 'An access token was refused',
  'agent.manage': 'Managed AI agents',
  'audit.view': 'Viewed the audit log',
  // repositories and their content
  'repo.create': 'Created a repository',
  'repo.view': 'Viewed a repository',
  'repo.update-settings': 'Changed repository settings',
  'repo.change-visibility': 'Changed who can see a repository',
  'repo.share': 'Shared a repository',
  'repo.archive': 'Archived a repository',
  'repo.fork': 'Took a fork',
  'repo.export': 'Exported a repository',
  'repo.watch': 'Watched a repository',
  'draft.create': 'Started a draft',
  'draft.edit': 'Edited a draft',
  'draft.delete': 'Deleted a draft',
  'version.save-to-main': 'Saved a version',
  'release.create': 'Published a release',
  'fork.update': 'Took an update from the source',
  // change requests and contributions
  'cr.view': 'Viewed a change request',
  'cr.create': 'Opened a change request',
  'cr.comment': 'Commented on a change request',
  'cr.review': 'Reviewed a change request',
  'cr.merge': 'Accepted a change request',
  'cr.close': 'Closed a change request',
  'contribution.create': 'Sent a contribution',
  'cross-org.contribution.deliver': 'A contribution was delivered',
  'cross-org.contribution.comment': 'A comment on a contribution was delivered',
  'cross-org.notification.deliver': 'A notification was delivered',
  'cross-org.group.invite': 'A portfolio invitation was sent',
  'cross-org.group.update-membership': 'A portfolio membership changed',
  // Company Brain, files, data, connections
  'brain.view': 'Viewed the Company Brain',
  'brain.edit': 'Changed the Company Brain',
  'file.upload': 'Uploaded a file',
  'file.view': 'Viewed a file',
  'dataset.upload': 'Uploaded data',
  'dataset.view': 'Viewed data',
  'connection.view': 'Viewed connected apps',
  'connection.manage': 'Changed a connected app',
  // AI, adaptation, authoring, answers
  'ai.use': 'Used AI',
  'adaptation.run': 'Adapted a playbook',
  'authoring.use': 'Captured expertise',
  'answer.ask': 'Asked a question',
  // automations
  'automation.view': 'Viewed an automation',
  'automation.edit': 'Changed an automation',
  'automation.test-run': 'Ran a test of an automation',
  'automation.approve': 'Approved an automation',
  'automation.activate': 'Switched an automation on',
  'automation.pause': 'Paused an automation',
  'automation.pause-all': 'Paused or resumed all automations',
  'automation.retire': 'Retired an automation',
  'automation.run-manual': 'Ran an automation',
  'automation.trigger': 'An automation started on its own',
  'run.view': 'Viewed a run',
  'run.stop': 'Stopped a run',
  'run.decide-approval': 'Decided an approval in a run',
  'report.view': 'Viewed a report',
  // portfolio
  'portfolio.view-adoption': 'Viewed portfolio adoption',
  'portfolio.recommend-update': 'Recommended an update',
  'metrics.share': 'Shared figures with a portfolio',
  // notifications and operators
  'notification.manage-own': 'Changed notification settings',
  'notification.deliver': 'Sent a notification',
  'operator.curate-publishers': 'Changed a publisher’s status',
  'operator.manage-types': 'Changed entry types or units',
  'operator.manage-industries': 'Changed the industry list',
  'operator.manage-connectors': 'Published an app definition',
  'operator.view-usage': 'Viewed usage',
  'operator.set-limits': 'Changed limits',
  'operator.view-audit': 'Viewed the platform audit log',
};

/** Actions offered in the "What happened" filter: the changes people most often look for. */
export const AUDIT_FILTERS = [
  'automation.approve',
  'automation.activate',
  'automation.edit',
  'automation.pause-all',
  'automation.run-manual',
  'member.invite',
  'member.change-role',
  'member.remove',
  'org.update',
  'repo.change-visibility',
  'repo.share',
  'release.create',
  'cr.merge',
  'connection.manage',
  'token.manage-own',
  'agent.manage',
  'audit.view',
] as const;

/** What an action did, in words; anything not listed is "Something else". */
export function actionLabel(action: string): string {
  return ACTION_LABELS[action] ?? 'Something else';
}

/** How each result is shown. */
export const RESULT_LABELS: Record<AuditEvent['result'], string> = {
  allowed: 'Done',
  denied: 'Refused',
  failed: 'Failed',
};
