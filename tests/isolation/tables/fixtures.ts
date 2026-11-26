/**
 * Isolation harness fixtures (WP-01). Seeds, as hub_owner with no actor set, one row in every
 * tenant table for each organisation, plus a visibility scenario for organisation A: a group, a
 * public, a shared, a private and a Company Brain repository, released and unreleased content,
 * and company-private objects.
 */
import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { TABLE_ISOLATION, type Database } from '@hub/db';

export type Row = Record<string, unknown>;

/** A text[] value as a PostgreSQL array literal (drizzle would otherwise spread a JS array). */
const param = (value: unknown) =>
  Array.isArray(value) ? `{${value.map((v) => JSON.stringify(String(v))).join(',')}}` : value;

/** Builds `insert into <table> (...) values (...)` with every value as a parameter. */
export function insertQuery(table: string, row: Row): SQL {
  const columns = Object.keys(row);
  return sql`insert into ${sql.identifier(table)} (${sql.join(
    columns.map((c) => sql.identifier(c)),
    sql`, `,
  )}) values (${sql.join(
    columns.map((c) => sql`${param(row[c])}`),
    sql`, `,
  )})`;
}

/** `column = value` for every column of a row, for finding it again. */
export function matchRow(row: Row): SQL {
  return sql.join(
    Object.entries(row).map(([k, v]) => sql`${sql.identifier(k)} = ${param(v)}`),
    sql` and `,
  );
}

const json = (value: unknown) => JSON.stringify(value);
const now = () => new Date().toISOString();
const later = () => new Date(Date.now() + 86_400_000).toISOString();
const number = () => Math.floor(Math.random() * 1_000_000_000);

/** The ids every organisation's base rows hang off. */
export interface OrgFixture {
  name: string;
  org: string;
  user: string;
  agent: string;
  repo: string;
  commit: string;
  release: string;
  group: string;
  changeRequest: string;
  file: string;
  dataset: string;
  datasetVersion: string;
  connection: string;
  session: string;
  automation: string;
  run: string;
  sharedMetric: string;
  /** A fork of the organisation's own repository, entitling it to review that (change request 046). */
  fork: string;
  /** The organisation's review of its own repository, which the reply and moderation rows hang off. */
  review: string;
  /** Every row seeded for this organisation, by table, for re-inserting in positive controls. */
  seeded: Record<string, Row>;
}

/** Tables whose primary key is fixed by the parent, so a second row for the same parent cannot exist. */
export const SINGLETON_TABLES = new Set([
  'organization_settings',
  'organization_platform',
  'organization_limits',
  'group_members',
  'fork_adoptions',
  'watches',
  'file_texts',
  'capture_materials',
  'adaptations',
  'automation_goals',
  'search_documents',
  // One review per company and playbook, one reply per review (change request 046).
  'playbook_reviews',
  'playbook_review_replies',
]);

/**
 * A row for each tenant table belonging to organisation f, with a fresh primary key where the table
 * allows one. Platform tables are included for the operator tests.
 */
