/**
 * C8 Database schema. Read-only for work packages; change through docs/contracts/changes.
 *
 * TABLE_ISOLATION states, for every table, who may read and who may write. WP-01 writes the
 * row-level security policies from it, and its test fails if a table is missing here.
 */
export * from './_common.js';
export * from './identity.js';
export * from './platform.js';
export * from './repositories.js';
export * from './collaboration.js';
export * from './operations.js';
export * from './workflows.js';

/**
 * Who may read a table's rows.
 * everyone:   every signed-in actor (platform data).
 * auth:       only the hub_auth role (the sign-in library). hub_app has no access, or the
 *             column grants listed in grants.sql.
 * org:        members of the organisation in the row's org column.
 * directory:  wherever the organisation in the row's org column is visible: its own members,
 *             organisations in a group with it (owner or member, any status but removed),
 *             and anyone who can read a release of one of its repositories.
 * repository: the owning organisation reads every row. Outside it, where the repository is
 *             visible (C7), only rows marked published (releases). Company-private entry
 *             objects are never readable outside the owning organisation.
 * listed:     the organisations named in orgColumns.
 */
export type ReadRule = 'everyone' | 'auth' | 'org' | 'directory' | 'repository' | 'listed';

/**
 * Who may write.
 * org:       members of the row's organisation (the first org column), subject to C7 in services.
 * operators: only actors whose organisation has organization_platform.is_operator.
 * auth:      only hub_auth.
 * Cross-organisation writes are allowed only through withCrossOrg and only for the tables and
 * operations listed in CROSS_ORG_OPERATIONS (packages/db/src/client).
 */
export type WriteRule = 'org' | 'operators' | 'auth';

export interface TableIsolation {
  read: ReadRule;
  write: WriteRule;
  /** Columns holding organisation ids. The first is the owning organisation. */
  orgColumns: string[];
  note?: string;
}

const t = (
  read: ReadRule,
  write: WriteRule,
  orgColumns: string[],
  note?: string,
): TableIsolation => ({ read, write, orgColumns, ...(note ? { note } : {}) });

const everyone = (note?: string) => t('everyone', 'operators', [], note);
const auth = (note?: string) => t('auth', 'auth', [], note);
const org = (note?: string) => t('org', 'org', ['org_id'], note);
const repo = (note?: string) => t('repository', 'org', ['org_id'], note);

export const TABLE_ISOLATION: Record<string, TableIsolation> = {
  user: auth('hub_app may read only id, name and image (column grants), for showing authors.'),
  session: auth(),
  account: auth('Holds password hashes.'),
  verification: auth(),
  organization: t(
    'directory',
    'auth',
    ['id'],
    'Created and renamed through the sign-in library (organization plugin).',
  ),
  member: t(
    'org',
    'auth',
    ['organization_id'],
    'Written through the sign-in library. hub_app reads it for membership checks.',
  ),
  invitation: t('org', 'auth', ['organization_id'], 'Written through the sign-in library.'),
  organization_settings: org(
    'Read and written by the organisation only (security review S-13). Outsiders read its directory fields (industry, publisher text) through rls_organization_directory, never the row.',
  ),
  organization_platform: t(
    'directory',
    'operators',
    ['org_id'],
    'No organisation can change its own row.',
  ),
  organization_limits: t('org', 'operators', ['org_id']),
  groups: t(
    'listed',
    'org',
    ['owner_org_id'],
    'Also readable by organisations with a group_members row that is not removed.',
  ),
  group_members: t(
    'listed',
    'org',
    ['org_id'],
    'Readable by the member organisation and the group owner. Inserted by the owner through group.invite; status changed by the member.',
  ),
  agent_accounts: org(),
  access_tokens: org('Looked up before sign-in only through token.resolve.'),

  entry_types: everyone(),
  units: everyone(),
  unit_dimensions: everyone(),
  industries: everyone(),
  connector_definitions: everyone(),

  repositories: t(
    'repository',
    'org',
    ['org_id'],
    'The row itself is readable wherever the repository is visible, released or not.',
  ),
  repository_shares: org(),
  objects: repo('Outside the organisation: published = true and company_private = false only.'),
  commits: repo('Outside the organisation: published = true only.'),
  refs: org('Main, drafts and contribution refs never leave the organisation.'),
  draft_changes: org(),
  releases: repo('Every release row is readable wherever the repository is visible.'),
  provenance: repo('Outside the organisation: published = true only.'),
  licence_acceptances: org('The forking organisation.'),
  fork_updates: org(),
  fork_adoptions: t(
    'listed',
    'org',
    ['fork_org_id', 'org_id'],
    'Written by the forking organisation (fork_org_id) through fork.record-adoption; org_id is the source owner, who may read it.',
  ),
  watches: org("The watcher's organisation."),

  change_requests: t(
    'listed',
    'org',
    ['org_id', 'contributor_org_id'],
    'Contributions are inserted by the contributor through contribution.deliver.',
  ),
  reviews: t(
    'listed',
    'org',
    ['org_id', 'contributor_org_id'],
    'Written by the target organisation.',
  ),
  review_comments: t(
    'listed',
    'org',
    ['org_id', 'contributor_org_id'],
    'Contributors write through contribution.comment.',
  ),
  playbook_review_replies: t(
    'repository',
    'org',
    ['org_id'],
    'Readable wherever its review is. Written only by the organisation that owns the reviewed playbook.',
  ),
  playbook_review_moderation: t(
    'listed',
    'operators',
    ['org_id'],
    'Readable by operators and by the company whose review it is (rls_review_hidden tells everyone else only that a review is hidden). Written by operators only.',
  ),
  playbook_reviews: t(
    'repository',
    'org',
    ['org_id'],
    'Ratings and reviews (change request 046). The reviewing company reads its own; others read it wherever the reviewed playbook (repository_id) is visible, unless an operator hid it; operators read hidden ones too. Written by the reviewing company only, with its own fork of the playbook (rls_is_own_fork_of).',
  ),

  audit_log: org('Append-only. Rows with null org_id are platform-level: operators only.'),
  files: org(
    'Also readable outside the organisation when published_in_repository_id is set and a release of that repository is readable.',
  ),
  file_texts: org('Same readers as the file.'),
  datasets: org(),
  dataset_versions: org(),
  dataset_rows: org(),
  connections: org(),
  oauth_states: org(),
  ai_calls: org(),

  capture_sessions: org(),
  capture_answers: org(),
  capture_materials: org(),
  extraction_proposals: org(),
  adaptations: org(),
  answer_queries: org(),
  automations: org(),
  automation_runs: org(),
  automation_run_steps: org(),
  automation_approvals: org(),
  automation_goals: org(),
  reports: org(),
  notifications: org(
    'Also restricted to user_id. Inserted for other organisations through notification.deliver.',
  ),
  notification_preferences: org('Also restricted to user_id.'),
  shared_metrics: t(
    'listed',
    'org',
    ['org_id', 'owner_org_id'],
    'owner_org_id reads only while revoked_at is null.',
  ),
  shared_metric_values: t(
    'listed',
    'org',
    ['org_id', 'owner_org_id'],
    'owner_org_id reads only while the shared metric is not revoked.',
  ),
  update_recommendations: t(
    'listed',
    'org',
    ['org_id'],
    'org_id is the group owner. Also readable by active members of the group.',
  ),
  search_documents: repo(
    'Holds released content only, so readable wherever the repository is visible.',
  ),
};
