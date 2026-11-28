-- Run by hub_owner after the schema migrations on every migration run.
-- The sign-in tables are reachable only through hub_auth. hub_app may read author names.
REVOKE ALL ON "user", session, account, verification FROM hub_app;
GRANT SELECT (id, name, image) ON "user" TO hub_app;

-- hub_app keeps row-level-security-protected read access to these three for membership checks,
-- but only the sign-in library writes them.
REVOKE INSERT, UPDATE, DELETE ON organization, member, invitation FROM hub_app;

GRANT USAGE ON SCHEMA public TO hub_auth;
GRANT SELECT, INSERT, UPDATE, DELETE ON "user", session, account, verification, organization, member, invitation TO hub_auth;

-- Append-only audit log for the application. A trigger adds a second guard
-- (rls/0003-audit-append-only.sql).
REVOKE UPDATE, DELETE ON audit_log FROM hub_app;

-- Policy helper functions are owned by hub_rls and may read anything they need.
GRANT USAGE, CREATE ON SCHEMA public TO hub_rls;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO hub_rls;
REVOKE ALL ON "user", session, account, verification FROM hub_rls;
