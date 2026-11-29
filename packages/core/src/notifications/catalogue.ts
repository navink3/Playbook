/**
 * What each API event looks like to the person who receives it: its inbox line (from the EVENTS
 * title template), where it links to (a standard screen), the words for it in notification
 * settings, the sentence in its email, and which payload fields may reach people outside the
 * organisation the event belongs to. Every word here is product text: British English, no banned
 * terms.
 */
import { EVENTS, type EventName, type PlaybookEvent } from '@playbook/contracts';

type Payload = PlaybookEvent['payload'];

/** Events a person can receive: every event with an API audience. */
export const NOTIFIABLE_EVENTS: readonly EventName[] = (Object.keys(EVENTS) as EventName[]).filter(
  (name) => EVENTS[name].audience !== 'none',
);

/** The settings label and explanation of each event a person can receive. */
export const EVENT_LABELS: Record<EventName, { label: string; description: string }> = {
  'release.published': {
    label: 'New releases',
    description: 'A repository you watch publishes a release.',
  },
  'fork.update-available': {
    label: 'Updates from source',
    description: 'The source of one of your forks publishes a release you can take.',
  },
  'update.adopted': {
    label: 'Updates taken',
    description: 'An update from source is applied to a fork.',
  },
  'change-request.opened': {
    label: 'Reviews requested',
    description: 'Someone asks for a review of a change request in a repository you review.',
  },
  'change-request.reviewed': {
    label: 'Reviews of your change requests',
    description: 'Someone reviews a change request you opened.',
  },
  'change-request.merged': {
    label: 'Your change requests accepted',
    description: 'A change request you opened is accepted.',
  },
  'change-request.closed': {
    label: 'Your change requests closed',
    description: 'A change request you opened is closed without being accepted.',
  },
  'change-request.commented': {
    label: 'Comments on your change requests',
    description: 'Someone comments on a change request you opened.',
  },
  'contribution.received': {
    label: 'Contributions received',
    description: 'Another organisation offers changes to a repository you review.',
  },
  'member.invited': {
    label: 'Invitations to join',
    description: 'You are invited to join an organisation.',
  },
  'review.posted': {
    label: 'Reviews of your playbooks',
    description: 'A company that uses one of your playbooks reviews it, or changes its review.',
  },
  'review.replied': {
    label: 'Replies to your reviews',
    description: 'The publisher of a playbook replies to your company’s review.',
  },
  'group.invited': {
    label: 'Portfolio invitations',
    description: 'Your organisation is invited to a portfolio.',
  },
  'portfolio.update-recommended': {
    label: 'Recommended updates',
    description: 'A portfolio your organisation belongs to recommends a release.',
  },
  'dataset.updated': { label: 'Data updated', description: 'A dataset gets new data.' },
  'brain.entry-changed': {
    label: 'Company Brain changes',
    description: 'An entry in the Company Brain changes.',
  },
  'automation.approval-needed': {
    label: 'Approvals needed',
    description: 'An automation is waiting for your approval before it continues.',
  },
  'automation.run-failed': {
    label: 'Automation failures',
    description:
      'A run of an automation you built, or one that names you to be told of failures, does not complete.',
  },
  'automation.run-succeeded': {
    label: 'Automation runs completed',
    description: 'A run of an automation completes.',
  },
  'automation.message': {
    label: 'Messages from automations',
    description: 'An automation sends you a message, or shares a report with you.',
  },
  'automation.invalidated': {
    label: 'Automations needing approval again',
    description: 'A change means an automation you built must be approved again.',
  },
  'automation.ready-for-approval': {
    label: 'Automations ready for approval',
    description: 'An automation has passed its test run and can be approved.',
  },
  'ai.limit-near': {
    label: 'AI spending',
    description: "Your organisation's AI use nears this month's limit.",
  },
};

/** The sentence under the heading of each event's email. */
const EMAIL_TEXT: Record<EventName, string> = {
  'release.published': 'A repository you watch has published a new release.',
  'fork.update-available':
    'The source of your fork has published a new release. Nothing in your fork changes until you choose which changes to take.',
  'update.adopted': 'An update from source has been applied to your fork.',
  'change-request.opened': 'A change request is waiting for your review.',
  'change-request.reviewed': 'Your change request has been reviewed.',
  'change-request.merged': 'Your change request has been accepted.',
  'change-request.closed': 'Your change request has been closed without being accepted.',
  'change-request.commented': 'There is a new comment on your change request.',
  'contribution.received': 'Another organisation has offered changes to your repository.',
  'member.invited': 'You have been invited to join an organisation on Playbook.',
  'group.invited': 'Your organisation has been invited to join a portfolio.',
  'portfolio.update-recommended': 'Your portfolio recommends taking a new release.',
  'dataset.updated': 'A dataset has new data.',
  'brain.entry-changed': 'An entry in your Company Brain has changed.',
  'automation.approval-needed': 'An automation is waiting for your approval before it continues.',
  'automation.run-failed': 'A run of an automation did not complete.',
  'automation.message': 'An automation has sent you a message.',
  'automation.run-succeeded': 'A run of your automation completed.',
  'automation.invalidated': 'A change means your automation must be approved again.',
  'automation.ready-for-approval': 'An automation has passed its test run and can be approved.',
  'ai.limit-near': "Your organisation's AI use is close to this month's limit.",
  'review.posted': 'A company that uses one of your playbooks has reviewed it.',
  'review.replied': 'The publisher of a playbook has replied to your company’s review.',
};

