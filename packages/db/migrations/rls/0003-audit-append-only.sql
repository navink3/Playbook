-- Audit log: append-only for every role. Idempotent: applied on every migration run.
--
-- grants.sql already revokes UPDATE and DELETE on audit_log from hub_app. These triggers are the
-- second guard the database schema names: they refuse UPDATE, DELETE and TRUNCATE for every role,
-- the table owner (hub_owner) included. Statement-level, so even a statement that matches no rows
-- is refused. The function is not named rls_* so 0001-helpers.sql does not take it over.

CREATE OR REPLACE FUNCTION public.audit_log_refuse_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'The audit log is append-only: % is not allowed.', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;

REVOKE ALL ON FUNCTION public.audit_log_refuse_change() FROM PUBLIC;

DROP TRIGGER IF EXISTS audit_log_append_only ON public.audit_log;
CREATE TRIGGER audit_log_append_only
  BEFORE UPDATE OR DELETE ON public.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION public.audit_log_refuse_change();

DROP TRIGGER IF EXISTS audit_log_no_truncate ON public.audit_log;
CREATE TRIGGER audit_log_no_truncate
  BEFORE TRUNCATE ON public.audit_log
  FOR EACH STATEMENT EXECUTE FUNCTION public.audit_log_refuse_change();
