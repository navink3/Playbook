/**
 * C9 Events. Emitted by core services after their transaction commits. Notifications (WP-20)
 * turn them into inbox items and emails; the automation runner listens to the trigger events.
 * Payloads carry ids and labels the recipient may already see, never another organisation's data.
 */

export const CONTRACT_VERSION_EVENTS = '1.3.0';

export type Audience =
  /** Members of the fork's organisation with fork.update rights, and watchers of the fork. */
  | 'fork-maintainers'
  /** Reviewers of the target repository: holders of the review policy's approver roles, plus watchers. */
  | 'target-reviewers'
  /** The author of the item and the person an agent acted for. */
  | 'author'
  /** Approvers named in the approval step. */
  | 'step-approvers'
  /** Owners and admins of the organisation. */
  | 'org-admins'
  /** Active member organisations of the group: their owners and admins. */
  | 'group-members'
  /** The invited person or organisation. */
  | 'invitee'
  /** People who watch the subject repository and can still see it (change request 017). */
  | 'watchers'
  /**
   * The author of the run's automation and the person an agent acted for, plus the roles and
   * people the run's spec names in onFailure.notify (change request 027).
   */
  | 'run-recipients'
  /**
   * The members an automation step names, by role or by person (the step's recipients), given by
   * the caller when the event is delivered (change request 028).
   */
  | 'named-recipients'
  /** Nobody: internal trigger only. */
  | 'none';

export interface EventDefinition {
  audience: Audience;
  /** Sent by email as well as in-app unless the person turns it off. */
  emailByDefault: boolean;
  /** Can start an automation (C5 trigger events). */
  automationTrigger: boolean;
  /** Short line shown in the inbox. Placeholders in braces are payload fields. */
  title: string;
}

export const EVENTS = {
  'release.published': {
    audience: 'watchers',
    emailByDefault: false,
    automationTrigger: false,
    title: '{repositoryName} {version} published',
  },
  'fork.update-available': {
    audience: 'fork-maintainers',
    emailByDefault: true,
    automationTrigger: false,
    title: 'Update available: {sourceName} {version}',
  },
  'update.adopted': {
    audience: 'none',
    emailByDefault: false,
    automationTrigger: true,
    title: 'Update from {sourceName} applied',
  },
  'change-request.opened': {
    audience: 'target-reviewers',
    emailByDefault: true,
    automationTrigger: false,
    title: 'Change request #{number}: {title}',
  },
  'change-request.reviewed': {
    audience: 'author',
    emailByDefault: true,
    automationTrigger: false,
    title: '{reviewerName} reviewed #{number}',
  },
  'change-request.merged': {
    audience: 'author',
    emailByDefault: true,
    automationTrigger: false,
    title: 'Change request #{number} accepted',
  },
  'change-request.closed': {
    audience: 'author',
    emailByDefault: false,
    automationTrigger: false,
    title: 'Change request #{number} closed',
  },
  'change-request.commented': {
    audience: 'author',
    emailByDefault: false,
    automationTrigger: false,
    title: 'New comment on #{number}',
  },
  'contribution.received': {
    audience: 'target-reviewers',
    emailByDefault: true,
    automationTrigger: false,
    title: 'Contribution from {contributorName}',
  },
  'member.invited': {
    audience: 'invitee',
    emailByDefault: true,
    automationTrigger: false,
    title: 'You are invited to join {orgName}',
  },
  'group.invited': {
    audience: 'invitee',
    emailByDefault: true,
    automationTrigger: false,
    title: '{ownerName} invited you to {groupName}',
  },
  'portfolio.update-recommended': {
    audience: 'group-members',
    emailByDefault: true,
    automationTrigger: false,
    title: '{ownerName} recommends {repositoryName} {version}',
  },
  'dataset.updated': {
    audience: 'none',
    emailByDefault: false,
    automationTrigger: true,
    title: '{datasetName} updated',
  },
  'brain.entry-changed': {
    audience: 'none',
    emailByDefault: false,
    automationTrigger: true,
    title: '{entryTitle} changed',
  },
  'automation.approval-needed': {
    audience: 'step-approvers',
    emailByDefault: true,
    automationTrigger: false,
    title: 'Approval needed: {automationName}',
  },
  'automation.run-failed': {
    audience: 'run-recipients',
    emailByDefault: true,
    automationTrigger: false,
    title: '{automationName} failed',
  },
  'automation.run-succeeded': {
    audience: 'none',
    emailByDefault: false,
    automationTrigger: true,
    title: '{automationName} completed',
  },
  'automation.message': {
    audience: 'named-recipients',
    emailByDefault: false,
    automationTrigger: false,
    title: '{automationName}: {message}',
  },
  'automation.invalidated': {
    audience: 'author',
    emailByDefault: true,
    automationTrigger: false,
    title: '{automationName} needs approval again',
  },
  'automation.ready-for-approval': {
    audience: 'org-admins',
    emailByDefault: true,
    automationTrigger: false,
    title: '{automationName} is ready for approval',
  },
  /**
   * A company wrote or changed its review of a playbook (change request 046). Belongs to the
   * publisher; the payload carries the review as it is shown, never an unnamed company's name.
   */
  'review.posted': {
    audience: 'org-admins',
    emailByDefault: false,
    automationTrigger: false,
    title: '{companyLabel} reviewed {repositoryName}: {rating} stars',
  },
  /** The publisher replied to a company's review (change request 046). Belongs to the company. */
  'review.replied': {
    audience: 'author',
    emailByDefault: false,
    automationTrigger: false,
    title: "{repositoryName}'s publisher replied to your review",
  },
  'ai.limit-near': {
    audience: 'org-admins',
    emailByDefault: true,
    automationTrigger: false,
    title: "AI use is at {percent}% of this month's limit",
  },
} as const satisfies Record<string, EventDefinition>;

export type EventName = keyof typeof EVENTS;

export interface HubEvent<N extends EventName = EventName> {
  id: string;
  name: N;
  /** Organisation the event belongs to. Recipients outside it get only the payload fields listed for them. */
  orgId: string;
  occurredAt: string;
  /** Ids of what the event is about, for links. */
  subject: { kind: string; id: string };
  payload: Record<string, string | number | boolean | null>;
}
