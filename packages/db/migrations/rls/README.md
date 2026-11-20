# Row-level security migrations

Owned by WP-01. Plain SQL files named `NNNN-description.sql`, applied in name order after the
schema migrations on every run, so each file must be idempotent (`DROP POLICY IF EXISTS` before
`CREATE POLICY`, `CREATE OR REPLACE FUNCTION`). Every table in `TABLE_ISOLATION` that is not
`global` or `auth` needs `ENABLE` and `FORCE ROW LEVEL SECURITY` and its policies here.
