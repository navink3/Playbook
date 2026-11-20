-- Runs once, when the database volume is first created, after roles.sql.
ALTER DATABASE hub OWNER TO hub_owner;
ALTER SCHEMA public OWNER TO hub_owner;
-- Grants are made by packages/db/migrations/bootstrap.sql and grants.sql on every migration run,
-- so test databases created by hub_owner get them too.