export const ROWS: Record<string, (f: OrgFixture) => Row> = {
  organization: () => ({ id: randomUUID(), name: 'Extra', slug: randomUUID() }),
  member: (f) => ({ id: randomUUID(), organization_id: f.org, user_id: f.user, role: 'owner' }),
  invitation: (f) => ({
    id: randomUUID(),
    organization_id: f.org,
    email: `${randomUUID()}@example.test`,
    role: 'viewer',
    expires_at: later(),
    inviter_id: f.user,
  }),
  organization_settings: (f) => ({ org_id: f.org, publisher_bio: 'Bio' }),
  organization_platform: (f) => ({ org_id: f.org, is_operator: false }),
  organization_limits: (f) => ({ org_id: f.org, automation_runs_per_day: 10 }),
  groups: (f) => ({
    id: randomUUID(),
    owner_org_id: f.org,
    kind: 'portfolio',
    name: 'Portfolio',
    created_by: f.user,
  }),
  group_members: (f) => ({
    group_id: f.group,
    org_id: f.org,
    status: 'active',
    invited_by: f.user,
  }),
  agent_accounts: (f) => ({ id: randomUUID(), org_id: f.org, name: 'Agent', created_by: f.user }),
  access_tokens: (f) => ({
    id: randomUUID(),
    org_id: f.org,
    holder_kind: 'user',
    user_id: f.user,
    name: 'Token',
    token_hash: randomUUID(),
    prefix: 'hub_',
    scopes: ['read'],
  }),

  entry_types: () => ({ id: `test.${randomUUID()}`, version: 1, definition: json({}) }),
  units: () => ({ code: `u-${randomUUID()}`, dimension: 'mass', label: 'Unit' }),
  unit_dimensions: () => ({ id: `d-${randomUUID()}`, label: 'Dimension' }),
  industries: () => ({ code: `i-${randomUUID()}`, label: 'Industry' }),
  connector_definitions: () => ({
    id: `c-${randomUUID()}`,
    version: 1,
    definition: json({}),
    status: 'active',
  }),

  repositories: (f) => ({
    id: randomUUID(),
    org_id: f.org,
    kind: 'knowledge',
    slug: randomUUID(),
    name: 'Repository',
    created_by: f.user,
  }),
  repository_shares: (f) => ({
    repository_id: f.repo,
    org_id: f.org,
    grantee_kind: 'organisation',
    grantee_id: randomUUID(),
    created_by: f.user,
  }),
  objects: (f) => ({
    repository_id: f.repo,
    org_id: f.org,
    hash: randomUUID(),
    kind: 'entry',
    body: json({}),
  }),
  commits: (f) => ({
    repository_id: f.repo,
    org_id: f.org,
    id: randomUUID(),
    tree_hash: 'tree',
    parents: [],
    author_kind: 'user',
    author_id: f.user,
    message: 'Version',
    kind: 'edit',
    body: json({}),
    committed_at: now(),
  }),
  refs: (f) => ({
    repository_id: f.repo,
    org_id: f.org,
    name: `draft/${randomUUID()}`,
    kind: 'draft',
    commit_id: f.commit,
    owner_user_id: f.user,
  }),
  draft_changes: (f) => ({
    repository_id: f.repo,
    org_id: f.org,
    ref_name: 'main',
    entry_id: randomUUID(),
    entry: json({}),
    updated_by: f.user,
  }),
  releases: (f) => ({
    id: randomUUID(),
    repository_id: f.repo,
    org_id: f.org,
    version: '1.0',
    major: number(),
    minor: 0,
    commit_id: f.commit,
    created_by: f.user,
  }),
  provenance: (f) => ({
    id: randomUUID(),
    repository_id: f.repo,
    org_id: f.org,
    commit_id: f.commit,
    entry_id: randomUUID(),
    basis: 'expert-knowledge',
    sources: json([]),
    ai: 'none',
    actor_kind: 'user',
    actor_id: f.user,
  }),
  licence_acceptances: (f) => ({
    id: randomUUID(),
    org_id: f.org,
    source_repository_id: f.repo,
    release_id: f.release,
    fork_repository_id: f.repo,
    licence: 'hub-standard',
    accepted_by: f.user,
  }),
  fork_updates: (f) => ({
    id: randomUUID(),
    fork_repository_id: f.repo,
    org_id: f.org,
    from_release_id: f.release,
    to_release_id: f.release,
    created_by: f.user,
  }),
  fork_adoptions: (f) => ({
    fork_repository_id: f.repo,
    org_id: f.org,
    source_repository_id: f.repo,
    fork_org_id: f.org,
    forked_release_id: f.release,
    current_release_id: f.release,
  }),
  watches: (f) => ({ user_id: f.user, org_id: f.org, repository_id: f.repo }),

  change_requests: (f) => ({
    id: randomUUID(),
    org_id: f.org,
    number: number(),
    kind: 'internal',
    target_repository_id: f.repo,
    source_ref: `draft/${randomUUID()}`,
    base_commit_id: f.commit,
    head_commit_id: f.commit,
    title: 'Change',
    created_by_kind: 'user',
    created_by_id: f.user,
  }),
  reviews: (f) => ({
    id: randomUUID(),
    change_request_id: f.changeRequest,
    org_id: f.org,
    reviewer_id: f.user,
    decision: 'comment',
    head_commit_id: f.commit,
  }),
  review_comments: (f) => ({
    id: randomUUID(),
    change_request_id: f.changeRequest,
    org_id: f.org,
    author_kind: 'user',
    author_id: f.user,
    body: 'Comment',
  }),

  audit_log: (f) => ({
    org_id: f.org,
    actor_kind: 'user',
    actor_id: f.user,
    action: 'test.seed',
    resource_kind: 'test',
    result: 'allowed',
  }),
  files: (f) => ({
    id: randomUUID(),
    org_id: f.org,
    repository_id: f.repo,
    name: 'file.pdf',
    media_type: 'application/pdf',
    size_bytes: 1,
    sha256: 'hash',
    storage_key: randomUUID(),
    uploaded_by: f.user,
  }),
  file_texts: (f) => ({ file_id: f.file, org_id: f.org, text: 'Text' }),
  datasets: (f) => ({ id: randomUUID(), org_id: f.org, name: 'Dataset', created_by: f.user }),
  dataset_versions: (f) => ({
    id: randomUUID(),
    dataset_id: f.dataset,
    org_id: f.org,
    version: 1,
    columns: json([]),
    status: 'ready',
    created_by: f.user,
  }),
  dataset_rows: (f) => ({
    dataset_version_id: f.datasetVersion,
    org_id: f.org,
    row_number: number(),
    data: json({}),
  }),
  connections: (f) => ({
    id: randomUUID(),
    org_id: f.org,
    connector_id: 'test',
    connector_version: 1,
    name: 'Connection',
    created_by: f.user,
  }),
  oauth_states: (f) => ({
    state: randomUUID(),
    org_id: f.org,
    connection_id: f.connection,
    expires_at: later(),
  }),
  ai_calls: (f) => ({
    id: randomUUID(),
    org_id: f.org,
    actor_kind: 'user',
    actor_id: f.user,
    purpose: 'test',
    provider: 'scripted',
    sources: json([]),
    status: 'ok',
  }),

  capture_sessions: (f) => ({
    id: randomUUID(),
    org_id: f.org,
    repository_id: f.repo,
    created_by: f.user,
  }),
  capture_answers: (f) => ({
    id: randomUUID(),
    session_id: f.session,
    org_id: f.org,
    question_key: 'q',
    question: 'Question',
    answer: 'Answer',
    answered_by: f.user,
  }),
  capture_materials: (f) => ({ session_id: f.session, file_id: f.file, org_id: f.org }),
  extraction_proposals: (f) => ({
    id: randomUUID(),
    session_id: f.session,
    org_id: f.org,
    items: json([]),
  }),
  adaptations: (f) => ({
    id: randomUUID(),
    org_id: f.org,
    fork_repository_id: f.repo,
    created_by: f.user,
  }),
  answer_queries: (f) => ({
    id: randomUUID(),
    org_id: f.org,
    scope_kind: 'repository',
    scope_repository_id: f.repo,
    question: 'Question',
    answer: json({ statements: [], insufficient: true }),
    asked_by: f.user,
  }),
  automations: (f) => ({
    id: randomUUID(),
    org_id: f.org,
    repository_id: f.repo,
    entry_id: randomUUID(),
    name: 'Automation',
    created_by_kind: 'user',
    created_by_id: f.user,
  }),
  automation_runs: (f) => ({
    id: randomUUID(),
    org_id: f.org,
    automation_id: f.automation,
    mode: 'test',
    spec_commit_id: f.commit,
    spec_hash: 'hash',
    spec: json({}),
    trigger: json({}),
    started_by_kind: 'user',
    started_by_id: f.user,
  }),
  automation_run_steps: (f) => ({
    id: randomUUID(),
    run_id: f.run,
    org_id: f.org,
    step_id: 'step',
    status: 'pending',
    record: json({}),
  }),
  automation_approvals: (f) => ({
    id: randomUUID(),
    run_id: f.run,
    org_id: f.org,
    step_id: 'step',
    approvers: json([]),
  }),
  automation_goals: (f) => ({
    id: randomUUID(),
    org_id: f.org,
    automation_id: f.automation,
    step_id: 'step',
    direction: 'higher',
    target: 10,
    set_by_kind: 'user',
    set_by_id: f.user,
  }),
  reports: (f) => ({ id: randomUUID(), org_id: f.org, title: 'Report', sections: json([]) }),
  notifications: (f) => ({
    id: randomUUID(),
    org_id: f.org,
    user_id: f.user,
    event: 'test',
    title: 'Notification',
    subject_kind: 'test',
    subject_id: 'x',
  }),
  notification_preferences: (f) => ({
    user_id: f.user,
    org_id: f.org,
    event: randomUUID(),
    channel: 'email',
    enabled: true,
  }),
  shared_metrics: (f) => ({
    id: randomUUID(),
    group_id: f.group,
    org_id: f.org,
    owner_org_id: f.org,
    brain_entry_id: randomUUID(),
    label: 'Metric',
    shared_by: f.user,
  }),
  shared_metric_values: (f) => ({
    shared_metric_id: f.sharedMetric,
    org_id: f.org,
    owner_org_id: f.org,
    as_of: randomUUID(),
    value: json(1),
  }),
  update_recommendations: (f) => ({
    id: randomUUID(),
    group_id: f.group,
    org_id: f.org,
    repository_id: f.repo,
    release_id: f.release,
    created_by: f.user,
  }),
  search_documents: (f) => ({
    repository_id: f.repo,
    org_id: f.org,
    release_id: f.release,
    title: 'Playbook',
    creator_org_id: f.org,
    document: 'playbook',
  }),
  playbook_reviews: (f) => ({
    id: randomUUID(),
    org_id: f.org,
    repository_id: f.repo,
    fork_repository_id: f.fork,
    release_id: f.release,
    rating: 4,
    body: 'Useful',
    written_by: f.user,
  }),
  playbook_review_replies: (f) => ({
    id: randomUUID(),
    org_id: f.org,
    review_id: f.review,
    body: 'Thank you',
    written_by: f.user,
  }),
  playbook_review_moderation: (f) => ({
    review_id: f.review,
    org_id: f.org,
    reason: 'Breaks the rules',
    hidden_by: f.user,
  }),
};

