/**
 * C7 Permissions and visibility.
 *
 * Every action is decided by `can(actor, action, resource)` (WP-06), driven by PERMISSION_MATRIX.
 * Row-level security (WP-01) enforces organisation boundaries underneath, so a bug in the
 * application cannot expose another organisation's rows.
 */

export const CONTRACT_VERSION_PERMISSIONS = '1.2.0';

/** Roles a person holds in an organisation, highest first. */
export const ORG_ROLES = ['owner', 'admin', 'approver', 'editor', 'viewer'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

/**
 * Principals the matrix decides for.
 * reader: a signed-in person acting on a resource owned by another organisation that is public
 *   or shared with their organisation or group.
 * agent: the ceiling for an agent account inside its own organisation. The effective decision is
 *   the stricter of this column and the role of the person it acts for.
 * operator: platform staff, for operator.* actions only. For everything else operators have the
 *   rights of their own organisation and nothing more: no access to private tenant content.
 */
export const PRINCIPALS = [...ORG_ROLES, 'reader', 'agent', 'operator'] as const;
export type Principal = (typeof PRINCIPALS)[number];

/**
 * A: allow. D: deny. O: allow on own items only (own drafts, own tokens, own contributions).
 * N: allow unless the person authored the item, or an agent acted for them on it.
 */
export type Decision = 'A' | 'D' | 'O' | 'N';

export const VISIBILITIES = ['private', 'shared', 'public'] as const;
/**
 * private: the owning organisation only. shared: plus the organisations and groups it is shared
 * with. public: every signed-in user. There is no anonymous access in version one.
 */
export type Visibility = (typeof VISIBILITIES)[number];

export const GROUP_KINDS = ['portfolio', 'network'] as const;
export type GroupKind = (typeof GROUP_KINDS)[number];
export const GROUP_MEMBER_STATUSES = ['invited', 'active', 'declined', 'left', 'removed'] as const;

/**
 * Columns: owner admin approver editor viewer reader agent operator
 * Each row is one action. Change only through the contract change procedure.
 */
// prettier-ignore
export const PERMISSION_MATRIX = {
  // organisation and people
  'org.view':                     'A A A A A D A D',
  'org.update':                   'A A D D D D D D',
  'org.delete':                   'A D D D D D D D',
  'member.view':                  'A A A A A D A D',
  'member.invite':                'A A D D D D D D',
  'member.change-role':           'A A D D D D D D',
  'member.remove':                'A A D D D D D D',
  'group.create':                 'A A D D D D D D',
  'group.manage':                 'A A D D D D D D',
  'group.respond':                'A A D D D D D D',
  'group.view':                   'A A A A A D A D',
  'token.manage-own':             'A A A A A D D D',
  'agent.manage':                 'A A D D D D D D',
  'audit.view':                   'A A D D D D D D',

  // repositories
  'repo.create':                  'A A A A D D A D',
  'repo.view':                    'A A A A A A A D',
  'repo.update-settings':         'A A D D D D D D',
  'repo.change-visibility':       'A A D D D D D D',
  'repo.share':                   'A A D D D D D D',
  'repo.archive':                 'A A D D D D D D',
  'repo.fork':                    'A A A A D A A D',
  'repo.export':                  'A A A A A A A D',
  'repo.watch':                   'A A A A A A D D',
  'draft.create':                 'A A A A D D A D',
  'draft.edit':                   'A A O O D D O D',
  'draft.delete':                 'A A O O D D O D',
  'version.save-to-main':         'A A A A D D D D',
  'release.create':               'A A A D D D D D',
  'fork.update':                  'A A A A D D D D',

  // change requests and contributions
  'cr.view':                      'A A A A A O A D',
  'cr.create':                    'A A A A D D A D',
  'cr.comment':                   'A A A A A O A D',
  'cr.review':                    'N N N D D D D D',
  'cr.merge':                     'A A A D D D D D',
  'cr.close':                     'A A A O D O O D',
  'contribution.create':          'A A A A D D A D',

  // company brain, files, data, connections
  'brain.view':                   'A A A A A D A D',
  'brain.edit':                   'A A A A D D D D',
  'file.upload':                  'A A A A D D A D',
  'file.view':                    'A A A A A D A D',
  'dataset.upload':               'A A A A D D A D',
  'dataset.view':                 'A A A A A D A D',
  'connection.view':              'A A A A A D A D',
  'connection.manage':            'A A D D D D D D',

  // AI, adaptation, authoring, answers
  'ai.use':                       'A A A A A D A D',
  'adaptation.run':               'A A A A D D A D',
  'authoring.use':                'A A A A D D A D',
  'answer.ask':                   'A A A A A A A D',

  // automations
  'automation.view':              'A A A A A D A D',
  'automation.edit':              'A A A A D D A D',
  'automation.test-run':          'A A A A D D A D',
  'automation.approve':           'N N N D D D D D',
  'automation.activate':          'A A A D D D D D',
  'automation.pause':             'A A A A D D D D',
  /** The organisation's pause switch for all its automations, and resuming (change request 027). */
  'automation.pause-all':         'A A D D D D D D',
  'automation.retire':            'A A D D D D D D',
  'automation.run-manual':        'A A A A D D D D',
  'run.view':                     'A A A A A D A D',
  /** Reading the reports live runs saved (change request 028; saving one is automation.run-manual). */
  'report.view':                  'A A A A A D A D',
  'run.decide-approval':          'A A A D D D D D',

  // portfolio (acting as the group owner organisation)
  'portfolio.view-adoption':      'A A A D D D D D',
  'portfolio.recommend-update':   'A A A D D D D D',
  'metrics.share':                'A A D D D D D D',

  // notifications
  'notification.manage-own':      'A A A A A A D D',

  // ratings and reviews of playbooks (change request 046). Writing is decided on the playbook, so a
  // company outside it is a reader, and also needs repo.create in its own organisation.
  'review.write':                 'A A A A D A D D',
  /** The publisher's one reply under a review of its playbook. */
  'review.reply':                 'A A A A D D D D',

  // operators
  'operator.curate-publishers':   'D D D D D D D A',
  'operator.manage-types':        'D D D D D D D A',
  'operator.manage-industries':   'D D D D D D D A',
  'operator.manage-connectors':   'D D D D D D D A',
  'operator.view-usage':          'D D D D D D D A',
  'operator.set-limits':          'D D D D D D D A',
  'operator.view-audit':          'D D D D D D D A',
  /** Hiding a review that breaks the rules, and showing it again (change request 046). */
  'operator.moderate-reviews':    'D D D D D D D A',
} as const satisfies Record<string, string>;

export type Action = keyof typeof PERMISSION_MATRIX;
export const ACTIONS = Object.keys(PERMISSION_MATRIX) as Action[];

export function decisionFor(action: Action, principal: Principal): Decision {
  const cells = PERMISSION_MATRIX[action].split(/\s+/);
  const d = cells[PRINCIPALS.indexOf(principal)];
  if (d !== 'A' && d !== 'D' && d !== 'O' && d !== 'N')
    throw new Error(`Bad matrix cell ${action}/${principal}`);
  return d;
}

/**
 * Actions that also need another action in the actor's own organisation. Forking a public
 * repository needs repo.fork on the source and repo.create where the fork will live, so a viewer
 * cannot create repositories in their company by forking.
 */
export const COMPOSITE_ACTIONS: Partial<Record<Action, readonly Action[]>> = {
  'repo.fork': ['repo.create'],
  'contribution.create': ['cr.create'],
  'review.write': ['repo.create'],
};

/** Actions an agent may never take, whatever its ceiling or the person it acts for. */
export const AGENT_FORBIDDEN: readonly Action[] = [
  'cr.review',
  'cr.merge',
  'release.create',
  'version.save-to-main',
  'brain.edit',
  'automation.approve',
  'automation.activate',
  'automation.run-manual',
  'automation.pause-all',
  'run.decide-approval',
  'member.invite',
  'member.change-role',
  'member.remove',
  'agent.manage',
  'token.manage-own',
  'connection.manage',
  'repo.change-visibility',
  'repo.share',
  'review.write',
  'review.reply',
];

/** Token scopes. A token's actor may only take actions within its scopes. */
export const TOKEN_SCOPES = ['read', 'write', 'automations', 'admin'] as const;
export type TokenScope = (typeof TOKEN_SCOPES)[number];

const READ_ACTIONS = new Set<Action>([
  'org.view',
  'member.view',
  'group.view',
  'repo.view',
  'repo.export',
  'cr.view',
  'brain.view',
  'file.view',
  'dataset.view',
  'connection.view',
  'automation.view',
  'run.view',
  'report.view',
  'answer.ask',
  'portfolio.view-adoption',
  'audit.view',
]);
const ADMIN_ACTIONS = new Set<Action>([
  'org.update',
  'org.delete',
  'member.invite',
  'member.change-role',
  'member.remove',
  'group.create',
  'group.manage',
  'group.respond',
  'token.manage-own',
  'agent.manage',
  'repo.update-settings',
  'repo.change-visibility',
  'repo.share',
  'repo.archive',
  'connection.manage',
  'metrics.share',
]);

export function scopeFor(action: Action): TokenScope {
  if (READ_ACTIONS.has(action)) return 'read';
  if (ADMIN_ACTIONS.has(action) || action.startsWith('operator.')) return 'admin';
  if (action.startsWith('automation.') || action.startsWith('run.')) return 'automations';
  return 'write';
}

/** Agent tokens may not carry the admin scope. */
export const AGENT_TOKEN_SCOPES: readonly TokenScope[] = ['read', 'write', 'automations'];

export const PERMISSION_RULES = [
  'not-found-not-forbidden: reading something the actor cannot see returns NOT_FOUND, never FORBIDDEN, so existence is not revealed. FORBIDDEN is used only when the actor can see the resource but not take the action.',
  'owner-protection: an admin cannot remove an owner or change an owner role. An organisation always has at least one owner.',
  'brain-private: a Company Brain, datasets, files, connections, automations and runs are visible only inside their organisation. No share, group or role changes that.',
  'company-private-entries: company-private entries are visible only inside the owning organisation, in every repository.',
  'shared-with-groups: sharing with a group gives read and fork to its active member organisations, and to the group owner.',
  'portfolio-limits: a group owner sees which members forked which release and the metrics a member chose to share. Never fork content, brain, data or runs.',
  'agents-ceiling: an agent never exceeds the person it acts for, its own ceiling, or its token scopes; AGENT_FORBIDDEN always applies.',
  'operator-limits: operators manage platform data (types, units, industries, connector definitions, publisher status, limits) and read platform-level audit; they cannot read private tenant content.',
  'denials-audited: every denied action is written to the audit log.',
  'agents-write-drafts: everything an agent writes lands in a draft it owns, in any repository kind, including the Company Brain and data links in a fork. A person saves it to the main version or opens a change request. brain.edit and version.save-to-main mean changing a main version directly, and agents never may.',
  'organisation-directory: an organisation is visible only to its members, to organisations in a group with it, and to anyone who can read a release of one of its repositories. Organisations cannot be listed or searched otherwise.',
  "cross-organisation-writes: writing another organisation's rows is possible only through the operations in CROSS_ORG_OPERATIONS (@hub/db), each audited and limited to named tables and one target organisation.",
  "composite: COMPOSITE_ACTIONS lists actions that also need a second action in the actor's own organisation.",
  "automation-versions: an automation's versions are written to its repository's main version by core/automations under automation.edit, by people and agents, whatever the repository's review rule; the automation's own test run and approval are its review, and a draft automation cannot run (change request 031 D).",
  "reports: reports saved by live runs are read with report.view, inside the organisation only (brain-private); saving one, and sending a run's message or email, is automation.run-manual on the run, so agents never write them (change request 028 C).",
] as const;
