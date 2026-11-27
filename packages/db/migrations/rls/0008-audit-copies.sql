-- Hourly copies of the audit log (security review S-07, change request 047). Idempotent: applied
-- on every migration run.
--
-- The migration role owns the audit log, so it could drop the triggers that keep it append-only
-- and change rows. The worker therefore copies new audit rows each hour to the file store (with
-- object lock when hosted), and `npm run audit:verify` compares the database with the copies, so
-- such a change is noticed. Both connect as hub_auditor, which can do nothing but call the
-- functions here: read audit rows, and record and list copies. The schema belongs to hub_rls,
-- which cannot log in. Rows are given as jsonb text, whose key order PostgreSQL fixes, so a copy
-- and a later read of an unchanged row are the same text.

CREATE SCHEMA IF NOT EXISTS hub_audit AUTHORIZATION hub_rls;
REVOKE ALL ON SCHEMA hub_audit FROM PUBLIC;

SET ROLE hub_rls;

-- One row per copy written to the file store. Append-only.
CREATE TABLE IF NOT EXISTS hub_audit.copies (
  storage_key text PRIMARY KEY,
  first_id bigint NOT NULL,
  last_id bigint NOT NULL,
  row_count integer NOT NULL,
  sha256 text NOT NULL,
  previous_sha256 text,
  copied_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS copies_first_id_idx ON hub_audit.copies (first_id);

CREATE OR REPLACE FUNCTION hub_audit.refuse_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'The record of audit log copies is append-only: % is not allowed.', TG_OP
    USING ERRCODE = 'insufficient_privilege';
END
$$;

DROP TRIGGER IF EXISTS copies_append_only ON hub_audit.copies;
CREATE TRIGGER copies_append_only BEFORE UPDATE OR DELETE ON hub_audit.copies
  FOR EACH STATEMENT EXECUTE FUNCTION hub_audit.refuse_change();
DROP TRIGGER IF EXISTS copies_no_truncate ON hub_audit.copies;
CREATE TRIGGER copies_no_truncate BEFORE TRUNCATE ON hub_audit.copies
  FOR EACH STATEMENT EXECUTE FUNCTION hub_audit.refuse_change();

-- Only one copy is made at a time: true when this transaction may make it.
CREATE OR REPLACE FUNCTION hub_audit.lock_copying() RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$ SELECT pg_try_advisory_xact_lock(hashtextextended('hub_audit:copying', 0)) $$;

-- The audit rows after after_id, in id order, up to (not including) the first row written at or
-- after `before`, so a row whose transaction is still open is not jumped over. At most max_rows.
CREATE OR REPLACE FUNCTION hub_audit.rows_to_copy(
  after_id bigint, before timestamptz, max_rows integer)
RETURNS TABLE (id bigint, row_text text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.id, to_jsonb(a)::text
    FROM public.audit_log a
   WHERE a.id > after_id
     AND a.id < coalesce((SELECT min(b.id) FROM public.audit_log b
                           WHERE b.id > after_id AND b.created_at >= before), 9223372036854775807)
   ORDER BY a.id
   LIMIT greatest(1, least(max_rows, 100000))
$$;

-- Every audit row with an id from first_id to last_id, in id order (for the check).
CREATE OR REPLACE FUNCTION hub_audit.rows_between(first_id bigint, last_id bigint)
RETURNS TABLE (id bigint, row_text text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT a.id, to_jsonb(a)::text FROM public.audit_log a
   WHERE a.id BETWEEN first_id AND last_id ORDER BY a.id
$$;

CREATE OR REPLACE FUNCTION hub_audit.record_copy(
  storage_key text, first_id bigint, last_id bigint, row_count integer, sha256 text,
  previous_sha256 text)
RETURNS void
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
#variable_conflict use_variable
BEGIN
  IF storage_key IS NULL OR storage_key !~ '^audit/[a-z0-9-]{1,64}/[a-z0-9-]{1,64}$' THEN
    RAISE EXCEPTION 'Not an audit copy key.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF sha256 IS NULL OR sha256 !~ '^[0-9a-f]{64}$'
     OR (previous_sha256 IS NOT NULL AND previous_sha256 !~ '^[0-9a-f]{64}$') THEN
    RAISE EXCEPTION 'Not a SHA-256.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  IF first_id IS NULL OR last_id IS NULL OR first_id > last_id OR row_count IS NULL
     OR row_count < 1 THEN
    RAISE EXCEPTION 'Not a range of audit rows.' USING ERRCODE = 'invalid_parameter_value';
  END IF;
  INSERT INTO hub_audit.copies (storage_key, first_id, last_id, row_count, sha256, previous_sha256)
  VALUES (storage_key, first_id, last_id, row_count, sha256, previous_sha256);
END
$$;

CREATE OR REPLACE FUNCTION hub_audit.list_copies()
RETURNS TABLE (storage_key text, first_id bigint, last_id bigint, row_count integer,
               sha256 text, previous_sha256 text, copied_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp
AS $$
  SELECT c.storage_key, c.first_id, c.last_id, c.row_count, c.sha256, c.previous_sha256,
         c.copied_at
    FROM hub_audit.copies c ORDER BY c.first_id
$$;

RESET ROLE;

REVOKE ALL ON ALL TABLES IN SCHEMA hub_audit FROM PUBLIC;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA hub_audit FROM PUBLIC;

-- hub_auditor is created by docker/postgres/roles.sql (or the hosted equivalent). A server that
-- has not been given it yet still migrates; the copy and the check then cannot connect.
DO $grant$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'hub_auditor') THEN
    GRANT USAGE ON SCHEMA hub_audit TO hub_auditor;
    GRANT EXECUTE ON FUNCTION
      hub_audit.lock_copying(),
      hub_audit.rows_to_copy(bigint, timestamptz, integer),
      hub_audit.rows_between(bigint, bigint),
      hub_audit.record_copy(text, bigint, bigint, integer, text, text),
      hub_audit.list_copies()
    TO hub_auditor;
  END IF;
END
$grant$;
