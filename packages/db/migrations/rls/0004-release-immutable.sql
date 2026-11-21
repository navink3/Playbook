-- Change request 006: releases are immutable in the database, not only in the service layer.
-- Idempotent: applied on every migration run.
--
-- 1. A release row can never be updated, and can be deleted only when its repository (or the
--    repository's organisation) is deleted, through ON DELETE CASCADE.
-- 2. Released content stays released: once objects, commits or provenance rows are published,
--    they cannot be changed, unpublished or deleted, except by that same cascade.
-- 3. A file published with a release stays attached to that release's repository.
--
-- Every role is refused, the table owner (hub_owner) included. A cascade runs these triggers
-- from inside the foreign key's own trigger, so pg_trigger_depth() is above 1 there; a statement
-- a person or program runs directly is at depth 1. The functions are not named rls_* so
-- 0001-helpers.sql does not take them over.

CREATE OR REPLACE FUNCTION public.release_refuse_change() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'A release cannot be changed or removed.'
    USING ERRCODE = 'insufficient_privilege';
END
$$;

CREATE OR REPLACE FUNCTION public.published_stays() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF NOT OLD.published THEN
    RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF pg_trigger_depth() > 1 THEN
      RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Released content cannot be removed.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  -- Marking it published again is harmless; anything else would change what readers have seen.
  IF to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
    RAISE EXCEPTION 'Released content cannot be changed or withdrawn.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

CREATE OR REPLACE FUNCTION public.published_file_stays() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp
AS $$
BEGIN
  IF OLD.published_in_repository_id IS NOT NULL
     AND NEW.published_in_repository_id IS DISTINCT FROM OLD.published_in_repository_id
     AND pg_trigger_depth() <= 1 THEN
    RAISE EXCEPTION 'A file published with a release stays with that release.'
      USING ERRCODE = 'insufficient_privilege';
  END IF;
  RETURN NEW;
END
$$;

REVOKE ALL ON FUNCTION public.release_refuse_change() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.published_stays() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.published_file_stays() FROM PUBLIC;

DROP TRIGGER IF EXISTS releases_immutable ON public.releases;
CREATE TRIGGER releases_immutable
  BEFORE UPDATE OR DELETE ON public.releases
  FOR EACH ROW EXECUTE FUNCTION public.release_refuse_change();

DROP TRIGGER IF EXISTS objects_published_stays ON public.objects;
CREATE TRIGGER objects_published_stays
  BEFORE UPDATE OR DELETE ON public.objects
  FOR EACH ROW EXECUTE FUNCTION public.published_stays();

DROP TRIGGER IF EXISTS commits_published_stays ON public.commits;
CREATE TRIGGER commits_published_stays
  BEFORE UPDATE OR DELETE ON public.commits
  FOR EACH ROW EXECUTE FUNCTION public.published_stays();

DROP TRIGGER IF EXISTS provenance_published_stays ON public.provenance;
CREATE TRIGGER provenance_published_stays
  BEFORE UPDATE OR DELETE ON public.provenance
  FOR EACH ROW EXECUTE FUNCTION public.published_stays();

DROP TRIGGER IF EXISTS files_published_stays ON public.files;
CREATE TRIGGER files_published_stays
  BEFORE UPDATE ON public.files
  FOR EACH ROW EXECUTE FUNCTION public.published_file_stays();