/** Tables in TABLE_ISOLATION protected by forced row-level security (read rule neither auth nor everyone). */
export const TENANT_TABLES = Object.entries(TABLE_ISOLATION)
  .filter(([, rule]) => rule.read !== 'auth' && rule.read !== 'everyone')
  .map(([table]) => table);

export const PLATFORM_TABLES = Object.entries(TABLE_ISOLATION)
  .filter(([, rule]) => rule.read === 'everyone')
  .map(([table]) => table);

/** Seeding order: parents before children. Covers every tenant table. */
const SEED_ORDER = [
  'organization_settings',
  'organization_platform',
  'organization_limits',
  'invitation',
  'agent_accounts',
  'access_tokens',
  'groups',
  'group_members',
  'repositories',
  'repository_shares',
  'commits',
  'objects',
  'refs',
  'draft_changes',
  'releases',
  'provenance',
  'licence_acceptances',
  'fork_updates',
  'fork_adoptions',
  'watches',
  'change_requests',
  'reviews',
  'review_comments',
  'audit_log',
  'files',
  'file_texts',
  'datasets',
  'dataset_versions',
  'dataset_rows',
  'connections',
  'oauth_states',
  'ai_calls',
  'capture_sessions',
  'capture_answers',
  'capture_materials',
  'extraction_proposals',
  'adaptations',
  'answer_queries',
  'automations',
  'automation_runs',
  'automation_run_steps',
  'automation_approvals',
  'automation_goals',
  'reports',
  'notifications',
  'notification_preferences',
  'shared_metrics',
  'shared_metric_values',
  'update_recommendations',
  'search_documents',
  'playbook_reviews',
  'playbook_review_replies',
  'playbook_review_moderation',
];

