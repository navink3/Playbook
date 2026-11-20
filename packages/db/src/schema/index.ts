/**
 * C8 Database schema. Read-only for work packages; change through docs/contracts/changes.
 *
 * TABLE_ISOLATION classifies every table. WP-01 writes a row-level security policy for every
 * table that is not `global` or `auth`, and its test fails if a table is missing here.
 */
export * from './_common.js';
export * from './identity.js';
export * from './platform.js';
export * from './repositories.js';
export * from './collaboration.js';
export * from './operations.js';
export * from './workflows.js';

/**
 * global: platform data, readable by every signed-in actor, written only by operators.
 * auth: managed by Better Auth through the server; never queried by feature code.
 * org: rows belong to `org_id`; only members of that organisation read or write them.
 * repository: rows belong to a repository; readable wherever the repository is readable
 *   (C7 visibility), writable only by the owning organisation. Company-private entry objects
 *   (objects.company_private) are readable only by the owning organisation.
 * dual: readable by the organisations in `orgColumns`; written by services as described.
 */
export type IsolationClass = 'global' | 'auth' | 'org' | 'repository' | 'dual';

export interface TableIsolation {
  class: IsolationClass;
  /** Columns holding organisation ids that grant read access. */
  orgColumns: string[];
  note?: string;
}

const g = (note?: string): TableIsolation => ({
  class: 'global',
  orgColumns: [],
  ...(note ? { note } : {}),
});
const a = (): TableIsolation => ({ class: 'auth', orgColumns: [] });
const o = (note?: string): TableIsolation => ({
  class: 'org',
  orgColumns: ['org_id'],
  ...(note ? { note } : {}),
});
const r = (note?: string): TableIsolation => ({
  class: 'repository',
  orgColumns: ['org_id'],
  ...(note ? { note } : {}),
});
const d = (orgColumns: string[], note: string): TableIsolation => ({
  class: 'dual',
  orgColumns,
  note,
});

export const TABLE_ISOLATION: Record<string, TableIsolation> = {
  user: a(),
  session: a(),
  account: a(),
  verification: a(),
  organization: g(
    'Name, slug and logo are public so authors can be shown. Settings live in organization_settings.',
  ),
  member: o('Uses organization_id as the organisation column.'),
  invitation: o('Uses organization_id as the organisation column.'),
  organization_settings: o(
    'Publisher status and bio are readable by everyone through the discovery service only.',
  ),
  groups: d(
    ['owner_org_id'],
    'Readable by the owner organisation and by organisations with a group_members row.',
  ),
  group_members: d(
    ['org_id'],
    'Readable by the member organisation and the group owner organisation.',
  ),
  agent_accounts: o(),
  access_tokens: o(),

  entry_types: g(),
  units: g(),
  unit_dimensions: g(),
  industries: g(),
  connector_definitions: g(),

  repositories: r('Visibility private, shared (repository_shares) or public decides reads.'),
  repository_shares: r(),
  objects: r('Rows with company_private = true are readable only by org_id.'),
  commits: r(),
  refs: r('Draft refs are readable only by org_id.'),
  draft_changes: o('Unsaved drafts never leave the owning organisation.'),
  releases: r(),
  provenance: r(),
  licence_acceptances: o(
    'Readable by the forking organisation; the source owner sees adoption through fork_adoptions.',
  ),
  fork_updates: o(),
  fork_adoptions: d(
    ['org_id', 'fork_org_id'],
    'org_id is the source owner. Written by the fork service on fork and on update.',
  ),
  watches: o("org_id is the watcher's organisation."),

  change_requests: d(
    ['org_id', 'contributor_org_id'],
    'Target organisation and, for contributions, the contributor.',
  ),
  reviews: d(['org_id', 'contributor_org_id'], 'Same readers as the change request.'),
  review_comments: d(['org_id', 'contributor_org_id'], 'Same readers as the change request.'),

  audit_log: o('Rows with null org_id are platform-level and readable only by operators.'),
  files: o(),
  file_texts: o(),
  datasets: o(),
  dataset_versions: o(),
  dataset_rows: o(),
  connections: o(),
  oauth_states: o(),
  ai_calls: o(),

  capture_sessions: o(),
  capture_answers: o(),
  capture_materials: o(),
  extraction_proposals: o(),
  adaptations: o(),
  answer_queries: o(),
  automations: o(),
  automation_runs: o(),
  automation_run_steps: o(),
  automation_approvals: o(),
  reports: o(),
  notifications: o('Also restricted to user_id.'),
  notification_preferences: o('Also restricted to user_id.'),
  shared_metrics: d(
    ['org_id', 'owner_org_id'],
    'Written only by the sharing organisation; revoking hides values at once.',
  ),
  shared_metric_values: d(
    ['org_id', 'owner_org_id'],
    'Hidden from owner_org_id when the shared metric is revoked.',
  ),
  update_recommendations: d(
    ['org_id'],
    'Readable by the group owner and by active members of the group.',
  ),
  search_documents: r(),
};