/** The email sentence for an event. */
export function emailTextFor(name: EventName): string {
  return EMAIL_TEXT[name];
}

/**
 * The payload fields a person outside the event's organisation may receive. Anything else is
 * dropped before it is stored or shown (payloads never carry another organisation's data). Every
 * listed field is something the recipient can already see: the repository or release they read, or
 * the change request their own organisation contributed.
 */
export const OUTSIDE_FIELDS: Record<EventName, readonly string[]> = {
  'release.published': ['repositoryId', 'repositoryName', 'version', 'releaseId'],
  'fork.update-available': [],
  'update.adopted': [],
  'change-request.opened': [],
  'change-request.reviewed': ['repositoryId', 'repositoryName', 'number', 'title', 'decision'],
  'change-request.merged': ['repositoryId', 'repositoryName', 'number', 'title'],
  'change-request.closed': ['repositoryId', 'repositoryName', 'number', 'title'],
  'change-request.commented': ['repositoryId', 'repositoryName', 'number', 'title'],
  'contribution.received': [],
  'member.invited': ['orgName'],
  'group.invited': ['groupId', 'groupName', 'ownerName'],
  'portfolio.update-recommended': [
    'groupId',
    'groupName',
    'ownerName',
    'repositoryId',
    'repositoryName',
    'version',
    'releaseId',
  ],
  'dataset.updated': [],
  'brain.entry-changed': [],
  'automation.approval-needed': [],
  'automation.run-failed': [],
  'automation.run-succeeded': [],
  'automation.message': [],
  'automation.invalidated': [],
  'automation.ready-for-approval': [],
  'ai.limit-near': [],
  'review.posted': [],
  'review.replied': [],
};

/** Only the payload fields a person outside the event's organisation may receive. */
export function outsidePayload(name: EventName, payload: Payload): Payload {
  const allowed = new Set(OUTSIDE_FIELDS[name]);
  return Object.fromEntries(Object.entries(payload).filter(([key]) => allowed.has(key)));
}

/** What a placeholder reads as when the payload does not carry it. */
const FALLBACK: Record<string, string> = {
  reviewerName: 'A reviewer',
  contributorName: 'another organisation',
  ownerName: 'A portfolio owner',
  orgName: 'an organisation',
  groupName: 'a portfolio',
  repositoryName: 'a repository',
  sourceName: 'the source',
  automationName: 'An automation',
  datasetName: 'A dataset',
  entryTitle: 'An entry',
  message: 'a new message',
  companyLabel: 'A company',
  rating: 'some',
};

/** The inbox line: the EVENTS title with each {field} taken from the payload. */
export function renderTitle(name: EventName, payload: Payload): string {
  return EVENTS[name].title
    .replace(/\{(\w+)\}/g, (_, field: string) => {
      const value = payload[field];
      return value === null || value === undefined || value === ''
        ? (FALLBACK[field] ?? '')
        : String(value);
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function text(payload: Payload, field: string): string | null {
  const value = payload[field];
  return typeof value === 'string' && value
    ? value
    : typeof value === 'number'
      ? String(value)
      : null;
}

/**
 * The screen a notification opens (routes), as a path. Built from the subject and payload the
 * recipient holds, so it only ever names things they can open.
 */
export function linkFor(
  name: EventName,
  subject: PlaybookEvent['subject'],
  payload: Payload,
): string {
  const repositoryId = text(payload, 'repositoryId');
  const number = text(payload, 'number');
  switch (name) {
    case 'release.published':
      return repositoryId ? `/repositories/${repositoryId}/releases` : '/inbox';
    case 'fork.update-available':
      return `/repositories/${subject.id}/updates`;
    case 'update.adopted':
      return `/repositories/${subject.id}`;
    case 'change-request.opened':
    case 'change-request.reviewed':
    case 'change-request.merged':
    case 'change-request.closed':
    case 'change-request.commented':
    case 'contribution.received':
      return repositoryId && number
        ? `/repositories/${repositoryId}/changes/${number}`
        : repositoryId
          ? `/repositories/${repositoryId}/changes`
          : '/inbox';
    case 'member.invited':
      return '/settings';
    case 'group.invited':
      return '/settings/portfolios';
    case 'portfolio.update-recommended':
      return repositoryId ? `/repositories/${repositoryId}` : '/settings/portfolios';
    case 'dataset.updated':
      return `/data/${subject.id}`;
    case 'brain.entry-changed':
      return `/company/entries/${subject.id}`;
    case 'automation.approval-needed':
      return '/approvals';
    case 'automation.run-failed':
    case 'automation.run-succeeded':
    case 'automation.message': {
      const automationId = text(payload, 'automationId');
      return automationId ? `/automations/${automationId}/runs/${subject.id}` : '/automations';
    }
    case 'automation.invalidated':
    case 'automation.ready-for-approval':
      return `/automations/${text(payload, 'automationId') ?? subject.id}`;
    case 'review.posted':
    case 'review.replied':
      return repositoryId ? `/repositories/${repositoryId}/reviews` : '/inbox';
    case 'ai.limit-near':
      return '/settings';
  }
}