/** After inserting a table's row, which fixture id it provides. */
const PROVIDES: Record<string, [keyof OrgFixture, string]> = {
  agent_accounts: ['agent', 'id'],
  groups: ['group', 'id'],
  repositories: ['repo', 'id'],
  commits: ['commit', 'id'],
  releases: ['release', 'id'],
  change_requests: ['changeRequest', 'id'],
  files: ['file', 'id'],
  datasets: ['dataset', 'id'],
  dataset_versions: ['datasetVersion', 'id'],
  connections: ['connection', 'id'],
  capture_sessions: ['session', 'id'],
  automations: ['automation', 'id'],
  automation_runs: ['run', 'id'],
  shared_metrics: ['sharedMetric', 'id'],
  playbook_reviews: ['review', 'id'],
};

/** Creates an organisation, its first user (an owner) and one row in every tenant table. */
export async function seedOrganization(owner: Database, name: string): Promise<OrgFixture> {
  const f = { name, org: randomUUID(), user: randomUUID(), seeded: {} } as OrgFixture;
  await owner.execute(
    insertQuery('user', { id: f.user, name: `${name} user`, email: `${f.user}@example.test` }),
  );
  await owner.execute(insertQuery('organization', { id: f.org, name, slug: f.org }));
  const member = ROWS.member!(f);
  await owner.execute(insertQuery('member', member));
  f.seeded.organization = { id: f.org };
  f.seeded.member = member;
  for (const table of SEED_ORDER) {
    if (table === 'playbook_reviews') {
      // The organisation's own fork of its repository, so its review passes rls_is_own_fork_of.
      f.fork = randomUUID();
      await owner.execute(
        insertQuery('repositories', {
          ...ROWS.repositories!(f),
          id: f.fork,
          fork_of_repository_id: f.repo,
          fork_of_release_id: f.release,
        }),
      );
    }
    const row = ROWS[table]!(f);
    await owner.execute(insertQuery(table, row));
    f.seeded[table] = row;
    const provides = PROVIDES[table];
    if (provides) (f as unknown as Record<string, unknown>)[provides[0]] = row[provides[1]];
  }
  return f;
}

