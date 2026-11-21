# Row-level security migrations

Owned by WP-01. Plain SQL files named `NNNN-description.sql`, applied in name order after the
schema migrations and `grants.sql` on every run, so each file must be idempotent
(`CREATE OR REPLACE FUNCTION`; `0002-policies.sql` drops every policy in the public schema and
recreates them).

- `0001-helpers.sql`: the `rls_*` helper functions policies call. Owned by `hub_rls`,
  `SECURITY DEFINER`, fixed `search_path`, executable only by `hub_app` and `hub_owner`.
- `0002-policies.sql`: `ENABLE ROW LEVEL SECURITY` and the policies for every table in
  `TABLE_ISOLATION` whose read rule is not `auth`.

Row-level security is enabled, not forced: `hub_owner` owns the tables and is used only for
migrations, platform seeding and test fixtures, so it is not subject to the policies. `hub_app`
owns no table and is subject to them everywhere. `findIsolationGaps()` from `@hub/db` checks this.
