-- Runs once, when the database volume is first created.
-- hub_owner owns the schema and runs migrations.
-- hub_app is what the application connects as: no superuser, no row-level security bypass.

CREATE ROLE hub_owner LOGIN PASSWORD 'hub_owner' NOSUPERUSER NOBYPASSRLS CREATEDB;
CREATE ROLE hub_app LOGIN PASSWORD 'hub_app' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

ALTER DATABASE hub OWNER TO hub_owner;
ALTER SCHEMA public OWNER TO hub_owner;

-- Grants to hub_app are made by packages/db/migrations/bootstrap.sql on every
-- migration run, so test databases created by hub_owner get them too.