/** Adds a person to an organisation, as hub_owner. Returns the user id. */
export async function addPerson(owner: Database, org: string, name: string): Promise<string> {
  const user = randomUUID();
  await owner.execute(insertQuery('user', { id: user, name, email: `${user}@example.test` }));
  await owner.execute(
    insertQuery('member', {
      id: randomUUID(),
      organization_id: org,
      user_id: user,
      role: 'editor',
    }),
  );
  return user;
}

/** Organisation A's visibility scenario. */
export interface Scenario {
  a: OrgFixture;
  /** Active member of A's group. */
  b: OrgFixture;
  /** No relationship with A. */
  c: OrgFixture;
  /** Invited (not yet active) to A's group. */
  d: OrgFixture;
  operator: OrgFixture;
  publicRepo: string;
  sharedRepo: string;
  brainRepo: string;
  /** B's fork of A's public repository. */
  forkRepo: string;
  /** In A's public repository. */
  publicRelease: string;
  releasedCommit: string;
  unreleasedCommit: string;
  releasedObjects: string[];
  unreleasedObject: string;
  /** Marked published as if by a bug: must still never be readable outside A. */
  privateObject: string;
  publishedProvenance: string;
  unpublishedProvenance: string;
  publishedFile: string;
  /** A contribution from B into A's public repository. */
  contribution: string;
  activeMetric: string;
  revokedMetric: string;
}

