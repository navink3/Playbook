/**
 * Row-level security helpers (WP-01). The policies themselves are SQL in migrations/rls; these
 * functions inspect what the database actually enforces, so tests and health checks can prove that
 * every table in TABLE_ISOLATION is protected.
 */
import { TABLE_ISOLATION, type TableIsolation } from '../schema/index.js';

/** Anything that can run a parameterised query and return rows: a pg Client, Pool or PoolClient. */
export interface Queryable {
  query<R extends object = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: R[] }>;
}

/** The SQL helper functions the policies call, all owned by hub_rls (migrations/rls/0001-helpers.sql and later files). */
export const RLS_HELPER_FUNCTIONS = [
  'rls_setting',
  'rls_actor_kind',
  'rls_actor_id',
  'rls_cross_org_operation',
  'rls_cross_org_target',
  'rls_user_is_member',
  'rls_org_id',
  'rls_person_id',
  'rls_is_member',
  'rls_is_operator',
  'rls_group_owner',
  'rls_is_group_member',
  'rls_is_active_group_member',
  'rls_repository_org',
  'rls_can_see_repository',
  'rls_can_read_published',
  'rls_fork_count',
  'rls_watching_orgs',
  'rls_group_library',
  'rls_can_see_organization',
  'rls_organization_directory',
  'rls_can_read_file',
  'rls_file_org',
  'rls_change_request_org',
  'rls_change_request_contributor',
  'rls_is_own_contribution_ref',
  'rls_next_change_request_number',
  'rls_shared_metric_org',
  'rls_shared_metric_owner',
  'rls_shared_metric_active',
  'rls_cross_org_allows',
  'rls_token_resolution',
  'rls_audit_unknown_token',
  'rls_audit_unknown_tokens',
  'rls_usage_totals',
  'rls_is_own_fork_of',
  'rls_review_hidden',
  'rls_review_repository',
  'rls_review_org',
] as const;

export type PolicyCommand = 'SELECT' | 'INSERT' | 'UPDATE' | 'DELETE';

export interface TableSecurity {
  enabled: boolean;
  forced: boolean;
  /** The role that owns the table. Its owner is not subject to row-level security. */
  owner: string;
  /** Commands hub_app holds a policy for (a policy FOR ALL counts for every command). */
  appPolicyCommands: PolicyCommand[];
  /** Commands hub_app is granted on the table (or on any of its columns). */
  appGrants: PolicyCommand[];
}

const COMMANDS: PolicyCommand[] = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'];

/** Reads, for every table in the public schema, whether row-level security is on and what hub_app may do. */
export async function readTableSecurity(db: Queryable): Promise<Record<string, TableSecurity>> {
  const tables = await db.query<{
    name: string;
    enabled: boolean;
    forced: boolean;
    owner: string;
  }>(
    `select c.relname as name, c.relrowsecurity as enabled, c.relforcerowsecurity as forced,
            pg_get_userbyid(c.relowner) as owner
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r'`,
  );
  const policies = await db.query<{ table: string; command: string }>(
    `select tablename as table, cmd as command from pg_policies
      where schemaname = 'public' and ('hub_app' = any(roles) or 'public' = any(roles))`,
  );
  const grants = await db.query<{ table: string; command: string }>(
    `select distinct table_name as table, privilege_type as command
       from information_schema.column_privileges
      where table_schema = 'public' and grantee = 'hub_app'
     union
     select table_name, privilege_type from information_schema.table_privileges
      where table_schema = 'public' and grantee = 'hub_app'`,
  );
  const result: Record<string, TableSecurity> = {};
  for (const t of tables.rows)
    result[t.name] = {
      enabled: t.enabled,
      forced: t.forced,
      owner: t.owner,
      appPolicyCommands: [],
      appGrants: [],
    };
  for (const p of policies.rows) {
    const entry = result[p.table];
    if (!entry) continue;
    const commands = p.command === 'ALL' ? COMMANDS : [p.command as PolicyCommand];
    for (const c of commands)
      if (!entry.appPolicyCommands.includes(c)) entry.appPolicyCommands.push(c);
  }
  for (const g of grants.rows) {
    const entry = result[g.table];
    const command = g.command as PolicyCommand;
    if (entry && COMMANDS.includes(command) && !entry.appGrants.includes(command))
      entry.appGrants.push(command);
  }
  return result;
}

/**
 * Lists every way the database falls short of TABLE_ISOLATION: a table without row-level security
 * enabled, one with no policy for hub_app, a command hub_app is granted with no policy for it, or any
 * table in the schema owned by hub_app (an owner is not subject to its table's policies). Row-level
 * security is deliberately not forced: hub_owner, the owner, is used only for migrations and fixtures.
 * Empty when isolation is complete.
 */
export async function findIsolationGaps(
  db: Queryable,
  isolation: Record<string, TableIsolation> = TABLE_ISOLATION,
): Promise<string[]> {
  const security = await readTableSecurity(db);
  const gaps: string[] = [];
  for (const [table, s] of Object.entries(security))
    if (s.owner === 'hub_app') gaps.push(`${table}: owned by hub_app`);
  for (const [table, rule] of Object.entries(isolation)) {
    if (rule.read === 'auth') continue;
    const s = security[table];
    if (!s) {
      gaps.push(`${table}: table not found`);
      continue;
    }
    if (!s.enabled) gaps.push(`${table}: row-level security is not enabled`);
    if (s.appPolicyCommands.length === 0) gaps.push(`${table}: no policy for hub_app`);
    if (!s.appPolicyCommands.includes('SELECT') && s.appGrants.includes('SELECT'))
      gaps.push(`${table}: no read policy for hub_app`);
    if (rule.write !== 'auth')
      for (const c of ['INSERT', 'UPDATE', 'DELETE'] as const)
        if (s.appGrants.includes(c) && !s.appPolicyCommands.includes(c))
          gaps.push(`${table}: hub_app may ${c} but no policy states when`);
  }
  return gaps;
}
