-- Database roles. Idempotent: run when the volume is created and again by `npm run setup`.
-- hub_owner: owns the schema, runs migrations, creates test databases.
-- hub_app:   what the application connects as. No superuser, cannot bypass row-level security,
--            no access to password hashes, sessions or emails.
-- hub_auth:  used only by the sign-in library (Better Auth) for the seven sign-in tables.
--            Bypasses row-level security, but has no grants on any other table.
-- hub_rls:   cannot log in. Owns the SECURITY DEFINER helper functions row-level security
--            policies call (WP-01), so they can read membership without recursion.
-- hub_auditor: used only by the worker's hourly audit log copy and `npm run audit:verify`
--            (security review S-07, change request 047). May read the audit log and record its
--            copies through the hub_audit functions; no other grant, no bypass, no CREATEDB.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hub_owner') THEN
    CREATE ROLE hub_owner LOGIN PASSWORD 'hub_owner' NOSUPERUSER NOBYPASSRLS CREATEDB;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hub_app') THEN
    CREATE ROLE hub_app LOGIN PASSWORD 'hub_app' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hub_auth') THEN
    CREATE ROLE hub_auth LOGIN PASSWORD 'hub_auth' NOSUPERUSER BYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hub_rls') THEN
    CREATE ROLE hub_rls NOLOGIN NOSUPERUSER BYPASSRLS;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hub_auditor') THEN
    CREATE ROLE hub_auditor LOGIN PASSWORD 'hub_auditor' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
  END IF;
END
$$;
GRANT hub_rls TO hub_owner;