export async function seedScenario(owner: Database): Promise<Scenario> {
  const a = await seedOrganization(owner, 'Organisation A');
  const b = await seedOrganization(owner, 'Organisation B');
  const c = await seedOrganization(owner, 'Organisation C');
  const d = await seedOrganization(owner, 'Organisation D');
  const operator = await seedOrganization(owner, 'Operator');
  await owner.execute(
    sql`update organization_platform set is_operator = true where org_id = ${operator.org}`,
  );

  const insert = (table: string, row: Row) => owner.execute(insertQuery(table, row));
  const repository = async (kind: string, visibility: string) => {
    const row: Row = { ...ROWS.repositories!(a), kind, visibility };
    await insert('repositories', row);
    return row.id as string;
  };
  const commit = async (repo: string, published: boolean) => {
    const row: Row = { ...ROWS.commits!(a), repository_id: repo, published };
    await insert('commits', row);
    return row.id as string;
  };
  const object = async (repo: string, published: boolean, companyPrivate = false) => {
    const row: Row = {
      ...ROWS.objects!(a),
      repository_id: repo,
      published,
      company_private: companyPrivate,
    };
    await insert('objects', row);
    return row.hash as string;
  };
  const release = async (repo: string, commitId: string) => {
    const row: Row = { ...ROWS.releases!(a), repository_id: repo, commit_id: commitId };
    await insert('releases', row);
    return row.id as string;
  };

  // Public repository: a release, an unreleased version, a draft and a company-private object.
  const publicRepo = await repository('knowledge', 'public');
  const releasedCommit = await commit(publicRepo, true);
  const unreleasedCommit = await commit(publicRepo, false);
  const releasedObjects = [await object(publicRepo, true), await object(publicRepo, true)];
  const unreleasedObject = await object(publicRepo, false);
  const privateObject = await object(publicRepo, true, true);
  const publicRelease = await release(publicRepo, releasedCommit);
  await insert('refs', {
    ...ROWS.refs!(a),
    repository_id: publicRepo,
    name: 'main',
    kind: 'main',
    commit_id: unreleasedCommit,
  });
  await insert('refs', { ...ROWS.refs!(a), repository_id: publicRepo, commit_id: releasedCommit });
  await insert('draft_changes', { ...ROWS.draft_changes!(a), repository_id: publicRepo });
  const publishedProvenance = randomUUID();
  const unpublishedProvenance = randomUUID();
  await insert('provenance', {
    ...ROWS.provenance!(a),
    id: publishedProvenance,
    repository_id: publicRepo,
    commit_id: releasedCommit,
    published: true,
  });
  await insert('provenance', {
    ...ROWS.provenance!(a),
    id: unpublishedProvenance,
    repository_id: publicRepo,
    commit_id: unreleasedCommit,
  });
  const publishedFile = randomUUID();
  await insert('files', {
    ...ROWS.files!(a),
    id: publishedFile,
    repository_id: publicRepo,
    published_in_repository_id: publicRepo,
  });
  await insert('file_texts', { file_id: publishedFile, org_id: a.org, text: 'Released text' });
  await insert('search_documents', {
    ...ROWS.search_documents!(a),
    repository_id: publicRepo,
    release_id: publicRelease,
  });

  // Shared with A's group, released.
  const sharedRepo = await repository('knowledge', 'shared');
  await insert('repository_shares', {
    repository_id: sharedRepo,
    org_id: a.org,
    grantee_kind: 'group',
    grantee_id: a.group,
    created_by: a.user,
  });
  const sharedCommit = await commit(sharedRepo, true);
  await object(sharedRepo, true);
  await release(sharedRepo, sharedCommit);

  // A's private repository gets released content too: still invisible outside.
  const privateCommit = await commit(a.repo, true);
  await object(a.repo, true);
  await release(a.repo, privateCommit);

  // A Company Brain wrongly marked public, with "released" content: still invisible outside.
  const brainRepo = await repository('brain', 'public');
  const brainCommit = await commit(brainRepo, true);
  await object(brainRepo, true);
  await release(brainRepo, brainCommit);

  // A's group: B active, D invited, C nothing.
  for (const [member, status] of [
    [b, 'active'],
    [d, 'invited'],
  ] as const)
    await insert('group_members', {
      group_id: a.group,
      org_id: member.org,
      status,
      invited_by: a.user,
    });

  // B forks A's public repository and contributes back.
  const forkRow: Row = { ...ROWS.repositories!(b), fork_of_repository_id: publicRepo };
  await insert('repositories', forkRow);
  const forkRepo = forkRow.id as string;
  await insert('fork_adoptions', {
    fork_repository_id: forkRepo,
    org_id: a.org,
    source_repository_id: publicRepo,
    fork_org_id: b.org,
    forked_release_id: publicRelease,
    current_release_id: publicRelease,
  });
  const contribution = randomUUID();
  await insert('change_requests', {
    ...ROWS.change_requests!(a),
    id: contribution,
    kind: 'contribution',
    target_repository_id: publicRepo,
    source_ref: `contribution/${contribution}`,
    contributor_org_id: b.org,
    contributor_fork_id: forkRepo,
    created_by_id: b.user,
  });
  await insert('reviews', {
    ...ROWS.reviews!(a),
    change_request_id: contribution,
    contributor_org_id: b.org,
  });
  await insert('review_comments', {
    ...ROWS.review_comments!(a),
    change_request_id: contribution,
    contributor_org_id: b.org,
  });

  // B shares two metrics with A, the group owner; one is revoked.
  const activeMetric = randomUUID();
  const revokedMetric = randomUUID();
  for (const [id, revokedAt] of [
    [activeMetric, null],
    [revokedMetric, now()],
  ] as const) {
    await insert('shared_metrics', {
      ...ROWS.shared_metrics!(b),
      id,
      group_id: a.group,
      owner_org_id: a.org,
      revoked_at: revokedAt,
    });
    await insert('shared_metric_values', {
      shared_metric_id: id,
      org_id: b.org,
      owner_org_id: a.org,
      as_of: '2026-11',
      value: json(42),
    });
  }

  return {
    a,
    b,
    c,
    d,
    operator,
    publicRepo,
    sharedRepo,
    brainRepo,
    forkRepo,
    publicRelease,
    releasedCommit,
    unreleasedCommit,
    releasedObjects,
    unreleasedObject,
    privateObject,
    publishedProvenance,
    unpublishedProvenance,
    publishedFile,
    contribution,
    activeMetric,
    revokedMetric,
  };
}

/** `where <any organisation column> = org`, for counting an organisation's rows in a table. */
export function ownedBy(table: string, org: string): SQL {
  const columns = TABLE_ISOLATION[table]!.orgColumns;
  return sql.join(
    columns.map((c) => sql`${sql.identifier(c)} = ${org}`),
    sql` or `,
  );
}
